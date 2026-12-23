import { z } from 'zod';
import {
  ATTRIBUTE_FIELD_TYPES,
  DELIVERY_TYPES,
  PRODUCT_STATUSES,
  PRODUCT_TYPES,
  ROLE_CODES,
} from '../contracts/index.ts';

export const registerSchema = z.object({
  email: z.string().trim().email('ایمیل معتبر نیست').max(255),
  password: z
    .string()
    .min(8, 'رمز عبور باید حداقل ۸ کاراکتر باشد')
    .max(128, 'رمز عبور بیش از حد طولانی است'),
  fullName: z.string().trim().min(2, 'نام و نام خانوادگی حداقل ۲ کاراکتر باشد').max(120),
  phone: z
    .string()
    .trim()
    .regex(/^(\+98|0)?9\d{9}$/, 'شماره موبایل ایران معتبر نیست')
    .optional()
    .or(z.literal('')),
});

export const loginSchema = z.object({
  email: z.string().trim().email('ایمیل معتبر نیست').max(255),
  password: z.string().min(1, 'رمز عبور الزامی است').max(128),
});

export const firebaseExchangeSchema = z.object({
  idToken: z.string().min(10, 'توکن احراز هویت نامعتبر است'),
});

export const updateProfileSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  phone: z
    .string()
    .trim()
    .regex(/^(\+98|0)?9\d{9}$/, 'شماره موبایل ایران معتبر نیست')
    .optional()
    .or(z.literal('')),
  bio: z.string().trim().max(500).optional(),
});

export const passwordResetRequestSchema = z.object({
  email: z.string().trim().email('ایمیل معتبر نیست').max(255),
});

export const passwordResetConfirmSchema = z.object({
  token: z.string().trim().min(16, 'توکن بازیابی نامعتبر است'),
  newPassword: z.string().min(8, 'رمز عبور باید حداقل ۸ کاراکتر باشد').max(128),
});

export const bootstrapAdminSchema = z.object({
  passcode: z.string().min(8).max(128).optional(),
});

export const sellerApplySchema = z.object({
  shopName: z.string().trim().min(3, 'نام فروشگاه حداقل ۳ کاراکتر باشد').max(120),
  shopSlug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+$/, 'شناسه فروشگاه فقط می‌تواند شامل حروف انگلیسی کوچک، عدد و خط تیره باشد')
    .min(3)
    .max(80),
  description: z.string().trim().min(10, 'توضیحات فروشگاه حداقل ۱۰ کاراکتر باشد').max(2000),
  nationalId: z
    .string()
    .trim()
    .regex(/^\d{10}$/, 'کد ملی باید ۱۰ رقم باشد'),
  shebaNumber: z.string().trim().toUpperCase().regex(/^IR\d{24}$/, 'شماره شبا باید با IR و ۲۴ رقم باشد').optional(),
  supportPhone: z
    .string()
    .trim()
    .regex(/^(\+98|0)?9\d{9}$/, 'شماره تماس معتبر نیست'),
});

export const sellerSettingsSchema = z.object({
  shopName: z.string().trim().min(3).max(120).optional(),
  description: z.string().trim().min(10).max(2000).optional(),
  shebaNumber: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^IR\d{24}$/, 'شماره شبا معتبر نیست')
    .optional(),
  usdtWalletAddress: z.union([
    z.string().trim().regex(/^T[1-9A-HJ-NP-Za-km-z]{33}$/, 'آدرس کیف پول USDT روی شبکه TRC20 معتبر نیست'),
    z.literal(''),
    z.null(),
  ]).optional(),
  usdtNetworkCode: z.literal('TRC20').optional(),
  supportPhone: z
    .string()
    .trim()
    .regex(/^(\+98|0)?9\d{9}$/, 'شماره تماس معتبر نیست')
    .optional(),
});

export const adminReviewSellerSchema = z.object({
  action: z.enum(['approve', 'reject', 'suspend', 'activate']),
  kycStatus: z.enum(['verified', 'rejected']).optional(),
  commissionBps: z.number().int().min(0).max(5000).optional(),
  reviewNote: z.string().trim().max(500).optional(),
});

export const createCategorySchema = z.object({
  parentId: z.number().int().positive().nullable().optional(),
  nameFa: z.string().trim().min(2).max(120),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+$/, 'اسلاگ باید انگلیسی و بدون فاصله باشد')
    .min(2)
    .max(120),
  description: z.string().trim().max(1000).optional(),
  sortOrder: z.number().int().min(0).max(10000).default(0),
  isActive: z.boolean().default(true),
});

export const updateCategorySchema = createCategorySchema.partial();

export const createCategoryAttributeSchema = z.object({
  key: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]*$/, 'کلید ویژگی باید انگلیسی و snake_case باشد')
    .min(2)
    .max(64),
  labelFa: z.string().trim().min(2).max(120),
  fieldType: z.enum(ATTRIBUTE_FIELD_TYPES),
  isRequired: z.boolean().default(false),
  isFilterable: z.boolean().default(false),
  options: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(100),
        value: z.string().trim().min(1).max(100),
      }),
    )
    .nullable()
    .optional(),
  sortOrder: z.number().int().min(0).max(1000).default(0),
});

export const createProductSchema = z.object({
  categoryId: z.number().int().positive(),
  title: z.string().trim().min(3, 'عنوان محصول حداقل ۳ کاراکتر باشد').max(180),
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9-]+$/, 'اسلاگ باید انگلیسی باشد').min(3).max(180),
  summary: z.string().trim().min(10).max(400),
  description: z.string().trim().min(20).max(10000),
  productType: z.enum(PRODUCT_TYPES),
  deliveryType: z.enum(DELIVERY_TYPES),
  priceCurrencyCode: z.enum(['IRR', 'USD']).default('IRR'),
  priceAmountMinor: z.number().int().safe().min(0).max(9_000_000_000_000_000),
  compareAtPriceAmountMinor: z.number().int().safe().positive().nullable().optional(),
  isPlatformOwned: z.boolean().optional(),
  attributes: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])).default({}),
  autoPayloadTemplate: z.string().trim().max(4000).optional(),
  manualInstructions: z.string().trim().max(2000).optional(),
  submitForReview: z.boolean().default(true),
}).refine(
  (data) => data.compareAtPriceAmountMinor === undefined
    || data.compareAtPriceAmountMinor === null
    || data.compareAtPriceAmountMinor > data.priceAmountMinor,
  { message: 'قیمت قبل از تخفیف باید بیشتر از قیمت فروش باشد.', path: ['compareAtPriceAmountMinor'] },
);

export const updateProductSchema = z.object({
  categoryId: z.number().int().positive().optional(),
  title: z.string().trim().min(3).max(180).optional(),
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9-]+$/).min(3).max(180).optional(),
  summary: z.string().trim().min(10).max(400).optional(),
  description: z.string().trim().min(20).max(10000).optional(),
  productType: z.enum(PRODUCT_TYPES).optional(),
  deliveryType: z.enum(DELIVERY_TYPES).optional(),
  priceCurrencyCode: z.enum(['IRR', 'USD']).optional(),
  priceAmountMinor: z.number().int().safe().min(0).max(9_000_000_000_000_000).optional(),
  compareAtPriceAmountMinor: z.number().int().safe().positive().nullable().optional(),
  attributes: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])).optional(),
  autoPayloadTemplate: z.string().trim().max(4000).optional(),
  manualInstructions: z.string().trim().max(2000).optional(),
});

export const adminReviewProductSchema = z.object({
  status: z.enum(PRODUCT_STATUSES),
  reviewNote: z.string().trim().max(500).optional(),
});

export const addLicenseKeysSchema = z.object({
  keys: z.array(z.string().trim().min(4).max(500)).min(1).max(500),
});

export const addToCartSchema = z.object({
  productId: z.number().int().positive(),
  quantity: z.number().int().min(1).max(20).default(1),
  buyerNotes: z.string().trim().max(1000).optional(),
});

export const createOrderSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(128),
  buyerNotes: z.string().trim().max(1000).optional(),
});

export const initiatePaymentSchema = z.object({
  orderId: z.number().int().positive(),
  idempotencyKey: z.string().trim().min(8).max(128),
});

export const paymentCallbackSchema = z.object({
  authority: z.string().trim().min(4).max(255),
  status: z.string().trim().min(1).max(64),
  referenceId: z.string().trim().max(255).optional(),
});

export const adminDuplicatePaymentReviewSchema = z.object({
  status: z.enum(['in_review', 'refund_follow_up', 'resolved', 'closed_no_refund']),
  reviewNote: z.string().trim().min(5).max(1000),
});

export const manualFulfillmentSubmitSchema = z.object({
  message: z.string().trim().min(2).max(4000),
  deliveryPayload: z.string().trim().max(4000).optional(),
  assetId: z.number().int().positive().optional(),
});

export const disputeCreateSchema = z.object({
  reason: z.string().trim().min(10).max(2000),
});

export const disputeResolveSchema = z.object({
  resolution: z.enum(['release_to_seller', 'refund_to_buyer']),
  adminNote: z.string().trim().min(5).max(1000),
});

export const refundRequestSchema = z.object({
  reason: z.string().trim().min(10, 'دلیل بازپرداخت باید حداقل ۱۰ کاراکتر باشد').max(1000),
  orderItemId: z.number().int().positive().optional(),
  amountIrr: z.number().int().positive().optional(),
});

export const adminRefundActionSchema = z.object({
  action: z.enum(['approve', 'reject']),
  adminNote: z.string().trim().max(500).optional(),
});

export const payoutRequestSchema = z.object({
  amountIrr: z.number().int().positive(),
  idempotencyKey: z.string().trim().min(8).max(128),
});

export const adminPayoutActionSchema = z.object({
  action: z.enum(['approve_and_settle', 'reject']),
  bankReference: z.string().trim().max(120).optional(),
  adminNote: z.string().trim().max(500).optional(),
});

export const adminUpdateUserRoleSchema = z.object({
  role: z.enum(ROLE_CODES),
  isActive: z.boolean().optional(),
});

export const notificationPreferencesSchema = z.object({
  emailOrderUpdates: z.boolean().optional(),
  emailSellerUpdates: z.boolean().optional(),
  emailSecurityAlerts: z.boolean().optional(),
  smsOrderUpdates: z.boolean().optional(),
  smsSecurityAlerts: z.boolean().optional(),
  inAppEnabled: z.boolean().optional(),
});

export const emailVerificationConfirmSchema = z.object({
  token: z.string().trim().min(16, 'توکن تأیید ایمیل نامعتبر است'),
});

export const sellerRestrictionSchema = z.object({
  action: z.enum(['warn', 'restrict', 'suspend', 'reinstate']),
  reason: z.string().trim().min(5, 'دلیل اقدام باید حداقل ۵ کاراکتر باشد').max(500),
  expiresAt: z.string().datetime().nullable().optional(),
});

export type AttributeValidationError = { field: string; message: string };

export function validateProductAttributesAgainstSchema(
  attributes: Record<string, unknown>,
  definitions: Array<{
    key: string;
    labelFa: string;
    fieldType: string;
    isRequired: boolean;
    options: Array<{ label: string; value: string }> | null;
  }>,
): { valid: boolean; errors: AttributeValidationError[]; sanitized: Record<string, unknown> } {
  const errors: AttributeValidationError[] = [];
  const sanitized: Record<string, unknown> = {};
  const defMap = new Map(definitions.map((d) => [d.key, d]));

  for (const def of definitions) {
    const val = attributes[def.key];
    const isEmpty =
      val === undefined ||
      val === null ||
      val === '' ||
      (Array.isArray(val) && val.length === 0);

    if (def.isRequired && isEmpty) {
      errors.push({ field: `attributes.${def.key}`, message: `فیلد «${def.labelFa}» اجباری است.` });
      continue;
    }

    if (isEmpty) {
      continue;
    }

    if (def.fieldType === 'number') {
      const num = typeof val === 'number' ? val : Number(val);
      if (Number.isNaN(num)) {
        errors.push({ field: `attributes.${def.key}`, message: `فیلد «${def.labelFa}» باید عدد باشد.` });
      } else {
        sanitized[def.key] = num;
      }
    } else if (def.fieldType === 'boolean') {
      if (typeof val !== 'boolean') {
        errors.push({ field: `attributes.${def.key}`, message: `فیلد «${def.labelFa}» باید بولین باشد.` });
      } else {
        sanitized[def.key] = val;
      }
    } else if (def.fieldType === 'url') {
      const parsed = z.string().url().safeParse(val);
      if (!parsed.success || (!parsed.data.startsWith('https://') && !parsed.data.startsWith('http://'))) {
        errors.push({ field: `attributes.${def.key}`, message: `فیلد «${def.labelFa}» باید آدرس وب معتبر باشد.` });
      } else {
        sanitized[def.key] = parsed.data;
      }
    } else if (def.fieldType === 'select') {
      const allowed = new Set((def.options || []).map((o) => o.value));
      if (typeof val !== 'string' || (allowed.size > 0 && !allowed.has(val))) {
        errors.push({ field: `attributes.${def.key}`, message: `مقدار فیلد «${def.labelFa}» مجاز نیست.` });
      } else {
        sanitized[def.key] = val;
      }
    } else if (def.fieldType === 'multiselect') {
      const allowed = new Set((def.options || []).map((o) => o.value));
      if (!Array.isArray(val) || val.some((item) => typeof item !== 'string' || (allowed.size > 0 && !allowed.has(item)))) {
        errors.push({ field: `attributes.${def.key}`, message: `مقادیر فیلد «${def.labelFa}» مجاز نیست.` });
      } else {
        sanitized[def.key] = val;
      }
    } else {
      if (typeof val !== 'string' || val.trim().length > 500) {
        errors.push({ field: `attributes.${def.key}`, message: `فیلد «${def.labelFa}» نامعتبر است.` });
      } else {
        sanitized[def.key] = val.trim();
      }
    }
  }

  const MAX_EXTRA_ATTRIBUTES = 20;
  const SAFE_ATTR_KEY_RE = /^[a-zA-Z0-9_-]{1,64}$/;
  let extraCount = 0;

  for (const [key, val] of Object.entries(attributes)) {
    if (defMap.has(key) || val === undefined || val === null || val === '') {
      continue;
    }
    if (!SAFE_ATTR_KEY_RE.test(key)) {
      errors.push({ field: `attributes.${key}`, message: 'نام کلید ویژگی نامعتبر است.' });
      continue;
    }
    extraCount += 1;
    if (extraCount > MAX_EXTRA_ATTRIBUTES) {
      errors.push({ field: 'attributes', message: 'تعداد ویژگی‌های اضافی بیش از حد مجاز است.' });
      break;
    }
    if (typeof val === 'string') {
      if (val.trim().length > 500) {
        errors.push({ field: `attributes.${key}`, message: 'مقدار ویژگی بیش از حد طولانی است.' });
      } else {
        sanitized[key] = val.trim();
      }
    } else if (typeof val === 'number') {
      if (Number.isFinite(val)) {
        sanitized[key] = val;
      } else {
        errors.push({ field: `attributes.${key}`, message: 'مقدار عددی ویژگی نامعتبر است.' });
      }
    } else if (typeof val === 'boolean') {
      sanitized[key] = val;
    }
  }

  return { valid: errors.length === 0, errors, sanitized };
}

export const createProductReviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  title: z.string().trim().min(3).max(120).optional(),
  body: z.string().trim().min(20).max(3000),
});

export const moderateProductReviewSchema = z.object({
  status: z.enum(['approved', 'rejected']),
  moderationNote: z.string().trim().max(1000).optional(),
});
