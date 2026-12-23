import { Router } from 'express';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  categories,
  db,
  licenseKeys,
  productAssets,
  productReviews,
  orderItems,
  orders,
  users,
  products,
  sellers,
} from '../../../../../packages/database/index.ts';
import {
  addLicenseKeysSchema,
  createProductReviewSchema,
  adminReviewProductSchema,
  createProductSchema,
  updateProductSchema,
  validateProductAttributesAgainstSchema,
} from '../../../../../packages/validation/index.ts';
import { categoryAttributes } from '../../../../../packages/database/index.ts';
import { recordAuditLog } from '../../core/audit.ts';
import { AppError, sendSuccess } from '../../core/errors.ts';
import { authenticateOptional, requireAuth, requirePermission, type ApiRequest } from '../auth/middleware.ts';
import { createUserNotification } from '../notifications/service.ts';
import { readRawPrivateAssetBuffer } from '../storage/service.ts';
import {
  addLicenseKeysToProduct,
  attachPrivateAssetToProduct,
  createProductRecord,
  listPublicProducts,
} from './service.ts';

export const productsRouter = Router();

const uploadAssetSchema = z.object({
  filename: z.string().trim().min(3).max(200),
  mimeType: z.string().trim().min(3).max(120),
  contentBase64: z.string().min(4),
  isPublicPreview: z.boolean().optional(),
});

productsRouter.get('/', authenticateOptional, async (req: ApiRequest, res, next) => {
  try {
    const dynamicAttrs: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.query)) {
      if (k.startsWith('attr_') && typeof v === 'string' && v.trim()) {
        dynamicAttrs[k.slice(5)] = v.trim();
      }
    }

    const isAdmin = Boolean(req.auth?.permissions.includes('admin:products_review'));
    const includeAllStatuses = req.query.includeAllStatuses === 'true' && isAdmin;

    const rawSort = typeof req.query.sort === 'string' ? req.query.sort : undefined;
    const sort =
      rawSort === 'price_asc' || rawSort === 'price_desc' || rawSort === 'popular' || rawSort === 'newest'
        ? rawSort
        : 'newest';

    const result = await listPublicProducts({
      categorySlug: typeof req.query.category === 'string' ? req.query.category : undefined,
      productType: typeof req.query.productType === 'string' ? req.query.productType : undefined,
      deliveryType: typeof req.query.deliveryType === 'string' ? req.query.deliveryType : undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      sellerSlug: typeof req.query.seller === 'string' ? req.query.seller : undefined,
      minPriceIrr: req.query.minPriceIrr ? Number(req.query.minPriceIrr) : undefined,
      maxPriceIrr: req.query.maxPriceIrr ? Number(req.query.maxPriceIrr) : undefined,
      includeAllStatuses,
      dynamicAttrs,
      sort,
      page: req.query.page ? Number(req.query.page) : 1,
      pageSize: req.query.pageSize ? Number(req.query.pageSize) : 24,
    });

    sendSuccess(res, { products: result.items }, 200, {
      page: result.page,
      pageSize: result.pageSize,
      total: result.total,
    });
  } catch (err) {
    next(err);
  }
});

productsRouter.get('/mine', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const [seller] = await db
      .select()
      .from(sellers)
      .where(eq(sellers.userId, req.auth!.user.id))
      .limit(1);

    if (!seller) {
      sendSuccess(res, { products: [] });
      return;
    }

    const rows = await db
      .select({
        id: products.id,
        categoryId: products.categoryId,
        title: products.title,
        slug: products.slug,
        summary: products.summary,
        description: products.description,
        productType: products.productType,
        deliveryType: products.deliveryType,
        priceIrr: products.priceIrr,
        priceCurrencyCode: products.priceCurrencyCode,
        priceAmountMinor: products.priceAmountMinor,
        status: products.status,
        salesCount: products.salesCount,
        reviewNote: products.reviewNote,
        createdAt: products.createdAt,
      })
      .from(products)
      .where(eq(products.sellerId, seller.id))
      .orderBy(desc(products.createdAt));

    sendSuccess(res, { products: rows });
  } catch (err) {
    next(err);
  }
});

productsRouter.get('/:slug/preview-image', async (req, res, next) => {
  try {
    const [product] = await db.select({ id: products.id, status: products.status })
      .from(products).where(eq(products.slug, req.params.slug)).limit(1);
    if (!product || product.status !== 'approved') {
      throw new AppError(404, 'PRODUCT_PREVIEW_NOT_FOUND', 'تصویر محصول یافت نشد.');
    }
    const [asset] = await db.select().from(productAssets)
      .where(and(eq(productAssets.productId, product.id), eq(productAssets.isPublicPreview, true)))
      .orderBy(desc(productAssets.createdAt)).limit(1);
    if (!asset || !asset.mimeType.startsWith('image/') || asset.scanStatus === 'infected' || asset.quarantinedAt) {
      throw new AppError(404, 'PRODUCT_PREVIEW_NOT_FOUND', 'تصویر تأییدشده‌ای برای این محصول وجود ندارد.');
    }
    const buffer = await readRawPrivateAssetBuffer(asset.storageDriver, asset.storageKey);
    res.setHeader('Content-Type', asset.mimeType);
    res.setHeader('Content-Length', String(buffer.length));
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(buffer);
  } catch (err) {
    next(err);
  }
});

productsRouter.get('/:slug/reviews', async (req, res, next) => {
  try {
    const [product] = await db.select({ id: products.id, status: products.status })
      .from(products).where(eq(products.slug, req.params.slug)).limit(1);
    if (!product || product.status !== 'approved') {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'محصول مورد نظر یافت نشد.');
    }
    const page = Math.max(1, Math.min(100000, Number(req.query.page) || 1));
    const pageSize = Math.max(1, Math.min(50, Number(req.query.pageSize) || 20));
    const [summary] = await db.select({
      count: sql<string>`count(*)`,
      average: sql<string>`COALESCE(AVG(${productReviews.rating}), 0)`,
    }).from(productReviews).where(and(
      eq(productReviews.productId, product.id),
      eq(productReviews.status, 'approved'),
    ));
    const rows = await db.select({
      id: productReviews.id,
      rating: productReviews.rating,
      title: productReviews.title,
      body: productReviews.body,
      createdAt: productReviews.createdAt,
      buyerName: sql<string>`split_part(${users.fullName}, ' ', 1)`,
    }).from(productReviews)
      .innerJoin(users, eq(productReviews.buyerId, users.id))
      .where(and(eq(productReviews.productId, product.id), eq(productReviews.status, 'approved')))
      .orderBy(desc(productReviews.createdAt))
      .limit(pageSize).offset((page - 1) * pageSize);
    sendSuccess(res, { reviews: rows, summary: {
      count: Number(summary?.count || 0),
      averageRating: Number(Number(summary?.average || 0).toFixed(2)),
    } }, 200, { page, pageSize, total: Number(summary?.count || 0) });
  } catch (err) { next(err); }
});

productsRouter.post('/:slug/reviews', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const parsed = createProductReviewSchema.parse(req.body);
    const [product] = await db.select({ id: products.id, status: products.status })
      .from(products).where(eq(products.slug, req.params.slug)).limit(1);
    if (!product || product.status !== 'approved') {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'محصول مورد نظر یافت نشد.');
    }
    const [eligible] = await db.select({
      itemId: orderItems.id,
    }).from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .leftJoin(productReviews, eq(productReviews.orderItemId, orderItems.id))
      .where(and(
        eq(orderItems.productId, product.id),
        eq(orders.buyerId, req.auth!.user.id),
        eq(orders.paymentStatus, 'verified'),
        inArray(orderItems.deliveryStatus, ['buyer_confirmed', 'auto_delivered']),
        isNull(productReviews.id),
      ))
      .orderBy(desc(orderItems.createdAt))
      .limit(1);
    if (!eligible) {
      const [priorPurchase] = await db.select({ itemId: orderItems.id })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(and(
          eq(orderItems.productId, product.id),
          eq(orders.buyerId, req.auth!.user.id),
          eq(orders.paymentStatus, 'verified'),
          inArray(orderItems.deliveryStatus, ['buyer_confirmed', 'auto_delivered']),
        ))
        .limit(1);
      if (priorPurchase) {
        throw new AppError(409, 'REVIEW_ALREADY_EXISTS', 'برای تمام خریدهای واجد شرایط این محصول قبلاً نظر ثبت شده است.');
      }
      throw new AppError(403, 'PURCHASE_NOT_ELIGIBLE', 'ثبت نظر فقط پس از پرداخت تأییدشده و دریافت محصول امکان‌پذیر است.');
    }
    const [review] = await db.insert(productReviews).values({
      productId: product.id,
      orderItemId: eligible.itemId,
      buyerId: req.auth!.user.id,
      rating: parsed.rating,
      title: parsed.title ?? null,
      body: parsed.body,
      status: 'pending',
    }).returning({
      id: productReviews.id,
      rating: productReviews.rating,
      title: productReviews.title,
      body: productReviews.body,
      status: productReviews.status,
      createdAt: productReviews.createdAt,
    });
    sendSuccess(res, { review }, 201);
  } catch (err) {
    if ((err as { code?: string })?.code === '23505') {
      next(new AppError(409, 'REVIEW_ALREADY_EXISTS', 'برای این خرید قبلاً نظر ثبت شده است.'));
      return;
    }
    next(err);
  }
});

productsRouter.get('/:slug', authenticateOptional, async (req: ApiRequest, res, next) => {
  try {
    const [row] = await db
      .select({
        id: products.id,
        sellerId: products.sellerId,
        isPlatformOwned: products.isPlatformOwned,
        categoryId: products.categoryId,
        categoryNameFa: categories.nameFa,
        categorySlug: categories.slug,
        sellerShopName: sellers.shopName,
        sellerShopSlug: sellers.shopSlug,
        sellerStatus: sellers.status,
        title: products.title,
        slug: products.slug,
        summary: products.summary,
        description: products.description,
        productType: products.productType,
        deliveryType: products.deliveryType,
        priceIrr: products.priceIrr,
        compareAtPriceIrr: products.compareAtPriceIrr,
        priceCurrencyCode: products.priceCurrencyCode,
        priceAmountMinor: products.priceAmountMinor,
        compareAtPriceAmountMinor: products.compareAtPriceAmountMinor,
        status: products.status,
        attributes: products.attributes,
        manualInstructions: products.manualInstructions,
        salesCount: products.salesCount,
        createdAt: products.createdAt,
      })
      .from(products)
      .innerJoin(categories, eq(products.categoryId, categories.id))
      .leftJoin(sellers, eq(products.sellerId, sellers.id))
      .where(eq(products.slug, req.params.slug))
      .limit(1);

    if (!row) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'محصول مورد نظر یافت نشد.');
    }

    const isAdmin = Boolean(req.auth?.permissions.includes('admin:products_review'));
    const isHiddenFromPublic =
      row.status !== 'approved' || (!row.isPlatformOwned && row.sellerStatus === 'suspended');
    if (isHiddenFromPublic && !isAdmin) {
      let isOwner = false;
      if (req.auth && row.sellerId) {
        const [seller] = await db
          .select({ id: sellers.id })
          .from(sellers)
          .where(eq(sellers.userId, req.auth.user.id))
          .limit(1);
        isOwner = seller?.id === row.sellerId;
      }
      if (!isOwner) {
        throw new AppError(404, 'PRODUCT_NOT_FOUND', 'محصول مورد نظر یافت نشد.');
      }
    }

    const assets = await db
      .select({
        id: productAssets.id,
        originalFilename: productAssets.originalFilename,
        mimeType: productAssets.mimeType,
        sizeBytes: productAssets.sizeBytes,
      })
      .from(productAssets)
      .where(eq(productAssets.productId, row.id));

    const availableKeys = await db
      .select({ id: licenseKeys.id })
      .from(licenseKeys)
      .where(and(eq(licenseKeys.productId, row.id), eq(licenseKeys.status, 'available')));

    const [reviewSummary] = await db.select({
      count: sql<string>`count(*)`,
      average: sql<string>`COALESCE(AVG(${productReviews.rating}), 0)`,
    }).from(productReviews).where(and(
      eq(productReviews.productId, row.id),
      eq(productReviews.status, 'approved'),
    ));

    sendSuccess(res, {
      product: {
        ...row,
        assetCount: assets.length,
        hasLicenseKeyInventory: availableKeys.length > 0,
        reviewCount: Number(reviewSummary?.count || 0),
        averageRating: Number(Number(reviewSummary?.average || 0).toFixed(2)),
      },
    });
  } catch (err) {
    next(err);
  }
});

productsRouter.post('/', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const canManageProducts =
      req.auth!.permissions.includes('seller:manage_products') ||
      req.auth!.permissions.includes('admin:products_review');

    if (!canManageProducts) {
      throw new AppError(403, 'FORBIDDEN', 'برای ثبت محصول باید فروشنده تأییدشده یا مدیر باشید.');
    }

    const parsed = createProductSchema.parse(req.body);
    const created = await createProductRecord(
      req.auth!.user.id,
      req.auth!.permissions,
      parsed,
      req,
    );
    sendSuccess(res, { product: created }, 201);
  } catch (err) {
    next(err);
  }
});

productsRouter.patch('/:id', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const productId = Number(req.params.id);
    if (!Number.isInteger(productId) || productId <= 0) {
      throw new AppError(400, 'INVALID_ID', 'شناسه محصول نامعتبر است.');
    }

    const [existing] = await db.select().from(products).where(eq(products.id, productId)).limit(1);
    if (!existing) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'محصول یافت نشد.');
    }

    const isAdmin = req.auth!.permissions.includes('admin:products_review');
    if (!isAdmin) {
      const [seller] = await db
        .select()
        .from(sellers)
        .where(eq(sellers.userId, req.auth!.user.id))
        .limit(1);
      if (!seller || existing.sellerId !== seller.id) {
        throw new AppError(403, 'FORBIDDEN', 'شما مجوز ویرایش این محصول را ندارید.');
      }
    }

    const parsed = updateProductSchema.parse(req.body);
    const effectiveCurrency = parsed.priceCurrencyCode ?? existing.priceCurrencyCode;
    if (
      (parsed.priceAmountMinor !== undefined || parsed.priceCurrencyCode !== undefined || parsed.compareAtPriceAmountMinor !== undefined) &&
      effectiveCurrency !== 'IRR' && effectiveCurrency !== 'USD'
    ) {
      throw new AppError(400, 'PRODUCT_CURRENCY_UNSUPPORTED', 'واحد قیمت محصول باید IRR یا USD باشد.');
    }
    const effectivePrice = parsed.priceAmountMinor ?? existing.priceAmountMinor;
    const effectiveCompareAt =
      parsed.compareAtPriceAmountMinor !== undefined
        ? parsed.compareAtPriceAmountMinor
        : existing.compareAtPriceAmountMinor;
    if (effectiveCompareAt !== null && effectiveCompareAt !== undefined && effectiveCompareAt <= effectivePrice) {
      throw new AppError(400, 'INVALID_COMPARE_AT_PRICE', 'قیمت قبل از تخفیف باید بیشتر از قیمت فروش باشد.');
    }

    let nextAttributes = existing.attributes;
    if (parsed.attributes) {
      const targetCatId = parsed.categoryId ?? existing.categoryId;
      const catAttrs = await db
        .select()
        .from(categoryAttributes)
        .where(eq(categoryAttributes.categoryId, targetCatId));
      const check = validateProductAttributesAgainstSchema(parsed.attributes, catAttrs);
      if (!check.valid) {
        throw new AppError(400, 'INVALID_PRODUCT_ATTRIBUTES', 'ویژگی‌های محصول نامعتبر هستند.', check.errors);
      }
      nextAttributes = check.sanitized;
    }

    const [updated] = await db
      .update(products)
      .set({
        ...(parsed.title !== undefined ? { title: parsed.title } : {}),
        ...(parsed.slug !== undefined ? { slug: parsed.slug } : {}),
        ...(parsed.summary !== undefined ? { summary: parsed.summary } : {}),
        ...(parsed.description !== undefined ? { description: parsed.description } : {}),
        ...((parsed.priceAmountMinor !== undefined || parsed.priceCurrencyCode !== undefined) ? {
          priceIrr: effectiveCurrency === 'IRR' ? effectivePrice : 0,
          priceAmountMinor: effectivePrice,
          priceCurrencyCode: effectiveCurrency,
        } : {}),
        ...((parsed.compareAtPriceAmountMinor !== undefined || parsed.priceCurrencyCode !== undefined) ? {
          compareAtPriceIrr: effectiveCurrency === 'IRR' ? (effectiveCompareAt ?? null) : null,
          ...(parsed.compareAtPriceAmountMinor !== undefined ? { compareAtPriceAmountMinor: parsed.compareAtPriceAmountMinor } : {}),
        } : {}),
        ...(parsed.categoryId !== undefined ? { categoryId: parsed.categoryId } : {}),
        ...(parsed.productType !== undefined ? { productType: parsed.productType } : {}),
        ...(parsed.deliveryType !== undefined ? { deliveryType: parsed.deliveryType } : {}),
        ...(parsed.manualInstructions !== undefined ? { manualInstructions: parsed.manualInstructions } : {}),
        attributes: nextAttributes,
        updatedAt: new Date(),
      })
      .where(eq(products.id, productId))
      .returning();

    const sellerEditedApprovedProduct = !isAdmin && existing.status === 'approved';
    if (sellerEditedApprovedProduct) {
      const [reviewQueued] = await db.update(products)
        .set({ status: 'pending_review', reviewNote: null, reviewedBy: null, reviewedAt: null, updatedAt: new Date() })
        .where(eq(products.id, productId))
        .returning();
      if (reviewQueued) Object.assign(updated, reviewQueued);
    }

    await recordAuditLog({
      actorUserId: req.auth!.user.id,
      action: 'product.updated',
      targetType: 'product',
      targetId: productId,
      metadata: { changedFields: Object.keys(parsed), sentBackForReview: sellerEditedApprovedProduct },
      req,
    });
    const { autoPayloadTemplate: _hidden, ...safeUpdated } = updated;
    sendSuccess(res, { product: safeUpdated });
  } catch (err) {
    next(err);
  }
});

productsRouter.delete('/:id', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const productId = Number(req.params.id);
    if (!Number.isInteger(productId) || productId <= 0) {
      throw new AppError(400, 'INVALID_ID', 'شناسه محصول نامعتبر است.');
    }
    const [existing] = await db.select().from(products).where(eq(products.id, productId)).limit(1);
    if (!existing) throw new AppError(404, 'PRODUCT_NOT_FOUND', 'محصول یافت نشد.');

    const isAdmin = req.auth!.permissions.includes('admin:products_review');
    if (!isAdmin) {
      const [seller] = await db.select({ id: sellers.id }).from(sellers)
        .where(eq(sellers.userId, req.auth!.user.id)).limit(1);
      if (!seller || existing.sellerId !== seller.id) {
        throw new AppError(403, 'FORBIDDEN', 'شما مجوز حذف این محصول را ندارید.');
      }
    }

    // Archive instead of hard-delete: preserve order history, financial snapshots, and delivery evidence.
    await db.update(products)
      .set({ status: 'archived', updatedAt: new Date() })
      .where(eq(products.id, productId));

    await recordAuditLog({
      actorUserId: req.auth!.user.id,
      action: 'product.archived',
      targetType: 'product',
      targetId: productId,
      metadata: { previousStatus: existing.status, mode: 'soft_archive' },
      req,
    });
    sendSuccess(res, { productId, status: 'archived' });
  } catch (err) {
    next(err);
  }
});

productsRouter.patch(
  '/:id/review',
  requireAuth,
  requirePermission('admin:products_review'),
  async (req: ApiRequest, res, next) => {
    try {
      const productId = Number(req.params.id);
      if (!Number.isInteger(productId) || productId <= 0) {
        throw new AppError(400, 'INVALID_ID', 'شناسه محصول نامعتبر است.');
      }
      const parsed = adminReviewProductSchema.parse(req.body);

      const [updated] = await db
        .update(products)
        .set({
          status: parsed.status,
          reviewNote: parsed.reviewNote ?? null,
          reviewedBy: req.auth!.user.id,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(products.id, productId))
        .returning();

      if (!updated) {
        throw new AppError(404, 'PRODUCT_NOT_FOUND', 'محصول یافت نشد.');
      }

      await recordAuditLog({
        actorUserId: req.auth!.user.id,
        action: 'product.reviewed',
        targetType: 'product',
        targetId: productId,
        metadata: { status: parsed.status, reviewNote: parsed.reviewNote },
        req,
      });

      if (updated.sellerId) {
        const [seller] = await db
          .select({ userId: sellers.userId })
          .from(sellers)
          .where(eq(sellers.id, updated.sellerId))
          .limit(1);
        if (seller) {
          await createUserNotification({
            userId: seller.userId,
            eventType: 'product.reviewed',
            title: `نتیجه بررسی محصول «${updated.title}»`,
            body: `وضعیت جدید محصول: ${parsed.status}${parsed.reviewNote ? ` — یادداشت مدیر: ${parsed.reviewNote}` : ''}`,
            category: 'seller',
            metadata: { productId: updated.id, status: parsed.status },
          });
        }
      }

      const { autoPayloadTemplate: _hidden, ...safeUpdated } = updated;
      sendSuccess(res, { product: safeUpdated });
    } catch (err) {
      next(err);
    }
  },
);

productsRouter.post('/:id/license-keys', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const productId = Number(req.params.id);
    if (!Number.isInteger(productId) || productId <= 0) {
      throw new AppError(400, 'INVALID_ID', 'شناسه محصول نامعتبر است.');
    }
    const parsed = addLicenseKeysSchema.parse(req.body);
    const data = await addLicenseKeysToProduct(
      productId,
      req.auth!.user.id,
      req.auth!.permissions,
      parsed.keys,
      req,
    );
    sendSuccess(res, data, 201);
  } catch (err) {
    next(err);
  }
});

productsRouter.post('/:id/assets', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const productId = Number(req.params.id);
    if (!Number.isInteger(productId) || productId <= 0) {
      throw new AppError(400, 'INVALID_ID', 'شناسه محصول نامعتبر است.');
    }
    const parsed = uploadAssetSchema.parse(req.body);
    const asset = await attachPrivateAssetToProduct(
      productId,
      req.auth!.user.id,
      req.auth!.permissions,
      parsed,
      req,
    );
    sendSuccess(res, { asset }, 201);
  } catch (err) {
    next(err);
  }
});

productsRouter.get('/:id/inventory', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const productId = Number(req.params.id);
    if (!Number.isInteger(productId) || productId <= 0) {
      throw new AppError(400, 'INVALID_ID', 'شناسه محصول نامعتبر است.');
    }

    const [product] = await db.select().from(products).where(eq(products.id, productId)).limit(1);
    if (!product) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'محصول یافت نشد.');
    }

    const isAdmin = req.auth!.permissions.includes('admin:products_review');
    if (!isAdmin) {
      const [seller] = await db
        .select({ id: sellers.id })
        .from(sellers)
        .where(eq(sellers.userId, req.auth!.user.id))
        .limit(1);
      if (!seller || product.sellerId !== seller.id) {
        throw new AppError(403, 'FORBIDDEN', 'شما مجوز مشاهده موجودی این محصول را ندارید.');
      }
    }

    const assets = await db
      .select({
        id: productAssets.id,
        originalFilename: productAssets.originalFilename,
        mimeType: productAssets.mimeType,
        sizeBytes: productAssets.sizeBytes,
        sha256: productAssets.sha256,
        storageDriver: productAssets.storageDriver,
        scanStatus: productAssets.scanStatus,
        scanEngine: productAssets.scanEngine,
        scanSummary: productAssets.scanSummary,
        scannedAt: productAssets.scannedAt,
        quarantinedAt: productAssets.quarantinedAt,
        createdAt: productAssets.createdAt,
      })
      .from(productAssets)
      .where(eq(productAssets.productId, productId))
      .orderBy(desc(productAssets.createdAt));

    const keyCounts = await db
      .select({
        status: licenseKeys.status,
        count: sql<string>`count(*)`,
      })
      .from(licenseKeys)
      .where(eq(licenseKeys.productId, productId))
      .groupBy(licenseKeys.status);

    const licenseSummary = {
      available: 0,
      reserved: 0,
      allocated: 0,
    };
    for (const row of keyCounts) {
      if (row.status === 'available') licenseSummary.available = Number(row.count);
      if (row.status === 'reserved') licenseSummary.reserved = Number(row.count);
      if (row.status === 'allocated') licenseSummary.allocated = Number(row.count);
    }

    sendSuccess(res, {
      productId,
      assets,
      licenseSummary,
    });
  } catch (err) {
    next(err);
  }
});
