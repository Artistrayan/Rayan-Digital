# مستندات REST API (`/api/v1`)

تمام مسیرهای API زیر پیشوند `/api/v1` قرار دارند و خروجی استاندارد زیر را برمی‌گردانند:

- موفق: `{ "success": true, "data": ..., "meta"?: ... }`
- خطا: `{ "success": false, "error": { "code": "...", "message": "...", "details"?: [...] } }`

اسناد زنده **OpenAPI 3.1** در مسیر `GET /api/v1/openapi.json` قابل دریافت است.

## خلاصه مسیرهای اصلی

- **سلامت سرویس**: `GET /api/v1/health` (شامل وضعیت واقعی PostgreSQL, Redis, BullMQ, Storage, ClamAV, SMTP, SMS, Payment Gateway)
- **احراز هویت و نشست‌ها**:
  - `POST /api/v1/auth/register`, `POST /api/v1/auth/login`, `POST /api/v1/auth/firebase`, `POST /api/v1/auth/logout`
  - `GET /api/v1/auth/me`, `PATCH /api/v1/auth/profile`
  - `GET /api/v1/auth/sessions`, `DELETE /api/v1/auth/sessions/:id`
  - `POST /api/v1/auth/password-reset/request`, `POST /api/v1/auth/password-reset/confirm`
  - `POST /api/v1/auth/bootstrap-admin`
- **اعلان‌ها و تأیید ایمیل**:
  - `GET /api/v1/notifications/status` (وضعیت واقعی پیکربندی SMTP/SMS)
  - `GET /api/v1/notifications`, `PATCH /api/v1/notifications/:id/read`, `POST /api/v1/notifications/read-all`
  - `GET/PATCH /api/v1/notifications/preferences`
  - `POST /api/v1/notifications/email-verification/request`, `POST /api/v1/notifications/email-verification/confirm`
- **فروشندگان**:
  - `POST /api/v1/sellers/apply`, `GET/PATCH /api/v1/sellers/me/shop`, `GET /api/v1/sellers/me/report`
  - `GET /api/v1/sellers/:slug`, `PATCH /api/v1/sellers/:id/review`
  - `GET/POST /api/v1/sellers/:id/restrictions` (محدودسازی/تعلیق/رفع تعلیق)
- **دسته‌بندی‌ها**: `GET/POST /api/v1/categories`, `PATCH /api/v1/categories/:id`, `POST/DELETE /api/v1/categories/:id/attributes`
- **محصولات**:
  - `GET/POST /api/v1/products` (همراه فیلتر نوع تحویل، `sort` و صفحه‌بندی)، `GET /api/v1/products/:slug`, `PATCH /api/v1/products/:id`
  - `PATCH /api/v1/products/:id/review`, `GET /api/v1/products/:id/inventory`, `POST /api/v1/products/:id/license-keys`, `POST /api/v1/products/:id/assets`
- **سبد خرید، سفارش و تحویل**:
  - `GET/POST/DELETE /api/v1/cart`, `GET/POST /api/v1/orders`, `GET /api/v1/orders/:id`, `POST /api/v1/orders/:id/cancel`
  - `POST /api/v1/orders/:id/refund` (پشتیبانی از بازپرداخت کامل و جزئی `orderItemId` + `amountIrr`)
  - `POST /api/v1/orders/items/:itemId/download-link` (تولید لینک دانلود امضاشده تازه)
  - `POST /api/v1/orders/items/:itemId/fulfill`, `POST /api/v1/orders/items/:itemId/confirm`, `POST /api/v1/orders/items/:itemId/dispute`
- **پرداخت و دانلود امن**: `POST /api/v1/payments/initiate`, `POST /api/v1/payments/callback`, `GET /api/v1/payments/reconciliation/initiated`, `POST /api/v1/payments/reconciliation/:id/verify`, `GET /api/v1/payments/duplicate-payments`, `GET /api/v1/storage/download/:token`
- **حسابداری چندارزی**: `GET /api/v1/ledger/accounting/accounts`, `GET /api/v1/ledger/accounting/trial-balance`, `GET /api/v1/ledger/accounting/journals`, `GET /api/v1/ledger/accounting/fx-rates`, `GET /api/v1/ledger/accounting/settings` (مدیر با `admin:ledger_read`) و `POST /api/v1/ledger/accounting/fx-rates` (ثبت دستی نرخ USD به IRR، مدیر با `admin:fx_rates_manage`؛ منبع و زمان مشاهده اجباری و ثبت ممیزی اتمیک). پرداخت تتر و نگهداری رمزارز فعال نیستند). `GET /api/v1/ledger/accounting/accounts`, `GET /api/v1/ledger/accounting/trial-balance`, `GET /api/v1/ledger/accounting/journals`, `GET /api/v1/ledger/accounting/fx-rates`, `GET /api/v1/ledger/accounting/settings` (همگی نیازمند `admin:ledger_read`؛ پرداخت تتر و کیف پول فعال نیستند).
- **مالی و مدیریت**:
  - `GET /api/v1/ledger`, `GET /api/v1/ledger/reconciliation`, `GET /api/v1/ledger/export.csv`
  - `POST/PATCH /api/v1/ledger/payouts`
  - `GET /api/v1/admin/overview`, `GET /api/v1/admin/jobs/status`, `POST /api/v1/admin/jobs/expire-unpaid-orders`, `GET /api/v1/admin/assets`, `POST /api/v1/admin/assets/:id/rescan`, `GET /api/v1/admin/audit-logs`
