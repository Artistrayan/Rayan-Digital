# طراحی دیتابیس و Migrationها

دیتابیس پروژه **PostgreSQL** است و با **Drizzle ORM** مدیریت می‌شود (`src/db/schema.ts`).

## گروه‌های جدول‌ها (۲۹ جدول عملیاتی)

1. **هویت، تأیید ایمیل و RBAC**: `users`, `roles`, `permissions`, `role_permissions`, `user_roles`, `sessions`, `password_reset_tokens`, `email_verification_tokens`, `audit_logs`
2. **اعلان‌ها**: `notifications`, `notification_preferences`
3. **فروشندگان**: `sellers`, `seller_restrictions`
4. **دسته‌بندی و ویژگی‌های پویا**: `categories`, `category_attributes`
5. **محصولات و دارایی‌ها**: `products`, `product_assets`, `product_reviews` (همراه وضعیت اسکن `scan_status`, `scan_engine`, `scan_summary`, `scanned_at`, `quarantined_at`), `license_keys` (همراه `reserved_at`)
6. **سفارش، پرداخت و تحویل**: `cart_items`, `orders` (همراه `expires_at`), `order_items` (همراه `refunded_amount_irr`), `order_status_history`, `payment_transactions`, `delivery_records`, `disputes`, `refund_requests` (همراه `order_item_id`, `refund_type`)
7. **دفتر کل مالی و تسویه**: `ledger_entries`, `payout_requests`

## تصمیمات کلیدی طراحی

- **اسنپ‌شات سفارش (`order_items`)**: عنوان، اسلاگ، نوع محصول، نوع تحویل، ویژگی‌های JSONB، قیمت واحد، نرخ کمیسیون (`commission_bps_snapshot`)، سهم پلتفرم، سهم خالص فروشنده و مبلغ بازپرداخت‌شده (`refunded_amount_irr`) نگهداری می‌شوند تا تغییرات آینده محصول روی سوابق مالی تأثیر نگذارد.
- **دفتر کل غیرقابل‌ویرایش (`ledger_entries`)**: تمامی رخدادهای مالی (واریز سفارش، کارمزد پلتفرم، سهم فروشنده، مسدودسازی تسویه، بازگشت مسدودی و بازپرداخت کامل/جزئی) فقط به‌صورت رکورد جدید (Append-Only) با `idempotency_key` یکتا ثبت می‌شوند.
- **قفل‌گذاری هم‌زمانی**: ثبت سفارش، رزرو لایسنس (`FOR UPDATE SKIP LOCKED`)، تسویه (`pg_advisory_xact_lock` + قفل ردیف فروشنده) و بازپرداخت همگی داخل تراکنش‌های ایزوله اجرا می‌شوند.
- **انقضای سفارش‌های پرداخت‌نشده**: فیلد ایندکس‌شده `orders.expires_at` مبنای لغو سفارش‌های `pending_payment` و `unpaid` است؛ سفارش‌های `pending_gateway` هرگز توسط جاب انقضا لغو نمی‌شوند.
- **ویژگی‌های پویا**: ستون `attributes` از نوع `jsonb` در `products` نگهداری شده و در زمان ثبت/ویرایش توسط `category_attributes` اعتبارسنجی می‌شود.

## نظرات و امتیازدهی محصولات

- هر نظر به یک `order_item` یکتا متصل است؛ قید یکتایی دیتابیس مانع ثبت چند نظر برای یک خرید می‌شود.
- ثبت نظر فقط برای خریدار همان سفارش و پس از `payment_status=verified` و تحویل تأییدشده (`buyer_confirmed` یا `auto_delivered`) مجاز است.
- نظر جدید با وضعیت `pending` ذخیره می‌شود؛ فقط وضعیت `approved` در API عمومی و میانگین امتیاز محاسبه می‌شود.
- مدیر دارای مجوز `admin:reviews_moderate` می‌تواند نظر را تأیید یا رد کند. همه تغییرات از طریق `audit_logs` ثبت می‌شوند.
- مهاجرت‌های افزایشی در `drizzle/migrations/*.sql` نسخه‌بندی می‌شوند. اجرای آن‌ها با `npm run db:migrate` انجام می‌شود. برای پایگاه‌های فعلی ابتدا `npm run db:push` ساختار پایه را همگام می‌کند و سپس مهاجرت‌های نسخه‌بندی‌شده اجرا می‌شوند. جدول `schema_migrations` شناسه و SHA-256 هر مهاجرت را ثبت می‌کند و تغییر فایل مهاجرت اجراشده را رد می‌کند.

## دستورات Migration و Seed

```bash
npm run db:push      # همگام‌سازی اسکیما پایه
npm run db:migrate   # اجرای مهاجرت‌های افزایشی نسخه‌بندی‌شده
npm run db:seed      # درج نقش‌ها، دسته‌های نمونه و محصولات آزمایشی
```
