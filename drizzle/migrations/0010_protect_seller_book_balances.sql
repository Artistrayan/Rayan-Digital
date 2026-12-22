-- Seller book balances are derived aggregates. Only the immutable ledger-entry
-- trigger may create/update them; application code cannot forge balances directly.
CREATE OR REPLACE FUNCTION seller_financial_books_guard_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Seller financial books cannot be deleted'
      USING ERRCODE = '55000';
  END IF;

  IF pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'Seller financial books are maintained only by seller and ledger triggers'
      USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS seller_financial_books_guard_tr ON seller_financial_books;
CREATE TRIGGER seller_financial_books_guard_tr
BEFORE INSERT OR UPDATE OR DELETE ON seller_financial_books
FOR EACH ROW EXECUTE FUNCTION seller_financial_books_guard_mutation();

CREATE OR REPLACE FUNCTION seller_financial_books_reject_truncate()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Seller financial books cannot be truncated'
    USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS seller_financial_books_no_truncate_tr ON seller_financial_books;
CREATE TRIGGER seller_financial_books_no_truncate_tr
BEFORE TRUNCATE ON seller_financial_books
FOR EACH STATEMENT EXECUTE FUNCTION seller_financial_books_reject_truncate();
