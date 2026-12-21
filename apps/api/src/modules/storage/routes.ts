import { Router } from 'express';
import { and, eq, gt, lt, sql } from 'drizzle-orm';
import {
  db,
  deliveryRecords,
  orderItems,
  orders,
  productAssets,
} from '../../../../../packages/database/index.ts';
import { appConfig } from '../../../../../packages/config/index.ts';
import { recordAuditLog } from '../../core/audit.ts';
import { sha256Hex } from '../../core/crypto.ts';
import { AppError } from '../../core/errors.ts';
import { requireAuth, type ApiRequest } from '../auth/middleware.ts';
import { readPrivateAssetForDelivery } from './service.ts';

export const storageRouter = Router();

storageRouter.get('/download/:token', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const rawToken = String(req.params.token || '').trim();
    if (rawToken.length < 16) {
      throw new AppError(400, 'INVALID_DOWNLOAD_TOKEN', 'لینک دانلود معتبر نیست.');
    }

    const tokenHash = sha256Hex(rawToken);
    const now = new Date();

    const [record] = await db
      .select({
        delivery: deliveryRecords,
        item: orderItems,
        order: orders,
        asset: productAssets,
      })
      .from(deliveryRecords)
      .innerJoin(orderItems, eq(deliveryRecords.orderItemId, orderItems.id))
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .leftJoin(productAssets, eq(deliveryRecords.assetId, productAssets.id))
      .where(
        and(
          eq(deliveryRecords.downloadTokenHash, tokenHash),
          gt(deliveryRecords.downloadExpiresAt, now),
        ),
      )
      .limit(1);

    if (!record) {
      throw new AppError(404, 'DOWNLOAD_LINK_EXPIRED', 'لینک دانلود نامعتبر یا منقضی شده است.');
    }

    const isAdmin = req.auth!.permissions.includes('admin:orders_manage');
    if (record.order.buyerId !== req.auth!.user.id && !isAdmin) {
      throw new AppError(403, 'FORBIDDEN', 'شما مجوز دریافت این فایل را ندارید.');
    }

    if (record.order.paymentStatus !== 'verified') {
      throw new AppError(403, 'ORDER_NOT_PAID', 'پرداخت این سفارش هنوز تأیید نشده است.');
    }

    if (!record.asset) {
      throw new AppError(404, 'ASSET_NOT_FOUND', 'فایل متصل به این تحویل یافت نشد.');
    }

    if (record.asset.productId !== record.item.productId) {
      throw new AppError(404, 'ASSET_NOT_FOUND', 'فایل به این محصول تعلق ندارد.');
    }

    if (record.asset.scanStatus === 'infected' || record.asset.quarantinedAt) {
      throw new AppError(403, 'ASSET_QUARANTINED', 'این فایل در اسکن امنیتی مشکوک تشخیص داده شده و قرنطینه است.');
    }

    if (appConfig.clamav.requireCleanForDownload && record.asset.scanStatus !== 'clean') {
      throw new AppError(
        403,
        'ASSET_SCAN_REQUIRED',
        'این فایل هنوز تأییدیه اسکن بدافزار (clean) دریافت نکرده است.',
      );
    }

    // Atomically claim a download slot BEFORE reading from disk/S3 so
    // concurrent requests past maxDownloads cannot trigger extra storage I/O.
    const [downloadClaim] = await db
      .update(deliveryRecords)
      .set({
        downloadCount: sql`${deliveryRecords.downloadCount} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(deliveryRecords.id, record.delivery.id),
          lt(deliveryRecords.downloadCount, deliveryRecords.maxDownloads),
          gt(deliveryRecords.downloadExpiresAt, now),
        ),
      )
      .returning({ id: deliveryRecords.id });

    if (!downloadClaim) {
      throw new AppError(403, 'DOWNLOAD_LIMIT_REACHED', 'سقف تعداد دفعات دانلود این فایل تکمیل شده است یا لینک منقضی شده است.');
    }

    let loaded;
    try {
      loaded = await readPrivateAssetForDelivery({
        storageDriver: record.asset.storageDriver,
        storageKey: record.asset.storageKey,
        originalFilename: record.asset.originalFilename,
      });
    } catch (storageErr) {
      // Release the claimed slot if storage retrieval failed.
      await db
        .update(deliveryRecords)
        .set({
          downloadCount: sql`GREATEST(0, ${deliveryRecords.downloadCount} - 1)`,
          updatedAt: new Date(),
        })
        .where(eq(deliveryRecords.id, record.delivery.id))
        .catch(() => {});
      throw storageErr;
    }

    await recordAuditLog({
      actorUserId: req.auth!.user.id,
      action: 'delivery.asset_downloaded',
      targetType: 'delivery_record',
      targetId: record.delivery.id,
      metadata: { assetId: record.asset.id, orderId: record.order.id },
      req,
    });

    if (loaded.type === 'presigned_url') {
      res.redirect(302, loaded.url);
      return;
    }

    const asciiFallback = loaded.filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'download';
    res.setHeader('Content-Type', record.asset.mimeType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(loaded.filename)}`,
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(loaded.buffer);
  } catch (err) {
    next(err);
  }
});
