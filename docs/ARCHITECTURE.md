# معماری سیستم — Rayan Digital Market

## الگوی معماری: Modular Monolith

هسته پروژه از الگوی **Modular Monolith** با تفکیک دقیق بین لایه قراردادها، اعتبارسنجی، دسترسی به داده، سرویس‌های تجاری و لایه HTTP استفاده می‌کند.

### ساختار پوشه‌ها

- `apps/api/src/core/`: ابزارهای زیرساختی شامل مدیریت خطای استاندارد (`errors.ts`)، لاگر ساخت‌یافته با حذف خودکار مقادیر حساس و `X-Request-Id` (`logger.ts`)، رمزنگاری (`crypto.ts`)، آداپتور Redis (`redis.ts`)، محدودسازی نرخ درخواست (`rate-limit.ts`) و ثبت رخدادهای ممیزی (`audit.ts`).
- `apps/api/src/modules/`: ماژول‌های مستقل کسب‌وکار:
  - `auth`: ثبت‌نام، ورود، نشست‌ها، بازیابی رمز، تبادل توکن Firebase و راه‌اندازی اولیه مدیر ارشد.
  - `rbac`: نقش‌ها، مجوزها و انتساب دسترسی.
  - `sellers`: ثبت‌نام فروشندگان، احراز هویت، تنظیمات فروشگاه، محدودسازی/تعلیق (`seller_restrictions`) و گزارش فروش.
  - `categories`: دسته‌بندی سلسله‌مراتبی نامحدود و تعریف ویژگی‌های پویا.
  - `products`: مدیریت یکپارچه محصولات پلتفرم و فروشندگان، کلیدهای لایسنس، گزارش موجودی و فایل‌های خصوصی.
  - `storage`: ذخیره‌ساز سازگار با S3 / Cloudflare R2 و ذخیره‌ساز محلی محصور، اعتبارسنجی Magic Bytes، بازرسی ساختاری ZIP (`scanner.ts`) و اتصال TCP INSTREAM به ClamAV.
  - `orders`: سبد خرید، ثبت سفارش با اسنپ‌شات و `expires_at`، انقضای خودکار سفارش‌های پرداخت‌نشده، تحویل خودکار و دستی، اختلافات و بازپرداخت کامل و جزئی.
  - `payments`: آداپتور درگاه پرداخت ایران (`PaymentProviderAdapter`) با Idempotency و تشخیص پرداخت تکراری.
  - `ledger`: دفتر کل مالی غیرقابل‌ویرایش، تقسیم تجمعی بدون خطای گردسازی در بازپرداخت جزئی، گزارش مغایرت‌گیری (`reconciliation`)، خروجی CSV و درخواست‌های تسویه.
  - `notifications`: مرکز اعلان درون‌برنامه‌ای (PostgreSQL)، تأیید ایمیل، ترجیحات کاربر، آداپتور واقعی SMTP (`nodemailer`) و آداپتور عمومی REST SMS.
  - `jobs`: صف‌های پس‌زمینه واقعی **BullMQ + Redis** (`rdm-order-expiry`, `rdm-file-scan`, `rdm-notifications`, `rdm-payment-reconciliation`, `rdm-payout-schedule`) با retry و backoff نمایی.
  - `admin`: داشبورد ۷ بخشی شامل مدیریت کاربران/RBAC، فروشندگان، کاتالوگ، سفارش‌ها/اختلافات، مالی/تسویه، اسکن فایل‌ها، وضعیت صف‌ها و Audit Log.
  - `health` و `docs`: بررسی سلامت واقعی وابستگی‌ها (PostgreSQL, Redis, BullMQ, Storage, ClamAV, SMTP, SMS, Payment Gateway) و خروجی OpenAPI 3.1.
- `packages/contracts/`: تایپ‌ها و Enumهای مشترک TypeScript.
- `packages/validation/`: اسکیماهای Zod و اعتبارسنجی پویای ویژگی‌های دسته.
- `packages/config/`: تنظیمات متمرکز محیط اجرا.
- `packages/database/` و `src/db/`: اسکیما و اتصال PostgreSQL با Drizzle ORM.
- `src/`: رابط کاربری React + Tailwind CSS (RTL فارسی) متصل به `/api/v1/*`.
- `infra/`: فایل‌های `Dockerfile` و `docker-compose.yml` (شامل پروفایل اختیاری `security` برای ClamAV).

## نحوه افزودن ماژول جدید

1. قراردادها و تایپ‌ها را در `packages/contracts/index.ts` اضافه کنید.
2. اعتبارسنجی Zod را در `packages/validation/index.ts` تعریف کنید.
3. جداول جدید را در `src/db/schema.ts` تعریف و با `npm run db:push` اعمال کنید.
4. منطق تجاری را در `apps/api/src/modules/<module>/service.ts` و مسیرها را در `routes.ts` نوشته و در `apps/api/src/app.ts` زیر `/api/v1` مانت کنید.
