-- Keep the immutable validation history for auditability while excluding
-- its synthetic seller from operational financial reports.
ALTER TABLE sellers
  ADD COLUMN IF NOT EXISTS is_test_fixture boolean NOT NULL DEFAULT false;

UPDATE sellers
SET is_test_fixture = true,
    status = 'suspended',
    review_note = 'Archived non-production financial validation fixture',
    updated_at = now()
WHERE shop_slug = 'finance-test-shop';
