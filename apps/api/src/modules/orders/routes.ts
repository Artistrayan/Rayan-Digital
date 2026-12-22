import { Router } from 'express';
import { and, desc, eq, inArray, ne } from 'drizzle-orm';
import {
  cartItems,
  db,
  deliveryRecords,
  disputes,
  orderItems,
  orders,
  licenseKeys,
  orderStatusHistory,
  products,
  refundRequests,
  sellers,
} from '../../../../../packages/database/index.ts';
import {
  addToCartSchema,
  createOrderSchema,
  disputeCreateSchema,
  manualFulfillmentSubmitSchema,
  refundRequestSchema,
} from '../../../../../packages/validation/index.ts';
import { recordAuditLog } from '../../core/audit.ts';
import { encryptSensitiveText } from '../../core/crypto.ts';
import { AppError, sendSuccess } from '../../core/errors.ts';
import { requireAuth, requirePermission, type ApiRequest } from '../auth/middleware.ts';
import { createUserNotification, notifyAdmins } from '../notifications/service.ts';
import {
  createOrderFromCart,
  generateFreshDownloadLinkForBuyer,
  getOrderDetailsForUser,
} from './service.ts';

export const cartRouter = Router();
export const ordersRouter = Router();

cartRouter.get('/', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const rows = await db
      .select({
        id: cartItems.id,
        productId: cartItems.productId,
        quantity: cartItems.quantity,
        buyerNotes: cartItems.buyerNotes,
        title: products.title,
        slug: products.slug,
        priceIrr: products.priceIrr,
        priceCurrencyCode: products.priceCurrencyCode,
        priceAmountMinor: products.priceAmountMinor,
        productType: products.productType,
        deliveryType: products.deliveryType,
        status: products.status,
      })
      .from(cartItems)
      .innerJoin(products, eq(cartItems.productId, products.id))
      .where(eq(cartItems.userId, req.auth!.user.id));

    const totalByCurrency = rows.reduce((totals, row) => {
      const code = row.priceCurrencyCode as 'IRR' | 'USD';
      totals[code] = (totals[code] || 0) + row.priceAmountMinor * row.quantity;
      return totals;
    }, {} as Record<'IRR' | 'USD', number>);
    sendSuccess(res, { items: rows, totalByCurrency, hasMixedCurrency: Object.keys(totalByCurrency).length > 1 });
  } catch (err) {
    next(err);
  }
});

cartRouter.post('/', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const parsed = addToCartSchema.parse(req.body);
    const [product] = await db
      .select()
      .from(products)
      .where(eq(products.id, parsed.productId))
      .limit(1);

    if (!product || product.status !== 'approved') {
      throw new AppError(404, 'PRODUCT_NOT_AVAILABLE', 'محصول مورد نظر در دسترس نیست.');
    }

    if (!product.isPlatformOwned && product.sellerId) {
      const [seller] = await db
        .select({ status: sellers.status })
        .from(sellers)
        .where(eq(sellers.id, product.sellerId))
        .limit(1);
      if (!seller || seller.status !== 'approved') {
        throw new AppError(400, 'SELLER_UNAVAILABLE', 'فروشگاه عرضه‌کننده این محصول در حال حاضر فعال نیست.');
      }
    }

    const [saved] = await db
      .insert(cartItems)
      .values({
        userId: req.auth!.user.id,
        productId: parsed.productId,
        quantity: parsed.quantity,
        buyerNotes: parsed.buyerNotes || null,
      })
      .onConflictDoUpdate({
        target: [cartItems.userId, cartItems.productId],
        set: {
          quantity: parsed.quantity,
          buyerNotes: parsed.buyerNotes || null,
          updatedAt: new Date(),
        },
      })
      .returning();

    sendSuccess(res, { item: saved }, 201);
  } catch (err) {
    next(err);
  }
});

cartRouter.delete('/:productId', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const productId = Number(req.params.productId);
    if (!Number.isInteger(productId) || productId <= 0) {
      throw new AppError(400, 'INVALID_ID', 'شناسه محصول نامعتبر است.');
    }
    await db
      .delete(cartItems)
      .where(and(eq(cartItems.userId, req.auth!.user.id), eq(cartItems.productId, productId)));
    sendSuccess(res, { removed: true });
  } catch (err) {
    next(err);
  }
});

ordersRouter.get('/', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const rows = await db
      .select()
      .from(orders)
      .where(eq(orders.buyerId, req.auth!.user.id))
      .orderBy(desc(orders.createdAt));

    sendSuccess(res, { orders: rows });
  } catch (err) {
    next(err);
  }
});

ordersRouter.post('/', requireAuth, requirePermission('orders:create'), async (req: ApiRequest, res, next) => {
  try {
    const parsed = createOrderSchema.parse(req.body);
    const result = await createOrderFromCart(req.auth!.user.id, parsed, req);
    sendSuccess(res, result, 201);
  } catch (err) {
    next(err);
  }
});

ordersRouter.get('/:id', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const orderId = Number(req.params.id);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      throw new AppError(400, 'INVALID_ID', 'شناسه سفارش نامعتبر است.');
    }
    const isAdmin = req.auth!.permissions.includes('admin:orders_manage');
    const details = await getOrderDetailsForUser(orderId, req.auth!.user.id, isAdmin);
    sendSuccess(res, details);
  } catch (err) {
    next(err);
  }
});

ordersRouter.post('/:id/cancel', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const orderId = Number(req.params.id);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      throw new AppError(400, 'INVALID_ID', 'شناسه سفارش نامعتبر است.');
    }

    const cancelled = await db.transaction(async (tx) => {
      // The order row is the shared serialization point used by payment
      // initiation and successful payment finalization.
      const [order] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.buyerId, req.auth!.user.id)))
        .limit(1)
        .for('update');

      if (!order) {
        throw new AppError(404, 'ORDER_NOT_FOUND', 'سفارش یافت نشد.');
      }
      if (
        order.status !== 'pending_payment' ||
        order.paymentStatus === 'verified' ||
        order.paymentStatus === 'pending_gateway'
      ) {
        throw new AppError(
          409,
          'ORDER_CANNOT_CANCEL',
          'فقط سفارش‌های در انتظار پرداخت که نشست فعال درگاه ندارند قابل لغو هستند.',
        );
      }

      const [updated] = await tx
        .update(orders)
        .set({ status: 'cancelled', cancelledAt: new Date(), updatedAt: new Date() })
        .where(
          and(
            eq(orders.id, orderId),
            eq(orders.status, 'pending_payment'),
            ne(orders.paymentStatus, 'verified'),
            ne(orders.paymentStatus, 'pending_gateway'),
          ),
        )
        .returning();

      if (!updated) {
        throw new AppError(409, 'ORDER_CANNOT_CANCEL', 'وضعیت سفارش تغییر کرده است؛ دوباره تلاش کنید.');
      }

      const cancelledItems = await tx
        .select({ id: orderItems.id })
        .from(orderItems)
        .where(eq(orderItems.orderId, orderId));
      const cancelledItemIds = cancelledItems.map((item) => item.id);
      if (cancelledItemIds.length > 0) {
        await tx
          .update(licenseKeys)
          .set({
            status: 'available',
            orderItemId: null,
            reservedAt: null,
          })
          .where(
            and(
              inArray(licenseKeys.orderItemId, cancelledItemIds),
              eq(licenseKeys.status, 'reserved'),
            ),
          );
      }

      await tx.insert(orderStatusHistory).values({
        orderId,
        fromStatus: order.status,
        toStatus: 'cancelled',
        changedBy: req.auth!.user.id,
        note: 'لغو سفارش توسط خریدار',
      });

      return updated;
    });

    await recordAuditLog({
      actorUserId: req.auth!.user.id,
      action: 'order.cancelled',
      targetType: 'order',
      targetId: orderId,
      req,
    });

    sendSuccess(res, { order: cancelled });
  } catch (err) {
    next(err);
  }
});

ordersRouter.post('/:id/refund', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const orderId = Number(req.params.id);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      throw new AppError(400, 'INVALID_ID', 'شناسه سفارش نامعتبر است.');
    }
    const parsed = refundRequestSchema.parse(req.body);

    const result = await db.transaction(async (tx) => {
      // Lock the order before checking or creating a refund request. This prevents
      // concurrent requests from creating multiple pending refunds for one order.
      const [order] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.buyerId, req.auth!.user.id)))
        .limit(1)
        .for('update');

      if (!order) {
        throw new AppError(404, 'ORDER_NOT_FOUND', 'سفارش یافت نشد.');
      }
      if (order.paymentStatus !== 'verified' || order.status === 'refunded') {
        throw new AppError(400, 'ORDER_NOT_PAID', 'برای این سفارش در وضعیت فعلی امکان درخواست بازپرداخت وجود ندارد.');
      }

      const [existingRefund] = await tx
        .select()
        .from(refundRequests)
        .where(and(eq(refundRequests.orderId, orderId), eq(refundRequests.status, 'pending')))
        .limit(1);

      if (existingRefund) {
        throw new AppError(409, 'REFUND_ALREADY_PENDING', 'برای این سفارش یک درخواست بازپرداخت در انتظار بررسی وجود دارد.');
      }

      let refundType: 'full' | 'partial_item' = 'full';
      let orderItemId: number | null = null;
      let refundAmountIrr = order.totalIrr;

      if (parsed.orderItemId) {
        const [item] = await tx
          .select()
          .from(orderItems)
          .where(and(eq(orderItems.id, parsed.orderItemId), eq(orderItems.orderId, orderId)))
          .limit(1);
        if (!item) {
          throw new AppError(404, 'ORDER_ITEM_NOT_FOUND', 'آیتم انتخاب‌شده در این سفارش یافت نشد.');
        }
        const remaining = item.lineTotalIrr - item.refundedAmountIrr;
        if (remaining <= 0) {
          throw new AppError(400, 'ITEM_ALREADY_REFUNDED', 'این آیتم قبلاً به‌طور کامل بازپرداخت شده است.');
        }
        const requestedAmount = parsed.amountIrr ?? remaining;
        if (requestedAmount <= 0 || requestedAmount > remaining) {
          throw new AppError(400, 'INVALID_REFUND_AMOUNT', 'مبلغ بازپرداخت جزئی باید بین ۱ تا مبلغ باقی‌مانده آیتم باشد.');
        }
        refundType = 'partial_item';
        orderItemId = item.id;
        refundAmountIrr = requestedAmount;
      }

      const [refund] = await tx
        .insert(refundRequests)
        .values({
          orderId,
          orderItemId,
          refundType,
          requestedBy: req.auth!.user.id,
          reason: parsed.reason,
          amountIrr: refundAmountIrr,
          status: 'pending',
        })
        .returning();

      await tx
        .update(orders)
        .set({ status: 'refund_requested', updatedAt: new Date() })
        .where(eq(orders.id, orderId));

      await tx.insert(orderStatusHistory).values({
        orderId,
        fromStatus: order.status,
        toStatus: 'refund_requested',
        changedBy: req.auth!.user.id,
        note: parsed.reason,
      });

      return refund;
    });

    sendSuccess(res, { refundRequest: result }, 201);
  } catch (err) {
    next(err);
  }
});

ordersRouter.post('/items/:itemId/download-link', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const itemId = Number(req.params.itemId);
    const assetId = Number(req.body?.assetId);
    if (!Number.isInteger(itemId) || !Number.isInteger(assetId)) {
      throw new AppError(400, 'INVALID_ID', 'شناسه آیتم یا فایل نامعتبر است.');
    }
    const isAdmin = req.auth!.permissions.includes('admin:orders_manage');
    const link = await generateFreshDownloadLinkForBuyer(itemId, assetId, req.auth!.user.id, isAdmin);
    sendSuccess(res, link);
  } catch (err) {
    next(err);
  }
});

ordersRouter.post(
  '/items/:itemId/fulfill',
  requireAuth,
  requirePermission('seller:fulfill_orders'),
  async (req: ApiRequest, res, next) => {
    try {
      const itemId = Number(req.params.itemId);
      if (!Number.isInteger(itemId) || itemId <= 0) {
        throw new AppError(400, 'INVALID_ID', 'شناسه آیتم سفارش نامعتبر است.');
      }
      const parsed = manualFulfillmentSubmitSchema.parse(req.body);

      const [item] = await db
        .select({ item: orderItems, order: orders })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(eq(orderItems.id, itemId))
        .limit(1);

      if (!item) {
        throw new AppError(404, 'ORDER_ITEM_NOT_FOUND', 'آیتم سفارش یافت نشد.');
      }
      if (item.order.paymentStatus !== 'verified') {
        throw new AppError(400, 'ORDER_NOT_PAID', 'تحویل فقط برای سفارش‌های پرداخت‌شده مجاز است.');
      }

      const isAdmin = req.auth!.permissions.includes('admin:orders_manage');
      if (!isAdmin) {
        const [seller] = await db
          .select()
          .from(sellers)
          .where(eq(sellers.userId, req.auth!.user.id))
          .limit(1);
        if (!seller || item.item.sellerId !== seller.id) {
          throw new AppError(403, 'FORBIDDEN', 'شما فروشنده این آیتم نیستید.');
        }
      }

      const [delivery] = await db
        .insert(deliveryRecords)
        .values({
          orderItemId: itemId,
          deliveryMode: 'manual_fulfillment',
          assetId: parsed.assetId ?? null,
          payloadCiphertext: parsed.deliveryPayload
            ? encryptSensitiveText(parsed.deliveryPayload)
            : null,
          sellerMessage: parsed.message,
          deliveredBy: req.auth!.user.id,
        })
        .returning();

      await db
        .update(orderItems)
        .set({ deliveryStatus: 'seller_submitted' })
        .where(eq(orderItems.id, itemId));

      await db
        .update(orders)
        .set({ status: 'delivered', updatedAt: new Date() })
        .where(eq(orders.id, item.order.id));

      await db.insert(orderStatusHistory).values({
        orderId: item.order.id,
        fromStatus: item.order.status,
        toStatus: 'delivered',
        changedBy: req.auth!.user.id,
        note: 'ارسال تحویل دستی توسط فروشنده',
      });

      await createUserNotification({
        userId: item.order.buyerId,
        eventType: 'order.manual_fulfilled',
        title: `سفارش ${item.order.orderNumber} تحویل داده شد`,
        body: `فروشنده تحویل محصول «${item.item.productTitleSnapshot}» را ثبت کرد. لطفاً پس از بررسی، دریافت را تأیید کنید.`,
        category: 'order',
        metadata: { orderId: item.order.id, orderItemId: itemId },
      });

      sendSuccess(res, { deliveryId: delivery.id, deliveryStatus: 'seller_submitted' });
    } catch (err) {
      next(err);
    }
  },
);

ordersRouter.post('/items/:itemId/confirm', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const itemId = Number(req.params.itemId);
    if (!Number.isInteger(itemId) || itemId <= 0) {
      throw new AppError(400, 'INVALID_ID', 'شناسه آیتم نامعتبر است.');
    }

    const [row] = await db
      .select({ item: orderItems, order: orders })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .where(eq(orderItems.id, itemId))
      .limit(1);

    if (!row || row.order.buyerId !== req.auth!.user.id) {
      throw new AppError(403, 'FORBIDDEN', 'فقط خریدار مجاز به تأیید دریافت است.');
    }

    await db
      .update(orderItems)
      .set({ deliveryStatus: 'buyer_confirmed' })
      .where(eq(orderItems.id, itemId));

    await db
      .update(deliveryRecords)
      .set({ buyerConfirmedAt: new Date(), updatedAt: new Date() })
      .where(eq(deliveryRecords.orderItemId, itemId));

    await db
      .update(orders)
      .set({ status: 'completed', updatedAt: new Date() })
      .where(eq(orders.id, row.order.id));

    await db.insert(orderStatusHistory).values({
      orderId: row.order.id,
      fromStatus: row.order.status,
      toStatus: 'completed',
      changedBy: req.auth!.user.id,
      note: 'تأیید دریافت محصول توسط خریدار',
    });

    sendSuccess(res, { confirmed: true });
  } catch (err) {
    next(err);
  }
});

ordersRouter.post('/items/:itemId/dispute', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const itemId = Number(req.params.itemId);
    if (!Number.isInteger(itemId) || itemId <= 0) {
      throw new AppError(400, 'INVALID_ID', 'شناسه آیتم نامعتبر است.');
    }
    const parsed = disputeCreateSchema.parse(req.body);

    const [row] = await db
      .select({ item: orderItems, order: orders })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .where(eq(orderItems.id, itemId))
      .limit(1);

    if (!row || row.order.buyerId !== req.auth!.user.id) {
      throw new AppError(403, 'FORBIDDEN', 'فقط خریدار مجاز به ثبت اختلاف است.');
    }

    const [dispute] = await db
      .insert(disputes)
      .values({
        orderId: row.order.id,
        orderItemId: itemId,
        openedBy: req.auth!.user.id,
        reason: parsed.reason,
        status: 'open',
      })
      .returning();

    await db
      .update(orderItems)
      .set({ deliveryStatus: 'disputed' })
      .where(eq(orderItems.id, itemId));

    await db
      .update(orders)
      .set({ status: 'disputed', updatedAt: new Date() })
      .where(eq(orders.id, row.order.id));

    await notifyAdmins({
      eventType: 'dispute.opened',
      title: `ثبت اختلاف جدید برای سفارش ${row.order.orderNumber}`,
      body: `خریدار روی آیتم «${row.item.productTitleSnapshot}» اختلاف ثبت کرد: ${parsed.reason.slice(0, 120)}`,
      metadata: { orderId: row.order.id, disputeId: dispute.id },
    });

    sendSuccess(res, { dispute }, 201);
  } catch (err) {
    next(err);
  }
});
