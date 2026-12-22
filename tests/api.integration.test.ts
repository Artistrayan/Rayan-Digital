import 'dotenv/config';
import { and, eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApiApp } from '../apps/api/src/app.ts';
import { db, categories, licenseKeys, orderItems, orders, pool, productReviews, products, sellers, users } from '../packages/database/index.ts';
import { assignRoleToUser } from '../apps/api/src/modules/rbac/service.ts';
import { listPublicProducts } from '../apps/api/src/modules/products/service.ts';


const app = createApiApp();
const runId = Date.now();
const testEmail = `vitest.user.${runId}@example.com`;
const testShopSlug = `vitest-shop-${runId}`;

let createdUserId: number | null = null;
let secondaryUserId: number | null = null;
let sessionToken = '';
let testInventoryProductId: number | null = null;
let originalInventoryDeliveryType: string | null = null;
let testLicenseKeyId: number | null = null;
let testCategoryProductId: number | null = null;
let originalProductCategoryId: number | null = null;
let nestedCategoryIds: number[] = [];
let testReviewId: number | null = null;

describe('Rayan Digital Market Live PostgreSQL API Integration Tests', () => {
  afterAll(async () => {
    if (testReviewId) await db.delete(productReviews).where(eq(productReviews.id, testReviewId));
    if (testLicenseKeyId) {
      await db.delete(licenseKeys).where(eq(licenseKeys.id, testLicenseKeyId));
    }
    if (testInventoryProductId && originalInventoryDeliveryType) {
      await db.update(products)
        .set({ deliveryType: originalInventoryDeliveryType })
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
      await db.delete(orders).where(eq(orders.buyerId, secondaryUserId));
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
        nationalId: '0012345678',
        shebaNumber: 'IR820540102680020817909002',
        supportPhone: '09123456789',
      });

    expect(sellerRes.status).toBe(201);
    expect(sellerRes.body.data.seller.status).toBe('pending_review');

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

    // Exercise real inventory reservation against PostgreSQL using an isolated
    // license row attached to the seeded product, then restore the catalog row.
    testInventoryProductId = sampleProduct.id;
    originalInventoryDeliveryType = sampleProduct.deliveryType;
    await db.update(products)
      .set({ deliveryType: 'auto_license_key' })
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

    const orderRes = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${sessionToken}`)
      .send({ idempotencyKey: `test_ord_${runId}`, buyerNotes: 'Integration test order' });

    expect(orderRes.status).toBe(201);
    expect(orderRes.body.data.order.totalIrr).toBe(sampleProduct.priceIrr);

    const orderId = orderRes.body.data.order.id;

    const reviewOrderItemId = orderRes.body.data.items[0].id;
    const unpaidReviewAttempt = await request(app)
      .post(`/api/v1/products/${sampleProduct.slug}/reviews`)
      .set('Authorization', `Bearer ${sessionToken}`)
      .send({ rating: 5, body: 'این نظر قبل از پرداخت تأییدشده نباید پذیرفته شود.' });
    expect(unpaidReviewAttempt.status).toBe(403);
    await db.update(orders).set({ paymentStatus: 'verified', status: 'completed' }).where(eq(orders.id, orderId));
    await db.update(orderItems).set({ deliveryStatus: 'buyer_confirmed' }).where(eq(orderItems.id, reviewOrderItemId));
    const reviewRes = await request(app)
      .post(`/api/v1/products/${sampleProduct.slug}/reviews`)
      .set('Authorization', `Bearer ${sessionToken}`)
      .send({ rating: 5, title: 'خرید موفق', body: 'محصول مطابق توضیحات بود و تحویل آن بدون مشکل انجام شد.' });
    expect(reviewRes.status).toBe(201);
    expect(reviewRes.body.data.review.status).toBe('pending');
    testReviewId = reviewRes.body.data.review.id;
    const duplicateReview = await request(app)
      .post(`/api/v1/products/${sampleProduct.slug}/reviews`)
      .set('Authorization', `Bearer ${sessionToken}`)
      .send({ rating: 4, body: 'این نظر تکراری نباید ثبت شود زیرا هر آیتم فقط یک نظر دارد.' });
    expect(duplicateReview.status).toBe(409);
    await db.update(orders).set({ paymentStatus: 'unpaid', status: 'pending_payment' }).where(eq(orders.id, orderId));
    await db.update(orderItems).set({ deliveryStatus: 'pending' }).where(eq(orderItems.id, reviewOrderItemId));

    const [reservedKey] = await db.select().from(licenseKeys)
      .where(eq(licenseKeys.id, testLicenseKeyId!)).limit(1);
    expect(reservedKey.status).toBe('reserved');
    expect(reservedKey.orderItemId).toBe(orderRes.body.data.items[0].id);

    // An idempotency key must never disclose another buyer's order snapshot.
    const secondRegRes = await request(app).post('/api/v1/auth/register').send({
      email: `vitest.second.${runId}@example.com`,
      password: 'TestPassword#2026',
      fullName: 'کاربر دوم تست',
    });
    expect(secondRegRes.status).toBe(201);
    secondaryUserId = secondRegRes.body.data.user.id;

    if (secondaryUserId === null || createdUserId === null || testReviewId === null) {
      throw new Error('Review moderation test prerequisites were not initialized.');
    }
    await assignRoleToUser(secondaryUserId, 'super_admin', createdUserId);
    const moderationRes = await request(app)
      .patch(`/api/v1/admin/reviews/${testReviewId}`)
      .set('Authorization', `Bearer ${secondRegRes.body.data.sessionToken}`)
      .send({ status: 'approved', moderationNote: 'تست تأیید مدیر' });
    expect(moderationRes.status).toBe(200);
    expect(moderationRes.body.data.review.status).toBe('approved');
    const publicReviews = await request(app).get(`/api/v1/products/${sampleProduct.slug}/reviews`);
    expect(publicReviews.status).toBe(200);
    expect(publicReviews.body.data.reviews.some((review: { id: number }) => review.id === testReviewId)).toBe(true);

    const crossAccountReplay = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${secondRegRes.body.data.sessionToken}`)
      .send({ idempotencyKey: `test_ord_${runId}` });
    expect(crossAccountReplay.status).toBe(409);
    expect(crossAccountReplay.body.error.code).toBe('IDEMPOTENCY_KEY_CONFLICT');

    // A second buyer cannot create another order from the single reserved key.
    const competingCart = await request(app)
      .post('/api/v1/cart')
      .set('Authorization', `Bearer ${secondRegRes.body.data.sessionToken}`)
      .send({ productId: sampleProduct.id, quantity: 1 });
    expect(competingCart.status).toBe(201);

    const competingOrder = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${secondRegRes.body.data.sessionToken}`)
      .send({ idempotencyKey: `test_ord_competing_${runId}` });
    expect(competingOrder.status).toBe(409);
    expect(competingOrder.body.error.code).toBe('OUT_OF_LICENSE_STOCK');

    // Verify unconfigured Iranian payment gateway honestly returns 503 instead of faking payment
    const payRes = await request(app)
      .post('/api/v1/payments/initiate')
      .set('Authorization', `Bearer ${sessionToken}`)
      .send({ orderId, idempotencyKey: `test_pay_${runId}` });

    expect([503, 502]).toContain(payRes.status);

    // An active gateway session must not be cancelled while a payment callback
    // could still settle the order.
    await db
      .update(orders)
      .set({ paymentStatus: 'pending_gateway' })
      .where(eq(orders.id, orderId));

    const blockedCancel = await request(app)
      .post(`/api/v1/orders/${orderId}/cancel`)
      .set('Authorization', `Bearer ${sessionToken}`)
      .send();
    expect(blockedCancel.status).toBe(409);
    expect(blockedCancel.body.error.code).toBe('ORDER_CANNOT_CANCEL');

    await db
      .update(orders)
      .set({ paymentStatus: 'unpaid' })
      .where(eq(orders.id, orderId));

    const cancelRes = await request(app)
      .post(`/api/v1/orders/${orderId}/cancel`)
      .set('Authorization', `Bearer ${sessionToken}`)
      .send();
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.order.status).toBe('cancelled');

    const [releasedKey] = await db.select().from(licenseKeys)
      .where(eq(licenseKeys.id, testLicenseKeyId!)).limit(1);
    expect(releasedKey.status).toBe('available');
    expect(releasedKey.orderItemId).toBeNull();

    const payCancelledOrder = await request(app)
      .post('/api/v1/payments/initiate')
      .set('Authorization', `Bearer ${sessionToken}`)
      .send({ orderId, idempotencyKey: `test_pay_cancelled_${runId}` });
    expect(payCancelledOrder.status).toBe(400);
    expect(payCancelledOrder.body.error.code).toBe('ORDER_CANCELLED');
  });
});
