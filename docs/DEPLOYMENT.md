# راهنمای استقرار و زیرساخت (`DEPLOYMENT.md`)

## متغیرهای محیطی الزامی

فهرست متغیرها در فایل `.env.example` مستند شده است:

- **PostgreSQL**: `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`, `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD`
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
