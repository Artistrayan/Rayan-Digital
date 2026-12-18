# مستندات REST API (`/api/v1`)

تمام مسیرهای API زیر پیشوند `/api/v1` قرار دارند و خروجی استاندارد زیر را برمی‌گردانند:

- موفق: `{ "success": true, "data": ..., "meta"?: ... }`
- خطا: `{ "success": false, "error": { "code": "...", "message": "...", "details"?: [...] } }`

اسناد زنده **OpenAPI 3.1** در مسیر `GET /api/v1/openapi.json` قابل دریافت است.

## خلاصه مسیرهای اصلی

- **سلامت سرویس**: `GET /api/v1/health`
- **احراز هویت و نشست‌ها**:
  - `POST /api/v1/auth/register`
  - `POST /api/v1/auth/login`
  - `POST /api/v1/auth/firebase`
  - `POST /api/v1/auth/logout`
  - `GET /api/v1/auth/me`
  - `PATCH /api/v1/auth/profile`
  - `GET /api/v1/auth/sessions`, `DELETE /api/v1/auth/sessions/:id`
  - `POST /api/v1/auth/password-reset/request`, `POST /api/v1/auth/password-reset/confirm`
  - `POST /api/v1/auth/bootstrap-admin`
- **فروشندگان**: `POST /api/v1/sellers/apply`, `GET/PATCH /api/v1/sellers/me/shop`, `GET /api/v1/sellers/:slug`, `PATCH /api/v1/sellers/:id/review`
- **دسته‌بندی‌ها**: `GET/POST /api/v1/categories`, `PATCH /api/v1/categories/:id`, `POST/DELETE /api/v1/categories/:id/attributes`
- **محصولات**: `GET/POST /api/v1/products`, `GET /api/v1/products/:slug`, `PATCH /api/v1/products/:id/review`, `POST /api/v1/products/:id/license-keys`, `POST /api/v1/products/:id/assets`
- **سبد خرید، سفارش و تحویل**: `GET/POST/DELETE /api/v1/cart`, `GET/POST /api/v1/orders`, `GET /api/v1/orders/:id`, `POST /api/v1/orders/:id/cancel`, `POST /api/v1/orders/:id/refund`, `POST /api/v1/orders/items/:itemId/fulfill`, `POST /api/v1/orders/items/:itemId/confirm`, `POST /api/v1/orders/items/:itemId/dispute`
- **پرداخت و دانلود امن**: `POST /api/v1/payments/initiate`, `POST /api/v1/payments/callback`, `GET /api/v1/storage/download/:token`
- **مالی و مدیریت**: `GET /api/v1/ledger`, `POST/PATCH /api/v1/ledger/payouts`, `GET /api/v1/admin/overview`, `GET /api/v1/admin/audit-logs`
