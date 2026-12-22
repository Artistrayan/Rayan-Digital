-- Prevent bulk truncation from bypassing append-only row-level protections.
CREATE OR REPLACE FUNCTION accounting_reject_financial_truncate()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Financial accounting history cannot be truncated'
    USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS accounting_journals_no_truncate_tr ON accounting_journals;
CREATE TRIGGER accounting_journals_no_truncate_tr
BEFORE TRUNCATE ON accounting_journals
FOR EACH STATEMENT EXECUTE FUNCTION accounting_reject_financial_truncate();

DROP TRIGGER IF EXISTS accounting_journal_lines_no_truncate_tr ON accounting_journal_lines;
CREATE TRIGGER accounting_journal_lines_no_truncate_tr
BEFORE TRUNCATE ON accounting_journal_lines
FOR EACH STATEMENT EXECUTE FUNCTION accounting_reject_financial_truncate();

DROP TRIGGER IF EXISTS seller_financial_ledger_no_truncate_tr ON seller_financial_ledger_entries;
CREATE TRIGGER seller_financial_ledger_no_truncate_tr
BEFORE TRUNCATE ON seller_financial_ledger_entries
FOR EACH STATEMENT EXECUTE FUNCTION accounting_reject_financial_truncate();
