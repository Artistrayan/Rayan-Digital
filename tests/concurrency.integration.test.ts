import 'dotenv/config';
import { eq, inArray } from 'drizzle-orm';
import type { Request } from 'express';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApiApp } from '../apps/api/src/app.ts';
import {
  adminReviewPayoutRequest,
  appendImmutableLedgerEntry,
  createSellerPayoutRequest,
  generateFinancialReconciliationReport,
} from '../apps/api/src/modules/ledger/service.ts';
import {
  adminApproveRefund,
} from '../apps/api/src/modules/orders/service.ts';
import {
  categories,
  db,
  ledgerEntries,
  licenseKeys,
  notificationPreferences,
  notifications,
  orderItems,
  orders,
  payoutRequests,
  paymentTransactions,
  pool,
  products,
  refundRequests,
  sellers,
  users,
} from '../packages/database/index.ts';

const app = createApiApp();
const runId = Date.now();
const fakeReq = {
  headers: { 'x-request-id': `conc-test-${runId}` },
  ip: '127.0.0.1',
  socket: { remoteAddress: '127.0.0.1' },
} as unknown as Request;

let buyer1Id: number | null = null;
let buyer2Id: number | null = null;
let sellerUserId: number | null = null;
let sellerId: number | null = null;
let categoryId: number | null = null;
let productId: number | null = null;
let key1Id: number | null = null;
const createdOrderIds: number[] = [];

describe('Rayan Digital Market PostgreSQL Concurrency, Lifecycle & Hardening Tests', () => {
  afterAll(async () => {
    const userIds = [buyer1Id, buyer2Id].filter((id): id is number => id !== null);

    if (createdOrderIds.length > 0) {
      await db.delete(ledgerEntries).where(inArray(ledgerEntries.orderId, createdOrderIds));
      await db.delete(refundRequests).where(inArray(refundRequests.orderId, createdOrderIds));
    }
    if (sellerId !== null) {
      await db.delete(ledgerEntries).where(eq(ledgerEntries.sellerId, sellerId));
      await db.delete(payoutRequests).where(eq(payoutRequests.sellerId, sellerId));
    }
    if (key1Id !== null) {
      await db.delete(licenseKeys).where(eq(licenseKeys.id, key1Id));
    }
    if (createdOrderIds.length > 0) {
      await db.delete(orders).where(inArray(orders.id, createdOrderIds));
    }
    if (productId !== null) {
      await db.delete(products).where(eq(products.id, productId));
    }
    if (categoryId !== null) {
      await db.delete(categories).where(eq(categories.id, categoryId));
    }
    if (sellerId !== null) {
      // Financial books are durable audit records. Keep test sellers but
      // archive them so cleanup never deletes or mutates financial history.
      await db.update(sellers).set({ isTestFixture: true }).where(eq(sellers.id, sellerId));
    }
    if (sellerUserId !== null) {
      await db.update(users).set({ isTestFixture: true }).where(eq(users.id, sellerUserId));
    }
    if (userIds.length > 0) {
      await db.delete(notifications).where(inArray(notifications.userId, userIds));
      await db.delete(notificationPreferences).where(inArray(notificationPreferences.userId, userIds));
      await db.delete(users).where(inArray(users.id, userIds));
    }
    await pool.end();
  });

  it('blocks concurrent USD checkout until verified USDT escrow is configured', async () => {
    const [b1Res, b2Res, sRes] = await Promise.all([
      request(app).post('/api/v1/auth/register').send({
        email: `conc.b1.${runId}@example.com`,
        password: 'StrongPassword#2026',
        fullName: 'خریدار اول هم‌زمانی',
      }),
      request(app).post('/api/v1/auth/register').send({
        email: `conc.b2.${runId}@example.com`,
        password: 'StrongPassword#2026',
        fullName: 'خریدار دوم هم‌زمانی',
      }),
      request(app).post('/api/v1/auth/register').send({
        email: `conc.seller.${runId}@example.com`,
        password: 'StrongPassword#2026',
        fullName: 'فروشنده تست هم‌زمانی',
      }),
    ]);

    expect(b1Res.status).toBe(201);
    expect(b2Res.status).toBe(201);
    expect(sRes.status).toBe(201);

    buyer1Id = b1Res.body.data.user.id;
    buyer2Id = b2Res.body.data.user.id;
    sellerUserId = sRes.body.data.user.id;

    const token1: string = b1Res.body.data.sessionToken;
    const token2: string = b2Res.body.data.sessionToken;

    const [createdSeller] = await db
      .insert(sellers)
      .values({
        userId: sellerUserId!,
        shopName: `فروشگاه هم‌زمانی ${runId}`,
        shopSlug: `conc-shop-${runId}`,
        description: 'فروشگاه آزمایشی هم‌زمانی در دیتابیس واقعی',
        nationalId: String(runId % 10_000_000_000).padStart(10, '0'),
        shebaNumber: (() => {
          const bban = String(runId + 1).padStart(22, '0').slice(-22);
          const checkDigits = 98 - Number(BigInt(`${bban}182700`) % 97n);
          return `IR${String(checkDigits).padStart(2, '0')}${bban}`;
        })(),
        supportPhone: '09120001122',
        status: 'approved',
        kycStatus: 'verified',
        commissionBps: 1000,
      })
      .returning();
    sellerId = createdSeller.id;

    const [cat] = await db
      .insert(categories)
      .values({
        nameFa: `دسته هم‌زمانی ${runId}`,
        slug: `conc-cat-${runId}`,
        isActive: true,
      })
      .returning();
    categoryId = cat.id;

    const [prod] = await db
      .insert(products)
      .values({
        sellerId,
        isPlatformOwned: false,
        categoryId,
        title: `محصول تک‌کلید هم‌زمانی ${runId}`,
        slug: `conc-prod-${runId}`,
        summary: 'تست رزرو هم‌زمان کلید لایسنس',
        description: 'محصول تست واقعی PostgreSQL برای جلوگیری از فروش مضاعف لایسنس',
        productType: 'license',
        deliveryType: 'auto_license_key',
        priceIrr: 1_000_000,
        priceCurrencyCode: 'USD',
        priceAmountMinor: 10_000,
        status: 'approved',
      })
      .returning();
    productId = prod.id;

    const [k1] = await db
      .insert(licenseKeys)
      .values({
        productId,
        keyCiphertext: 'conc-cipher-only-one',
        keyFingerprint: `conc-fp-${runId}`,
        status: 'available',
      })
      .returning();
    key1Id = k1.id;

    const [cart1, cart2] = await Promise.all([
      request(app)
        .post('/api/v1/cart')
        .set('Authorization', `Bearer ${token1}`)
        .send({ productId, quantity: 1 }),
      request(app)
        .post('/api/v1/cart')
        .set('Authorization', `Bearer ${token2}`)
        .send({ productId, quantity: 1 }),
    ]);
    expect(cart1.status).toBe(201);
    expect(cart2.status).toBe(201);

    const orderKeys = [`conc_ord_1_${runId}`, `conc_ord_2_${runId}`];
    const [o1, o2] = await Promise.all([
      request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${token1}`)
        .send({ idempotencyKey: orderKeys[0] }),
      request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${token2}`)
        .send({ idempotencyKey: orderKeys[1] }),
    ]);

    // Both buyers must be blocked before any order or inventory reservation is
    // created while the real USDT escrow provider is not configured.
    expect(o1.status).toBe(503);
    expect(o2.status).toBe(503);
    expect(o1.body.error.code).toBe('USDT_ESCROW_CHECKOUT_NOT_ENABLED');
    expect(o2.body.error.code).toBe('USDT_ESCROW_CHECKOUT_NOT_ENABLED');

    const persistedOrders = await db.select({ id: orders.id })
      .from(orders)
      .where(inArray(orders.idempotencyKey, orderKeys));
    expect(persistedOrders).toHaveLength(0);

    const [keyAfter] = await db.select().from(licenseKeys)
      .where(eq(licenseKeys.id, key1Id!)).limit(1);
    expect(keyAfter.status).toBe('available');
    expect(keyAfter.orderItemId).toBeNull();

  });

  it('blocks legacy fiat payouts and serializes concurrent refund approvals safely', async () => {
    expect(sellerId).not.toBeNull();
    expect(sellerUserId).not.toBeNull();
    expect(buyer1Id).not.toBeNull();
    expect(productId).not.toBeNull();

    // Credit 1,000,000 IRR to seller via immutable ledger
    await db.transaction(async (tx) => {
      await appendImmutableLedgerEntry(tx, {
        sellerId: sellerId!,
        accountScope: 'seller',
        entryType: 'seller_net_credit',
        direction: 'credit',
        amountIrr: 1_000_000,
        idempotencyKey: `conc_credit_${runId}`,
        description: 'واریز آزمایشی برای تست هم‌زمانی تسویه',
      });
    });

    // Two concurrent payout requests for 700,000 IRR against 1,000,000 IRR balance
    const payoutAttempts = await Promise.allSettled([
      createSellerPayoutRequest(
        sellerUserId!,
        { amountIrr: 700_000, idempotencyKey: `conc_pay_1_${runId}` },
        fakeReq,
      ),
      createSellerPayoutRequest(
        sellerUserId!,
        { amountIrr: 700_000, idempotencyKey: `conc_pay_2_${runId}` },
        fakeReq,
      ),
    ]);

    const fulfilled = payoutAttempts.filter((r) => r.status === 'fulfilled');
    const rejected = payoutAttempts.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(0);
    expect(rejected).toHaveLength(2);

    await expect(
      adminReviewPayoutRequest(
        999_999,
        sellerUserId!,
        { action: 'approve_and_settle', bankReference: 'manual-reference' },
        fakeReq,
      ),
    ).rejects.toMatchObject({ code: 'VERIFIED_CHAIN_PAYOUT_REQUIRED' });
    for (const result of rejected) {
      if (result.status === 'rejected') {
        expect(result.reason.code).toBe('USDT_PAYOUT_RAIL_NOT_CONFIGURED');
      }
    }

    // Legacy IRR payout requests are blocked. Continue by testing independent
    // partial-refund approval serialization against the immutable seller ledger.
    const [paidOrder] = await db
      .insert(orders)
      .values({
        orderNumber: `RDM-CONC-${runId}`,
        buyerId: buyer1Id!,
        status: 'completed',
        paymentStatus: 'verified',
        subtotalIrr: 1_000_000,
        totalIrr: 1_000_000,
        idempotencyKey: `conc_paid_order_${runId}`,
        paidAt: new Date(),
      })
      .returning();
    createdOrderIds.push(paidOrder.id);

    const [paidItem] = await db
      .insert(orderItems)
      .values({
        orderId: paidOrder.id,
        productId: productId!,
        sellerId: sellerId!,
        isPlatformOwned: false,
        productTitleSnapshot: 'آیتم تست بازپرداخت جزئی',
        productSlugSnapshot: `conc-prod-${runId}`,
        productTypeSnapshot: 'license',
        deliveryTypeSnapshot: 'manual_delivery',
        unitPriceIrr: 1_000_000,
        quantity: 1,
        lineTotalIrr: 1_000_000,
        commissionBpsSnapshot: 1000,
        commissionAmountIrr: 100_000,
        sellerNetAmountIrr: 900_000,
        refundedAmountIrr: 0,
        deliveryStatus: 'delivered',
      })
      .returning();

    const [ref1] = await db
      .insert(refundRequests)
      .values({
        orderId: paidOrder.id,
        orderItemId: paidItem.id,
        refundType: 'partial_item',
        requestedBy: buyer1Id!,
        reason: 'تست بازپرداخت جزئی اول هم‌زمان',
        amountIrr: 600_000,
        status: 'pending',
      })
      .returning();
    const [ref2] = await db
      .insert(refundRequests)
      .values({
        orderId: paidOrder.id,
        orderItemId: paidItem.id,
        refundType: 'partial_item',
        requestedBy: buyer1Id!,
        reason: 'تست بازپرداخت جزئی دوم هم‌زمان',
        amountIrr: 600_000,
        status: 'pending',
      })
      .returning();

    const refundAttempts = await Promise.allSettled([
      adminApproveRefund(ref1.id, buyer1Id!, { action: 'approve', adminNote: 'conc test' }, fakeReq),
      adminApproveRefund(ref2.id, buyer1Id!, { action: 'approve', adminNote: 'conc test' }, fakeReq),
    ]);

    expect(refundAttempts.filter((r) => r.status === 'fulfilled').length).toBe(1);
    expect(refundAttempts.filter((r) => r.status === 'rejected').length).toBe(1);

    // Reconciliation check on our isolated seller account must be balanced
    const report = await generateFinancialReconciliationReport();
    const sellerAcct = report.accounts.find((a) => a.sellerId === sellerId);
    expect(sellerAcct).toBeDefined();
    expect(sellerAcct!.balanced).toBe(true);
  });

  it('hides suspended seller products from public catalog and blocks cart additions', async () => {
    expect(sellerId).not.toBeNull();
    expect(productId).not.toBeNull();

    await db.update(sellers).set({ status: 'suspended' }).where(eq(sellers.id, sellerId!));

    const listRes = await request(app)
      .get('/api/v1/products')
      .query({ search: `conc-prod-${runId}` });
    expect(listRes.status).toBe(200);
    expect(
      (listRes.body.data.products as Array<{ id: number }>).some((item) => item.id === productId),
    ).toBe(false);

    const loginRes = await request(app).post('/api/v1/auth/login').send({
      email: `conc.b1.${runId}@example.com`,
      password: 'StrongPassword#2026',
    });
    expect(loginRes.status).toBe(200);
    const token: string = loginRes.body.data.sessionToken;

    const cartBlocked = await request(app)
      .post('/api/v1/cart')
      .set('Authorization', `Bearer ${token}`)
      .send({ productId, quantity: 1 });
    expect(cartBlocked.status).toBe(400);
    expect(cartBlocked.body.error.code).toBe('SELLER_UNAVAILABLE');
  });

  it('enforces RBAC and honest provider reporting on new endpoints', async () => {
    const loginRes = await request(app).post('/api/v1/auth/login').send({
      email: `conc.b1.${runId}@example.com`,
      password: 'StrongPassword#2026',
    });
    const token: string = loginRes.body.data.sessionToken;

    // Customer must be denied on admin/financial endpoints
    const [reconRes, exportRes, jobsRes, expireRes, assetsRes, restrictRes] = await Promise.all([
      request(app).get('/api/v1/ledger/reconciliation').set('Authorization', `Bearer ${token}`),
      request(app).get('/api/v1/ledger/export.csv').set('Authorization', `Bearer ${token}`),
      request(app).get('/api/v1/admin/jobs/status').set('Authorization', `Bearer ${token}`),
      request(app).post('/api/v1/admin/jobs/expire-unpaid-orders').set('Authorization', `Bearer ${token}`),
      request(app).get('/api/v1/admin/assets').set('Authorization', `Bearer ${token}`),
      request(app)
        .post(`/api/v1/sellers/${sellerId}/restrictions`)
        .set('Authorization', `Bearer ${token}`)
        .send({ action: 'suspend', reason: 'غیرمجاز' }),
    ]);

    expect(reconRes.status).toBe(403);
    expect(exportRes.status).toBe(403);
    expect(jobsRes.status).toBe(403);
    expect(expireRes.status).toBe(403);
    expect(assetsRes.status).toBe(403);
    expect(restrictRes.status).toBe(403);

    // Unauthenticated notifications must return 401
    const unauthNotif = await request(app).get('/api/v1/notifications');
    expect(unauthNotif.status).toBe(401);

    // The legacy bank adapter may be configured, but checkout must remain
    // disabled under the current USD/USDT-only policy.
    const paymentProviderStatus = await request(app).get('/api/v1/payments/provider-status');
    expect(paymentProviderStatus.status).toBe(200);
    expect(paymentProviderStatus.body.data.checkoutEnabled).toBe(false);
    expect(paymentProviderStatus.body.data.disabledReason).toBe('IRR_CHECKOUT_DISABLED_USDT_ESCROW_NOT_CONFIGURED');

    const [legacyOrder] = await db.insert(orders).values({
      orderNumber: `RDM-LEGACY-${runId}`,
      buyerId: buyer1Id!,
      status: 'pending_payment',
      paymentStatus: 'unpaid',
      subtotalIrr: 1000,
      totalIrr: 1000,
      idempotencyKey: `conc_legacy_payment_${runId}`,
    }).returning();
    createdOrderIds.push(legacyOrder.id);

    const legacyPaymentAttempt = await request(app)
      .post('/api/v1/payments/initiate')
      .set('Authorization', `Bearer ${token}`)
      .send({ orderId: legacyOrder.id, idempotencyKey: `conc_legacy_payment_attempt_${runId}` });
    expect(legacyPaymentAttempt.status).toBe(503);
    expect(legacyPaymentAttempt.body.error.code).toBe('IRR_CHECKOUT_DISABLED');
    const [paymentReservation] = await db.select({ id: paymentTransactions.id })
      .from(paymentTransactions)
      .where(eq(paymentTransactions.orderId, legacyOrder.id)).limit(1);
    expect(paymentReservation).toBeUndefined();

    // Authenticated notifications preferences & honest provider status
    const statusRes = await request(app)
      .get('/api/v1/notifications/status')
      .set('Authorization', `Bearer ${token}`);
    expect(statusRes.status).toBe(200);
    expect(typeof statusRes.body.data.emailConfigured).toBe('boolean');
    expect(typeof statusRes.body.data.smsConfigured).toBe('boolean');

    const patchPref = await request(app)
      .patch('/api/v1/notifications/preferences')
      .set('Authorization', `Bearer ${token}`)
      .send({ emailOrderUpdates: false, smsOrderUpdates: false, inAppEnabled: true });
    expect(patchPref.status).toBe(200);
    expect(patchPref.body.data.preferences.emailOrderUpdates).toBe(false);
  });
});
