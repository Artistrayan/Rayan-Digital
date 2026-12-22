# Rayan Digital Market

هسته جامع بازار اینترنتی چندفروشندگی برای خرید و فروش محصولات و خدمات دیجیتال در ایران، مبتنی بر معماری **Modular Monolith** با **Node.js + TypeScript Strict + Express (`/api/v1`) + Drizzle ORM + PostgreSQL + React + Tailwind CSS**.

## ویژگی‌های کلیدی پیاده‌سازی‌شده

- **حساب کاربری و RBAC واقعی**: ثبت‌نام و ورود با `scrypt`، ورود گوگل از طریق Firebase Auth، مدیریت نشست‌ها (ذخیره هش توکن در PostgreSQL)، بازیابی رمز عبور، کوکی امن `HttpOnly; SameSite=None; Partitioned`، محافظت CSRF و ۴ نقش پایه (`customer`, `seller`, `admin`, `super_admin`) با جدول‌های قابل توسعه `roles`, `permissions`, `role_permissions`, `user_roles`.
- **بازار چندفروشندگی (Multi-Vendor)**: درخواست فروشندگی + احراز هویت (کد ملی، شماره شبا، اسلاگ فروشگاه)، تأیید/رد/تعلیق توسط مدیر، پروفایل عمومی فروشگاه، محاسبه کمیسیون و عرضه یکپارچه محصولات پلتفرم و فروشندگان مستقل.
- **دسته‌بندی نامحدود و ویژگی‌های پویا**: ساختار درختی نامحدود، تعریف ویژگی‌های اختصاصی هر دسته (`select`, `multiselect`, `number`, `boolean`, `text`, `url`) با فیلتر پویا و اعتبارسنجی سمت سرور روی `jsonb`.
- **سیستم تحویل دوگانه (خودکار و دستی)**: تحویل خودکار فایل با لینک دانلود زمان‌دار، تخصیص کلید فعال‌سازی رمزنگاری‌شده با `AES-256-GCM`، پیام دسترسی خودکار، و تحویل دستی فروشنده با امکان تأیید دریافت خریدار و ثبت اختلاف.
- **سفارش و دفتر کل مالی غیرقابل‌ویرایش (Ledger)**: ثبت اسنپ‌شات قیمت، مشخصات و کارمزد در لحظه خرید، دفتر کل رویدادمحور (`ledger_entries`) با کلید یکتایی `idempotency_key`، درخواست تسویه شبا و بازپرداخت.
- **نظرات خرید تأییدشده**: ثبت نظر فقط پس از پرداخت تأییدشده و دریافت محصول، یک نظر برای هر آیتم سفارش، انتشار پس از تأیید مدیر و میانگین امتیاز از نظرات منتشرشده.
- **آداپتور درگاه پرداخت ایران**: قرارداد اتصال (`PaymentProviderAdapter`) آماده اتصال به زرین‌پال/درگاه‌های ایران با مدیریت Callback و Idempotency (بدون جعل موفقیت پرداخت هنگام عدم پیکربندی کلید درگاه).

## اجرای سریع پروژه

```bash
npm install
npm run db:push
npm run db:migrate
npm run db:seed
npm run dev
```

برنامه روی پورت `3000` (`http://localhost:3000`) در دسترس است و مستندات زنده API روی `/api/v1/openapi.json` سرو می‌شود.

## تست و بررسی کیفیت

```bash
npm run lint   # TypeScript Strict Check
npm test       # Vitest Unit & Integration Tests
npm run build  # Production Frontend Build
```

## مستندات فنی

- [معماری سیستم](docs/ARCHITECTURE.md)
- [طراحی دیتابیس و Migrationها](docs/DATABASE.md)
- [مستندات API](docs/API.md)
- [معماری امنیت](docs/SECURITY.md)
- [استقرار و زیرساخت](docs/DEPLOYMENT.md)
- [نقشه راه توسعه](docs/ROADMAP.md)
- [سیاست مالی و پرداخت: IRR، USD و USDT](docs/FINANCIAL_POLICY.md)
