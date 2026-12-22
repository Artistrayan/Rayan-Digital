-- Seller-controlled fiat pricing and immutable currency snapshots.
-- Existing records are preserved as IRR without changing their numeric value.
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS price_currency_code text NOT NULL DEFAULT 'IRR',
  ADD COLUMN IF NOT EXISTS price_amount_minor bigint,
  ADD COLUMN IF NOT EXISTS compare_at_price_amount_minor bigint;

UPDATE products
SET price_amount_minor = price_irr,
    compare_at_price_amount_minor = compare_at_price_irr
WHERE price_amount_minor IS NULL;

ALTER TABLE products
  ALTER COLUMN price_amount_minor SET NOT NULL;

ALTER TABLE products
  ADD CONSTRAINT products_price_currency_fk
    FOREIGN KEY (price_currency_code) REFERENCES accounting_currencies(code) ON DELETE RESTRICT,
  ADD CONSTRAINT products_price_currency_fiat_ck
    CHECK (price_currency_code IN ('IRR','USD')),
  ADD CONSTRAINT products_price_amount_positive_ck
    CHECK (price_amount_minor > 0),
  ADD CONSTRAINT products_compare_price_ck
    CHECK (compare_at_price_amount_minor IS NULL OR compare_at_price_amount_minor > price_amount_minor);

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS currency_code text NOT NULL DEFAULT 'IRR',
  ADD COLUMN IF NOT EXISTS subtotal_minor bigint,
  ADD COLUMN IF NOT EXISTS total_minor bigint;

UPDATE orders
SET subtotal_minor = subtotal_irr,
    total_minor = total_irr
WHERE subtotal_minor IS NULL OR total_minor IS NULL;

ALTER TABLE orders
  ALTER COLUMN subtotal_minor SET NOT NULL,
  ALTER COLUMN total_minor SET NOT NULL,
  ADD CONSTRAINT orders_currency_fk FOREIGN KEY (currency_code)
    REFERENCES accounting_currencies(code) ON DELETE RESTRICT,
  ADD CONSTRAINT orders_fiat_currency_ck CHECK (currency_code IN ('IRR','USD'));

ALTER TABLE order_items
  ADD COLUMN IF NOT EXISTS currency_code text NOT NULL DEFAULT 'IRR',
  ADD COLUMN IF NOT EXISTS unit_price_minor bigint,
  ADD COLUMN IF NOT EXISTS line_total_minor bigint,
  ADD COLUMN IF NOT EXISTS commission_amount_minor bigint,
  ADD COLUMN IF NOT EXISTS seller_net_amount_minor bigint,
  ADD COLUMN IF NOT EXISTS refunded_amount_minor bigint NOT NULL DEFAULT 0;

UPDATE order_items
SET unit_price_minor = unit_price_irr,
    line_total_minor = line_total_irr,
    commission_amount_minor = commission_amount_irr,
    seller_net_amount_minor = seller_net_amount_irr,
    refunded_amount_minor = refunded_amount_irr
WHERE unit_price_minor IS NULL
   OR line_total_minor IS NULL
   OR commission_amount_minor IS NULL
   OR seller_net_amount_minor IS NULL;

ALTER TABLE order_items
  ALTER COLUMN unit_price_minor SET NOT NULL,
  ALTER COLUMN line_total_minor SET NOT NULL,
  ALTER COLUMN commission_amount_minor SET NOT NULL,
  ALTER COLUMN seller_net_amount_minor SET NOT NULL,
  ADD CONSTRAINT order_items_currency_fk FOREIGN KEY (currency_code)
    REFERENCES accounting_currencies(code) ON DELETE RESTRICT,
  ADD CONSTRAINT order_items_fiat_currency_ck CHECK (currency_code IN ('IRR','USD'));

-- Currency-aware immutable wallet movements. Existing IRR ledger history remains intact.
CREATE TABLE IF NOT EXISTS seller_currency_ledger_entries (
  id bigserial PRIMARY KEY,
  seller_id integer NOT NULL REFERENCES sellers(id) ON DELETE RESTRICT,
  currency_code text NOT NULL REFERENCES accounting_currencies(code) ON DELETE RESTRICT,
  entry_type text NOT NULL,
  direction text NOT NULL CHECK (direction IN ('credit','debit')),
  amount_minor numeric(38,0) NOT NULL CHECK (amount_minor > 0),
  balance_after_minor numeric(38,0) NOT NULL,
  order_id integer REFERENCES orders(id) ON DELETE RESTRICT,
  order_item_id integer REFERENCES order_items(id) ON DELETE RESTRICT,
  payout_request_id integer,
  idempotency_key text NOT NULL UNIQUE,
  description text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (currency_code IN ('IRR','USD'))
);
CREATE INDEX IF NOT EXISTS seller_currency_ledger_balance_idx
  ON seller_currency_ledger_entries(seller_id, currency_code, created_at, id);

CREATE OR REPLACE FUNCTION prevent_seller_currency_ledger_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Seller currency ledger is immutable';
END;
$$;
DROP TRIGGER IF EXISTS seller_currency_ledger_immutable_tr ON seller_currency_ledger_entries;
CREATE TRIGGER seller_currency_ledger_immutable_tr
BEFORE UPDATE OR DELETE ON seller_currency_ledger_entries
FOR EACH ROW EXECUTE FUNCTION prevent_seller_currency_ledger_mutation();

ALTER TABLE payout_requests
  ADD COLUMN IF NOT EXISTS currency_code text NOT NULL DEFAULT 'IRR',
  ADD COLUMN IF NOT EXISTS amount_minor bigint,
  ADD COLUMN IF NOT EXISTS settlement_currency_code text NOT NULL DEFAULT 'IRR',
  ADD COLUMN IF NOT EXISTS settlement_amount_minor numeric(38,0),
  ADD COLUMN IF NOT EXISTS fx_rate numeric(38,18),
  ADD COLUMN IF NOT EXISTS fx_rate_id bigint REFERENCES accounting_fx_rates(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS fx_source_snapshot text,
  ADD COLUMN IF NOT EXISTS fx_observed_at_snapshot timestamptz;

UPDATE payout_requests
SET amount_minor = amount_irr,
    settlement_amount_minor = amount_irr
WHERE amount_minor IS NULL OR settlement_amount_minor IS NULL;

ALTER TABLE payout_requests
  ALTER COLUMN amount_minor SET NOT NULL,
  ALTER COLUMN settlement_amount_minor SET NOT NULL,
  ADD CONSTRAINT payout_currency_fk FOREIGN KEY (currency_code)
    REFERENCES accounting_currencies(code) ON DELETE RESTRICT,
  ADD CONSTRAINT payout_settlement_currency_fk FOREIGN KEY (settlement_currency_code)
    REFERENCES accounting_currencies(code) ON DELETE RESTRICT,
  ADD CONSTRAINT payout_fiat_currency_ck CHECK (currency_code IN ('IRR','USD')),
  ADD CONSTRAINT payout_settlement_fiat_currency_ck CHECK (settlement_currency_code IN ('IRR','USD')),
  ADD CONSTRAINT payout_conversion_snapshot_ck CHECK (
    (currency_code = settlement_currency_code AND fx_rate IS NULL AND fx_rate_id IS NULL)
    OR
    (currency_code = 'USD' AND settlement_currency_code = 'IRR'
      AND fx_rate > 0 AND fx_rate_id IS NOT NULL
      AND fx_source_snapshot IS NOT NULL AND fx_observed_at_snapshot IS NOT NULL)
  );

-- Defense in depth: no USD payout from an IRR-denominated seller balance.
CREATE OR REPLACE FUNCTION enforce_seller_payout_currency_policy()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_balance numeric(38,0);
BEGIN
  IF NEW.currency_code = 'IRR' AND NEW.settlement_currency_code <> 'IRR' THEN
    RAISE EXCEPTION 'IRR earnings may only be settled in IRR' USING ERRCODE = '23514';
  END IF;
  IF NEW.currency_code = 'USD' AND NEW.settlement_currency_code NOT IN ('USD','IRR') THEN
    RAISE EXCEPTION 'USD earnings may only be settled in USD or IRR' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS payout_currency_policy_tr ON payout_requests;
CREATE TRIGGER payout_currency_policy_tr
BEFORE INSERT OR UPDATE OF currency_code, settlement_currency_code ON payout_requests
FOR EACH ROW EXECUTE FUNCTION enforce_seller_payout_currency_policy();

CREATE INDEX IF NOT EXISTS payout_requests_currency_status_idx
  ON payout_requests(seller_id, currency_code, settlement_currency_code, status);
