-- USD-to-USDT settlement quote snapshots and TRC20 payout evidence.
-- This migration prepares the auditable data model only. It does not enable
-- customer custody, USDT transfers, or payout approval in the application.

ALTER TABLE accounting_fx_rates
  ADD COLUMN IF NOT EXISTS valid_until timestamptz;

ALTER TABLE accounting_fx_rates
  DROP CONSTRAINT IF EXISTS accounting_fx_rates_validity_ck;

ALTER TABLE accounting_fx_rates
  ADD CONSTRAINT accounting_fx_rates_validity_ck
  CHECK (valid_until IS NULL OR valid_until > observed_at);

CREATE INDEX IF NOT EXISTS accounting_fx_rates_valid_until_idx
  ON accounting_fx_rates(base_currency_code, quote_currency_code, valid_until DESC);

ALTER TABLE payout_requests
  ADD COLUMN IF NOT EXISTS fx_valid_until_snapshot timestamptz,
  ADD COLUMN IF NOT EXISTS destination_address text,
  ADD COLUMN IF NOT EXISTS network_code text,
  ADD COLUMN IF NOT EXISTS network_fee_minor numeric(38,0) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS network_fee_currency_code text NOT NULL DEFAULT 'USDT',
  ADD COLUMN IF NOT EXISTS transaction_hash text,
  ADD COLUMN IF NOT EXISTS chain_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS chain_verification_provider text,
  ADD COLUMN IF NOT EXISTS settlement_evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS failure_reason text,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;

ALTER TABLE payout_requests
  DROP CONSTRAINT IF EXISTS payout_settlement_fiat_currency_ck,
  DROP CONSTRAINT IF EXISTS payout_conversion_snapshot_ck,
  DROP CONSTRAINT IF EXISTS payout_requests_network_fee_currency_fk,
  DROP CONSTRAINT IF EXISTS payout_requests_network_fee_nonnegative_ck,
  DROP CONSTRAINT IF EXISTS payout_requests_network_destination_ck,
  DROP CONSTRAINT IF EXISTS payout_requests_chain_evidence_ck,
  DROP CONSTRAINT IF EXISTS payout_requests_status_ck;

ALTER TABLE payout_requests
  ADD CONSTRAINT payout_settlement_currency_ck
    CHECK (settlement_currency_code IN ('IRR','USD','USDT')),
  ADD CONSTRAINT payout_requests_status_ck
    CHECK (status IN ('pending','reviewing','approved','processing','paid','settled','rejected','failed','cancelled')),
  ADD CONSTRAINT payout_requests_network_fee_currency_fk
    FOREIGN KEY (network_fee_currency_code) REFERENCES accounting_currencies(code) ON DELETE RESTRICT,
  ADD CONSTRAINT payout_requests_network_fee_nonnegative_ck
    CHECK (network_fee_minor >= 0),
  ADD CONSTRAINT payout_requests_network_destination_ck
    CHECK (
      (network_code IS NULL AND destination_address IS NULL)
      OR
      (network_code = 'TRC20' AND destination_address IS NOT NULL AND destination_address ~ '^T[1-9A-HJ-NP-Za-km-z]{33}
    ),
  ADD CONSTRAINT payout_requests_chain_evidence_ck
    CHECK (
      (transaction_hash IS NULL OR (transaction_hash ~ '^[A-Fa-f0-9]{64}
      AND (settlement_currency_code <> 'USDT' OR (network_code = 'TRC20' AND destination_address IS NOT NULL))
    ),
  ADD CONSTRAINT payout_conversion_snapshot_ck
    CHECK (
      (
        currency_code = settlement_currency_code
        AND fx_rate IS NULL
        AND fx_rate_id IS NULL
        AND fx_source_snapshot IS NULL
        AND fx_observed_at_snapshot IS NULL
        AND fx_valid_until_snapshot IS NULL
      )
      OR
      (
        currency_code = 'USD'
        AND settlement_currency_code = 'IRR'
        AND fx_rate > 0
        AND fx_rate_id IS NOT NULL
        AND fx_source_snapshot IS NOT NULL
        AND fx_observed_at_snapshot IS NOT NULL
        AND (fx_valid_until_snapshot IS NULL OR fx_valid_until_snapshot > fx_observed_at_snapshot)
      )
      OR
      (
        currency_code = 'USD'
        AND settlement_currency_code = 'USDT'
        AND fx_rate > 0
        AND fx_rate_id IS NOT NULL
        AND fx_source_snapshot IS NOT NULL
        AND fx_observed_at_snapshot IS NOT NULL
        AND fx_valid_until_snapshot IS NOT NULL
        AND fx_valid_until_snapshot > fx_observed_at_snapshot
      )
    );

CREATE UNIQUE INDEX IF NOT EXISTS payout_requests_transaction_hash_uidx
  ON payout_requests(transaction_hash)
  WHERE transaction_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS payout_requests_network_status_idx
  ON payout_requests(network_code, status, created_at DESC)
  WHERE network_code IS NOT NULL;

CREATE OR REPLACE FUNCTION enforce_seller_payout_currency_policy()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.currency_code = 'IRR' AND NEW.settlement_currency_code <> 'IRR' THEN
    RAISE EXCEPTION 'IRR earnings may only be settled in IRR' USING ERRCODE = '23514';
  END IF;
  IF NEW.currency_code = 'USD' AND NEW.settlement_currency_code NOT IN ('USD','IRR','USDT') THEN
    RAISE EXCEPTION 'USD earnings may only be settled in USD, IRR legacy, or USDT' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
)
    ),
  ADD CONSTRAINT payout_requests_chain_evidence_ck
    CHECK (
      (transaction_hash IS NULL OR transaction_hash ~ '^[A-Fa-f0-9]{64}$')
      AND (chain_verified_at IS NULL OR transaction_hash IS NOT NULL)
      AND (settlement_currency_code <> 'USDT' OR (network_code = 'TRC20' AND destination_address IS NOT NULL))
    ),
  ADD CONSTRAINT payout_conversion_snapshot_ck
    CHECK (
      (
        currency_code = settlement_currency_code
        AND fx_rate IS NULL
        AND fx_rate_id IS NULL
        AND fx_source_snapshot IS NULL
        AND fx_observed_at_snapshot IS NULL
        AND fx_valid_until_snapshot IS NULL
      )
      OR
      (
        currency_code = 'USD'
        AND settlement_currency_code = 'IRR'
        AND fx_rate > 0
        AND fx_rate_id IS NOT NULL
        AND fx_source_snapshot IS NOT NULL
        AND fx_observed_at_snapshot IS NOT NULL
        AND (fx_valid_until_snapshot IS NULL OR fx_valid_until_snapshot > fx_observed_at_snapshot)
      )
      OR
      (
        currency_code = 'USD'
        AND settlement_currency_code = 'USDT'
        AND fx_rate > 0
        AND fx_rate_id IS NOT NULL
        AND fx_source_snapshot IS NOT NULL
        AND fx_observed_at_snapshot IS NOT NULL
        AND fx_valid_until_snapshot IS NOT NULL
        AND fx_valid_until_snapshot > fx_observed_at_snapshot
      )
    );

CREATE UNIQUE INDEX IF NOT EXISTS payout_requests_transaction_hash_uidx
  ON payout_requests(transaction_hash)
  WHERE transaction_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS payout_requests_network_status_idx
  ON payout_requests(network_code, status, created_at DESC)
  WHERE network_code IS NOT NULL;

CREATE OR REPLACE FUNCTION enforce_seller_payout_currency_policy()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.currency_code = 'IRR' AND NEW.settlement_currency_code <> 'IRR' THEN
    RAISE EXCEPTION 'IRR earnings may only be settled in IRR' USING ERRCODE = '23514';
  END IF;
  IF NEW.currency_code = 'USD' AND NEW.settlement_currency_code NOT IN ('USD','IRR','USDT') THEN
    RAISE EXCEPTION 'USD earnings may only be settled in USD, IRR legacy, or USDT' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
 AND settlement_currency_code = 'USDT'))
      AND (chain_verified_at IS NULL OR (transaction_hash IS NOT NULL AND chain_verification_provider IS NOT NULL))
      AND (settlement_currency_code <> 'USDT' OR (network_code = 'TRC20' AND destination_address IS NOT NULL))
    ),
  ADD CONSTRAINT payout_conversion_snapshot_ck
    CHECK (
      (
        currency_code = settlement_currency_code
        AND fx_rate IS NULL
        AND fx_rate_id IS NULL
        AND fx_source_snapshot IS NULL
        AND fx_observed_at_snapshot IS NULL
        AND fx_valid_until_snapshot IS NULL
      )
      OR
      (
        currency_code = 'USD'
        AND settlement_currency_code = 'IRR'
        AND fx_rate > 0
        AND fx_rate_id IS NOT NULL
        AND fx_source_snapshot IS NOT NULL
        AND fx_observed_at_snapshot IS NOT NULL
        AND (fx_valid_until_snapshot IS NULL OR fx_valid_until_snapshot > fx_observed_at_snapshot)
      )
      OR
      (
        currency_code = 'USD'
        AND settlement_currency_code = 'USDT'
        AND fx_rate > 0
        AND fx_rate_id IS NOT NULL
        AND fx_source_snapshot IS NOT NULL
        AND fx_observed_at_snapshot IS NOT NULL
        AND fx_valid_until_snapshot IS NOT NULL
        AND fx_valid_until_snapshot > fx_observed_at_snapshot
      )
    );

CREATE UNIQUE INDEX IF NOT EXISTS payout_requests_transaction_hash_uidx
  ON payout_requests(transaction_hash)
  WHERE transaction_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS payout_requests_network_status_idx
  ON payout_requests(network_code, status, created_at DESC)
  WHERE network_code IS NOT NULL;

CREATE OR REPLACE FUNCTION enforce_seller_payout_currency_policy()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.currency_code = 'IRR' AND NEW.settlement_currency_code <> 'IRR' THEN
    RAISE EXCEPTION 'IRR earnings may only be settled in IRR' USING ERRCODE = '23514';
  END IF;
  IF NEW.currency_code = 'USD' AND NEW.settlement_currency_code NOT IN ('USD','IRR','USDT') THEN
    RAISE EXCEPTION 'USD earnings may only be settled in USD, IRR legacy, or USDT' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
)
    ),
  ADD CONSTRAINT payout_requests_chain_evidence_ck
    CHECK (
      (transaction_hash IS NULL OR transaction_hash ~ '^[A-Fa-f0-9]{64}$')
      AND (chain_verified_at IS NULL OR transaction_hash IS NOT NULL)
      AND (settlement_currency_code <> 'USDT' OR (network_code = 'TRC20' AND destination_address IS NOT NULL))
    ),
  ADD CONSTRAINT payout_conversion_snapshot_ck
    CHECK (
      (
        currency_code = settlement_currency_code
        AND fx_rate IS NULL
        AND fx_rate_id IS NULL
        AND fx_source_snapshot IS NULL
        AND fx_observed_at_snapshot IS NULL
        AND fx_valid_until_snapshot IS NULL
      )
      OR
      (
        currency_code = 'USD'
        AND settlement_currency_code = 'IRR'
        AND fx_rate > 0
        AND fx_rate_id IS NOT NULL
        AND fx_source_snapshot IS NOT NULL
        AND fx_observed_at_snapshot IS NOT NULL
        AND (fx_valid_until_snapshot IS NULL OR fx_valid_until_snapshot > fx_observed_at_snapshot)
      )
      OR
      (
        currency_code = 'USD'
        AND settlement_currency_code = 'USDT'
        AND fx_rate > 0
        AND fx_rate_id IS NOT NULL
        AND fx_source_snapshot IS NOT NULL
        AND fx_observed_at_snapshot IS NOT NULL
        AND fx_valid_until_snapshot IS NOT NULL
        AND fx_valid_until_snapshot > fx_observed_at_snapshot
      )
    );

CREATE UNIQUE INDEX IF NOT EXISTS payout_requests_transaction_hash_uidx
  ON payout_requests(transaction_hash)
  WHERE transaction_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS payout_requests_network_status_idx
  ON payout_requests(network_code, status, created_at DESC)
  WHERE network_code IS NOT NULL;

CREATE OR REPLACE FUNCTION enforce_seller_payout_currency_policy()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.currency_code = 'IRR' AND NEW.settlement_currency_code <> 'IRR' THEN
    RAISE EXCEPTION 'IRR earnings may only be settled in IRR' USING ERRCODE = '23514';
  END IF;
  IF NEW.currency_code = 'USD' AND NEW.settlement_currency_code NOT IN ('USD','IRR','USDT') THEN
    RAISE EXCEPTION 'USD earnings may only be settled in USD, IRR legacy, or USDT' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
