export const ROLE_CODES = ['customer', 'seller', 'admin', 'super_admin'] as const;
export type RoleCode = (typeof ROLE_CODES)[number];

export const PERMISSION_CODES = [
  'catalog:read',
  'profile:manage',
  'cart:manage',
  'orders:create',
  'orders:read_own',
  'orders:cancel_own',
  'orders:confirm_delivery',
  'disputes:create',
  'seller:apply',
  'seller:manage_shop',
  'seller:manage_products',
  'seller:fulfill_orders',
  'seller:view_earnings',
  'seller:request_payout',
  'admin:users_manage',
  'admin:sellers_review',
  'admin:categories_manage',
  'admin:products_review',
  'admin:reviews_moderate',
  'admin:orders_manage',
  'admin:refunds_manage',
  'admin:payouts_manage',
  'admin:disputes_resolve',
  'admin:audit_read',
  'admin:rbac_manage',
  'admin:ledger_read',
  'admin:ledger_post',
  'admin:fx_rates_manage',
  'admin:payments_reconcile',
] as const;
export type PermissionCode = (typeof PERMISSION_CODES)[number];

export const DEFAULT_ROLE_PERMISSIONS: Record<RoleCode, readonly PermissionCode[]> = {
  customer: [
    'catalog:read',
    'profile:manage',
    'cart:manage',
    'orders:create',
    'orders:read_own',
    'orders:cancel_own',
    'orders:confirm_delivery',
    'disputes:create',
    'seller:apply',
  ],
  seller: [
    'catalog:read',
    'profile:manage',
    'cart:manage',
    'orders:create',
    'orders:read_own',
    'orders:cancel_own',
    'orders:confirm_delivery',
    'disputes:create',
    'seller:manage_shop',
    'seller:manage_products',
    'seller:fulfill_orders',
    'seller:view_earnings',
    'seller:request_payout',
  ],
  admin: [
    'catalog:read',
    'profile:manage',
    'cart:manage',
    'orders:create',
    'orders:read_own',
    'orders:cancel_own',
    'orders:confirm_delivery',
    'disputes:create',
    'seller:manage_shop',
    'seller:manage_products',
    'seller:fulfill_orders',
    'seller:view_earnings',
    'seller:request_payout',
    'admin:users_manage',
    'admin:sellers_review',
    'admin:categories_manage',
    'admin:products_review',
    'admin:reviews_moderate',
    'admin:orders_manage',
    'admin:refunds_manage',
    'admin:payouts_manage',
    'admin:disputes_resolve',
    'admin:audit_read',
    'admin:ledger_read',
    'admin:fx_rates_manage',
    'admin:payments_reconcile',
  ],
  super_admin: [...PERMISSION_CODES],
};

export const PRODUCT_TYPES = [
  'software',
  'game',
  'digital_file',
  'template_plugin',
  'educational_course',
  'ebook',
  'image_video',
  'music_audio',
  'model_3d',
  'license_key',
  'subscription',
  'digital_service',
  'custom_order',
  'other',
] as const;
export type ProductType = (typeof PRODUCT_TYPES)[number];

export const PRODUCT_TYPE_LABELS_FA: Record<ProductType, string> = {
  software: 'نرم‌افزار',
  game: 'بازی',
  digital_file: 'فایل دیجیتال',
  template_plugin: 'قالب و افزونه',
  educational_course: 'محتوای آموزشی',
  ebook: 'کتاب الکترونیکی',
  image_video: 'تصویر و ویدئو',
  music_audio: 'موسیقی و صدا',
  model_3d: 'مدل سه‌بعدی',
  license_key: 'لایسنس و کلید فعال‌سازی',
  subscription: 'اشتراک',
  digital_service: 'خدمات دیجیتال',
  custom_order: 'سفارش اختصاصی',
  other: 'سایر محصولات دیجیتال',
};

export const DELIVERY_TYPES = [
  'auto_file',
  'auto_license_key',
  'auto_payload',
  'manual_fulfillment',
  'hybrid',
] as const;
export type DeliveryType = (typeof DELIVERY_TYPES)[number];

export const DELIVERY_TYPE_LABELS_FA: Record<DeliveryType, string> = {
  auto_file: 'تحویل خودکار فایل امن',
  auto_license_key: 'تحویل خودکار کلید فعال‌سازی',
  auto_payload: 'تحویل خودکار اطلاعات دسترسی',
  manual_fulfillment: 'تحویل دستی توسط فروشنده',
  hybrid: 'تحویل ترکیبی (فایل + هماهنگی)',
};

export const SELLER_STATUSES = [
  'pending_kyc',
  'pending_review',
  'approved',
  'rejected',
  'suspended',
] as const;
export type SellerStatus = (typeof SELLER_STATUSES)[number];

export const KYC_STATUSES = ['unverified', 'submitted', 'verified', 'rejected'] as const;
export type KycStatus = (typeof KYC_STATUSES)[number];

export const PRODUCT_STATUSES = [
  'draft',
  'pending_review',
  'approved',
  'rejected',
  'archived',
] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

export const ORDER_STATUSES = [
  'pending_payment',
  'paid',
  'processing',
  'delivered',
  'completed',
  'cancelled',
  'refund_requested',
  'refunded',
  'disputed',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_STATUSES = [
  'unpaid',
  'pending_gateway',
  'verified',
  'failed',
  'refunded',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const DELIVERY_STATUSES = [
  'pending',
  'auto_delivered',
  'awaiting_seller',
  'seller_submitted',
  'buyer_confirmed',
  'disputed',
  'cancelled',
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const ATTRIBUTE_FIELD_TYPES = [
  'text',
  'number',
  'boolean',
  'select',
  'multiselect',
  'url',
] as const;
export type AttributeFieldType = (typeof ATTRIBUTE_FIELD_TYPES)[number];

export const LEDGER_ENTRY_TYPES = [
  'order_gross_credit',
  'platform_commission_debit',
  'seller_net_credit',
  'refund_debit',
  'commission_reversal_credit',
  'payout_hold_debit',
  'payout_settled_debit',
  'payout_released_credit',
] as const;
export type LedgerEntryType = (typeof LEDGER_ENTRY_TYPES)[number];

export const ASSET_SCAN_STATUSES = [
  'pending_scan',
  'clean',
  'infected',
  'scan_unavailable',
  'scan_failed',
] as const;
export type AssetScanStatus = (typeof ASSET_SCAN_STATUSES)[number];

export const REFUND_TYPES = ['full', 'partial_item'] as const;
export type RefundType = (typeof REFUND_TYPES)[number];

export const NOTIFICATION_CHANNELS = ['in_app', 'email', 'sms'] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const NOTIFICATION_DELIVERY_STATUSES = [
  'delivered',
  'queued',
  'sent',
  'failed',
  'skipped_unconfigured',
] as const;
export type NotificationDeliveryStatus = (typeof NOTIFICATION_DELIVERY_STATUSES)[number];

export interface ApiErrorDetail {
  field?: string;
  message: string;
}

export interface ApiErrorResponse {
  success: false;
  error: {
    code: string;
    message: string;
    details?: ApiErrorDetail[];
    requestId?: string;
  };
}

export interface ApiSuccessResponse<T> {
  success: true;
  data: T;
  meta?: {
    page?: number;
    pageSize?: number;
    total?: number;
  };
}

export interface CategoryAttributeOption {
  label: string;
  value: string;
}

export interface CategoryAttributeDefinitionDto {
  id: number;
  categoryId: number;
  key: string;
  labelFa: string;
  fieldType: AttributeFieldType;
  isRequired: boolean;
  isFilterable: boolean;
  options: CategoryAttributeOption[] | null;
  sortOrder: number;
}
