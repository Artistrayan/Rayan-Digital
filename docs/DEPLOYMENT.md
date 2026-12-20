# راهنمای استقرار و زیرساخت (DEPLOYMENT.md)

## پیش‌نیازهای عملیاتی

- Node.js 22 برای اجرای مستقیم برنامه، یا Docker Engine و Docker Compose Plugin برای استقرار کانتینری.
- PostgreSQL 16 و Redis 7.
- فضای ذخیره‌سازی خصوصی S3-compatible مانند Cloudflare R2 یا MinIO.
- دامنه و HTTPS برای محیط عمومی.
- مقادیر محرمانه باید در Secret Manager میزبان نگهداری شوند؛ فایل `.env` واقعی را commit نکنید.

## نصب وابستگی‌ها

مخزن فایل `package-lock.json` را همراه با manifest نگه می‌دارد. نام بسته ریشه `rayan-digital-market` است. برای نصب قابل‌بازتولید در محیط توسعه، CI و ساخت image از `npm ci` استفاده می‌شود؛ این دستور نسخه‌های ثبت‌شده در lockfile را نصب می‌کند و در صورت ناسازگاری manifest و lockfile متوقف می‌شود. تولید lockfile بخشی از CI نیست؛ هر تغییر وابستگی باید همراه با به‌روزرسانی و commit فایل lock انجام شود.

## متغیرهای محیطی

نمونه کامل در `.env.example` قرار دارد:

- **PostgreSQL**: `SQL_HOST`, `SQL_PORT`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`, `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD`, `SQL_SSL`. در Docker Compose، `SQL_USER` باید یک نقش مجزا از `SQL_ADMIN_USER` باشد؛ اسکریپت init فقط هنگام ایجاد volume دیتابیس، نقش برنامه و مجوزهای پیش‌فرض آن را می‌سازد. برای volume قدیمی، نقش و مجوزها باید با migration کنترل‌شده دستی ایجاد شوند.
- **امنیت اجباری در Production**: `SESSION_SECRET` و `ENCRYPTION_KEY` مستقل، هرکدام حداقل ۳۲ کاراکتر. کلید رمزنگاری را پس از ذخیره داده رمز‌شده بدون برنامه مهاجرت تغییر ندهید.
- **Redis**: `REDIS_URL`؛ برای Docker Compose همچنین `REDIS_PASSWORD` تنظیم شود. برای جلوگیری از مشکل encoding در URL، رمز Redis را به‌صورت ۶۴ رقم hex (۳۲ بایت تصادفی) تولید کنید.
- **S3 / MinIO / R2**: `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`.
- **URL عمومی**: `APP_URL` باید آدرس HTTPS واقعی برنامه باشد.
- **راه‌اندازی مدیر ارشد**: `PLATFORM_ADMIN_EMAIL` و `ADMIN_BOOTSTRAP_PASSCODE` با حداقل ۱۶ کاراکتر برای کد یک‌بارمصرف.
- **درگاه پرداخت**: `PAYMENT_GATEWAY_PROVIDER`, `PAYMENT_MERCHANT_ID`, `PAYMENT_CALLBACK_BASE_URL` فقط پس از دریافت دسترسی واقعی پذیرنده تنظیم شوند.

## استقرار با Docker Compose

از ریشه مخزن:

```bash
cp .env.example .env
# مقادیر واقعی و تصادفی را در .env وارد کنید؛ مقادیر خالی را باقی نگذارید.
docker compose -f infra/docker-compose.yml --env-file .env up -d --build
```

Compose عمداً برای متغیرهای ضروری مقدار پیش‌فرض ناامن ندارد و در صورت نبودن Secretها پیش از اجرا متوقف می‌شود. نقش دیتابیس برنامه فقط در اولین ایجاد volume ساخته می‌شود؛ در volume موجود، تغییرات init script به‌صورت خودکار اجرا نمی‌شوند. PostgreSQL، Redis و MinIO فقط روی شبکه داخلی Compose در دسترس‌اند و پورت میزبان برای آن‌ها منتشر نمی‌شود؛ فقط برنامه روی پورت ۳۰۰۰ منتشر می‌شود. در استقرار عمومی، این پورت را پشت reverse proxy با TLS قرار دهید. سرویس `minio-init` پس از آماده‌شدن MinIO باکت `S3_BUCKET` را به‌صورت idempotent ایجاد می‌کند و برنامه فقط پس از موفقیت آن راه‌اندازی می‌شود.

## Migration دیتابیس

اجرای migration/schema push باید با حساب مدیریتی دیتابیس و در یک مرحله کنترل‌شده انجام شود. قبل از هر migration روی داده واقعی، backup قابل بازیابی تهیه کنید. از اجرای خودکار `db:push` در هر بار راه‌اندازی برنامه خودداری کنید.

## بررسی سلامت

`GET /api/v1/health` وضعیت وابستگی‌های اصلی را گزارش می‌کند. پس از استقرار، علاوه بر پاسخ health، ورود/ثبت‌نام، آپلود خصوصی، دانلود زمان‌دار و مسیرهای پرداخت sandbox را با حساب‌های آزمایشی بررسی کنید.

## مواردی که پیش از عرضه عمومی هنوز نیاز به اتصال واقعی دارند

- ایمیل/پیامک تراکنشی برای بازیابی رمز و اعلان‌ها.
- پذیرنده و callback واقعی درگاه پرداخت و آزمون sandbox آن.
- باکت خصوصی تولیدی، سیاست CORS و چرخه عمر فایل‌ها.
- اسکن ضدبدافزار فایل‌های ورودی و پردازش پس‌زمینه.
- دامنه، TLS، پشتیبان‌گیری زمان‌بندی‌شده و آزمون بازیابی.
