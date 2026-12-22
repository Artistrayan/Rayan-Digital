-- Seller sub-ledger foundation: USD pricing and USDT settlement remain separate.
-- Every seller receives one independent book per supported ledger currency.
-- All amounts are integer minor units: USD cents and USDT micro-units.

CREATE TABLE IF NOT EXISTS seller_financial_books (
  id bigserial PRIMARY KEY,
  seller_id integer NOT NULL REFERENCES sellers(id) ON DELETE RESTRICT,
  currency_code text NOT NULL REFERENCES accounting_currencies(code) ON DELETE RESTRICT,
  total_in_minor numeric(38,0) NOT NULL DEFAULT 0,
  total_out_minor numeric(38,0) NOT NULL DEFAULT 0,
  pending_settlement_minor numeric(38,0) NOT NULL DEFAULT 0,
  settled_income_minor numeric(38,0) NOT NULL DEFAULT 0,
  book_balance_minor numeric(38,0) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (seller_id, currency_code),
  CHECK (currency_code IN ('USD', 'USDT')),
  CHECK (total_in_minor >= 0 AND total_out_minor >= 0),
  CHECK (pending_settlement_minor >= 0 AND settled_income_minor >= 0)
);

CREATE TABLE IF NOT EXISTS seller_financial_ledger_entries (
  id bigserial PRIMARY KEY,
  book_id bigint NOT NULL REFERENCES seller_financial_books(id) ON DELETE RESTRICT,
  seller_id integer NOT NULL REFERENCES sellers(id) ON DELETE RESTRICT,
  currency_code text NOT NULL REFERENCES accounting_currencies(code) ON DELETE RESTRICT,
  journal_id bigint NOT NULL REFERENCES accounting_journals(id) ON DELETE RESTRICT,
  entry_type text NOT NULL CHECK (entry_type IN (
    'gross_sale', 'commission', 'settlement', 'refund',
    'refund_commission_reversal', 'adjustment', 'security_hold', 'security_release'
  )),
  direction text NOT NULL CHECK (direction IN ('in', 'out')),
  amount_minor numeric(38,0) NOT NULL CHECK (amount_minor > 0),
  pending_delta_minor numeric(38,0) NOT NULL DEFAULT 0,
  settled_delta_minor numeric(38,0) NOT NULL DEFAULT 0,
  order_id integer REFERENCES orders(id) ON DELETE RESTRICT,
  order_item_id integer REFERENCES order_items(id) ON DELETE RESTRICT,
  payout_request_id integer REFERENCES payout_requests(id) ON DELETE RESTRICT,
  reversal_of bigint REFERENCES seller_financial_ledger_entries(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL UNIQUE,
  description text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (currency_code IN ('USD', 'USDT')),
  CHECK (
    (direction = 'in' AND amount_minor > 0)
    OR (direction = 'out' AND amount_minor > 0)
  ),
  CHECK (pending_delta_minor >= -amount_minor AND pending_delta_minor <= amount_minor),
  CHECK (settled_delta_minor >= -amount_minor AND settled_delta_minor <= amount_minor)
);

CREATE INDEX IF NOT EXISTS seller_financial_ledger_book_idx
  ON seller_financial_ledger_entries(book_id, created_at, id);
CREATE INDEX IF NOT EXISTS seller_financial_ledger_seller_currency_idx
  ON seller_financial_ledger_entries(seller_id, currency_code, created_at DESC);
CREATE INDEX IF NOT EXISTS seller_financial_ledger_journal_idx
  ON seller_financial_ledger_entries(journal_id);

-- A seller's USD and USDT books are created atomically with the seller profile.
CREATE OR REPLACE FUNCTION create_seller_financial_books()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  INSERT INTO seller_financial_books (seller_id, currency_code)
  VALUES (NEW.id, 'USD'), (NEW.id, 'USDT')
  ON CONFLICT (seller_id, currency_code) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sellers_create_financial_books_tr ON sellers;
CREATE TRIGGER sellers_create_financial_books_tr
AFTER INSERT ON sellers
FOR EACH ROW EXECUTE FUNCTION create_seller_financial_books();

-- Backfill books for sellers that existed before this migration.
INSERT INTO seller_financial_books (seller_id, currency_code)
SELECT s.id, c.code
FROM sellers s
CROSS JOIN (VALUES ('USD'), ('USDT')) AS c(code)
ON CONFLICT (seller_id, currency_code) DO NOTHING;

-- Append-only sub-ledger. Corrections must be represented by linked new entries.
CREATE OR REPLACE FUNCTION prevent_seller_financial_ledger_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Seller financial ledger is append-only; post a linked reversal or adjustment'
    USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS seller_financial_ledger_immutable_tr ON seller_financial_ledger_entries;
CREATE TRIGGER seller_financial_ledger_immutable_tr
BEFORE UPDATE OR DELETE ON seller_financial_ledger_entries
FOR EACH ROW EXECUTE FUNCTION prevent_seller_financial_ledger_mutation();

-- Keep book totals synchronized from immutable movements under a row lock.
CREATE OR REPLACE FUNCTION apply_seller_financial_ledger_entry()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_book seller_financial_books%ROWTYPE;
  v_in numeric(38,0);
  v_out numeric(38,0);
BEGIN
  SELECT * INTO v_book
  FROM seller_financial_books
  WHERE id = NEW.book_id
  FOR UPDATE;

  IF NOT FOUND OR v_book.seller_id <> NEW.seller_id OR v_book.currency_code <> NEW.currency_code THEN
    RAISE EXCEPTION 'Seller financial book, seller, and currency do not match'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM accounting_journals j
    WHERE j.id = NEW.journal_id AND j.status = 'posted' AND j.currency_code = NEW.currency_code
  ) THEN
    RAISE EXCEPTION 'Seller ledger movement requires a posted journal in the same currency'
      USING ERRCODE = '23514';
  END IF;

  v_in := CASE WHEN NEW.direction = 'in' THEN NEW.amount_minor ELSE 0 END;
  v_out := CASE WHEN NEW.direction = 'out' THEN NEW.amount_minor ELSE 0 END;

  UPDATE seller_financial_books
  SET total_in_minor = total_in_minor + v_in,
      total_out_minor = total_out_minor + v_out,
      pending_settlement_minor = pending_settlement_minor + NEW.pending_delta_minor,
      settled_income_minor = settled_income_minor + NEW.settled_delta_minor,
      book_balance_minor = book_balance_minor + v_in - v_out,
      updated_at = now()
  WHERE id = NEW.book_id;

  IF (SELECT pending_settlement_minor < 0 OR settled_income_minor < 0
      FROM seller_financial_books WHERE id = NEW.book_id) THEN
    RAISE EXCEPTION 'Seller financial book cannot have negative pending or settled income'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS seller_financial_ledger_apply_tr ON seller_financial_ledger_entries;
CREATE TRIGGER seller_financial_ledger_apply_tr
AFTER INSERT ON seller_financial_ledger_entries
FOR EACH ROW EXECUTE FUNCTION apply_seller_financial_ledger_entry();

-- Accounting documents are write-once. Journals are created directly as posted
-- inside a single database transaction; no mutable draft/void state is permitted.
ALTER TABLE accounting_journals
  DROP CONSTRAINT IF EXISTS accounting_journals_status_check;
ALTER TABLE accounting_journals
  ADD CONSTRAINT accounting_journals_status_check CHECK (status = 'posted');
UPDATE accounting_journals SET status = 'posted' WHERE status <> 'posted';

CREATE OR REPLACE FUNCTION accounting_reject_journal_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Accounting journals are immutable; create a reversal journal'
    USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS accounting_journal_immutable_tr ON accounting_journals;
CREATE TRIGGER accounting_journal_immutable_tr
BEFORE UPDATE OR DELETE ON accounting_journals
FOR EACH ROW EXECUTE FUNCTION accounting_reject_journal_mutation();

CREATE OR REPLACE FUNCTION accounting_reject_journal_line_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Accounting journal lines are immutable; create a reversal journal'
    USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS accounting_journal_lines_immutable_tr ON accounting_journal_lines;
CREATE TRIGGER accounting_journal_lines_immutable_tr
BEFORE UPDATE OR DELETE ON accounting_journal_lines
FOR EACH ROW EXECUTE FUNCTION accounting_reject_journal_line_mutation();

-- The book report is derived from the ledger-backed book counters, not from
-- seller UI balances or the company's revenue accounts.
CREATE OR REPLACE VIEW seller_financial_book_report AS
SELECT
  b.id AS book_id,
  b.seller_id,
  s.shop_name,
  b.currency_code,
  b.total_in_minor,
  b.total_out_minor,
  b.book_balance_minor,
  b.pending_settlement_minor,
  b.settled_income_minor,
  b.created_at,
  b.updated_at
FROM seller_financial_books b
JOIN sellers s ON s.id = b.seller_id;
