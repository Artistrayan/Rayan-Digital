import { Router } from 'express';
import { asc, eq } from 'drizzle-orm';
import {
  categories,
  categoryAttributes,
  db,
} from '../../../../../packages/database/index.ts';
import {
  createCategoryAttributeSchema,
  createCategorySchema,
  updateCategorySchema,
} from '../../../../../packages/validation/index.ts';
import { recordAuditLog } from '../../core/audit.ts';
import { AppError, sendSuccess } from '../../core/errors.ts';
import { cacheDelete, cacheGetJson, cacheSetJson } from '../../core/redis.ts';
import { requireAuth, requirePermission, type ApiRequest } from '../auth/middleware.ts';

export const categoriesRouter = Router();

const CATEGORIES_CACHE_KEY = 'catalog:categories:all';

categoriesRouter.get('/', async (req, res, next) => {
  try {
    const includeInactive = req.query.includeInactive === 'true';
    if (!includeInactive) {
      const cached = await cacheGetJson<unknown[]>(CATEGORIES_CACHE_KEY);
      if (cached) {
        sendSuccess(res, { categories: cached });
        return;
      }
    }

    const allCats = await db
      .select()
      .from(categories)
      .orderBy(asc(categories.sortOrder), asc(categories.id));

    const allAttrs = await db
      .select()
      .from(categoryAttributes)
      .orderBy(asc(categoryAttributes.sortOrder), asc(categoryAttributes.id));

    const filteredCats = includeInactive ? allCats : allCats.filter((c) => c.isActive);
    const enriched = filteredCats.map((cat) => ({
      ...cat,
      attributes: allAttrs.filter((a) => a.categoryId === cat.id),
    }));

    if (!includeInactive) {
      await cacheSetJson(CATEGORIES_CACHE_KEY, enriched, 120);
    }

    sendSuccess(res, { categories: enriched });
  } catch (err) {
    next(err);
  }
});

categoriesRouter.get('/:slug', async (req, res, next) => {
  try {
    const [cat] = await db
      .select()
      .from(categories)
      .where(eq(categories.slug, req.params.slug))
      .limit(1);

    if (!cat) {
      throw new AppError(404, 'CATEGORY_NOT_FOUND', 'دسته‌بندی مورد نظر یافت نشد.');
    }

    const attrs = await db
      .select()
      .from(categoryAttributes)
      .where(eq(categoryAttributes.categoryId, cat.id))
      .orderBy(asc(categoryAttributes.sortOrder));

    const children = await db
      .select()
      .from(categories)
      .where(eq(categories.parentId, cat.id))
      .orderBy(asc(categories.sortOrder));

    sendSuccess(res, {
      category: { ...cat, attributes: attrs, children },
    });
  } catch (err) {
    next(err);
  }
});

categoriesRouter.post('/', requireAuth, requirePermission('admin:categories_manage'), async (req: ApiRequest, res, next) => {
  try {
    const parsed = createCategorySchema.parse(req.body);
    if (parsed.parentId) {
      const [parent] = await db
        .select({ id: categories.id })
        .from(categories)
        .where(eq(categories.id, parsed.parentId))
        .limit(1);
      if (!parent) {
        throw new AppError(404, 'PARENT_CATEGORY_NOT_FOUND', 'دسته‌بندی والد یافت نشد.');
      }
    }

    const [created] = await db
      .insert(categories)
      .values({
        parentId: parsed.parentId ?? null,
        nameFa: parsed.nameFa,
        slug: parsed.slug,
        description: parsed.description || null,
        sortOrder: parsed.sortOrder,
        isActive: parsed.isActive,
      })
      .returning();

    await cacheDelete(CATEGORIES_CACHE_KEY);
    await recordAuditLog({
      actorUserId: req.auth!.user.id,
      action: 'category.created',
      targetType: 'category',
      targetId: created.id,
      metadata: { slug: created.slug },
      req,
    });

    sendSuccess(res, { category: created }, 201);
  } catch (err) {
    next(err);
  }
});

categoriesRouter.patch('/:id', requireAuth, requirePermission('admin:categories_manage'), async (req: ApiRequest, res, next) => {
  try {
    const categoryId = Number(req.params.id);
    if (!Number.isInteger(categoryId) || categoryId <= 0) {
      throw new AppError(400, 'INVALID_ID', 'شناسه دسته‌بندی نامعتبر است.');
    }

    const parsed = updateCategorySchema.parse(req.body);
    if (parsed.parentId === categoryId) {
      throw new AppError(400, 'INVALID_PARENT', 'دسته‌بندی نمی‌تواند والد خودش باشد.');
    }

    const [updated] = await db
      .update(categories)
      .set({
        ...(parsed.parentId !== undefined ? { parentId: parsed.parentId } : {}),
        ...(parsed.nameFa !== undefined ? { nameFa: parsed.nameFa } : {}),
        ...(parsed.slug !== undefined ? { slug: parsed.slug } : {}),
        ...(parsed.description !== undefined ? { description: parsed.description || null } : {}),
        ...(parsed.sortOrder !== undefined ? { sortOrder: parsed.sortOrder } : {}),
        ...(parsed.isActive !== undefined ? { isActive: parsed.isActive } : {}),
        updatedAt: new Date(),
      })
      .where(eq(categories.id, categoryId))
      .returning();

    if (!updated) {
      throw new AppError(404, 'CATEGORY_NOT_FOUND', 'دسته‌بندی یافت نشد.');
    }

    await cacheDelete(CATEGORIES_CACHE_KEY);
    await recordAuditLog({
      actorUserId: req.auth!.user.id,
      action: 'category.updated',
      targetType: 'category',
      targetId: categoryId,
      req,
    });

    sendSuccess(res, { category: updated });
  } catch (err) {
    next(err);
  }
});

categoriesRouter.post(
  '/:id/attributes',
  requireAuth,
  requirePermission('admin:categories_manage'),
  async (req: ApiRequest, res, next) => {
    try {
      const categoryId = Number(req.params.id);
      if (!Number.isInteger(categoryId) || categoryId <= 0) {
        throw new AppError(400, 'INVALID_ID', 'شناسه دسته‌بندی نامعتبر است.');
      }

      const [cat] = await db
        .select({ id: categories.id })
        .from(categories)
        .where(eq(categories.id, categoryId))
        .limit(1);

      if (!cat) {
        throw new AppError(404, 'CATEGORY_NOT_FOUND', 'دسته‌بندی یافت نشد.');
      }

      const parsed = createCategoryAttributeSchema.parse(req.body);
      const [created] = await db
        .insert(categoryAttributes)
        .values({
          categoryId,
          key: parsed.key,
          labelFa: parsed.labelFa,
          fieldType: parsed.fieldType,
          isRequired: parsed.isRequired,
          isFilterable: parsed.isFilterable,
          options: parsed.options ?? null,
          sortOrder: parsed.sortOrder,
        })
        .returning();

      await cacheDelete(CATEGORIES_CACHE_KEY);
      await recordAuditLog({
        actorUserId: req.auth!.user.id,
        action: 'category_attribute.created',
        targetType: 'category_attribute',
        targetId: created.id,
        metadata: { categoryId, key: created.key },
        req,
      });

      sendSuccess(res, { attribute: created }, 201);
    } catch (err) {
      next(err);
    }
  },
);

categoriesRouter.delete(
  '/:id/attributes/:attributeId',
  requireAuth,
  requirePermission('admin:categories_manage'),
  async (req: ApiRequest, res, next) => {
    try {
      const categoryId = Number(req.params.id);
      const attributeId = Number(req.params.attributeId);
      if (!Number.isInteger(categoryId) || !Number.isInteger(attributeId)) {
        throw new AppError(400, 'INVALID_ID', 'شناسه نامعتبر است.');
      }

      await db
        .delete(categoryAttributes)
        .where(eq(categoryAttributes.id, attributeId));

      await cacheDelete(CATEGORIES_CACHE_KEY);
      sendSuccess(res, { deleted: true });
    } catch (err) {
      next(err);
    }
  },
);
