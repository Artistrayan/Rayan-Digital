-- A posted journal may receive lines only in the same transaction that creates it.
-- This closes the gap where a balanced posted document could be altered by
-- appending another balanced pair of lines in a later transaction.
ALTER TABLE accounting_journals
  ADD COLUMN IF NOT EXISTS posting_txid bigint;

ALTER TABLE accounting_journal_lines
  ADD COLUMN IF NOT EXISTS seller_id integer REFERENCES sellers(id) ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION accounting_stamp_journal_posting_tx()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status <> 'posted' THEN
    RAISE EXCEPTION 'Accounting journals must be posted atomically'
      USING ERRCODE = '23514';
  END IF;
  NEW.posting_txid := txid_current();
  NEW.posted_at := COALESCE(NEW.posted_at, now());
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS accounting_journal_stamp_posting_tx_tr ON accounting_journals;
CREATE TRIGGER accounting_journal_stamp_posting_tx_tr
BEFORE INSERT ON accounting_journals
FOR EACH ROW EXECUTE FUNCTION accounting_stamp_journal_posting_tx();

CREATE OR REPLACE FUNCTION accounting_guard_journal_line_insert()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_posting_txid bigint;
  v_status text;
  v_currency text;
  v_account_code text;
BEGIN
  SELECT j.posting_txid, j.status, j.currency_code, a.account_code
    INTO v_posting_txid, v_status, v_currency, v_account_code
  FROM accounting_journals j
  JOIN accounting_accounts a ON a.id = NEW.account_id
  WHERE j.id = NEW.journal_id;

  IF NOT FOUND OR v_status <> 'posted' OR v_posting_txid IS DISTINCT FROM txid_current() THEN
    RAISE EXCEPTION 'Journal lines can only be appended while the journal is first posted'
      USING ERRCODE = '55000';
  END IF;

  IF (NEW.debit_minor > 0 AND NEW.credit_minor > 0)
     OR (NEW.debit_minor = 0 AND NEW.credit_minor = 0) THEN
    RAISE EXCEPTION 'A journal line must contain exactly one positive debit or credit'
      USING ERRCODE = '23514';
  END IF;

  IF v_currency <> (SELECT currency_code FROM accounting_accounts WHERE id = NEW.account_id) THEN
    RAISE EXCEPTION 'Journal line currency must match journal currency'
      USING ERRCODE = '23514';
  END IF;

  IF v_account_code = '2000' AND NEW.seller_id IS NULL THEN
    RAISE EXCEPTION 'Seller payable journal lines require a seller subledger ID'
      USING ERRCODE = '23514';
  END IF;
  IF v_account_code <> '2000' AND NEW.seller_id IS NOT NULL THEN
    RAISE EXCEPTION 'Seller subledger ID is only valid on seller payable account lines'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS accounting_journal_lines_insert_guard_tr ON accounting_journal_lines;
CREATE TRIGGER accounting_journal_lines_insert_guard_tr
BEFORE INSERT ON accounting_journal_lines
FOR EACH ROW EXECUTE FUNCTION accounting_guard_journal_line_insert();

-- A seller's immutable sub-ledger must reconcile to that seller's 2000 control-account
-- balance for each posted journal and currency. This is deferred so all lines and
-- seller movements can be inserted atomically before commit.
CREATE OR REPLACE FUNCTION accounting_assert_seller_subledger_balanced(p_journal_id bigint)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_mismatch_count bigint;
BEGIN
  SELECT COUNT(*) INTO v_mismatch_count
  FROM (
    SELECT COALESCE(x.seller_id, y.seller_id) AS seller_id,
           COALESCE(x.currency_code, y.currency_code) AS currency_code,
           COALESCE(x.journal_net_minor, 0) AS journal_net_minor,
           COALESCE(y.ledger_net_minor, 0) AS ledger_net_minor
    FROM (
      SELECT l.seller_id, j.currency_code,
             SUM(l.credit_minor - l.debit_minor) AS journal_net_minor
      FROM accounting_journal_lines l
      JOIN accounting_journals j ON j.id = l.journal_id
      JOIN accounting_accounts a ON a.id = l.account_id
      WHERE l.journal_id = p_journal_id AND a.account_code = '2000'
      GROUP BY l.seller_id, j.currency_code
    ) x
    FULL JOIN (
      SELECT e.seller_id, e.currency_code,
             SUM(CASE WHEN e.direction = 'in' THEN e.amount_minor ELSE -e.amount_minor END) AS ledger_net_minor
      FROM seller_financial_ledger_entries e
      WHERE e.journal_id = p_journal_id
      GROUP BY e.seller_id, e.currency_code
    ) y USING (seller_id, currency_code)
  ) reconciled
  WHERE journal_net_minor <> ledger_net_minor;

  IF v_mismatch_count > 0 THEN
    RAISE EXCEPTION 'Seller sub-ledger movements do not reconcile to account 2000 for journal %', p_journal_id
      USING ERRCODE = '23514';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION accounting_check_seller_subledger_constraint()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_journal_id bigint;
BEGIN
  v_journal_id := COALESCE(NEW.journal_id, OLD.journal_id);
  PERFORM accounting_assert_seller_subledger_balanced(v_journal_id);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS accounting_seller_subledger_journal_ct ON accounting_journal_lines;
CREATE CONSTRAINT TRIGGER accounting_seller_subledger_journal_ct
AFTER INSERT ON accounting_journal_lines
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION accounting_check_seller_subledger_constraint();

DROP TRIGGER IF EXISTS accounting_seller_subledger_ledger_ct ON seller_financial_ledger_entries;
CREATE CONSTRAINT TRIGGER accounting_seller_subledger_ledger_ct
AFTER INSERT ON seller_financial_ledger_entries
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION accounting_check_seller_subledger_constraint();

CREATE INDEX IF NOT EXISTS accounting_journal_lines_seller_idx
  ON accounting_journal_lines(seller_id, journal_id)
  WHERE seller_id IS NOT NULL;
