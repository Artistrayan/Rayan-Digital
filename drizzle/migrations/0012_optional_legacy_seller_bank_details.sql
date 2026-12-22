-- Bank account details are no longer required for new sellers because
-- IRR bank payouts are disabled. Existing historical values are preserved.
-- A future USDT/TRC20 destination is captured on a verified payout request,
-- not reused as a bank-account field.
ALTER TABLE sellers
  ALTER COLUMN sheba_number DROP NOT NULL;
