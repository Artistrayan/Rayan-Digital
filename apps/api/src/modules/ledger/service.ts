import crypto from 'node:crypto';
import { desc, eq, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { appConfig } from '../../../../../packages/config/index.ts';
import {
  db,
  ledgerEntries,
  orderItems,
  orders,
  paymentTransactions,
  payoutRequests,
  sellers,
} from '../../../../../packages/database/index.ts';
import { recordAuditLog } from '../../core/audit.ts';
import { AppError } from '../../core/errors.ts';

export type LedgerTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

type LedgerAccountLock = {
  accountScope: 'platform' | 'seller';
  sellerId: number | null;
};

async function lockLedgerAccountsInTx(
  tx: LedgerTx,
  accounts: LedgerAccountLock[],
): Promise<void> {
  const keys = [...new Set(accounts.map((account) =>
    account.accountScope === 'platform' ? 'ledger:platform' : `ledger:seller:${account.sellerId}`,
  ))].sort();

  for (const key of keys) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`,
    );
  }
}

export function calculateOrderItemFinancials(params: {
  unitPriceIrr: number;
  quantity: number;
  commissionBps: number;
  isPlatformOwned: boolean;
}): {
  lineTotalIrr: number;
  commissionBps: number;
  commissionAmountIrr: number;
  sellerNetAmountIrr: number;
} {
  const lineTotalIrr = params.unitPriceIrr * params.quantity;
  if (params.isPlatformOwned) {
    return {
      lineTotalIrr,
      commissionBps: 0,
      commissionAmountIrr: lineTotalIrr,
      sellerNetAmountIrr: 0,
    };
  }
  const bps = Math.max(0, Math.min(10000, params.commissionBps));
  const commissionAmountIrr = Math.floor((lineTotalIrr * bps) / 10000);
  const sellerNetAmountIrr = lineTotalIrr - commissionAmountIrr;
  return {
    lineTotalIrr,
    commissionBps: bps,
    commissionAmountIrr,
    sellerNetAmountIrr,
  };
}

async function getLatestBalanceInTx(
  tx: LedgerTx,
  accountScope: 'platform' | 'seller',
  sellerId: number | null,
): Promise<number> {
  const condition =
    accountScope === 'seller' && sellerId !== null
      ? eq(ledgerEntries.sellerId, sellerId)
      : eq(ledgerEntries.accountScope, 'platform');

  const [row] = await tx
    .select({
      credits: sql<string>`COALESCE(SUM(CASE WHEN ${ledgerEntries.direction} = 'credit' THEN ${ledgerEntries.amountIrr} ELSE 0 END), 0)`,
      debits: sql<string>`COALESCE(SUM(CASE WHEN ${ledgerEntries.direction} = 'debit' THEN ${ledgerEntries.amountIrr} ELSE 0 END), 0)`,
    })
    .from(ledgerEntries)
    .where(condition);

  return Number(row?.credits || 0) - Number(row?.debits || 0);
}

export async function appendImmutableLedgerEntry(
  tx: LedgerTx,
  input: {
    sellerId: number | null;
    accountScope: 'platform' | 'seller';
    entryType: string;
    direction: 'credit' | 'debit';
    amountIrr: number;
    orderId?: number | null;
    orderItemId?: number | null;
    payoutRequestId?: number | null;
    idempotencyKey: string;
    description: string;
    metadata?: Record<string, unknown>;
  },
 ) {
  await lockLedgerAccountsInTx(tx, [{
    accountScope: input.accountScope,
    sellerId: input.sellerId,
  }]);

  const existing = await tx
    .select()
    .from(ledgerEntries)
    .where(eq(ledgerEntries.idempotencyKey, input.idempotencyKey))
    .limit(1);

  if (existing.length > 0) {
    const prior = existing[0];
    const sameOperation =
      prior.accountScope === input.accountScope &&
      prior.sellerId === input.sellerId &&
      prior.entryType === input.entryType &&
      prior.direction === input.direction &&
      prior.amountIrr === input.amountIrr &&
      prior.orderId === (input.orderId ?? null) &&
      prior.orderItemId === (input.orderItemId ?? null) &&
      prior.payoutRequestId === (input.payoutRequestId ?? null);

    if (!sameOperation) {
      throw new AppError(
        409,
        'LEDGER_IDEMPOTENCY_CONFLICT',
        'کلید تکرار دفترکل با عملیات مالی متفاوتی استفاده شده است.',
      );
    }
    return prior;
  }

  const currentBalance = await getLatestBalanceInTx(tx, input.accountScope, input.sellerId);
  const nextBalance =
    input.direction === 'credit'
      ? currentBalance + input.amountIrr
      : currentBalance - input.amountIrr;

  const entryNumber = `LDG-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

  const [created] = await tx
    .insert(ledgerEntries)
    .values({
      entryNumber,
      sellerId: input.sellerId,
      accountScope: input.accountScope,
      entryType: input.entryType,
      direction: input.direction,
      amountIrr: input.amountIrr,
      balanceAfterIrr: nextBalance,
      orderId: input.orderId ?? null,
      orderItemId: input.orderItemId ?? null,
      payoutRequestId: input.payoutRequestId ?? null,
      idempotencyKey: input.idempotencyKey,
      description: input.description,
      metadata: input.metadata ?? {},
    })
    .returning();

  return created;
}

export async function recordOrderSettlementInLedger(
  tx: LedgerTx,
  params: {
    orderId: number;
    orderNumber: string;
    items: Array<{
      id: number;
      sellerId: number | null;
      isPlatformOwned: boolean;
      lineTotalIrr: number;
      commissionAmountIrr: number;
      sellerNetAmountIrr: number;
    }>;
  },
): Promise<void> {
  await lockLedgerAccountsInTx(tx, [
    { accountScope: 'platform', sellerId: null },
    ...params.items
      .filter((item) => !item.isPlatformOwned && item.sellerId !== null)
      .map((item) => ({ accountScope: 'seller' as const, sellerId: item.sellerId })),
  ]);

  for (const item of params.items) {
    if (item.isPlatformOwned || !item.sellerId) {
      await appendImmutableLedgerEntry(tx, {
        sellerId: null,
        accountScope: 'platform',
        entryType: 'order_gross_credit',
        direction: 'credit',
        amountIrr: item.lineTotalIrr,
        orderId: params.orderId,
        orderItemId: item.id,
        idempotencyKey: `order:${params.orderId}:item:${item.id}:platform_direct`,
        description: `فروش مستقیم فروشگاه پلتفرم در سفارش ${params.orderNumber}`,
      });
    } else {
      if (item.commissionAmountIrr > 0) {
        await appendImmutableLedgerEntry(tx, {
          sellerId: null,
          accountScope: 'platform',
          entryType: 'order_gross_credit',
          direction: 'credit',
          amountIrr: item.commissionAmountIrr,
          orderId: params.orderId,
          orderItemId: item.id,
          idempotencyKey: `order:${params.orderId}:item:${item.id}:commission`,
          description: `کمیسیون پلتفرم از سفارش ${params.orderNumber}`,
        });
      }
      if (item.sellerNetAmountIrr > 0) {
        await appendImmutableLedgerEntry(tx, {
          sellerId: item.sellerId,
          accountScope: 'seller',
          entryType: 'seller_net_credit',
          direction: 'credit',
          amountIrr: item.sellerNetAmountIrr,
          orderId: params.orderId,
          orderItemId: item.id,
          idempotencyKey: `order:${params.orderId}:item:${item.id}:seller_net`,
          description: `سهم خالص فروشنده از سفارش ${params.orderNumber}`,
        });
      }
    }
  }
}

export async function recordRefundReversalInLedger(
  tx: LedgerTx,
  params: {
    orderId: number;
    orderNumber: string;
    items: Array<{
      id: number;
      sellerId: number | null;
      isPlatformOwned: boolean;
      lineTotalIrr: number;
      commissionAmountIrr: number;
      sellerNetAmountIrr: number;
    }>;
  },
): Promise<void> {
  await lockLedgerAccountsInTx(tx, [
    { accountScope: 'platform', sellerId: null },
    ...params.items
      .filter((item) => !item.isPlatformOwned && item.sellerId !== null)
      .map((item) => ({ accountScope: 'seller' as const, sellerId: item.sellerId })),
  ]);

  for (const item of params.items) {
    if (item.isPlatformOwned || !item.sellerId) {
      await appendImmutableLedgerEntry(tx, {
        sellerId: null,
        accountScope: 'platform',
        entryType: 'refund_debit',
        direction: 'debit',
        amountIrr: item.lineTotalIrr,
        orderId: params.orderId,
        orderItemId: item.id,
        idempotencyKey: `refund:${params.orderId}:item:${item.id}:platform_direct`,
        description: `بازپرداخت سفارش مستقیم ${params.orderNumber}`,
      });
    } else {
      if (item.commissionAmountIrr > 0) {
        await appendImmutableLedgerEntry(tx, {
          sellerId: null,
          accountScope: 'platform',
          entryType: 'refund_debit',
          direction: 'debit',
          amountIrr: item.commissionAmountIrr,
          orderId: params.orderId,
          orderItemId: item.id,
          idempotencyKey: `refund:${params.orderId}:item:${item.id}:commission`,
          description: `برگشت کمیسیون پلتفرم بابت بازپرداخت ${params.orderNumber}`,
        });
      }
      if (item.sellerNetAmountIrr > 0) {
        await appendImmutableLedgerEntry(tx, {
          sellerId: item.sellerId,
          accountScope: 'seller',
          entryType: 'refund_debit',
          direction: 'debit',
          amountIrr: item.sellerNetAmountIrr,
          orderId: params.orderId,
          orderItemId: item.id,
          idempotencyKey: `refund:${params.orderId}:item:${item.id}:seller_net`,
          description: `کسر از موجودی فروشنده بابت بازپرداخت ${params.orderNumber}`,
        });
      }
    }
  }
}

export function computePartialRefundSplit(params: {
  lineTotalIrr: number;
  commissionAmountIrr: number;
  sellerNetAmountIrr: number;
  refundedAmountIrr: number;
  refundAmountIrr: number;
}): { platformReversalIrr: number; sellerReversalIrr: number } {
  const lineTotal = Math.max(1, params.lineTotalIrr);
  const clampedRefund = Math.max(0, Math.min(params.refundAmountIrr, Math.max(0, lineTotal - params.refundedAmountIrr)));
  const priorCommissionReversed = Math.floor((params.commissionAmountIrr * params.refundedAmountIrr) / lineTotal);
  const nextRefundedTotal = params.refundedAmountIrr + clampedRefund;
  const targetCommissionReversed =
    nextRefundedTotal >= lineTotal
      ? params.commissionAmountIrr
      : Math.floor((params.commissionAmountIrr * nextRefundedTotal) / lineTotal);

  const rawCommissionPart = targetCommissionReversed - priorCommissionReversed;
  const clampedCommission = Math.min(clampedRefund, Math.max(0, rawCommissionPart));
  const sellerPart = clampedRefund - clampedCommission;

  return {
    platformReversalIrr: clampedCommission,
    sellerReversalIrr: sellerPart,
  };
}

export async function recordPartialRefundReversalInLedger(
  tx: LedgerTx,
  params: {
    refundId: number;
    orderId: number;
    orderNumber: string;
    item: {
      id: number;
      sellerId: number | null;
      isPlatformOwned: boolean;
      lineTotalIrr: number;
      commissionAmountIrr: number;
      sellerNetAmountIrr: number;
      refundedAmountIrr: number;
    };
    refundAmountIrr: number;
  },
): Promise<{ platformReversalIrr: number; sellerReversalIrr: number }> {
  const accounts: LedgerAccountLock[] = [{ accountScope: 'platform', sellerId: null }];
  if (!params.item.isPlatformOwned && params.item.sellerId !== null) {
    accounts.push({ accountScope: 'seller', sellerId: params.item.sellerId });
  }
  await lockLedgerAccountsInTx(tx, accounts);

  if (params.item.isPlatformOwned || !params.item.sellerId) {
    await appendImmutableLedgerEntry(tx, {
      sellerId: null,
      accountScope: 'platform',
      entryType: 'refund_debit',
      direction: 'debit',
      amountIrr: params.refundAmountIrr,
      orderId: params.orderId,
      orderItemId: params.item.id,
      idempotencyKey: `partial_refund:${params.refundId}:item:${params.item.id}:platform_direct`,
      description: `بازپرداخت جزئی سفارش مستقیم ${params.orderNumber}`,
    });
    return { platformReversalIrr: params.refundAmountIrr, sellerReversalIrr: 0 };
  }

  // Cumulative proportional integer split guaranteeing zero rounding drift
  const { platformReversalIrr: clampedCommission, sellerReversalIrr: sellerPart } =
    computePartialRefundSplit({
      lineTotalIrr: params.item.lineTotalIrr,
      commissionAmountIrr: params.item.commissionAmountIrr,
      sellerNetAmountIrr: params.item.sellerNetAmountIrr,
      refundedAmountIrr: params.item.refundedAmountIrr,
      refundAmountIrr: params.refundAmountIrr,
    });

  if (clampedCommission > 0) {
    await appendImmutableLedgerEntry(tx, {
      sellerId: null,
      accountScope: 'platform',
      entryType: 'refund_debit',
      direction: 'debit',
      amountIrr: clampedCommission,
      orderId: params.orderId,
      orderItemId: params.item.id,
      idempotencyKey: `partial_refund:${params.refundId}:item:${params.item.id}:commission`,
      description: `برگشت جزئی کمیسیون پلتفرم بابت بازپرداخت ${params.orderNumber}`,
    });
  }
  if (sellerPart > 0) {
    await appendImmutableLedgerEntry(tx, {
      sellerId: params.item.sellerId,
      accountScope: 'seller',
      entryType: 'refund_debit',
      direction: 'debit',
      amountIrr: sellerPart,
      orderId: params.orderId,
      orderItemId: params.item.id,
      idempotencyKey: `partial_refund:${params.refundId}:item:${params.item.id}:seller_net`,
      description: `کسر جزئی از موجودی فروشنده بابت بازپرداخت ${params.orderNumber}`,
    });
  }

  return { platformReversalIrr: clampedCommission, sellerReversalIrr: sellerPart };
}

export async function createSellerPayoutRequest(
  userId: number,
  input: { amountIrr: number; idempotencyKey: string },
  req: Request,
) {
  // Legacy payout requests are IRR/bank-account based. The current marketplace
  // policy is USD-priced with USDT/TRC20 settlement through an independent escrow
  // rail, which is not configured. Never create a misleading or withdrawable
  // legacy request while that rail is unavailable.
  throw new AppError(
    503,
    'USDT_PAYOUT_RAIL_NOT_CONFIGURED',
    'درخواست برداشت تا اتصال و تأیید مسیر امن تسویه USDT روی TRON غیرفعال است؛ هیچ برداشت ریالی یا بانکی ثبت نمی‌شود.',
  );
  const [seller] = await db.select().from(sellers).where(eq(sellers.userId, userId)).limit(1);
  if (!seller || seller.status !== 'approved') {
    throw new AppError(403, 'SELLER_NOT_APPROVED', 'فقط فروشندگان تأییدشده مجاز به ثبت درخواست تسویه هستند.');
  }

  if (input.amountIrr < appConfig.minPayoutAmountIrr) {
    throw new AppError(
      400,
      'MIN_PAYOUT_NOT_MET',
      `حداقل مبلغ درخواست تسویه ${new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(appConfig.minPayoutAmountIrr / 100)} است.`,
    );
  }

  const existingIdem = await db
    .select()
    .from(payoutRequests)
    .where(eq(payoutRequests.idempotencyKey, input.idempotencyKey))
    .limit(1);

  if (existingIdem.length > 0) {
    if (existingIdem[0].sellerId !== seller.id || existingIdem[0].requestedBy !== userId) {
      throw new AppError(
        409,
        'IDEMPOTENCY_KEY_CONFLICT',
        'این کلید تسویه قبلاً توسط حساب یا فروشگاه دیگری استفاده شده است.',
      );
    }
    return existingIdem[0];
  }

  const payoutResult = await db.transaction(async (tx) => {
    // Serialize this idempotency key globally before taking the seller lock.
    // The same key may be raced by two different sellers, so a seller-row lock
    // alone would not protect the globally unique key.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`payout-idempotency:${input.idempotencyKey}`}, 0))`,
    );

    // Serialize payout balance checks and idempotency retries for this seller.
    const [lockedSeller] = await tx
      .select({ id: sellers.id })
      .from(sellers)
      .where(eq(sellers.id, seller.id))
      .for('update');

    if (!lockedSeller) {
      throw new AppError(404, 'SELLER_NOT_FOUND', 'فروشنده یافت نشد.');
    }

    // The preflight idempotency lookup above is only a fast path. Recheck
    // after acquiring the seller lock so concurrent requests using the same
    // key return the first committed payout instead of racing into a unique
    // constraint error or creating a second hold.
    const [existingInTx] = await tx
      .select()
      .from(payoutRequests)
      .where(eq(payoutRequests.idempotencyKey, input.idempotencyKey))
      .limit(1);

    if (existingInTx) {
      if (existingInTx.sellerId !== seller.id || existingInTx.requestedBy !== userId) {
        throw new AppError(
          409,
          'IDEMPOTENCY_KEY_CONFLICT',
          'این کلید تسویه قبلاً توسط حساب یا فروشگاه دیگری استفاده شده است.',
        );
      }
      return { payout: existingInTx, created: false };
    }

    // Use the same account lock as sales and refund ledger writes before
    // calculating the spendable balance.
    await lockLedgerAccountsInTx(tx, [{ accountScope: 'seller', sellerId: seller.id }]);
    const balance = await getLatestBalanceInTx(tx, 'seller', seller.id);
    if (balance < input.amountIrr) {
      throw new AppError(400, 'INSUFFICIENT_BALANCE', 'موجودی قابل تسویه شما کافی نیست.');
    }

    const [created] = await tx
      .insert(payoutRequests)
      .values({
        sellerId: seller.id,
        requestedBy: userId,
        amountIrr: input.amountIrr,
        currencyCode: 'IRR',
        amountMinor: input.amountIrr,
        settlementCurrencyCode: 'IRR',
        settlementAmountMinor: String(input.amountIrr),
        shebaSnapshot: seller.shebaNumber,
        status: 'pending',
        idempotencyKey: input.idempotencyKey,
      })
      .returning();

    await appendImmutableLedgerEntry(tx, {
      sellerId: seller.id,
      accountScope: 'seller',
      entryType: 'payout_hold_debit',
      direction: 'debit',
      amountIrr: input.amountIrr,
      payoutRequestId: created.id,
      idempotencyKey: `payout_hold:${created.id}`,
      description: `مسدودسازی مبلغ برای درخواست تسویه #${created.id}`,
    });

    return { payout: created, created: true };
  });

  if (payoutResult.created) {
    await recordAuditLog({
      actorUserId: userId,
      action: 'payout.requested',
      targetType: 'payout_request',
      targetId: payoutResult.payout.id,
      metadata: { amountIrr: payoutResult.payout.amountIrr, sellerId: seller.id },
      req,
    });
  }

  return payoutResult.payout;
}

export async function adminReviewPayoutRequest(
  payoutId: number,
  reviewerId: number,
  input: {
    action: 'approve_and_settle' | 'reject';
    bankReference?: string;
    adminNote?: string;
  },
  req: Request,
) {
  if (input.action === 'approve_and_settle') {
    throw new AppError(
      409,
      'VERIFIED_CHAIN_PAYOUT_REQUIRED',
      'تأیید مدیر به‌تنهایی اثبات انتقال وجه نیست. تسویه فقط پس از انتقال واقعی USDT و تأیید مستقل تراکنش زنجیره مجاز خواهد بود.',
    );
  }
  const result = await db.transaction(async (tx) => {
    const [payout] = await tx
      .select()
      .from(payoutRequests)
      .where(eq(payoutRequests.id, payoutId))
      .limit(1)
      .for('update');

    if (!payout) {
      throw new AppError(404, 'PAYOUT_NOT_FOUND', 'درخواست تسویه یافت نشد.');
    }
    if (payout.status !== 'pending') {
      throw new AppError(409, 'PAYOUT_ALREADY_PROCESSED', 'این درخواست تسویه قبلاً پردازش شده است.');
    }

    if (input.action === 'reject') {
      const [updated] = await tx
        .update(payoutRequests)
        .set({
          status: 'rejected',
          adminNote: input.adminNote ?? null,
          reviewedBy: reviewerId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(payoutRequests.id, payoutId))
        .returning();

      await appendImmutableLedgerEntry(tx, {
        sellerId: payout.sellerId,
        accountScope: 'seller',
        entryType: 'payout_released_credit',
        direction: 'credit',
        amountIrr: payout.amountIrr,
        payoutRequestId: payout.id,
        idempotencyKey: `payout_release:${payout.id}`,
        description: `بازگشت مبلغ مسدودی بابت رد درخواست تسویه #${payout.id}`,
      });

      return updated;
    }

    if (!input.bankReference || input.bankReference.trim().length < 4) {
      throw new AppError(400, 'BANK_REFERENCE_REQUIRED', 'شماره پیگیری بانکی برای تسویه الزامی است.');
    }

    const [updated] = await tx
      .update(payoutRequests)
      .set({
        status: 'settled',
        bankReference: input.bankReference.trim(),
        adminNote: input.adminNote ?? null,
        reviewedBy: reviewerId,
        reviewedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(payoutRequests.id, payoutId))
      .returning();

    return updated;
  });

  await recordAuditLog({
    actorUserId: reviewerId,
    action: `payout.${input.action}`,
    targetType: 'payout_request',
    targetId: payoutId,
    metadata: { bankReference: input.bankReference },
    req,
  });

  return result;
}

export async function listAllLedgerEntries(limit = 100) {
  return db
    .select()
    .from(ledgerEntries)
    .orderBy(desc(ledgerEntries.createdAt))
    .limit(Math.min(500, Math.max(1, limit)));
}

export async function generateFinancialReconciliationReport() {
  const [ledgerAggRows, allSellers, orderTotals, duplicatePaymentsRow, payoutsByStatus] = await Promise.all([
    db
      .select({
        accountScope: ledgerEntries.accountScope,
        sellerId: ledgerEntries.sellerId,
        credits: sql<string>`COALESCE(SUM(CASE WHEN ${ledgerEntries.direction} = 'credit' THEN ${ledgerEntries.amountIrr} ELSE 0 END), 0)`,
        debits: sql<string>`COALESCE(SUM(CASE WHEN ${ledgerEntries.direction} = 'debit' THEN ${ledgerEntries.amountIrr} ELSE 0 END), 0)`,
        entryCount: sql<string>`count(*)`,
        latestId: sql<string>`MAX(${ledgerEntries.id})`,
      })
      .from(ledgerEntries)
      .groupBy(ledgerEntries.accountScope, ledgerEntries.sellerId),
    db.select({ id: sellers.id, shopName: sellers.shopName, shopSlug: sellers.shopSlug }).from(sellers),
    db
      .select({
        grossVerifiedIrr: sql<string>`COALESCE(SUM(CASE WHEN ${orders.paymentStatus} IN ('verified', 'refunded') THEN ${orderItems.lineTotalIrr} ELSE 0 END), 0)`,
        commissionVerifiedIrr: sql<string>`COALESCE(SUM(CASE WHEN ${orders.paymentStatus} IN ('verified', 'refunded') THEN ${orderItems.commissionAmountIrr} ELSE 0 END), 0)`,
        sellerNetVerifiedIrr: sql<string>`COALESCE(SUM(CASE WHEN ${orders.paymentStatus} IN ('verified', 'refunded') THEN ${orderItems.sellerNetAmountIrr} ELSE 0 END), 0)`,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id)),
    db
      .select({
        count: sql<string>`count(*)`,
        totalIrr: sql<string>`COALESCE(SUM(${paymentTransactions.amountIrr}), 0)`,
      })
      .from(paymentTransactions)
      .where(eq(paymentTransactions.status, 'duplicate_paid')),
    db
      .select({
        status: payoutRequests.status,
        count: sql<string>`count(*)`,
        totalIrr: sql<string>`COALESCE(SUM(${payoutRequests.amountIrr}), 0)`,
      })
      .from(payoutRequests)
      .groupBy(payoutRequests.status),
  ]);

  const sellerMap = new Map(allSellers.map((s) => [s.id, s]));
  const discrepancies: Array<{ account: string; computedBalanceIrr: number; latestBalanceAfterIrr: number; diffIrr: number }> = [];
  const accounts = [];

  for (const row of ledgerAggRows) {
    const credits = Number(row.credits);
    const debits = Number(row.debits);
    const computedBalanceIrr = credits - debits;
    const latestId = Number(row.latestId);
    const [latestEntry] = latestId
      ? await db
          .select({ balanceAfterIrr: ledgerEntries.balanceAfterIrr })
          .from(ledgerEntries)
          .where(eq(ledgerEntries.id, latestId))
          .limit(1)
      : [];
    const latestBalanceAfterIrr = latestEntry ? Number(latestEntry.balanceAfterIrr) : 0;
    const diffIrr = computedBalanceIrr - latestBalanceAfterIrr;
    const label =
      row.accountScope === 'platform'
        ? 'platform'
        : `seller:${row.sellerId} (${sellerMap.get(row.sellerId || -1)?.shopName || 'unknown'})`;

    if (diffIrr !== 0) {
      discrepancies.push({ account: label, computedBalanceIrr, latestBalanceAfterIrr, diffIrr });
    }

    accounts.push({
      accountScope: row.accountScope,
      sellerId: row.sellerId,
      label,
      creditsIrr: credits,
      debitsIrr: debits,
      computedBalanceIrr,
      latestBalanceAfterIrr,
      balanced: diffIrr === 0,
      entryCount: Number(row.entryCount),
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    healthy: discrepancies.length === 0,
    discrepancies,
    accounts,
    orderTotals: {
      grossVerifiedIrr: Number(orderTotals[0]?.grossVerifiedIrr || 0),
      commissionVerifiedIrr: Number(orderTotals[0]?.commissionVerifiedIrr || 0),
      sellerNetVerifiedIrr: Number(orderTotals[0]?.sellerNetVerifiedIrr || 0),
    },
    duplicatePayments: {
      count: Number(duplicatePaymentsRow[0]?.count || 0),
      totalIrr: Number(duplicatePaymentsRow[0]?.totalIrr || 0),
    },
    payoutsByStatus: payoutsByStatus.map((p) => ({
      status: p.status,
      count: Number(p.count),
      totalIrr: Number(p.totalIrr),
    })),
  };
}
