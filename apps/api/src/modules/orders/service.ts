import { and, asc, desc, eq, inArray, lt, ne, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { appConfig } from '../../../../../packages/config/index.ts';
import {
  cartItems,
  db,
  deliveryRecords,
  disputes,
  licenseKeys,
  orderItems,
  orders,
  orderStatusHistory,
  paymentTransactions,
  productAssets,
  products,
  refundRequests,
  sellers,
} from '../../../../../packages/database/index.ts';
import { recordAuditLog } from '../../core/audit.ts';
import {
  decryptSensitiveText,
  encryptSensitiveText,
  generateOpaqueToken,
  sha256Hex,
} from '../../core/crypto.ts';
import { AppError } from '../../core/errors.ts';
import {
  recordOrderSettlementInLedger,
  recordPartialRefundReversalInLedger,
  recordRefundReversalInLedger,
  type LedgerTx,
} from '../ledger/service.ts';
import { createUserNotification, notifyAdmins } from '../notifications/service.ts';

export async function createOrderFromCart(
  buyerId: number,
  input: { idempotencyKey: string; buyerNotes?: string },
  req: Request,
) {
  const existing = await db
    .select()
    .from(orders)
    .where(eq(orders.idempotencyKey, input.idempotencyKey))
    .limit(1);

  if (existing.length > 0) {
    if (existing[0].buyerId !== buyerId) {
      throw new AppError(
        409,
        'IDEMPOTENCY_KEY_CONFLICT',
        'این کلید ثبت سفارش قبلاً توسط حساب دیگری استفاده شده است.',
      );
    }
    const items = await db
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, existing[0].id));
    return { order: existing[0], items };
  }

  let cart = await db
    .select({
      cartItem: cartItems,
      product: products,
      seller: sellers,
    })
    .from(cartItems)
    .innerJoin(products, eq(cartItems.productId, products.id))
    .leftJoin(sellers, eq(products.sellerId, sellers.id))
    .where(eq(cartItems.userId, buyerId));

  if (cart.length === 0) {
    throw new AppError(400, 'EMPTY_CART', 'سبد خرید شما خالی است.');
  }

  for (const row of cart) {
    if (row.product.status !== 'approved') {
      throw new AppError(
        400,
        'PRODUCT_UNAVAILABLE',
        `محصول «${row.product.title}» در حال حاضر قابل خرید نیست.`,
      );
    }
    if (!row.product.isPlatformOwned && (!row.seller || row.seller.status !== 'approved')) {
      throw new AppError(
        400,
        'SELLER_UNAVAILABLE',
        `فروشنده محصول «${row.product.title}» فعال نیست.`,
      );
    }
  }

  const createdResult = await db.transaction(async (tx) => {
    // Serialize concurrent retries that reuse one order idempotency key.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey}, 0))`,
    );

    const [existingOrder] = await tx
      .select()
      .from(orders)
      .where(eq(orders.idempotencyKey, input.idempotencyKey))
      .limit(1);

    if (existingOrder) {
      if (existingOrder.buyerId !== buyerId) {
        throw new AppError(
          409,
          'IDEMPOTENCY_KEY_CONFLICT',
          'این کلید ثبت سفارش قبلاً توسط حساب دیگری استفاده شده است.',
        );
      }
      const existingItems = await tx
        .select()
        .from(orderItems)
        .where(eq(orderItems.orderId, existingOrder.id));
      return { order: existingOrder, items: existingItems, created: false };
    }

    // Serialize order creation per buyer so two distinct idempotency keys
    // cannot consume the same cart snapshot concurrently.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`order-cart:${buyerId}`}, 0))`,
    );

    cart = await tx
      .select({
        cartItem: cartItems,
        product: products,
        seller: sellers,
      })
      .from(cartItems)
      .innerJoin(products, eq(cartItems.productId, products.id))
      .leftJoin(sellers, eq(products.sellerId, sellers.id))
      .where(eq(cartItems.userId, buyerId));

    if (cart.length === 0) {
      throw new AppError(400, 'EMPTY_CART', 'سبد خرید شما خالی است.');
    }

    for (const row of cart) {
      if (row.product.status !== 'approved') {
        throw new AppError(
          400,
          'PRODUCT_UNAVAILABLE',
          `محصول «${row.product.title}» در حال حاضر قابل خرید نیست.`,
        );
      }
      if (!row.product.isPlatformOwned && (!row.seller || row.seller.status !== 'approved')) {
        throw new AppError(
          400,
          'SELLER_UNAVAILABLE',
          `فروشنده محصول «${row.product.title}» فعال نیست.`,
        );
      }
    }

    const currencyCodes = [...new Set(cart.map((row) => row.product.priceCurrencyCode))];
    if (currencyCodes.length !== 1) {
      throw new AppError(409, 'MIXED_CURRENCY_CART', 'سبد خرید نمی‌تواند هم‌زمان شامل محصولات ریالی و دلاری باشد. سفارش‌ها را بر اساس ارز جداگانه ثبت کنید.');
    }
    const orderCurrencyCode = currencyCodes[0] as 'IRR' | 'USD';
    if (orderCurrencyCode === 'USD') {
      throw new AppError(503, 'USDT_ESCROW_CHECKOUT_NOT_ENABLED', 'سفارش دلاری فقط پس از اتصال قرارداد امانی و تأیید پرداخت USDT قابل ثبت است.');
    }
    if (orderCurrencyCode !== 'IRR') {
      throw new AppError(400, 'ORDER_CURRENCY_UNSUPPORTED', 'ارز قیمت‌گذاری محصول پشتیبانی نمی‌شود.');
    }

    const lineCalculations = cart.map((row) => {
      const commissionBps = row.seller?.commissionBps ?? appConfig.defaultCommissionBps;
      const unitPriceMinor = row.product.priceAmountMinor;
      const lineTotalMinor = unitPriceMinor * row.cartItem.quantity;
      if (!Number.isSafeInteger(lineTotalMinor) || lineTotalMinor < 0) {
        throw new AppError(400, 'PRICE_OUT_OF_RANGE', 'مبلغ سفارش از محدوده مجاز خارج است.');
      }
      const bps = row.product.isPlatformOwned ? 0 : Math.max(0, Math.min(10000, commissionBps));
      const commissionAmountMinor = row.product.isPlatformOwned ? lineTotalMinor : Math.floor((lineTotalMinor * bps) / 10000);
      const sellerNetAmountMinor = row.product.isPlatformOwned ? 0 : lineTotalMinor - commissionAmountMinor;
      return { row, calc: { unitPriceMinor, lineTotalMinor, commissionBps: bps, commissionAmountMinor, sellerNetAmountMinor } };
    });

    const subtotalMinor = lineCalculations.reduce((acc, item) => acc + item.calc.lineTotalMinor, 0);
    if (!Number.isSafeInteger(subtotalMinor)) {
      throw new AppError(400, 'ORDER_TOTAL_OUT_OF_RANGE', 'مبلغ کل سفارش از محدوده مجاز خارج است.');
    }

    const orderNumber = `RDM-${Date.now().toString().slice(-8)}-${Math.floor(100 + Math.random() * 900)}`;

    const expiresAt = new Date(Date.now() + appConfig.orderExpiryMinutes * 60 * 1000);

    const [order] = await tx
      .insert(orders)
      .values({
        orderNumber,
        buyerId,
        idempotencyKey: input.idempotencyKey,
        status: 'pending_payment',
        paymentStatus: 'unpaid',
        subtotalIrr: orderCurrencyCode === 'IRR' ? subtotalMinor : 0,
        totalIrr: orderCurrencyCode === 'IRR' ? subtotalMinor : 0,
        currencyCode: orderCurrencyCode,
        subtotalMinor,
        totalMinor: subtotalMinor,
        buyerNotes: input.buyerNotes || null,
        expiresAt,
      })
      .returning();

    const insertedItems = [];
    for (const { row, calc } of lineCalculations) {
      const [item] = await tx
        .insert(orderItems)
        .values({
          orderId: order.id,
          productId: row.product.id,
          sellerId: row.product.sellerId,
          isPlatformOwned: row.product.isPlatformOwned,
          productTitleSnapshot: row.product.title,
          productSlugSnapshot: row.product.slug,
          productTypeSnapshot: row.product.productType,
          deliveryTypeSnapshot: row.product.deliveryType,
          attributesSnapshot: row.product.attributes,
          unitPriceIrr: orderCurrencyCode === 'IRR' ? calc.unitPriceMinor : 0,
          currencyCode: orderCurrencyCode,
          unitPriceMinor: calc.unitPriceMinor,
          quantity: row.cartItem.quantity,
          lineTotalIrr: orderCurrencyCode === 'IRR' ? calc.lineTotalMinor : 0,
          lineTotalMinor: calc.lineTotalMinor,
          commissionBpsSnapshot: calc.commissionBps,
          commissionAmountIrr: orderCurrencyCode === 'IRR' ? calc.commissionAmountMinor : 0,
          commissionAmountMinor: calc.commissionAmountMinor,
          sellerNetAmountIrr: orderCurrencyCode === 'IRR' ? calc.sellerNetAmountMinor : 0,
          sellerNetAmountMinor: calc.sellerNetAmountMinor,
          deliveryStatus: 'pending',
        })
        .returning();
      insertedItems.push(item);

      // Reserve exact license rows in the same transaction as the order item.
      // A concurrent order must wait for these row locks and cannot reserve the
      // same keys. Reservations remain attached to the item until payment,
      // cancellation, or a later reconciliation action.
      if (row.product.deliveryType === 'auto_license_key') {
        const reservedKeys = await tx
          .select({ id: licenseKeys.id })
          .from(licenseKeys)
          .where(
            and(
              eq(licenseKeys.productId, row.product.id),
              eq(licenseKeys.status, 'available'),
            ),
          )
          .orderBy(asc(licenseKeys.id))
          .limit(row.cartItem.quantity)
          .for('update');

        if (reservedKeys.length < row.cartItem.quantity) {
          throw new AppError(
            409,
            'OUT_OF_LICENSE_STOCK',
            `موجودی کلید فعال‌سازی برای «${row.product.title}» کافی نیست.`,
          );
        }

        await tx
          .update(licenseKeys)
          .set({
            status: 'reserved',
            orderItemId: item.id,
            reservedAt: new Date(),
            allocatedAt: null,
          })
          .where(inArray(licenseKeys.id, reservedKeys.map((key) => key.id)));
      }
    }

    await tx.insert(orderStatusHistory).values({
      orderId: order.id,
      fromStatus: null,
      toStatus: 'pending_payment',
      changedBy: buyerId,
      note: 'ثبت اولیه سفارش از سبد خرید',
    });

    let finalOrder = order;
    if (subtotalMinor === 0) {
      // Free orders are settled internally: no gateway transaction is created
      // and no external payment authority is involved.
      await tx
        .update(orders)
        .set({
          paymentStatus: 'verified',
          status: 'paid',
          paidAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(orders.id, order.id));

      await recordOrderSettlementInLedger(tx, {
        orderId: order.id,
        orderNumber: order.orderNumber,
        items: insertedItems,
      });

      await tx.insert(orderStatusHistory).values({
        orderId: order.id,
        fromStatus: 'pending_payment',
        toStatus: 'paid',
        changedBy: buyerId,
        note: 'تأیید داخلی سفارش رایگان؛ بدون نیاز به پرداخت',
      });

      const { hasManualItems } = await executeAutomaticDeliveryInTx(tx, order.id, buyerId);
      const finalStatus = hasManualItems ? 'processing' : 'delivered';
      await tx
        .update(orders)
        .set({ status: finalStatus, updatedAt: new Date() })
        .where(eq(orders.id, order.id));

      const [refreshedOrder] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, order.id))
        .limit(1);
      finalOrder = refreshedOrder;
    }

    await tx.delete(cartItems).where(eq(cartItems.userId, buyerId));

    return { order: finalOrder, items: insertedItems, created: true, isFree: subtotalMinor === 0 };
  });

  if (!createdResult.created) {
    return { order: createdResult.order, items: createdResult.items };
  }

  if (createdResult.isFree) {
    await createUserNotification({
      userId: buyerId,
      eventType: 'order.paid',
      title: `سفارش رایگان #${createdResult.order.id} ثبت شد`,
      body: 'سفارش رایگان شما بدون نیاز به پرداخت ثبت و فرایند تحویل آن آغاز شد.',
      category: 'order',
      metadata: { orderId: createdResult.order.id },
    });
  }

  await recordAuditLog({
    actorUserId: buyerId,
    action: 'order.created',
    targetType: 'order',
    targetId: createdResult.order.id,
    metadata: { orderNumber: createdResult.order.orderNumber, totalIrr: createdResult.order.totalIrr },
    req,
  });

  return { order: createdResult.order, items: createdResult.items };
}

export async function executeAutomaticDeliveryInTx(
  tx: LedgerTx,
  orderId: number,
  buyerId: number,
): Promise<{ hasManualItems: boolean }> {
  const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, orderId));
  let hasManualItems = false;

  for (const item of items) {
    const [product] = await tx
      .select()
      .from(products)
      .where(eq(products.id, item.productId))
      .limit(1);

    if (!product) continue;

    await tx
      .update(products)
      .set({ salesCount: sql`${products.salesCount} + ${item.quantity}` })
      .where(eq(products.id, product.id));

    if (item.deliveryTypeSnapshot === 'manual_fulfillment') {
      hasManualItems = true;
      await tx
        .update(orderItems)
        .set({ deliveryStatus: 'awaiting_seller' })
        .where(eq(orderItems.id, item.id));
      continue;
    }

    if (item.deliveryTypeSnapshot === 'auto_license_key') {
      // Prefer this order item's exact reservation. Only legacy orders
      // created before reservations existed may fall back to free stock.
      let availableKeys = await tx
        .select()
        .from(licenseKeys)
        .where(
          and(
            eq(licenseKeys.productId, item.productId),
            eq(licenseKeys.status, 'reserved'),
            eq(licenseKeys.orderItemId, item.id),
          ),
        )
        .orderBy(asc(licenseKeys.id))
        .limit(item.quantity)
        .for('update');

      if (availableKeys.length === 0) {
        availableKeys = await tx
          .select()
          .from(licenseKeys)
          .where(
            and(
              eq(licenseKeys.productId, item.productId),
              eq(licenseKeys.status, 'available'),
            ),
          )
          .orderBy(asc(licenseKeys.id))
          .limit(item.quantity)
          .for('update');
      }

      if (availableKeys.length < item.quantity) {
        throw new AppError(409, 'OUT_OF_LICENSE_STOCK', 'موجودی کلید فعال‌سازی کافی نیست.');
      }

      const keyIds = availableKeys.map((k) => k.id);
      await tx
        .update(licenseKeys)
        .set({
          status: 'allocated',
          orderItemId: item.id,
          allocatedAt: new Date(),
        })
        .where(inArray(licenseKeys.id, keyIds));

      const plainKeys = availableKeys.map((k) => decryptSensitiveText(k.keyCiphertext));
      await tx.insert(deliveryRecords).values({
        orderItemId: item.id,
        deliveryMode: 'auto_license_key',
        payloadCiphertext: encryptSensitiveText(JSON.stringify({ keys: plainKeys })),
      });

      await tx
        .update(orderItems)
        .set({ deliveryStatus: 'auto_delivered' })
        .where(eq(orderItems.id, item.id));
    } else if (
      item.deliveryTypeSnapshot === 'auto_file' ||
      item.deliveryTypeSnapshot === 'hybrid'
    ) {
      const assets = await tx
        .select()
        .from(productAssets)
        .where(eq(productAssets.productId, item.productId));

      for (const asset of assets) {
        const rawToken = generateOpaqueToken(24);
        const tokenHash = sha256Hex(rawToken);
        const expiresAt = new Date(Date.now() + appConfig.downloadTokenTtlSeconds * 1000);
        await tx.insert(deliveryRecords).values({
          orderItemId: item.id,
          deliveryMode: item.deliveryTypeSnapshot,
          assetId: asset.id,
          downloadTokenHash: tokenHash,
          downloadExpiresAt: expiresAt,
          maxDownloads: 5,
        });
      }

      if (item.deliveryTypeSnapshot === 'hybrid') {
        hasManualItems = true;
      }

      await tx
        .update(orderItems)
        .set({
          deliveryStatus: item.deliveryTypeSnapshot === 'hybrid' ? 'awaiting_seller' : 'auto_delivered',
        })
        .where(eq(orderItems.id, item.id));
    } else if (item.deliveryTypeSnapshot === 'auto_payload') {
      await tx.insert(deliveryRecords).values({
        orderItemId: item.id,
        deliveryMode: 'auto_payload',
        payloadCiphertext: product.autoPayloadTemplate || null,
      });
      await tx
        .update(orderItems)
        .set({ deliveryStatus: 'auto_delivered' })
        .where(eq(orderItems.id, item.id));
    }
  }

  await tx.insert(orderStatusHistory).values({
    orderId,
    fromStatus: 'paid',
    toStatus: hasManualItems ? 'processing' : 'delivered',
    changedBy: buyerId,
    note: hasManualItems ? 'در انتظار تکمیل تحویل دستی فروشنده' : 'تحویل خودکار دیجیتال انجام شد',
  });

  return { hasManualItems };
}

export async function finalizeVerifiedOrderPayment(
  orderId: number,
  buyerId: number,
  paymentTransactionId: number,
  verification: {
    referenceId?: string | null;
    rawResponse: Record<string, unknown>;
  },
): Promise<'verified' | 'duplicate_paid' | 'already_verified'> {
  return db.transaction(async (tx) => {
    // Lock order first for a single serialization point across all payment
    // authorities belonging to this order.
    const [order] = await tx
      .select()
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1)
      .for('update');

    if (!order) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'سفارش پرداخت یافت نشد.');
    }

    const [payment] = await tx
      .select()
      .from(paymentTransactions)
      .where(eq(paymentTransactions.id, paymentTransactionId))
      .limit(1)
      .for('update');

    if (
      !payment ||
      payment.orderId !== order.id ||
      payment.userId !== buyerId ||
      order.buyerId !== buyerId
    ) {
      throw new AppError(409, 'PAYMENT_ORDER_BINDING_INVALID', 'تراکنش پرداخت با سفارش مطابقت ندارد.');
    }
    if (payment.amountIrr !== order.totalIrr) {
      throw new AppError(409, 'PAYMENT_AMOUNT_MISMATCH', 'مبلغ تأییدشده با مبلغ سفارش مطابقت ندارد.');
    }

    if (payment.status === 'verified') return 'already_verified';
    if (payment.status === 'duplicate_paid') return 'duplicate_paid';

    const verifiedPayments = await tx
      .select({ id: paymentTransactions.id })
      .from(paymentTransactions)
      .where(
        and(
          eq(paymentTransactions.orderId, order.id),
          eq(paymentTransactions.status, 'verified'),
        ),
      )
      .limit(1);

    const otherPaymentAttempts = await tx
      .select({ id: paymentTransactions.id })
      .from(paymentTransactions)
      .where(
        and(
          eq(paymentTransactions.orderId, order.id),
          ne(paymentTransactions.id, payment.id),
        ),
      )
      .limit(1);

    // Recover only an unambiguous legacy crash: this must be the sole payment
    // attempt for the order. Otherwise treat the success as a possible duplicate.
    if (order.paymentStatus === 'verified' && otherPaymentAttempts.length === 0) {
      await tx
        .update(paymentTransactions)
        .set({
          status: 'verified',
          referenceId: verification.referenceId ?? null,
          rawGatewayResponse: verification.rawResponse,
          verifiedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(paymentTransactions.id, payment.id));
      return 'verified';
    }

    // A different authority has already settled this order, or the order was
    // cancelled/refunded before this late success arrived. Never fulfil twice.
    if (
      order.paymentStatus === 'verified' ||
      order.paymentStatus === 'refunded' ||
      order.status === 'cancelled' ||
      (verifiedPayments.length > 0 && verifiedPayments[0].id !== payment.id)
    ) {
      await tx
        .update(paymentTransactions)
        .set({
          status: 'duplicate_paid',
          referenceId: verification.referenceId ?? null,
          rawGatewayResponse: verification.rawResponse,
          verifiedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(paymentTransactions.id, payment.id));
      return 'duplicate_paid';
    }

    const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, orderId));

    await tx
      .update(orders)
      .set({
        paymentStatus: 'verified',
        status: 'paid',
        paidAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(orders.id, orderId));

    await recordOrderSettlementInLedger(tx, {
      orderId: order.id,
      orderNumber: order.orderNumber,
      items,
    });

    const { hasManualItems } = await executeAutomaticDeliveryInTx(tx, order.id, buyerId);

    await tx
      .update(orders)
      .set({
        status: hasManualItems ? 'processing' : 'delivered',
        updatedAt: new Date(),
      })
      .where(eq(orders.id, orderId));

    // Commit payment status together with order settlement, ledger entries and
    // delivery. This removes the crash window between two independent commits.
    await tx
      .update(paymentTransactions)
      .set({
        status: 'verified',
        referenceId: verification.referenceId ?? null,
        rawGatewayResponse: verification.rawResponse,
        verifiedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(paymentTransactions.id, payment.id));

    return 'verified';
  }).then(async (status) => {
    if (status === 'verified') {
      await createUserNotification({
        userId: buyerId,
        eventType: 'order.paid',
        title: `پرداخت سفارش #${orderId} تأیید شد`,
        body: 'پرداخت شما با موفقیت توسط درگاه تأیید شد و تحویل سفارش آغاز گردید.',
        category: 'order',
        metadata: { orderId },
      });
    } else if (status === 'duplicate_paid') {
      await notifyAdmins({
        eventType: 'payment.duplicate_detected',
        title: `هشدار پرداخت تکراری برای سفارش #${orderId}`,
        body: 'یک تراکنش موفق اضافی یا دیرهنگام پس از تغییر وضعیت سفارش ثبت شد. بررسی دستی مالی الزامی است.',
        metadata: { orderId, paymentTransactionId },
      });
    }
    return status;
  });
}

export async function generateFreshDownloadLinkForBuyer(
  orderItemId: number,
  assetId: number,
  userId: number,
  isAdmin: boolean,
) {
  const [row] = await db
    .select({
      item: orderItems,
      order: orders,
      delivery: deliveryRecords,
    })
    .from(orderItems)
    .innerJoin(orders, eq(orderItems.orderId, orders.id))
    .leftJoin(
      deliveryRecords,
      and(eq(deliveryRecords.orderItemId, orderItems.id), eq(deliveryRecords.assetId, assetId)),
    )
    .where(eq(orderItems.id, orderItemId))
    .limit(1);

  if (!row) {
    throw new AppError(404, 'ORDER_ITEM_NOT_FOUND', 'آیتم سفارش یافت نشد.');
  }
  if (row.order.buyerId !== userId && !isAdmin) {
    throw new AppError(403, 'FORBIDDEN', 'دسترسی به این سفارش مجاز نیست.');
  }
  if (row.order.paymentStatus !== 'verified') {
    throw new AppError(403, 'ORDER_NOT_PAID', 'پرداخت این سفارش هنوز تأیید نشده است.');
  }

  const [asset] = await db
    .select({ id: productAssets.id })
    .from(productAssets)
    .where(and(eq(productAssets.id, assetId), eq(productAssets.productId, row.item.productId)))
    .limit(1);

  if (!asset) {
    throw new AppError(404, 'ASSET_NOT_FOUND', 'فایل انتخاب‌شده متعلق به محصول این سفارش نیست.');
  }

  const rawToken = generateOpaqueToken(24);
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + appConfig.downloadTokenTtlSeconds * 1000);

  if (row.delivery) {
    await db
      .update(deliveryRecords)
      .set({
        downloadTokenHash: tokenHash,
        downloadExpiresAt: expiresAt,
        updatedAt: new Date(),
      })
      .where(eq(deliveryRecords.id, row.delivery.id));
  } else {
    await db.insert(deliveryRecords).values({
      orderItemId,
      deliveryMode: 'auto_file',
      assetId,
      downloadTokenHash: tokenHash,
      downloadExpiresAt: expiresAt,
      maxDownloads: 5,
    });
  }

  return {
    downloadUrl: `/api/v1/storage/download/${rawToken}`,
    expiresAt,
  };
}

export async function getOrderDetailsForUser(orderId: number, userId: number, isAdmin: boolean) {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'سفارش یافت نشد.');
  }

  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId));

  let isInvolvedSeller = false;
  if (!isAdmin && order.buyerId !== userId) {
    const [seller] = await db.select().from(sellers).where(eq(sellers.userId, userId)).limit(1);
    if (seller && items.some((i) => i.sellerId === seller.id)) {
      isInvolvedSeller = true;
    }
    if (!isInvolvedSeller) {
      throw new AppError(403, 'FORBIDDEN', 'شما مجوز مشاهده این سفارش را ندارید.');
    }
  }

  const history = await db
    .select()
    .from(orderStatusHistory)
    .where(eq(orderStatusHistory.orderId, orderId))
    .orderBy(desc(orderStatusHistory.createdAt));

  const itemIds = items.map((i) => i.id);
  const deliveries =
    itemIds.length > 0
      ? await db
          .select()
          .from(deliveryRecords)
          .where(inArray(deliveryRecords.orderItemId, itemIds))
      : [];

  const canRevealPayloads =
    (order.buyerId === userId || isAdmin) && order.paymentStatus === 'verified';

  const enrichedItems = await Promise.all(
    items.map(async (item) => {
      const itemDeliveries = deliveries
        .filter((d) => d.orderItemId === item.id)
        .map((d) => ({
          id: d.id,
          deliveryMode: d.deliveryMode,
          assetId: d.assetId,
          sellerMessage: d.sellerMessage,
          downloadCount: d.downloadCount,
          maxDownloads: d.maxDownloads,
          buyerConfirmedAt: d.buyerConfirmedAt,
          createdAt: d.createdAt,
          decryptedPayload:
            canRevealPayloads && d.payloadCiphertext
              ? decryptSensitiveText(d.payloadCiphertext)
              : null,
        }));

      const assets = canRevealPayloads
        ? await db
            .select({
              id: productAssets.id,
              originalFilename: productAssets.originalFilename,
              sizeBytes: productAssets.sizeBytes,
            })
            .from(productAssets)
            .where(eq(productAssets.productId, item.productId))
        : [];

      return {
        ...item,
        deliveries: itemDeliveries,
        availableAssets: assets,
      };
    }),
  );

  const orderDisputes = await db.select().from(disputes).where(eq(disputes.orderId, orderId));
  const orderRefunds = await db
    .select()
    .from(refundRequests)
    .where(eq(refundRequests.orderId, orderId));

  return {
    order,
    items: enrichedItems,
    history,
    disputes: orderDisputes,
    refundRequests: orderRefunds,
  };
}

export async function adminApproveRefund(
  refundId: number,
  reviewerId: number,
  input: { action: 'approve' | 'reject'; adminNote?: string },
  req: Request,
) {
  const updated = await db.transaction(async (tx) => {
    const [refund] = await tx
      .select()
      .from(refundRequests)
      .where(eq(refundRequests.id, refundId))
      .limit(1)
      .for('update');

    if (!refund) {
      throw new AppError(404, 'REFUND_NOT_FOUND', 'درخواست بازپرداخت یافت نشد.');
    }
    if (refund.status !== 'pending') {
      throw new AppError(409, 'REFUND_ALREADY_PROCESSED', 'این درخواست قبلاً بررسی شده است.');
    }

    if (input.action === 'reject') {
      const [rejected] = await tx
        .update(refundRequests)
        .set({
          status: 'rejected',
          adminNote: input.adminNote ?? null,
          reviewedBy: reviewerId,
          reviewedAt: new Date(),
        })
        .where(eq(refundRequests.id, refundId))
        .returning();
      return rejected;
    }

    // Serialize all refund approvals for this order, including distinct refund requests.
    const [order] = await tx
      .select()
      .from(orders)
      .where(eq(orders.id, refund.orderId))
      .limit(1)
      .for('update');
    if (!order || order.paymentStatus !== 'verified' || order.status === 'refunded') {
      throw new AppError(400, 'ORDER_NOT_REFUNDABLE', 'این سفارش در وضعیت قابل بازپرداخت نیست یا قبلاً بازپرداخت شده است.');
    }

    const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));

    // Use the same seller-row lock as payout creation. This serializes refund
    // debits against payout balance checks, including refunds after a payout
    // has already been settled. Lock in deterministic order to avoid deadlocks.
    const sellerIds = [...new Set(items.map((item) => item.sellerId).filter((id): id is number => id !== null))].sort((a, b) => a - b);
    if (sellerIds.length > 0) {
      await tx
        .select({ id: sellers.id })
        .from(sellers)
        .where(inArray(sellers.id, sellerIds))
        .orderBy(asc(sellers.id))
        .for('update');
    }

    const isPartial = refund.refundType === 'partial_item' && refund.orderItemId !== null;
    if (isPartial) {
      const targetItem = items.find((i) => i.id === refund.orderItemId);
      if (!targetItem) {
        throw new AppError(404, 'ORDER_ITEM_NOT_FOUND', 'آیتم سفارش مرتبط با بازپرداخت جزئی یافت نشد.');
      }
      const remaining = targetItem.lineTotalIrr - targetItem.refundedAmountIrr;
      if (refund.amountIrr > remaining) {
        throw new AppError(409, 'REFUND_EXCEEDS_REMAINING', 'مبلغ بازپرداخت جزئی از مبلغ باقی‌مانده آیتم بیشتر است.');
      }

      await recordPartialRefundReversalInLedger(tx, {
        refundId: refund.id,
        orderId: order.id,
        orderNumber: order.orderNumber,
        item: targetItem,
        refundAmountIrr: refund.amountIrr,
      });

      await tx
        .update(orderItems)
        .set({
          refundedAmountIrr: targetItem.refundedAmountIrr + refund.amountIrr,
          deliveryStatus:
            targetItem.refundedAmountIrr + refund.amountIrr >= targetItem.lineTotalIrr
              ? 'cancelled'
              : targetItem.deliveryStatus,
        })
        .where(eq(orderItems.id, targetItem.id));

      const allRefunded = items.every((i) => {
        const nextRefunded = i.id === targetItem.id ? i.refundedAmountIrr + refund.amountIrr : i.refundedAmountIrr;
        return nextRefunded >= i.lineTotalIrr;
      });

      await tx
        .update(orders)
        .set({
          status: allRefunded ? 'refunded' : 'completed',
          paymentStatus: allRefunded ? 'refunded' : 'verified',
          updatedAt: new Date(),
        })
        .where(eq(orders.id, order.id));

      await tx.insert(orderStatusHistory).values({
        orderId: order.id,
        fromStatus: order.status,
        toStatus: allRefunded ? 'refunded' : 'completed',
        changedBy: reviewerId,
        note: input.adminNote || `تأیید بازپرداخت جزئی به مبلغ ${refund.amountIrr.toLocaleString('fa-IR')} ریال`,
      });
    } else {
      await recordRefundReversalInLedger(tx, {
        orderId: order.id,
        orderNumber: order.orderNumber,
        items,
      });

      for (const item of items) {
        await tx
          .update(orderItems)
          .set({ refundedAmountIrr: item.lineTotalIrr, deliveryStatus: 'cancelled' })
          .where(eq(orderItems.id, item.id));
      }

      await tx
        .update(orders)
        .set({
          status: 'refunded',
          paymentStatus: 'refunded',
          updatedAt: new Date(),
        })
        .where(eq(orders.id, order.id));

      await tx.insert(orderStatusHistory).values({
        orderId: order.id,
        fromStatus: order.status,
        toStatus: 'refunded',
        changedBy: reviewerId,
        note: input.adminNote || 'تأیید بازپرداخت توسط مدیر',
      });
    }

    const [approved] = await tx
      .update(refundRequests)
      .set({
        status: 'approved',
        adminNote: input.adminNote ?? null,
        reviewedBy: reviewerId,
        reviewedAt: new Date(),
      })
      .where(eq(refundRequests.id, refundId))
      .returning();

    return approved;
  });

  await createUserNotification({
    userId: updated.requestedBy,
    eventType: `refund.${input.action}`,
    title: input.action === 'approve' ? 'درخواست بازپرداخت تأیید شد' : 'درخواست بازپرداخت رد شد',
    body: input.adminNote || `وضعیت درخواست بازپرداخت #${refundId}: ${updated.status}`,
    category: 'order',
    metadata: { refundId, orderId: updated.orderId, status: updated.status },
  });

  await recordAuditLog({
    actorUserId: reviewerId,
    action: `refund.${input.action}`,
    targetType: 'refund_request',
    targetId: refundId,
    req,
  });

  return updated;
}

/**
 * Cancels unpaid orders past expiresAt that have no active gateway session,
 * safely releasing any reserved license keys back to available inventory.
 */
export async function expireStaleUnpaidOrders(): Promise<{
  expiredOrderIds: number[];
  releasedLicenseKeysCount: number;
}> {
  const now = new Date();
  const candidates = await db
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        eq(orders.status, 'pending_payment'),
        eq(orders.paymentStatus, 'unpaid'),
        lt(orders.expiresAt, now),
      ),
    )
    .limit(100);

  const expiredOrderIds: number[] = [];
  let releasedLicenseKeysCount = 0;

  for (const candidate of candidates) {
    const result = await db.transaction(async (tx) => {
      const [order] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, candidate.id))
        .limit(1)
        .for('update');

      if (!order || order.status !== 'pending_payment' || order.paymentStatus !== 'unpaid') {
        return { expired: false, releasedKeys: 0 };
      }

      await tx
        .update(orders)
        .set({ status: 'cancelled', cancelledAt: now, updatedAt: now })
        .where(eq(orders.id, order.id));

      const items = await tx
        .select({ id: orderItems.id })
        .from(orderItems)
        .where(eq(orderItems.orderId, order.id));

      let releasedKeys = 0;
      if (items.length > 0) {
        const released = await tx
          .update(licenseKeys)
          .set({ status: 'available', orderItemId: null, reservedAt: null })
          .where(
            and(
              inArray(licenseKeys.orderItemId, items.map((i) => i.id)),
              eq(licenseKeys.status, 'reserved'),
            ),
          )
          .returning({ id: licenseKeys.id });
        releasedKeys = released.length;
      }

      await tx.insert(orderStatusHistory).values({
        orderId: order.id,
        fromStatus: 'pending_payment',
        toStatus: 'cancelled',
        changedBy: null,
        note: 'لغو خودکار سفارش به دلیل پایان مهلت پرداخت',
      });

      return { expired: true, releasedKeys };
    });

    if (result.expired) {
      expiredOrderIds.push(candidate.id);
      releasedLicenseKeysCount += result.releasedKeys;
    }
  }

  return { expiredOrderIds, releasedLicenseKeysCount };
}
