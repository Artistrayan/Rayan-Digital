# راهنمای استقرار و زیرساخت (`DEPLOYMENT.md`)

## متغیرهای محیطی الزامی

فهرست متغیرها در فایل `.env.example` مستند شده است:

- **PostgreSQL / Cloud SQL**: `SQL_HOST`, `SQL_PORT`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`, `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD`, `SQL_SSL` و در صورت نیاز `SQL_SSL_REJECT_UNAUTHORIZED`. برای Cloud SQL، استفاده از Cloud SQL Auth Proxy یا اتصال Private IP توصیه می‌شود؛ اگر TLS مستقیماً بین برنامه و دیتابیس برقرار است، `SQL_SSL=true` را فعال و اعتبارسنجی گواهی را حفظ کنید.
- **Redis** (اختیاری در توسعه، الزامی برای کلاستر تولید): `REDIS_URL`
- **S3 / Cloudflare R2**: `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`
- **درگاه پرداخت ایران**: `PAYMENT_GATEWAY_PROVIDER` (مانند `zarinpal` یا `zarinpal_sandbox`)، `PAYMENT_MERCHANT_ID`، `PAYMENT_CALLBACK_BASE_URL`
- **امنیت و مدیریت اولیه**: `SESSION_SECRET` (حداقل ۳۲ کاراکتر در تولید)، `PLATFORM_ADMIN_EMAIL`، `ADMIN_BOOTSTRAP_PASSCODE`

## اجرای Docker در محیط توسعه/تولید

```bash
cd infra
docker compose up -d --build
```

این دستور سرویس‌های PostgreSQL 16، Redis 7، MinIO (S3-compatible) و کانتینر برنامه را با Health Check واقعی بالا می‌آورد.

## بررسی سلامت سرویس

مسیر `GET /api/v1/health` وضعیت اتصال واقعی PostgreSQL، Redis، درایور Storage و وضعیت پیکربندی درگاه پرداخت را برمی‌گرداند.
