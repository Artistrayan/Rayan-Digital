import 'dotenv/config';
import { eq } from 'drizzle-orm';
import {
  categories,
  categoryAttributes,
  db,
  licenseKeys,
  pool,
  products,
} from './index.ts';
import { encryptSensitiveText, sha256Hex } from '../../apps/api/src/core/crypto.ts';
import { ensureRbacSeeded } from '../../apps/api/src/modules/rbac/service.ts';


/**
 * TEST / SAMPLE SEED DATA SCRIPT
 * Note: All records created here are explicitly labeled as initial test/sample catalog items
 * for development verification and do not represent live customer or payment records.
 */
async function seedDatabase() {
  console.log('Seeding RBAC roles & permissions...');
  await ensureRbacSeeded();

  console.log('Seeding initial categories & dynamic attributes (test/sample catalog)...');
  const seedCategories = [
    {
      nameFa: 'نرم‌افزار و ابزارهای تخصصی',
      slug: 'software-tools',
      description: 'نرم‌افزارهای کاربردی، ابزارهای توسعه و لایسنس‌های اورجینال',
      sortOrder: 1,
      attrs: [
        {
          key: 'platform',
          labelFa: 'سیستم‌عامل / پلتفرم',
          fieldType: 'select',
          isRequired: true,
          isFilterable: true,
          options: [
            { label: 'Windows', value: 'windows' },
            { label: 'macOS', value: 'macos' },
            { label: 'Linux', value: 'linux' },
            { label: 'Cross-Platform', value: 'cross_platform' },
          ],
        },
        {
          key: 'license_duration',
          labelFa: 'مدت اعتبار لایسنس',
          fieldType: 'select',
          isRequired: true,
          isFilterable: true,
          options: [
            { label: 'دائمی (Lifetime)', value: 'lifetime' },
            { label: 'یکساله', value: '1_year' },
            { label: 'ماهانه', value: '1_month' },
          ],
        },
      ],
    },
    {
      nameFa: 'قالب و افزونه‌های وب',
      slug: 'templates-plugins',
      description: 'قالب‌های آماده React، Next.js، WordPress و افزونه‌های تجاری',
      sortOrder: 2,
      attrs: [
        {
          key: 'framework',
          labelFa: 'فریم‌ورک / سیستم',
          fieldType: 'select',
          isRequired: true,
          isFilterable: true,
          options: [
            { label: 'Next.js / React', value: 'nextjs' },
            { label: 'WordPress', value: 'wordpress' },
            { label: 'Tailwind UI Kit', value: 'tailwind' },
          ],
        },
        {
          key: 'rtl_ready',
          labelFa: 'پشتیبانی کامل از راست‌به‌چپ (RTL)',
          fieldType: 'boolean',
          isRequired: true,
          isFilterable: true,
          options: null,
        },
      ],
    },
    {
      nameFa: 'دوره‌های آموزشی و کتاب الکترونیکی',
      slug: 'courses-ebooks',
      description: 'دوره‌های تخصصی مهندسی نرم‌افزار، طراحی و مستندات فنی',
      sortOrder: 3,
      attrs: [
        {
          key: 'format',
          labelFa: 'فرمت محتوا',
          fieldType: 'select',
          isRequired: true,
          isFilterable: true,
          options: [
            { label: 'PDF + کد نمونه', value: 'pdf_code' },
            { label: 'ویدئو HD', value: 'video_hd' },
          ],
        },
      ],
    },
    {
      nameFa: 'خدمات دیجیتال و سفارش اختصاصی',
      slug: 'digital-services',
      description: 'راه‌اندازی سرور، بهینه‌سازی سئو، طراحی رابط کاربری و خدمات تحویل دستی',
      sortOrder: 4,
      attrs: [
        {
          key: 'estimated_delivery_hours',
          labelFa: 'زمان تحویل تخمینی (ساعت)',
          fieldType: 'number',
          isRequired: true,
          isFilterable: false,
          options: null,
        },
      ],
    },
  ];

  const categoryIdBySlug = new Map<string, number>();

  for (const cat of seedCategories) {
    await db
      .insert(categories)
      .values({
        nameFa: cat.nameFa,
        slug: cat.slug,
        description: cat.description,
        sortOrder: cat.sortOrder,
        isActive: true,
      })
      .onConflictDoNothing({ target: categories.slug });

    const [catRow] = await db
      .select()
      .from(categories)
      .where(eq(categories.slug, cat.slug))
      .limit(1);

    if (!catRow) continue;
    categoryIdBySlug.set(cat.slug, catRow.id);

    for (let idx = 0; idx < cat.attrs.length; idx += 1) {
      const a = cat.attrs[idx];
      await db
        .insert(categoryAttributes)
        .values({
          categoryId: catRow.id,
          key: a.key,
          labelFa: a.labelFa,
          fieldType: a.fieldType,
          isRequired: a.isRequired,
          isFilterable: a.isFilterable,
          options: a.options,
          sortOrder: idx + 1,
        })
        .onConflictDoNothing();
    }
  }

  const softwareCatId = categoryIdBySlug.get('software-tools');
  const templatesCatId = categoryIdBySlug.get('templates-plugins');
  const servicesCatId = categoryIdBySlug.get('digital-services');

  if (softwareCatId && templatesCatId && servicesCatId) {
    const sampleProducts = [
      {
        categoryId: softwareCatId,
        isPlatformOwned: true,
        title: '[داده آزمایشی] لایسنس ابزار مانیتورینگ و بهینه‌ساز سیستم Rayan Pro',
        slug: 'sample-rayan-pro-license',
        summary: 'محصول نمونه آزمایشی پلتفرم با تحویل خودکار کلید فعال‌سازی رمزنگاری‌شده',
        description:
          'این محصول صرفاً برای تست واقعی جریان خرید، تخصیص کلید فعال‌سازی و ثبت دفتر کل مالی در محیط توسعه درج شده است.',
        productType: 'license_key',
        deliveryType: 'auto_license_key',
        priceIrr: 2_500_000,
        compareAtPriceIrr: 3_200_000,
        status: 'approved',
        attributes: { platform: 'cross_platform', license_duration: '1_year' },
      },
      {
        categoryId: templatesCatId,
        isPlatformOwned: true,
        title: '[داده آزمایشی] کیت رابط کاربری فروشگاهی Next.js فارسی (RTL)',
        slug: 'sample-nextjs-rtl-ui-kit',
        summary: 'قالب آزمایشی آماده با پشتیبانی کامل راست‌به‌چپ، Tailwind CSS و TypeScript',
        description:
          'محصول آزمایشی فروشگاه اصلی برای بررسی فیلترهای پویای دسته‌بندی و تحویل خودکار اطلاعات دسترسی.',
        productType: 'template_plugin',
        deliveryType: 'auto_payload',
        priceIrr: 4_800_000,
        compareAtPriceIrr: null,
        status: 'approved',
        attributes: { framework: 'nextjs', rtl_ready: true },
        autoPayloadTemplate: encryptSensitiveText(
          'TEST-DELIVERY-ACCESS: مخزن نمونه و راهنمای نصب پس از پرداخت واقعی نمایش داده می‌شود.',
        ),
      },
      {
        categoryId: servicesCatId,
        isPlatformOwned: true,
        title: '[داده آزمایشی] سرویس نصب و پیکربندی PostgreSQL و Redis روی سرور',
        slug: 'sample-devops-postgres-setup',
        summary: 'خدمت دیجیتال آزمایشی با فرآیند تحویل دستی، پیام‌رسانی و تأیید دریافت خریدار',
        description:
          'محصول نمونه برای آزمایش جریان کامل سفارش دستی، ارسال گزارش تحویل توسط فروشنده و تأیید خریدار.',
        productType: 'digital_service',
        deliveryType: 'manual_fulfillment',
        priceIrr: 9_500_000,
        compareAtPriceIrr: 12_000_000,
        status: 'approved',
        attributes: { estimated_delivery_hours: 24 },
        manualInstructions: 'لطفاً پس از ثبت سفارش، مشخصات دسترسی SSH غیرروت را ارسال کنید.',
      },
    ];

    for (const p of sampleProducts) {
      await db
        .insert(products)
        .values({
          sellerId: null,
          isPlatformOwned: p.isPlatformOwned,
          categoryId: p.categoryId,
          title: p.title,
          slug: p.slug,
          summary: p.summary,
          description: p.description,
          productType: p.productType,
          deliveryType: p.deliveryType,
          priceIrr: p.priceIrr,
          compareAtPriceIrr: p.compareAtPriceIrr,
          // Legacy IRR seed fixtures must explicitly populate the versioned
          // minor-unit column introduced by the currency migration.
          priceCurrencyCode: 'IRR',
          priceAmountMinor: p.priceIrr,
          compareAtPriceAmountMinor: p.compareAtPriceIrr,
          status: p.status,
          attributes: p.attributes,
          autoPayloadTemplate: p.autoPayloadTemplate ?? null,
          manualInstructions: p.manualInstructions ?? null,
        })
        .onConflictDoNothing({ target: products.slug });
    }

    const [licProduct] = await db
      .select()
      .from(products)
      .where(eq(products.slug, 'sample-rayan-pro-license'))
      .limit(1);

    if (licProduct) {
      const sampleKeys = [
        'TEST-RAYAN-PRO-KEY-0001-AAAA',
        'TEST-RAYAN-PRO-KEY-0002-BBBB',
        'TEST-RAYAN-PRO-KEY-0003-CCCC',
      ];
      for (const rawKey of sampleKeys) {
        await db
          .insert(licenseKeys)
          .values({
            productId: licProduct.id,
            keyCiphertext: encryptSensitiveText(rawKey),
            keyFingerprint: sha256Hex(`${licProduct.id}:${rawKey}`),
            status: 'available',
          })
          .onConflictDoNothing();
      }
    }
  }

  console.log('Seed completed cleanly.');
}

seedDatabase()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
