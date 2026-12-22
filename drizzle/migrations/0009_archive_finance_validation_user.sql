-- Archive the synthetic account used for finance ledger validation.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS is_test_fixture boolean NOT NULL DEFAULT false;

UPDATE users
SET is_test_fixture = true
WHERE uid = 'finance-migration-test-user'
   OR email = 'finance-migration-test@example.invalid';
