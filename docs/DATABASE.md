# طراحی دیتابیس و Migrationها

دیتابیس پروژه **PostgreSQL** است و با **Drizzle ORM** مدیریت می‌شود (`src/db/schema.ts`).

## گروه‌های جدول‌ها (۲۴ جدول عملیاتی)

1. **هویت و RBAC**: `users`, `roles`, `permissions`, `role_permissions`, `user_roles`, `sessions`, `password_reset_tokens`, `audit_logs`
2. **فروشندگان**: `sellers`
3. **دسته‌بندی و ویژگی‌های پویا**: `categories`, `category_attributes`
4. **محصولات و دارایی‌ها**: `products`, `product_assets`, `license_keys`
5. **سفارش، پرداخت و تحویل**: `cart_items`, `orders`, `order_items`, `order_status_history`, `payment_transactions`, `delivery_records`, `disputes`, `refund_requests`
6. **دفتر کل مالی و تسویه**: `ledger_entries`, `payout_requests`

## تصمیمات کلیدی طراحی

- **اسنپ‌شات سفارش (`order_items`)**: عنوان، اسلاگ، نوع محصول، نوع تحویل، ویژگی‌های JSONB، قیمت واحد، نرخ کمیسیون (`commission_bps_snapshot`)، سهم پلتفرم و سهم خالص فروشنده در لحظه ثبت سفارش ذخیره می‌شوند تا تغییرات آینده محصول روی سوابق مالی تأثیر نگذارد.
- **دفتر کل غیرقابل‌ویرایش (`ledger_entries`)**: تمامی رخدادهای مالی (واریز سفارش، کارمزد پلتفرم، سهم فروشنده، مسدودسازی تسویه، بازگشت مسدودی و بازپرداخت) فقط به‌صورت رکورد جدید (Append-Only) با `idempotency_key` یکتا ثبت می‌شوند.
- **ویژگی‌های پویا**: ستون `attributes` از نوع `jsonb` در `products` نگهداری شده و در زمان ثبت/ویرایش توسط `category_attributes` اعتبارسنجی می‌شود.

## دستورات Migration و Seed

```bash
npm run db:generate  # تولید فایل‌های Migration در پوشه drizzle
npm run db:push      # اعمال اسکیما روی PostgreSQL
npm run db:seed      # درج نقش‌ها، دسته‌های نمونه و محصولات آزمایشی
```
