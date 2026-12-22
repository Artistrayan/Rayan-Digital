-- Track seller receivables separately when a refund is due after the seller
-- has already received the corresponding order settlement.
INSERT INTO accounting_accounts
  (account_code, currency_code, account_name, account_type, normal_balance, is_system, is_active)
SELECT '1110', c.code, 'Seller receivables', 'asset', 'debit', true, true
FROM accounting_currencies c
WHERE c.code IN ('USD', 'USDT')
ON CONFLICT (account_code, currency_code) DO NOTHING;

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

  IF v_account_code IN ('2000', '1110') AND NEW.seller_id IS NULL THEN
    RAISE EXCEPTION 'Seller control account lines require a seller subledger ID'
      USING ERRCODE = '23514';
  END IF;
  IF v_account_code NOT IN ('2000', '1110') AND NEW.seller_id IS NOT NULL THEN
    RAISE EXCEPTION 'Seller subledger ID is only valid on seller control account lines'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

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
      WHERE l.journal_id = p_journal_id AND a.account_code IN ('2000', '1110')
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
    RAISE EXCEPTION 'Seller sub-ledger movements do not reconcile to seller control accounts for journal %', p_journal_id
      USING ERRCODE = '23514';
  END IF;
END;
$$;
