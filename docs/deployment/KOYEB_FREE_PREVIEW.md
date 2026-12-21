# استقرار آزمایشی رایگان روی Koyeb + Neon

این مسیر برای **پیش‌نمایش قابل استفاده و آزمایش** است، نه محیط تولید فروشگاه.

## محدودیت‌های پلن رایگان

Koyeb یک Web Service رایگان برای هر سازمان ارائه می‌کند: 512MB RAM، 0.1 vCPU و 2GB SSD. سرویس پس از یک ساعت بدون ترافیک به صفر scale می‌شود و با درخواست بعدی بیدار می‌شود. این پلن برای production توصیه نشده و سرویس Worker و Volume دائمی ندارد. از نوع Instance دقیقاً `Free` استفاده کنید؛ نوع‌های Eco رایگان نیستند.

منابع رسمی:
- https://www.koyeb.com/docs/faqs/pricing
- https://www.koyeb.com/docs/reference/instances
- https://www.koyeb.com/docs/build-and-deploy/deploy-with-git

## ۱. آماده‌سازی دیتابیس Neon

پروژه آزمایشی Neon از قبل ساخته شده است:

- Project: `rayan-digital-market-test`
- Region: Frankfurt (`aws-eu-central-1`)
- Database: `rayan_market`
- PostgreSQL: 17
- Host: `ep-fragrant-tree-bg1j9awj-pooler.c-9.eu-central-1.aws.neon.tech`
- Port: `5432`
- Role: `rayan_owner`

**رمز دیتابیس را در GitHub issue، commit، فایل پروژه یا پیام عمومی قرار ندهید.** آن را فقط در GitHub Actions Secrets و Koyeb Secrets وارد کنید.

در مخزن GitHub به مسیر Settings → Secrets and variables → Actions بروید و این Repository Secrets را بسازید:

| Secret name | مقدار |
|---|---|
| `PREVIEW_SQL_HOST` | Host بالا |
| `PREVIEW_SQL_DB_NAME` | `rayan_market` |
| `PREVIEW_SQL_USER` | `rayan_owner` |
| `PREVIEW_SQL_PASSWORD` | رمز role در Neon |
| `PREVIEW_SQL_ADMIN_USER` | `rayan_owner` |
| `PREVIEW_SQL_ADMIN_PASSWORD` | همان رمز role در Neon |
| `PREVIEW_SESSION_SECRET` | راز تصادفی مستقل با حداقل ۳۲ کاراکتر |
| `PREVIEW_ENCRYPTION_KEY` | راز تصادفی مستقل دیگر با حداقل ۳۲ کاراکتر |

پس از ذخیره Secrets، از تب Actions، گردش‌کار **Bootstrap Neon Preview DB** را انتخاب و روی شاخه `main` اجرا کنید. این کار schema فعلی Drizzle را روی دیتابیس آزمایشی sync می‌کند، migrationهای نسخه‌بندی‌شده را اعمال می‌کند و داده‌های کاتالوگ نمونه با برچسب آزمایشی را درج می‌کند. این workflow را برای دیتابیس دیگری اجرا نکنید.

## ۲. ساخت سرویس Koyeb

از لینک زیر شروع کنید. مخزن و شاخه `main` و Dockerfile پروژه از قبل در لینک مشخص شده‌اند:

[ایجاد سرویس Rayan Digital Market در Koyeb](https://app.koyeb.com/deploy?type=git&builder=dockerfile&repository=github.com%2FArtistrayan%2FRayan-Digital&branch=main&dockerfile=infra%2FDockerfile&name=rayan-digital-market)

در تنظیمات ساخت:
- Builder: Dockerfile
- Dockerfile location: `infra/Dockerfile`
- Work directory: ریشه مخزن
- Instance: **Free** (نه Eco)
- Region: Frankfurt
- Exposed port: `3000` با پروتکل HTTP
- Route: `/`
- Service type: Web

## ۳. متغیرهای محیطی Koyeb

مقادیر زیر را در Environment variables تنظیم کنید. رمزها را با نوع Secret وارد کنید، نه Plaintext.

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `PORT` | `3000` |
| `SQL_HOST` | Host پروژه Neon بالا |
| `SQL_PORT` | `5432` |
| `SQL_DB_NAME` | `rayan_market` |
| `SQL_USER` | `rayan_owner` |
| `SQL_PASSWORD` | Secret رمز Neon |
| `SQL_ADMIN_USER` | `rayan_owner` |
| `SQL_ADMIN_PASSWORD` | Secret رمز Neon |
| `SQL_SSL` | `true` |
| `SQL_SSL_REJECT_UNAUTHORIZED` | `true` |
| `SESSION_SECRET` | همان Secret مستقل PREVIEW_SESSION_SECRET |
| `ENCRYPTION_KEY` | همان Secret مستقل PREVIEW_ENCRYPTION_KEY |

پس از اولین ساخت سرویس، دامنه `.koyeb.app` را از Koyeb بردارید و دو متغیر زیر را با همان آدرس HTTPS واقعی تنظیم کنید؛ سپس سرویس را Redeploy کنید:

- `APP_URL=https://دامنه-واقعی.koyeb.app`
- `ALLOWED_ORIGINS=https://دامنه-واقعی.koyeb.app`

## ۴. مواردی که در پیش‌نمایش غیرفعال می‌مانند

- Redis و BullMQ: چون Free Instance سرویس Worker جداگانه ندارد، `REDIS_URL` تنظیم نمی‌شود؛ صف‌های پس‌زمینه فعال نخواهند بود.
- ذخیره‌سازی S3/R2: تا زمان ساخت و اتصال باکت خصوصی پایدار، فایل‌های واقعی محصول را آپلود نکنید. دیسک Free Instance پایدار نیست و فایل محلی ممکن است پس از جایگزینی/راه‌اندازی مجدد کانتینر از دست برود.
- ایمیل، پیامک و درگاه پرداخت: تا زمان اتصال ارائه‌دهنده و کلید واقعی، ارسال/پرداخت واقعی فعال نیست.
- ClamAV: اسکنر در این پیش‌نمایش نصب نشده است.

## ۵. بررسی پس از استقرار

پس از Healthy شدن سرویس:
- صفحه اصلی: دامنه Koyeb
- سلامت API و دیتابیس: `/api/v1/health`
- مستندات API: `/api/v1/openapi.json`

در پاسخ Health، اتصال PostgreSQL باید `connected: true` باشد. مقدار Redis و Storage ممکن است در این مرحله `configured: false` نشان دهد؛ این موارد در پیش‌نمایش عمداً پیکربندی نشده‌اند.

## هزینه و دوام

نوع Instance با نام `Free` طبق مستندات Koyeb رایگان است و برای همان Free Web Service هزینه مصرفی دریافت نمی‌شود؛ بااین‌حال محدودیت منابع و خواب یک‌ساعته دارد و Koyeb می‌تواند شرایط پلن را در آینده تغییر دهد. Neon نیز سهمیه رایگان مستقل دارد. این معماری تضمین «منابع نامحدود» یا تضمین رایگان ماندن همیشگی همه سرویس‌های ثالث نیست.
