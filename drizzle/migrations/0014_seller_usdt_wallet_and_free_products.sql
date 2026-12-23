-- Seller USDT receiving destination (TRC20 only until other chains are integrated).
-- USD remains a display/pricing currency; this does not enable USD withdrawals.
ALTER TABLE sellers
  ADD COLUMN IF NOT EXISTS usdt_wallet_address text,
  ADD COLUMN IF NOT EXISTS usdt_network_code text;

ALTER TABLE sellers
  DROP CONSTRAINT IF EXISTS sellers_usdt_wallet_network_ck,
  ADD CONSTRAINT sellers_usdt_wallet_network_ck CHECK (
    (usdt_wallet_address IS NULL AND usdt_network_code IS NULL)
    OR
    (usdt_wallet_address IS NOT NULL AND usdt_network_code = 'TRC20' AND usdt_wallet_address ~ '^T[1-9A-HJ-NP-Za-km-z]{33}$')
  );

-- Zero-priced products are supported by the API and seller UI; align the
-- database constraint with that contract without changing existing prices.
ALTER TABLE products
  DROP CONSTRAINT IF EXISTS products_price_amount_positive_ck;
ALTER TABLE products
  DROP CONSTRAINT IF EXISTS products_price_amount_nonnegative_ck;
ALTER TABLE products
  ADD CONSTRAINT products_price_amount_nonnegative_ck CHECK (price_amount_minor >= 0);
