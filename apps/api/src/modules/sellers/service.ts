import { and, desc, eq, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { appConfig } from '../../../../../packages/config/index.ts';
import {
  db,
  ledgerEntries,
  orderItems,
  orders,
  products,
  productReviews,
  sellers,
  users,
} from '../../../../../packages/database/index.ts';
import { recordAuditLog } from '../../core/audit.ts';
import { AppError } from '../../core/errors.ts';
import { assignRoleToUser } from '../rbac/service.ts';

export async function applyAsSeller(
  userId: number,
  input: {
    shopName: string;
    shopSlug: string;
    description: string;
    nationalId: string;
    shebaNumber?: string;
    supportPhone: string;
  },
  req: Request,
) {
  const existing = await db
    .select()
    .from(sellers)
    .where(eq(sellers.userId, userId))
    .limit(1);

  if (existing.length > 0) {
    throw new AppError(409, 'SELLER_ALREADY_APPLIED', 'درخواست فروشندگی شما قبلاً ثبت شده است.');
  }

  const slugExists = await db
    .select({ id: sellers.id })
    .from(sellers)
    .where(eq(sellers.shopSlug, input.shopSlug))
    .limit(1);

  if (slugExists.length > 0) {
    throw new AppError(409, 'SHOP_SLUG_TAKEN', 'این شناسه فروشگاه قبلاً انتخاب شده است.');
  }

  const [created] = await db
    .insert(sellers)
    .values({
      userId,
      shopName: input.shopName,
      shopSlug: input.shopSlug,
      description: input.description,
      nationalId: input.nationalId,
      shebaNumber: input.shebaNumber || null,
      supportPhone: input.supportPhone,
      kycStatus: 'submitted',
      status: 'pending_review',
      commissionBps: appConfig.defaultCommissionBps,
    })
    .returning();

  await recordAuditLog({
    actorUserId: userId,
    action: 'seller.application_submitted',
    targetType: 'seller',
    targetId: created.id,
    metadata: { shopSlug: created.shopSlug },
    req,
  });

  return created;
}

export async function reviewSellerApplication(
  sellerId: number,
  reviewerId: number,
  input: {
    action: 'approve' | 'reject' | 'suspend' | 'activate';
    kycStatus?: 'verified' | 'rejected';
    commissionBps?: number;
    reviewNote?: string;
  },
  req: Request,
) {
  const [seller] = await db.select().from(sellers).where(eq(sellers.id, sellerId)).limit(1);
  if (!seller) {
    throw new AppError(404, 'SELLER_NOT_FOUND', 'فروشنده مورد نظر یافت نشد.');
  }

  const nextStatus =
    input.action === 'approve' || input.action === 'activate'
      ? 'approved'
      : input.action === 'reject'
        ? 'rejected'
        : 'suspended';

  const nextKyc =
    input.kycStatus ||
    (input.action === 'approve' ? 'verified' : input.action === 'reject' ? 'rejected' : seller.kycStatus);

  const [updated] = await db
    .update(sellers)
    .set({
      status: nextStatus,
      kycStatus: nextKyc,
      ...(input.commissionBps !== undefined ? { commissionBps: input.commissionBps } : {}),
      ...(input.reviewNote !== undefined ? { reviewNote: input.reviewNote } : {}),
      reviewedBy: reviewerId,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(sellers.id, sellerId))
    .returning();

  if (nextStatus === 'approved') {
    const [owner] = await db.select().from(users).where(eq(users.id, seller.userId)).limit(1);
    if (owner && owner.roleCode === 'customer') {
      await assignRoleToUser(seller.userId, 'seller', reviewerId);
    }
  }

  await recordAuditLog({
    actorUserId: reviewerId,
    action: `seller.${input.action}`,
    targetType: 'seller',
    targetId: sellerId,
    metadata: { nextStatus, nextKyc, reviewNote: input.reviewNote },
    req,
  });

  return updated;
}

export async function getPublicSellerShop(shopSlug: string) {
  const [seller] = await db
    .select({
      id: sellers.id,
      shopName: sellers.shopName,
      shopSlug: sellers.shopSlug,
      description: sellers.description,
      isPlatformStore: sellers.isPlatformStore,
      kycStatus: sellers.kycStatus,
      status: sellers.status,
      createdAt: sellers.createdAt,
    })
    .from(sellers)
    .where(eq(sellers.shopSlug, shopSlug))
    .limit(1);

  if (!seller || seller.status !== 'approved') {
    throw new AppError(404, 'SHOP_NOT_FOUND', 'فروشگاه مورد نظر یافت نشد.');
  }

  const shopProducts = await db
    .select()
    .from(products)
    .where(eq(products.sellerId, seller.id))
    .orderBy(desc(products.createdAt));

  // Seller reputation is aggregated only from approved reviews attached to
  // paid and delivered order items; product review eligibility is enforced
  // at creation time by the products review endpoint.
  const orderRatings = db
    .select({
      orderId: orderItems.orderId,
      average: sql<string>`AVG(${productReviews.rating})`.as('order_average'),
    })
    .from(productReviews)
    .innerJoin(orderItems, eq(productReviews.orderItemId, orderItems.id))
    .where(and(
      eq(orderItems.sellerId, seller.id),
      eq(productReviews.status, 'approved'),
    ))
    .groupBy(orderItems.orderId)
    .as('seller_order_ratings');

  const [rating] = await db
    .select({
      count: sql<string>`count(*)`,
      average: sql<string>`COALESCE(AVG(${orderRatings.average}), 0)`,
    })
    .from(orderRatings);

  return {
    shop: {
      ...seller,
      ratingCount: Number(rating?.count || 0),
      averageRating: Number(Number(rating?.average || 0).toFixed(2)),
    },
    products: shopProducts.filter((p) => p.status === 'approved'),
  };
}

export async function getSellerBalanceIrr(sellerId: number): Promise<number> {
  const [row] = await db
    .select({
      credits: sql<string>`COALESCE(SUM(CASE WHEN ${ledgerEntries.direction} = 'credit' THEN ${ledgerEntries.amountIrr} ELSE 0 END), 0)`,
      debits: sql<string>`COALESCE(SUM(CASE WHEN ${ledgerEntries.direction} = 'debit' THEN ${ledgerEntries.amountIrr} ELSE 0 END), 0)`,
    })
    .from(ledgerEntries)
    .where(eq(ledgerEntries.sellerId, sellerId));

  const credits = Number(row?.credits || 0);
  const debits = Number(row?.debits || 0);
  return credits - debits;
}

export async function getSellerEarningsAndOrders(sellerId: number) {
  const balanceIrr = await getSellerBalanceIrr(sellerId);

  const items = await db
    .select({
      orderItem: orderItems,
      orderNumber: orders.orderNumber,
      orderStatus: orders.status,
      paymentStatus: orders.paymentStatus,
      orderCreatedAt: orders.createdAt,
    })
    .from(orderItems)
    .innerJoin(orders, eq(orderItems.orderId, orders.id))
    .where(eq(orderItems.sellerId, sellerId))
    .orderBy(desc(orderItems.createdAt));

  const ledger = await db
    .select()
    .from(ledgerEntries)
    .where(eq(ledgerEntries.sellerId, sellerId))
    .orderBy(desc(ledgerEntries.createdAt))
    .limit(50);

  return {
    availableBalanceIrr: balanceIrr,
    orders: items,
    recentLedger: ledger,
  };
}
