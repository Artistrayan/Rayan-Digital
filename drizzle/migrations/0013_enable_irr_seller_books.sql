-- Enable the IRR seller sub-ledger without changing historical USD/USDT balances.
-- PayPing's API boundary uses Toman; all persisted order and ledger amounts remain IRR.
-- IRR is already registered in accounting_currencies; widen the existing checks in place.
ALTER TABLE seller_financial_books
  DROP CONSTRAINT IF EXISTS seller_financial_books_currency_code_check;
ALTER TABLE seller_financial_books
  DROP CONSTRAINT IF EXISTS seller_financial_books_currency_ck;
ALTER TABLE seller_financial_books
  ADD CONSTRAINT seller_financial_books_currency_ck CHECK (currency_code IN ('IRR', 'USD', 'USDT'));

ALTER TABLE seller_financial_ledger_entries
  DROP CONSTRAINT IF EXISTS seller_financial_ledger_entries_currency_code_check;
ALTER TABLE seller_financial_ledger_entries
  DROP CONSTRAINT IF EXISTS seller_financial_ledger_currency_ck;
ALTER TABLE seller_financial_ledger_entries
  ADD CONSTRAINT seller_financial_ledger_currency_ck CHECK (currency_code IN ('IRR', 'USD', 'USDT'));

CREATE OR REPLACE FUNCTION create_seller_financial_books()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  INSERT INTO seller_financial_books (seller_id, currency_code)
  VALUES (NEW.id, 'IRR'), (NEW.id, 'USD'), (NEW.id, 'USDT')
  ON CONFLICT (seller_id, currency_code) DO NOTHING;
  RETURN NEW;
END;
$$;

-- Existing book rows are protected by a trigger that only permits writes from
-- nested seller/ledger triggers. Reuse the seller trigger path for a safe backfill.
CREATE TRIGGER sellers_backfill_financial_books_tr
AFTER UPDATE OF id ON sellers
FOR EACH ROW EXECUTE FUNCTION create_seller_financial_books();

UPDATE sellers SET id = id;

DROP TRIGGER sellers_backfill_financial_books_tr ON sellers;
