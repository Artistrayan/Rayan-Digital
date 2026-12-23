import { Router } from 'express';
import { desc, eq, sql } from 'drizzle-orm';
import {
  db,
  ledgerEntries,
  orderItems,
  orders,
  payoutRequests,
  sellerRestrictions,
  sellerFinancialBooks,
  sellerFinancialLedgerEntries,
  sellers,
} from '../../../../../packages/database/index.ts';
import {
  adminReviewSellerSchema,
  sellerApplySchema,
  sellerRestrictionSchema,
  sellerSettingsSchema,
} from '../../../../../packages/validation/index.ts';
import { recordAuditLog } from '../../core/audit.ts';
import { AppError, sendSuccess } from '../../core/errors.ts';
import { requireAuth, requirePermission, type ApiRequest } from '../auth/middleware.ts';
import { createUserNotification } from '../notifications/service.ts';
import {
  applyAsSeller,
  getPublicSellerShop,
  getSellerEarningsAndOrders,
  reviewSellerApplication,
} from './service.ts';

export const sellersRouter = Router();

sellersRouter.post('/apply', requireAuth, requirePermission('seller:apply'), async (req: ApiRequest, res, next) => {
  try {
    const parsed = sellerApplySchema.parse(req.body);
    const created = await applyAsSeller(req.auth!.user.id, parsed, req);
    sendSuccess(res, { seller: created }, 201);
  } catch (err) {
    next(err);
  }
});

sellersRouter.get('/me/shop', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const [seller] = await db
      .select()
      .from(sellers)
      .where(eq(sellers.userId, req.auth!.user.id))
      .limit(1);

    if (!seller) {
      sendSuccess(res, { seller: null });
      return;
    }

    const stats = await getSellerEarningsAndOrders(seller.id);
    sendSuccess(res, { seller, ...stats });
  } catch (err) {
    next(err);
  }
});

sellersRouter.get('/me/report', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const [seller] = await db
      .select()
      .from(sellers)
      .where(eq(sellers.userId, req.auth!.user.id))
      .limit(1);

    if (!seller) {
      throw new AppError(404, 'SELLER_NOT_FOUND', 'پروفایل فروشنده یافت نشد.');
    }

    const [financialBooks, recentFinancialEntries] = await Promise.all([
      db
        .select({
          id: sellerFinancialBooks.id,
          currencyCode: sellerFinancialBooks.currencyCode,
          totalInMinor: sellerFinancialBooks.totalInMinor,
          totalOutMinor: sellerFinancialBooks.totalOutMinor,
          bookBalanceMinor: sellerFinancialBooks.bookBalanceMinor,
          pendingSettlementMinor: sellerFinancialBooks.pendingSettlementMinor,
          settledIncomeMinor: sellerFinancialBooks.settledIncomeMinor,
          updatedAt: sellerFinancialBooks.updatedAt,
        })
        .from(sellerFinancialBooks)
        .where(eq(sellerFinancialBooks.sellerId, seller.id)),
      db
        .select({
          id: sellerFinancialLedgerEntries.id,
          currencyCode: sellerFinancialLedgerEntries.currencyCode,
          entryType: sellerFinancialLedgerEntries.entryType,
          direction: sellerFinancialLedgerEntries.direction,
          amountMinor: sellerFinancialLedgerEntries.amountMinor,
          description: sellerFinancialLedgerEntries.description,
          journalId: sellerFinancialLedgerEntries.journalId,
          createdAt: sellerFinancialLedgerEntries.createdAt,
        })
        .from(sellerFinancialLedgerEntries)
        .where(eq(sellerFinancialLedgerEntries.sellerId, seller.id))
        .orderBy(desc(sellerFinancialLedgerEntries.createdAt))
        .limit(50),
    ]);

    const [salesAgg, ledgerAgg, payoutAgg] = await Promise.all([
      db
        .select({
          orderItemsCount: sql<string>`count(*)`,
          grossIrr: sql<string>`COALESCE(SUM(CASE WHEN ${orders.paymentStatus} IN ('verified', 'refunded') THEN ${orderItems.lineTotalIrr} ELSE 0 END), 0)`,
          commissionIrr: sql<string>`COALESCE(SUM(CASE WHEN ${orders.paymentStatus} IN ('verified', 'refunded') THEN ${orderItems.commissionAmountIrr} ELSE 0 END), 0)`,
          netIrr: sql<string>`COALESCE(SUM(CASE WHEN ${orders.paymentStatus} IN ('verified', 'refunded') THEN ${orderItems.sellerNetAmountIrr} ELSE 0 END), 0)`,
          refundedIrr: sql<string>`COALESCE(SUM(${orderItems.refundedAmountIrr}), 0)`,
        })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(eq(orderItems.sellerId, seller.id)),
      db
        .select({
          credits: sql<string>`COALESCE(SUM(CASE WHEN ${ledgerEntries.direction} = 'credit' THEN ${ledgerEntries.amountIrr} ELSE 0 END), 0)`,
          debits: sql<string>`COALESCE(SUM(CASE WHEN ${ledgerEntries.direction} = 'debit' THEN ${ledgerEntries.amountIrr} ELSE 0 END), 0)`,
        })
        .from(ledgerEntries)
        .where(eq(ledgerEntries.sellerId, seller.id)),
      db
        .select({
          status: payoutRequests.status,
          totalIrr: sql<string>`COALESCE(SUM(${payoutRequests.amountIrr}), 0)`,
          count: sql<string>`count(*)`,
        })
        .from(payoutRequests)
        .where(eq(payoutRequests.sellerId, seller.id))
        .groupBy(payoutRequests.status),
    ]);

    const availableBalanceIrr = Number(ledgerAgg[0]?.credits || 0) - Number(ledgerAgg[0]?.debits || 0);
    const settledPayoutsIrr = Number(payoutAgg.find((p) => p.status === 'settled')?.totalIrr || 0);
    const pendingPayoutsIrr = Number(payoutAgg.find((p) => p.status === 'pending')?.totalIrr || 0);

    sendSuccess(res, {
      report: {
        commissionBps: seller.commissionBps,
        orderItemsCount: Number(salesAgg[0]?.orderItemsCount || 0),
        grossSalesIrr: Number(salesAgg[0]?.grossIrr || 0),
        totalCommissionIrr: Number(salesAgg[0]?.commissionIrr || 0),
        totalNetEarningsIrr: Number(salesAgg[0]?.netIrr || 0),
        totalRefundedIrr: Number(salesAgg[0]?.refundedIrr || 0),
        availableBalanceIrr,
        pendingPayoutsIrr,
        settledPayoutsIrr,
        // USD and USDT are reported as separate books. Only amounts actually
        // paid and journal-linked are included in settledIncomeMinor.
        financialBooks: financialBooks.map((book) => ({
          ...book,
          totalInMinor: String(book.totalInMinor),
          totalOutMinor: String(book.totalOutMinor),
          bookBalanceMinor: String(book.bookBalanceMinor),
          pendingSettlementMinor: String(book.pendingSettlementMinor),
          settledIncomeMinor: String(book.settledIncomeMinor),
        })),
        recentFinancialEntries: recentFinancialEntries.map((entry) => ({
          ...entry,
          amountMinor: String(entry.amountMinor),
        })),
      },
    });
  } catch (err) {
    next(err);
  }
});

sellersRouter.patch('/me/shop', requireAuth, requirePermission('seller:manage_shop'), async (req: ApiRequest, res, next) => {
  try {
    const parsed = sellerSettingsSchema.parse(req.body);
    const [seller] = await db
      .select()
      .from(sellers)
      .where(eq(sellers.userId, req.auth!.user.id))
      .limit(1);

    if (!seller) {
      throw new AppError(404, 'SELLER_NOT_FOUND', 'پروفایل فروشنده برای این حساب یافت نشد.');
    }

    const [updated] = await db
      .update(sellers)
      .set({
        ...(parsed.shopName !== undefined ? { shopName: parsed.shopName } : {}),
        ...(parsed.description !== undefined ? { description: parsed.description } : {}),
        ...(parsed.shebaNumber !== undefined ? { shebaNumber: parsed.shebaNumber } : {}),
        ...(parsed.usdtWalletAddress !== undefined ? {
          usdtWalletAddress: parsed.usdtWalletAddress || null,
          usdtNetworkCode: parsed.usdtWalletAddress ? (parsed.usdtNetworkCode ?? 'TRC20') : null,
        } : {}),
        ...(parsed.supportPhone !== undefined ? { supportPhone: parsed.supportPhone } : {}),
        updatedAt: new Date(),
      })
      .where(eq(sellers.id, seller.id))
      .returning();

    await recordAuditLog({
      actorUserId: req.auth!.user.id,
      action: 'seller.settings_updated',
      targetType: 'seller',
      targetId: seller.id,
      req,
    });

    sendSuccess(res, { seller: updated });
  } catch (err) {
    next(err);
  }
});

sellersRouter.get('/admin/list', requireAuth, requirePermission('admin:sellers_review'), async (_req, res, next) => {
  try {
    const list = await db.select().from(sellers).where(eq(sellers.isTestFixture, false)).orderBy(desc(sellers.createdAt));
    sendSuccess(res, { sellers: list });
  } catch (err) {
    next(err);
  }
});

sellersRouter.patch('/:id/review', requireAuth, requirePermission('admin:sellers_review'), async (req: ApiRequest, res, next) => {
  try {
    const sellerId = Number(req.params.id);
    if (!Number.isInteger(sellerId) || sellerId <= 0) {
      throw new AppError(400, 'INVALID_ID', 'شناسه فروشنده نامعتبر است.');
    }
    const parsed = adminReviewSellerSchema.parse(req.body);
    const updated = await reviewSellerApplication(sellerId, req.auth!.user.id, parsed, req);

    await createUserNotification({
      userId: updated.userId,
      eventType: `seller.${parsed.action}`,
      title: `به‌روزرسانی وضعیت فروشگاه «${updated.shopName}»`,
      body: `وضعیت جدید فروشگاه شما: ${updated.status}${parsed.reviewNote ? ` — یادداشت مدیر: ${parsed.reviewNote}` : ''}`,
      category: 'seller',
      metadata: { sellerId: updated.id, status: updated.status },
    });

    sendSuccess(res, { seller: updated });
  } catch (err) {
    next(err);
  }
});

sellersRouter.get('/:id/restrictions', requireAuth, requirePermission('admin:sellers_review'), async (req, res, next) => {
  try {
    const sellerId = Number(req.params.id);
    if (!Number.isInteger(sellerId) || sellerId <= 0) {
      throw new AppError(400, 'INVALID_ID', 'شناسه فروشنده نامعتبر است.');
    }
    const rows = await db
      .select()
      .from(sellerRestrictions)
      .where(eq(sellerRestrictions.sellerId, sellerId))
      .orderBy(desc(sellerRestrictions.createdAt));
    sendSuccess(res, { restrictions: rows });
  } catch (err) {
    next(err);
  }
});

sellersRouter.post('/:id/restrictions', requireAuth, requirePermission('admin:sellers_review'), async (req: ApiRequest, res, next) => {
  try {
    const sellerId = Number(req.params.id);
    if (!Number.isInteger(sellerId) || sellerId <= 0) {
      throw new AppError(400, 'INVALID_ID', 'شناسه فروشنده نامعتبر است.');
    }
    const parsed = sellerRestrictionSchema.parse(req.body);
    const [seller] = await db.select().from(sellers).where(eq(sellers.id, sellerId)).limit(1);
    if (!seller) {
      throw new AppError(404, 'SELLER_NOT_FOUND', 'فروشنده یافت نشد.');
    }

    const [restriction] = await db
      .insert(sellerRestrictions)
      .values({
        sellerId,
        action: parsed.action,
        reason: parsed.reason,
        imposedBy: req.auth!.user.id,
        expiresAt: parsed.expiresAt ? new Date(parsed.expiresAt) : null,
      })
      .returning();

    if (parsed.action === 'suspend') {
      await db
        .update(sellers)
        .set({ status: 'suspended', reviewNote: parsed.reason, updatedAt: new Date() })
        .where(eq(sellers.id, sellerId));
    } else if (parsed.action === 'reinstate') {
      await db
        .update(sellers)
        .set({ status: 'approved', reviewNote: parsed.reason, updatedAt: new Date() })
        .where(eq(sellers.id, sellerId));
    }

    await recordAuditLog({
      actorUserId: req.auth!.user.id,
      action: `seller.restriction.${parsed.action}`,
      targetType: 'seller',
      targetId: sellerId,
      metadata: { reason: parsed.reason },
      req,
    });

    await createUserNotification({
      userId: seller.userId,
      eventType: `seller.restriction.${parsed.action}`,
      title: `اقدام انضباطی / وضعیت فروشگاه «${seller.shopName}»`,
      body: `نوع اقدام: ${parsed.action} — دلیل: ${parsed.reason}`,
      category: 'seller',
      metadata: { sellerId, action: parsed.action },
    });

    sendSuccess(res, { restriction }, 201);
  } catch (err) {
    next(err);
  }
});

sellersRouter.get('/:slug', async (req, res, next) => {
  try {
    const data = await getPublicSellerShop(req.params.slug);
    sendSuccess(res, data);
  } catch (err) {
    next(err);
  }
});
