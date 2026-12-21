-- Multi-currency, double-entry accounting foundation.
-- All amounts are integer minor units: USD cents, IRR rials, USDT micro-units.
-- No wallet, blockchain listener, payment provider, or custody integration is enabled.

CREATE TABLE IF NOT EXISTS accounting_currencies (
  code text PRIMARY KEY,
  name text NOT NULL,
  asset_kind text NOT NULL CHECK (asset_kind IN ('fiat', 'crypto')),
  minor_unit_digits smallint NOT NULL CHECK (minor_unit_digits BETWEEN 0 AND 18),
  is_enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (code ~ '^[A-Z0-9]{3,12}$')
);

INSERT INTO accounting_currencies (code, name, asset_kind, minor_unit_digits, is_enabled)
VALUES
  ('USD', 'US Dollar', 'fiat', 2, true),
  ('IRR', 'Iranian Rial', 'fiat', 0, true),
  ('USDT', 'Tether USD', 'crypto', 6, true)
ON CONFLICT (code) DO UPDATE
SET name = EXCLUDED.name,
    asset_kind = EXCLUDED.asset_kind,
    minor_unit_digits = EXCLUDED.minor_unit_digits;

CREATE TABLE IF NOT EXISTS accounting_accounts (
  id bigserial PRIMARY KEY,
  account_code text NOT NULL,
  currency_code text NOT NULL REFERENCES accounting_currencies(code) ON DELETE RESTRICT,
  account_name text NOT NULL,
  account_type text NOT NULL CHECK (
    account_type IN ('asset', 'liability', 'equity', 'revenue', 'expense')
  ),
  normal_balance text NOT NULL CHECK (normal_balance IN ('debit', 'credit')),
  is_system boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_code, currency_code),
  CHECK (account_code ~ '^[0-9]{4,8}$')
);

INSERT INTO accounting_accounts
  (account_code, currency_code, account_name, account_type, normal_balance)
SELECT a.account_code, c.code, a.account_name, a.account_type, a.normal_balance
FROM accounting_currencies c
CROSS JOIN (VALUES
  ('1000', 'Cash and bank', 'asset', 'debit'),
  ('1010', 'Payment processor clearing', 'asset', 'debit'),
  ('1100', 'Accounts receivable', 'asset', 'debit'),
  ('1200', 'Digital asset custody (disabled until approved)', 'asset', 'debit'),
  ('2000', 'Seller payable', 'liability', 'credit'),
  ('2010', 'Customer refunds payable', 'liability', 'credit'),
  ('2020', 'Customer funds held', 'liability', 'credit'),
  ('3000', 'Owner equity', 'equity', 'credit'),
  ('4000', 'Direct sales revenue', 'revenue', 'credit'),
  ('4010', 'Marketplace commission revenue', 'revenue', 'credit'),
  ('5000', 'Payment processing fees', 'expense', 'debit'),
  ('5010', 'Refund and chargeback expense', 'expense', 'debit'),
  ('6000', 'Realized foreign exchange gain', 'revenue', 'credit'),
  ('6010', 'Realized foreign exchange loss', 'expense', 'debit')
) AS a(account_code, account_name, account_type, normal_balance)
ON CONFLICT (account_code, currency_code) DO NOTHING;

CREATE TABLE IF NOT EXISTS accounting_journals (
  id bigserial PRIMARY KEY,
  journal_number text NOT NULL UNIQUE,
  currency_code text NOT NULL REFERENCES accounting_currencies(code) ON DELETE RESTRICT,
  reference_type text,
  reference_id text,
  description text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'void')),
  effective_at timestamptz NOT NULL DEFAULT now(),
  created_by integer REFERENCES users(id) ON DELETE SET NULL,
  reversal_of bigint REFERENCES accounting_journals(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL UNIQUE,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  posted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (reversal_of IS NULL OR reversal_of <> id)
);

CREATE INDEX IF NOT EXISTS accounting_journals_effective_idx
  ON accounting_journals (effective_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS accounting_journals_reference_idx
  ON accounting_journals (reference_type, reference_id);

CREATE TABLE IF NOT EXISTS accounting_journal_lines (
  id bigserial PRIMARY KEY,
  journal_id bigint NOT NULL REFERENCES accounting_journals(id) ON DELETE RESTRICT,
  account_id bigint NOT NULL REFERENCES accounting_accounts(id) ON DELETE RESTRICT,
  debit_minor numeric(38,0) NOT NULL DEFAULT 0 CHECK (debit_minor >= 0),
  credit_minor numeric(38,0) NOT NULL DEFAULT 0 CHECK (credit_minor >= 0),
  memo text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (debit_minor > 0 AND credit_minor = 0)
    OR (credit_minor > 0 AND debit_minor = 0)
  )
);

CREATE INDEX IF NOT EXISTS accounting_journal_lines_journal_idx
  ON accounting_journal_lines (journal_id, id);
CREATE INDEX IF NOT EXISTS accounting_journal_lines_account_idx
  ON accounting_journal_lines (account_id, journal_id);

CREATE TABLE IF NOT EXISTS accounting_fx_rates (
  id bigserial PRIMARY KEY,
  base_currency_code text NOT NULL REFERENCES accounting_currencies(code) ON DELETE RESTRICT,
  quote_currency_code text NOT NULL REFERENCES accounting_currencies(code) ON DELETE RESTRICT,
  rate numeric(38,18) NOT NULL CHECK (rate > 0),
  source text NOT NULL,
  observed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (base_currency_code <> quote_currency_code),
  UNIQUE (base_currency_code, quote_currency_code, observed_at, source)
);

CREATE INDEX IF NOT EXISTS accounting_fx_rates_pair_observed_idx
  ON accounting_fx_rates (base_currency_code, quote_currency_code, observed_at DESC);

CREATE TABLE IF NOT EXISTS accounting_settings (
  setting_key text PRIMARY KEY,
  setting_value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by integer REFERENCES users(id) ON DELETE SET NULL
);

INSERT INTO accounting_settings (setting_key, setting_value)
VALUES
  ('presentation_currency', 'USD'),
  ('functional_currency', 'USD'),
  ('crypto_payment_enabled', 'false'),
  ('crypto_custody_enabled', 'false')
ON CONFLICT (setting_key) DO NOTHING;

CREATE OR REPLACE FUNCTION accounting_assert_journal_balanced(p_journal_id bigint)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_status text;
  v_currency text;
  v_line_count bigint;
  v_debits numeric(38,0);
  v_credits numeric(38,0);
  v_currency_mismatch bigint;
BEGIN
  SELECT status, currency_code INTO v_status, v_currency
  FROM accounting_journals WHERE id = p_journal_id;

  IF NOT FOUND OR v_status <> 'posted' THEN
    RETURN;
  END IF;

  SELECT COUNT(*),
         COALESCE(SUM(l.debit_minor), 0),
         COALESCE(SUM(l.credit_minor), 0),
         COUNT(*) FILTER (WHERE a.currency_code <> v_currency)
    INTO v_line_count, v_debits, v_credits, v_currency_mismatch
  FROM accounting_journal_lines l
  JOIN accounting_accounts a ON a.id = l.account_id
  WHERE l.journal_id = p_journal_id;

  IF v_line_count < 2 OR v_debits <> v_credits OR v_debits <= 0 THEN
    RAISE EXCEPTION 'Posted journal % must contain at least two lines and balance exactly', p_journal_id
      USING ERRCODE = '23514';
  END IF;

  IF v_currency_mismatch > 0 THEN
    RAISE EXCEPTION 'All lines in journal % must use currency %', p_journal_id, v_currency
      USING ERRCODE = '23514';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION accounting_check_journal_constraint()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_journal_id bigint;
BEGIN
  IF TG_TABLE_NAME = 'accounting_journals' THEN
    v_journal_id := COALESCE(NEW.id, OLD.id);
  ELSE
    v_journal_id := COALESCE(NEW.journal_id, OLD.journal_id);
  END IF;
  PERFORM accounting_assert_journal_balanced(v_journal_id);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS accounting_journal_balance_header_ct ON accounting_journals;
CREATE CONSTRAINT TRIGGER accounting_journal_balance_header_ct
AFTER INSERT OR UPDATE ON accounting_journals
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION accounting_check_journal_constraint();

DROP TRIGGER IF EXISTS accounting_journal_balance_lines_ct ON accounting_journal_lines;
CREATE CONSTRAINT TRIGGER accounting_journal_balance_lines_ct
AFTER INSERT OR UPDATE OR DELETE ON accounting_journal_lines
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION accounting_check_journal_constraint();

CREATE OR REPLACE FUNCTION accounting_prevent_posted_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_journal_id bigint;
  v_status text;
BEGIN
  IF TG_TABLE_NAME = 'accounting_journals' THEN
    v_journal_id := OLD.id;
  ELSE
    v_journal_id := OLD.journal_id;
  END IF;

  SELECT status INTO v_status FROM accounting_journals WHERE id = v_journal_id;
  IF v_status = 'posted' THEN
    RAISE EXCEPTION 'Posted accounting records are immutable; create a reversal journal'
      USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS accounting_journal_immutable_tr ON accounting_journals;
CREATE TRIGGER accounting_journal_immutable_tr
BEFORE UPDATE OR DELETE ON accounting_journals
FOR EACH ROW EXECUTE FUNCTION accounting_prevent_posted_mutation();

DROP TRIGGER IF EXISTS accounting_journal_lines_immutable_tr ON accounting_journal_lines;
CREATE TRIGGER accounting_journal_lines_immutable_tr
BEFORE UPDATE OR DELETE ON accounting_journal_lines
FOR EACH ROW EXECUTE FUNCTION accounting_prevent_posted_mutation();

CREATE OR REPLACE FUNCTION accounting_set_posted_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status = 'posted' AND OLD.status <> 'posted' THEN
    NEW.posted_at := COALESCE(NEW.posted_at, now());
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS accounting_journal_posted_at_tr ON accounting_journals;
CREATE TRIGGER accounting_journal_posted_at_tr
BEFORE UPDATE ON accounting_journals
FOR EACH ROW EXECUTE FUNCTION accounting_set_posted_at();

-- No permissions are granted to ordinary users. Admin access is added separately
-- after the corresponding API endpoints and role mappings are implemented.
