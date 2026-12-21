# راهنمای استقرار و زیرساخت (DEPLOYMENT.md)

## پیش‌نیازهای عملیاتی

- Node.js 22 برای اجرای مستقیم برنامه، یا Docker Engine و Docker Compose Plugin برای استقرار کانتینری.
- PostgreSQL 16 و Redis 7 (برای کش و صف‌های پس‌زمینه BullMQ).
- فضای ذخیره‌سازی خصوصی S3-compatible مانند Cloudflare R2 یا MinIO.
- دامنه و HTTPS برای محیط عمومی.
- مقادیر محرمانه باید در Secret Manager میزبان نگهداری شوند؛ فایل `.env` واقعی را commit نکنید.

## متغیرهای محیطی (`.env.example`)

- **PostgreSQL**: `SQL_HOST`, `SQL_PORT`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`, `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD`, `SQL_SSL`.
- **امنیت اجباری در Production**: `SESSION_SECRET` و `ENCRYPTION_KEY` مستقل (حداقل ۳۲ کاراکتر).
- **CORS و انقضای سفارش**: `APP_URL`, `ALLOWED_ORIGINS` (لیست دامنه‌های مجاز با ویرگول)، `ORDER_EXPIRY_MINUTES` (حداقل ۱۵).
- **Redis و BullMQ**: `REDIS_URL` و `REDIS_PASSWORD` (در نبود `REDIS_URL` صف‌های BullMQ راه‌اندازی نمی‌شوند).
- **S3 / MinIO / R2**: `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`.
- **ClamAV (اختیاری / توصیه‌شده)**: `CLAMAV_HOST`, `CLAMAV_PORT`, `CLAMAV_TIMEOUT_MS`, `REQUIRE_MALWARE_SCAN_FOR_DOWNLOAD`.
- **SMTP (اختیاری)**: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`.
- **SMS (اختیاری)**: `SMS_PROVIDER`, `SMS_API_KEY`, `SMS_SENDER`, `SMS_BASE_URL`.
- **راه‌اندازی مدیر ارشد**: `PLATFORM_ADMIN_EMAIL` و `ADMIN_BOOTSTRAP_PASSCODE` (حداقل ۱۶ کاراکتر).
- **درگاه پرداخت**: `PAYMENT_GATEWAY_PROVIDER`, `PAYMENT_MERCHANT_ID`, `PAYMENT_CALLBACK_BASE_URL`.

## استقرار با Docker Compose

```bash
cp .env.example .env
# اجرای هسته (PostgreSQL + Redis + MinIO + App)
docker compose -f infra/docker-compose.yml --env-file .env up -d --build

# اجرای همراه با سرویس واقعی آنتی‌ویروس ClamAV
docker compose -f infra/docker-compose.yml --profile security --env-file .env up -d --build
```

## پشتیبان‌گیری، بازیابی و Disaster Recovery

1. **PostgreSQL**: زمان‌بندی `pg_dump --format=custom` روزانه و نگهداری رمزگذاری‌شده در باکت مجزا (خارج از سرور اصلی). ماهانه یک‌بار بازیابی آزمایشی روی دیتابیس جداگانه انجام شود (`pg_restore`) و سپس گزارش `GET /api/v1/ledger/reconciliation` بررسی گردد.
2. **فایل‌های خصوصی (S3/R2)**: فعال‌سازی Versioning و تکثیر/بکاپ دوره‌ای باکت خصوصی.
3. **کلیدهای رمزنگاری (`ENCRYPTION_KEY`)**: نسخه پشتیبان آفلاین در Secret Manager؛ بدون این کلید، بازیابی دیتابیس امکان رمزگشایی کلیدهای لایسنس قبلی را نخواهد داشت.
4. **Migration**: پس از تهیه بکاپ، برای نسخه فعلی ابتدا `npm run db:push` را با حساب مدیریتی اجرا کنید و سپس `npm run db:migrate` را برای مهاجرت‌های افزایشی نسخه‌بندی‌شده اجرا کنید. اجرای مهاجرت‌ها باید پیش از تغییر ترافیک و با دسترسی مدیریتی دیتابیس باشد.

## وابستگی‌های خارجی که هنوز نیاز به کلید واقعی دارند

- `REDIS_URL` (اتصال Redis برای BullMQ و Rate Limit توزیع‌شده)
- `S3_*` (باکت خصوصی تولیدی Cloudflare R2 یا S3)
- `PAYMENT_GATEWAY_PROVIDER` و `PAYMENT_MERCHANT_ID` (پذیرنده واقعی درگاه پرداخت ایران)
- `SMTP_HOST` / `SMTP_FROM` (سرویس واقعی ایمیل تراکنشی)
- `SMS_PROVIDER` / `SMS_API_KEY` / `SMS_SENDER` / `SMS_BASE_URL` (پنل واقعی پیامک)
- `CLAMAV_HOST` (سرویس واقعی آنتی‌ویروس ClamAV)
- `PLATFORM_ADMIN_EMAIL` / `ADMIN_BOOTSTRAP_PASSCODE` (راه‌اندازی اولیه حساب مدیر ارشد)
