import { Router } from 'express';
import { desc, eq } from 'drizzle-orm';
import { db, sellers } from '../../../../../packages/database/index.ts';
import {
  adminReviewSellerSchema,
  sellerApplySchema,
  sellerSettingsSchema,
} from '../../../../../packages/validation/index.ts';
import { recordAuditLog } from '../../core/audit.ts';
import { AppError, sendSuccess } from '../../core/errors.ts';
import { requireAuth, requirePermission, type ApiRequest } from '../auth/middleware.ts';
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
    const list = await db.select().from(sellers).orderBy(desc(sellers.createdAt));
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
    sendSuccess(res, { seller: updated });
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
