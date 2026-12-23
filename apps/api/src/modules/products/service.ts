import { and, asc, desc, eq, gte, ilike, isNull, lte, or, sql } from 'drizzle-orm';
import type { Request } from 'express';
import {
  categories,
  categoryAttributes,
  db,
  licenseKeys,
  productAssets,
  products,
  sellers,
} from '../../../../../packages/database/index.ts';
import { validateProductAttributesAgainstSchema } from '../../../../../packages/validation/index.ts';
import { recordAuditLog } from '../../core/audit.ts';
import { encryptSensitiveText, sha256Hex } from '../../core/crypto.ts';
import { AppError } from '../../core/errors.ts';
import { enqueueJob, QUEUE_NAMES } from '../jobs/queues.ts';
import { scanBufferWithClamAv } from '../storage/scanner.ts';
import { storePrivateAsset } from '../storage/service.ts';

export async function listPublicProducts(filters: {
  categorySlug?: string;
  productType?: string;
  deliveryType?: string;
  search?: string;
  minPriceIrr?: number;
  maxPriceIrr?: number;
  sellerSlug?: string;
  includeAllStatuses?: boolean;
  dynamicAttrs?: Record<string, string>;
  sort?: 'newest' | 'price_asc' | 'price_desc' | 'popular';
  page?: number;
  pageSize?: number;
}) {
  const page = Math.max(1, filters.page || 1);
  const pageSize = Math.min(50, Math.max(1, filters.pageSize || 24));
  const offset = (page - 1) * pageSize;

  const conditions = [];
  if (!filters.includeAllStatuses) {
    conditions.push(eq(products.status, 'approved'));
    conditions.push(
      or(
        eq(products.isPlatformOwned, true),
        isNull(products.sellerId),
        eq(sellers.status, 'approved'),
      ),
    );
  }
  if (filters.productType) {
    conditions.push(eq(products.productType, filters.productType));
  }
  if (filters.deliveryType) {
    conditions.push(eq(products.deliveryType, filters.deliveryType));
  }
  if (filters.minPriceIrr !== undefined) {
    conditions.push(gte(products.priceIrr, filters.minPriceIrr));
  }
  if (filters.maxPriceIrr !== undefined) {
    conditions.push(lte(products.priceIrr, filters.maxPriceIrr));
  }
  if (filters.search) {
    const pattern = `%${filters.search.trim()}%`;
    conditions.push(or(ilike(products.title, pattern), ilike(products.summary, pattern)));
  }

  if (filters.categorySlug) {
    const [cat] = await db
      .select()
      .from(categories)
      .where(eq(categories.slug, filters.categorySlug))
      .limit(1);
    if (cat) {
      // Traverse every descendant in PostgreSQL. UNION (not UNION ALL)
      // prevents repeated visits if legacy category data contains a parent cycle.
      conditions.push(sql`${products.categoryId} IN (
        WITH RECURSIVE category_tree(id) AS (
          SELECT ${cat.id}::integer
          UNION
          SELECT child.id
          FROM categories AS child
          INNER JOIN category_tree AS parent ON child.parent_id = parent.id
        )
        SELECT id FROM category_tree
      )`);
    } else {
      return { items: [], total: 0, page, pageSize };
    }
  }

  if (filters.sellerSlug) {
    const [seller] = await db
      .select({ id: sellers.id })
      .from(sellers)
      .where(eq(sellers.shopSlug, filters.sellerSlug))
      .limit(1);
    if (!seller) {
      return { items: [], total: 0, page, pageSize };
    }
    conditions.push(eq(products.sellerId, seller.id));
  }

  if (filters.dynamicAttrs) {
    for (const [key, val] of Object.entries(filters.dynamicAttrs)) {
      if (/^[a-z][a-z0-9_]*$/.test(key) && val) {
        conditions.push(sql`${products.attributes}->>${key} = ${val}`);
      }
    }
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const rows = await db
    .select({
      id: products.id,
      sellerId: products.sellerId,
      isPlatformOwned: products.isPlatformOwned,
      categoryId: products.categoryId,
      categoryNameFa: categories.nameFa,
      categorySlug: categories.slug,
      sellerShopName: sellers.shopName,
      sellerShopSlug: sellers.shopSlug,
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
    .where(whereClause)
    .orderBy(
      filters.sort === 'price_asc'
        ? asc(products.priceIrr)
        : filters.sort === 'price_desc'
          ? desc(products.priceIrr)
          : filters.sort === 'popular'
            ? desc(products.salesCount)
            : desc(products.createdAt),
    )
    .limit(pageSize)
    .offset(offset);

  const [countRow] = await db
    .select({ total: sql<string>`count(*)` })
    .from(products)
    .innerJoin(categories, eq(products.categoryId, categories.id))
    .leftJoin(sellers, eq(products.sellerId, sellers.id))
    .where(whereClause);

  return {
    items: rows,
    total: Number(countRow?.total || 0),
    page,
    pageSize,
  };
}

export async function createProductRecord(
  actorUserId: number,
  actorPermissions: string[],
  input: {
    categoryId: number;
    title: string;
    slug: string;
    summary: string;
    description: string;
    productType: string;
    deliveryType: string;
    priceCurrencyCode: 'IRR' | 'USD';
    priceAmountMinor: number;
    compareAtPriceAmountMinor?: number | null;
    isPlatformOwned?: boolean;
    attributes: Record<string, unknown>;
    autoPayloadTemplate?: string;
    manualInstructions?: string;
    submitForReview?: boolean;
  },
  req: Request,
) {
  const [cat] = await db
    .select()
    .from(categories)
    .where(eq(categories.id, input.categoryId))
    .limit(1);

  if (!cat || !cat.isActive) {
    throw new AppError(404, 'CATEGORY_NOT_FOUND', 'دسته‌بندی انتخاب‌شده معتبر یا فعال نیست.');
  }

  const catAttrs = await db
    .select()
    .from(categoryAttributes)
    .where(eq(categoryAttributes.categoryId, cat.id));

  const attrCheck = validateProductAttributesAgainstSchema(input.attributes, catAttrs);
  if (!attrCheck.valid) {
    throw new AppError(400, 'INVALID_PRODUCT_ATTRIBUTES', 'ویژگی‌های اختصاصی دسته‌بندی تکمیل یا معتبر نیستند.', attrCheck.errors);
  }

  const isAdmin = actorPermissions.includes('admin:products_review');
  const isPlatformOwned = Boolean(input.isPlatformOwned && isAdmin);

  let sellerId: number | null = null;
  if (!isPlatformOwned) {
    const [seller] = await db
      .select()
      .from(sellers)
      .where(eq(sellers.userId, actorUserId))
      .limit(1);

    if (!seller || seller.status !== 'approved') {
      throw new AppError(403, 'SELLER_NOT_APPROVED', 'فقط فروشندگان تأییدشده یا فروشگاه اصلی می‌توانند محصول ثبت کنند.');
    }
    sellerId = seller.id;
  }

  const initialStatus = isAdmin && isPlatformOwned
    ? 'approved'
    : input.submitForReview === false
      ? 'draft'
      : 'pending_review';

  const [created] = await db
    .insert(products)
    .values({
      sellerId,
      isPlatformOwned,
      categoryId: cat.id,
      title: input.title,
      slug: input.slug,
      summary: input.summary,
      description: input.description,
      productType: input.productType,
      deliveryType: input.deliveryType,
      priceIrr: input.priceCurrencyCode === 'IRR' ? input.priceAmountMinor : 0,
      compareAtPriceIrr: input.priceCurrencyCode === 'IRR' ? (input.compareAtPriceAmountMinor ?? null) : null,
      priceCurrencyCode: input.priceCurrencyCode,
      priceAmountMinor: input.priceAmountMinor,
      compareAtPriceAmountMinor: input.compareAtPriceAmountMinor ?? null,
      status: initialStatus,
      attributes: attrCheck.sanitized,
      autoPayloadTemplate: input.autoPayloadTemplate
        ? encryptSensitiveText(input.autoPayloadTemplate)
        : null,
      manualInstructions: input.manualInstructions || null,
    })
    .returning();

  await recordAuditLog({
    actorUserId,
    action: 'product.created',
    targetType: 'product',
    targetId: created.id,
    metadata: { slug: created.slug, isPlatformOwned, status: created.status },
    req,
  });

  // Never expose encrypted autoPayloadTemplate back on public/list DTO
  const { autoPayloadTemplate: _hidden, ...safeProduct } = created;
  return safeProduct;
}

export async function addLicenseKeysToProduct(
  productId: number,
  actorUserId: number,
  actorPermissions: string[],
  rawKeys: string[],
  req: Request,
) {
  const [product] = await db.select().from(products).where(eq(products.id, productId)).limit(1);
  if (!product) {
    throw new AppError(404, 'PRODUCT_NOT_FOUND', 'محصول یافت نشد.');
  }

  const isAdmin = actorPermissions.includes('admin:products_review');
  if (!isAdmin) {
    const [seller] = await db.select().from(sellers).where(eq(sellers.userId, actorUserId)).limit(1);
    if (!seller || product.sellerId !== seller.id) {
      throw new AppError(403, 'FORBIDDEN', 'شما مالک این محصول نیستید.');
    }
  }

  let added = 0;
  for (const key of rawKeys) {
    const trimmed = key.trim();
    if (!trimmed) continue;
    const fingerprint = sha256Hex(`${productId}:${trimmed}`);
    const ciphertext = encryptSensitiveText(trimmed);

    const inserted = await db
      .insert(licenseKeys)
      .values({
        productId,
        keyCiphertext: ciphertext,
        keyFingerprint: fingerprint,
        status: 'available',
      })
      .onConflictDoNothing()
      .returning({ id: licenseKeys.id });

    if (inserted.length > 0) added += 1;
  }

  await recordAuditLog({
    actorUserId,
    action: 'product.license_keys_added',
    targetType: 'product',
    targetId: productId,
    metadata: { addedCount: added },
    req,
  });

  return { addedCount: added };
}

export async function attachPrivateAssetToProduct(
  productId: number,
  actorUserId: number,
  actorPermissions: string[],
  fileInput: {
    filename: string;
    mimeType: string;
    contentBase64: string;
    isPublicPreview?: boolean;
  },
  req: Request,
) {
  const [product] = await db.select().from(products).where(eq(products.id, productId)).limit(1);
  if (!product) {
    throw new AppError(404, 'PRODUCT_NOT_FOUND', 'محصول یافت نشد.');
  }

  const isAdmin = actorPermissions.includes('admin:products_review');
  if (!isAdmin) {
    const [seller] = await db.select().from(sellers).where(eq(sellers.userId, actorUserId)).limit(1);
    if (!seller || product.sellerId !== seller.id) {
      throw new AppError(403, 'FORBIDDEN', 'شما مالک این محصول نیستید.');
    }
  }

  const buffer = Buffer.from(fileInput.contentBase64, 'base64');
  const stored = await storePrivateAsset({
    productId,
    filename: fileInput.filename,
    mimeType: fileInput.mimeType,
    buffer,
  });

  // Perform real ClamAV scan immediately; returns honest 'scan_unavailable' when CLAMAV_HOST is not set.
  const scanOutcome = await scanBufferWithClamAv(buffer);
  const now = new Date();

  const [asset] = await db
    .insert(productAssets)
    .values({
      productId,
      uploadedBy: actorUserId,
      originalFilename: fileInput.filename,
      mimeType: fileInput.mimeType,
      sizeBytes: stored.sizeBytes,
      sha256: stored.sha256,
      storageDriver: stored.storageDriver,
      storageKey: stored.storageKey,
      isPublicPreview: Boolean(fileInput.isPublicPreview),
      scanStatus: scanOutcome.status,
      scanEngine: scanOutcome.engine,
      scanSummary: scanOutcome.summary,
      scannedAt: scanOutcome.status === 'scan_unavailable' ? null : now,
      quarantinedAt: scanOutcome.status === 'infected' ? now : null,
    })
    .returning();

  if (scanOutcome.status === 'scan_failed') {
    await enqueueJob(
      QUEUE_NAMES.FILE_SCAN,
      'scan-asset',
      { assetId: asset.id },
      { jobId: `scan-asset-${asset.id}` },
    );
  }

  await recordAuditLog({
    actorUserId,
    action: 'product.asset_uploaded',
    targetType: 'product_asset',
    targetId: asset.id,
    metadata: {
      productId,
      sizeBytes: asset.sizeBytes,
      storageDriver: asset.storageDriver,
      scanStatus: asset.scanStatus,
    },
    req,
  });

  return {
    id: asset.id,
    productId: asset.productId,
    originalFilename: asset.originalFilename,
    mimeType: asset.mimeType,
    sizeBytes: asset.sizeBytes,
    sha256: asset.sha256,
    storageDriver: asset.storageDriver,
    scanStatus: asset.scanStatus,
    scanEngine: asset.scanEngine,
    scanSummary: asset.scanSummary,
    quarantinedAt: asset.quarantinedAt,
    createdAt: asset.createdAt,
  };
}
