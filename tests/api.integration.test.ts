import 'dotenv/config';
import { and, eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApiApp } from '../apps/api/src/app.ts';
import { db, categories, licenseKeys, orders, pool, products, sellers, users } from '../packages/database/index.ts';
import { listPublicProducts } from '../apps/api/src/modules/products/service.ts';
import { assignRoleToUser } from '../apps/api/src/modules/rbac/service.ts';


const app = createApiApp();
const runId = Date.now();
const testEmail = `vitest.user.${runId}@example.com`;
const testShopSlug = `vitest-shop-${runId}`;

let createdUserId: number | null = null;
let secondaryUserId: number | null = null;
let sessionToken = '';
let testInventoryProductId: number | null = null;
let originalInventoryDeliveryType: string | null = null;
let originalPriceCurrencyCode: string | null = null;
let originalPriceAmountMinor: number | null = null;
let testLicenseKeyId: number | null = null;
let testCategoryProductId: number | null = null;
let originalProductCategoryId: number | null = null;
let nestedCategoryIds: number[] = [];

describe('Rayan Digital Market Live PostgreSQL API Integration Tests', () => {
  afterAll(async () => {
    if (testLicenseKeyId) {
      await db.delete(licenseKeys).where(eq(licenseKeys.id, testLicenseKeyId));
    }
    if (testInventoryProductId && originalInventoryDeliveryType) {
      await db.update(products)
        .set({
          deliveryType: originalInventoryDeliveryType,
          ...(originalPriceCurrencyCode ? { priceCurrencyCode: originalPriceCurrencyCode } : {}),
          ...(originalPriceAmountMinor !== null ? { priceAmountMinor: originalPriceAmountMinor } : {}),
        })
        .where(eq(products.id, testInventoryProductId));
    }
    if (testCategoryProductId && originalProductCategoryId) {
      await db.update(products)
        .set({ categoryId: originalProductCategoryId })
        .where(eq(products.id, testCategoryProductId));
    }
    for (const categoryId of [...nestedCategoryIds].reverse()) {
      await db.delete(categories).where(eq(categories.id, categoryId));
    }
    if (createdUserId) {
      await db.delete(orders).where(eq(orders.buyerId, createdUserId));
      // Seller financial books are durable audit records and intentionally
      // restrict deletion. Archive the test seller and user instead.
      await db.update(sellers).set({ isTestFixture: true }).where(eq(sellers.userId, createdUserId));
      await db.update(users).set({ isTestFixture: true }).where(eq(users.id, createdUserId));
    }
    if (secondaryUserId) {
      await db.delete(users).where(eq(users.id, secondaryUserId));
    }
    await pool.end();
  });

  it('reports live PostgreSQL health and OpenAPI spec', async () => {
    const healthRes = await request(app).get('/api/v1/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.body.success).toBe(true);
    expect(healthRes.body.data.dependencies.postgresql.connected).toBe(true);

    const openApiRes = await request(app).get('/api/v1/openapi.json');
    expect(openApiRes.status).toBe(200);
    expect(openApiRes.body.openapi).toBe('3.1.0');
  });

  it('registers, logs in, reads profile, and enforces RBAC on admin routes', async () => {
    const regRes = await request(app).post('/api/v1/auth/register').send({
      email: testEmail,
      password: 'TestPassword#2026',
      fullName: 'کاربر تست یکپارچه',
      phone: '09123456789',
    });

    expect(regRes.status).toBe(201);
    expect(regRes.body.success).toBe(true);
    createdUserId = regRes.body.data.user.id;
    sessionToken = regRes.body.data.sessionToken;

    const meRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${sessionToken}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.user.email).toBe(testEmail);
    expect(meRes.body.data.user.roleCode).toBe('customer');

    // RBAC check: customer must receive 403 on admin endpoint
    const adminRes = await request(app)
      .get('/api/v1/admin/overview')
      .set('Authorization', `Bearer ${sessionToken}`);
    expect(adminRes.status).toBe(403);

    const reviewQueueRes = await request(app)
      .get('/api/v1/admin/reviews')
      .set('Authorization', `Bearer ${sessionToken}`);
    expect(reviewQueueRes.status).toBe(403);

    const stalePaymentsRes = await request(app)
      .get('/api/v1/payments/reconciliation/initiated')
      .set('Authorization', 'Bearer ' + sessionToken);
    expect(stalePaymentsRes.status).toBe(403);

    const verifyPaymentRes = await request(app)
      .post('/api/v1/payments/reconciliation/1/verify')
      .set('Authorization', 'Bearer ' + sessionToken);
    expect(verifyPaymentRes.status).toBe(403);

    const duplicatePaymentsRes = await request(app)
      .get('/api/v1/payments/duplicate-payments')
      .set('Authorization', 'Bearer ' + sessionToken);
    expect(duplicatePaymentsRes.status).toBe(403);

    const duplicateReviewRes = await request(app)
      .patch('/api/v1/payments/duplicate-payments/1/review')
      .set('Authorization', 'Bearer ' + sessionToken)
      .send({ status: 'in_review', reviewNote: 'بررسی تست دسترسی' });
    expect(duplicateReviewRes.status).toBe(403);

    // RBAC check: customer must receive 403 when creating category
    const catRes = await request(app)
      .post('/api/v1/categories')
      .set('Authorization', `Bearer ${sessionToken}`)
      .send({ nameFa: 'غیرمجاز', slug: `unauth-${runId}` });
    expect(catRes.status).toBe(403);
  });

  it('submits seller application and creates real order snapshot from seeded catalog', async () => {
    const sellerRes = await request(app)
      .post('/api/v1/sellers/apply')
      .set('Authorization', `Bearer ${sessionToken}`)
      .send({
        shopName: 'فروشگاه تست رایان',
        shopSlug: testShopSlug,
        description: 'فروشگاه تست یکپارچه برای محصولات دیجیتال و نرم‌افزار',
        nationalId: String(runId % 10_000_000_000).padStart(10, '0'),
        shebaNumber: (() => {
          const bban = String(runId).padStart(22, '0').slice(-22);
          const checkDigits = 98 - Number(BigInt(`${bban}182700`) % 97n);
          return `IR${String(checkDigits).padStart(2, '0')}${bban}`;
        })(),
        supportPhone: '09123456789',
      });

    expect(sellerRes.status).toBe(201);
    expect(sellerRes.body.data.seller.status).toBe('pending_review');

    // The accounting quote API records USD -> USDT only, with source,
    // observation time, and an explicit future expiry.
    const financeAdminRes = await request(app).post('/api/v1/auth/register').send({
      email: `vitest.finance-admin.${runId}@example.com`,
      password: 'TestPassword#2026',
      fullName: 'مدیر مالی تست',
    });
    expect(financeAdminRes.status).toBe(201);
    secondaryUserId = financeAdminRes.body.data.user.id;
    await assignRoleToUser(secondaryUserId!, 'super_admin', createdUserId!);

    const quoteObservedAt = new Date();
    const quoteValidUntil = new Date(quoteObservedAt.getTime() + 5 * 60_000);
    const fxQuoteRes = await request(app)
      .post('/api/v1/ledger/accounting/fx-rates')
      .set('Authorization', `Bearer ${financeAdminRes.body.data.sessionToken}`)
      .send({
        rate: '1.000000000000000000',
        source: 'CI test quote provider',
        observedAt: quoteObservedAt.toISOString(),
        validUntil: quoteValidUntil.toISOString(),
      });
    expect(fxQuoteRes.status).toBe(201);
    expect(fxQuoteRes.body.data.rate.baseCurrencyCode).toBe('USD');
    expect(fxQuoteRes.body.data.rate.quoteCurrencyCode).toBe('USDT');
    expect(fxQuoteRes.body.data.rate.validUntil).toBeDefined();

    const expiredFxQuoteRes = await request(app)
      .post('/api/v1/ledger/accounting/fx-rates')
      .set('Authorization', `Bearer ${financeAdminRes.body.data.sessionToken}`)
      .send({
        rate: '1.000000000000000000',
        source: 'Expired CI quote',
        observedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
        validUntil: new Date(Date.now() - 1_000).toISOString(),
      });
    expect(expiredFxQuoteRes.status).toBe(400);
    expect(expiredFxQuoteRes.body.error.code).toBe('INVALID_FX_VALIDITY');

    const [sampleProduct] = await db
      .select()
      .from(products)
      .where(
        and(
          eq(products.status, 'approved'),
          sql`not exists (
            select 1 from license_keys lk where lk.product_id = ${products.id}
          )`,
        ),
      )
      .limit(1);

    expect(sampleProduct).toBeDefined();

    // Verify parent-category filtering includes products in deeply nested descendants.
    const [rootCategory] = await db.select().from(categories)
      .where(eq(categories.id, sampleProduct.categoryId)).limit(1);
    expect(rootCategory).toBeDefined();
    const [childCategory] = await db.insert(categories).values({
      parentId: rootCategory.id,
      nameFa: 'دسته فرزند تست',
      slug: `vitest-child-${runId}`,
      isActive: true,
    }).returning({ id: categories.id });
    nestedCategoryIds.push(childCategory.id);
    const [grandchildCategory] = await db.insert(categories).values({
      parentId: childCategory.id,
      nameFa: 'دسته نوه تست',
      slug: `vitest-grandchild-${runId}`,
      isActive: true,
    }).returning({ id: categories.id });
    nestedCategoryIds.push(grandchildCategory.id);
    testCategoryProductId = sampleProduct.id;
    originalProductCategoryId = sampleProduct.categoryId;
    await db.update(products)
      .set({ categoryId: grandchildCategory.id })
      .where(eq(products.id, sampleProduct.id));

    const nestedCategoryResults = await listPublicProducts({
      categorySlug: rootCategory.slug,
      pageSize: 50,
    });
    expect(nestedCategoryResults.items.some((item) => item.id === sampleProduct.id)).toBe(true);

    // Checkout remains intentionally unavailable until a verified USDT/TRC20
    // escrow rail is configured. A cart may be prepared, but no order, payment
    // claim, review eligibility, or license reservation may be fabricated.
    testInventoryProductId = sampleProduct.id;
    originalInventoryDeliveryType = sampleProduct.deliveryType;
    originalPriceCurrencyCode = sampleProduct.priceCurrencyCode;
    originalPriceAmountMinor = sampleProduct.priceAmountMinor;
    await db.update(products)
      .set({ deliveryType: 'auto_license_key', priceCurrencyCode: 'USD', priceAmountMinor: 10_000 })
      .where(eq(products.id, sampleProduct.id));

    const [testKey] = await db.insert(licenseKeys).values({
      productId: sampleProduct.id,
      keyCiphertext: 'integration-test-ciphertext',
      keyFingerprint: `integration-test-${runId}`,
      status: 'available',
    }).returning({ id: licenseKeys.id });
    testLicenseKeyId = testKey.id;

    const cartRes = await request(app)
      .post('/api/v1/cart')
      .set('Authorization', `Bearer ${sessionToken}`)
      .send({ productId: sampleProduct.id, quantity: 1 });
    expect(cartRes.status).toBe(201);

    const orderKey = `test_ord_${runId}`;
    const orderRes = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${sessionToken}`)
      .send({ idempotencyKey: orderKey, buyerNotes: 'Integration test order' });

    expect(orderRes.status).toBe(503);
    expect(orderRes.body.error.code).toBe('USDT_ESCROW_CHECKOUT_NOT_ENABLED');
    const [orphanOrder] = await db.select().from(orders)
      .where(eq(orders.idempotencyKey, orderKey)).limit(1);
    expect(orphanOrder).toBeUndefined();

    const [unreservedKey] = await db.select().from(licenseKeys)
      .where(eq(licenseKeys.id, testLicenseKeyId!)).limit(1);
    expect(unreservedKey.status).toBe('available');
    expect(unreservedKey.orderItemId).toBeNull();

    const unpaidReviewAttempt = await request(app)
      .post(`/api/v1/products/${sampleProduct.slug}/reviews`)
      .set('Authorization', `Bearer ${sessionToken}`)
      .send({ rating: 5, body: 'این نظر بدون سفارش پرداخت‌شده نباید پذیرفته شود.' });
    expect(unpaidReviewAttempt.status).toBe(403);

  });
});
