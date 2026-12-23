import { relations, sql } from 'drizzle-orm';
import {
  AnyPgColumn,
  bigint,
  boolean,
  check,
  index,
  integer,
  numeric,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// 1. RBAC & Identity
export const roles = pgTable('roles', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  nameFa: text('name_fa').notNull(),
  description: text('description'),
  isSystem: boolean('is_system').notNull().default(true),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const permissions = pgTable('permissions', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  module: text('module').notNull(),
  description: text('description').notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const rolePermissions = pgTable(
  'role_permissions',
  {
    id: serial('id').primaryKey(),
    roleId: integer('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    permissionId: integer('permission_id')
      .notNull()
      .references(() => permissions.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('role_permissions_role_perm_uidx').on(table.roleId, table.permissionId),
  ],
);

export const users = pgTable(
  'users',
  {
    id: serial('id').primaryKey(),
    uid: text('uid').notNull().unique(),
    email: text('email').notNull().unique(),
    passwordHash: text('password_hash'),
    fullName: text('full_name').notNull(),
    phone: text('phone'),
    bio: text('bio'),
    roleCode: text('role_code').notNull().default('customer'),
    isActive: boolean('is_active').notNull().default(true),
    isTestFixture: boolean('is_test_fixture').notNull().default(false),
    emailVerified: boolean('email_verified').notNull().default(false),
    lastLoginAt: timestamp('last_login_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('users_role_code_idx').on(table.roleCode),
    index('users_created_at_idx').on(table.createdAt),
    index('users_test_fixture_idx').on(table.isTestFixture),
  ],
);

export const userRoles = pgTable(
  'user_roles',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    roleId: integer('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    assignedBy: integer('assigned_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [uniqueIndex('user_roles_user_role_uidx').on(table.userId, table.roleId)],
);

export const sessions = pgTable(
  'sessions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    csrfToken: text('csrf_token').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    expiresAt: timestamp('expires_at').notNull(),
    revokedAt: timestamp('revoked_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('sessions_user_id_idx').on(table.userId),
    index('sessions_expires_at_idx').on(table.expiresAt),
  ],
);

export const passwordResetTokens = pgTable(
  'password_reset_tokens',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at').notNull(),
    usedAt: timestamp('used_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [index('password_reset_tokens_user_idx').on(table.userId)],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    actorUserId: integer('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id').notNull(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('audit_logs_actor_idx').on(table.actorUserId),
    index('audit_logs_action_idx').on(table.action),
    index('audit_logs_created_at_idx').on(table.createdAt),
  ],
);

// 2. Sellers & Multi-Vendor Marketplace
export const sellers = pgTable(
  'sellers',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    shopName: text('shop_name').notNull(),
    shopSlug: text('shop_slug').notNull().unique(),
    description: text('description').notNull(),
    nationalId: text('national_id').notNull(),
    shebaNumber: text('sheba_number'),
    usdtWalletAddress: text('usdt_wallet_address'),
    usdtNetworkCode: text('usdt_network_code'),
    supportPhone: text('support_phone').notNull(),
    kycStatus: text('kyc_status').notNull().default('submitted'),
    status: text('status').notNull().default('pending_review'),
    isPlatformStore: boolean('is_platform_store').notNull().default(false),
    isTestFixture: boolean('is_test_fixture').notNull().default(false),
    commissionBps: integer('commission_bps').notNull().default(1000),
    reviewNote: text('review_note'),
    reviewedBy: integer('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamp('reviewed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('sellers_status_idx').on(table.status),
    index('sellers_kyc_status_idx').on(table.kycStatus),
    index('sellers_test_fixture_idx').on(table.isTestFixture),
  ],
);

// 3. Dynamic Categories & Custom Attribute Schemas
export const categories = pgTable(
  'categories',
  {
    id: serial('id').primaryKey(),
    parentId: integer('parent_id'),
    nameFa: text('name_fa').notNull(),
    slug: text('slug').notNull().unique(),
    description: text('description'),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('categories_parent_id_idx').on(table.parentId),
    index('categories_sort_order_idx').on(table.sortOrder),
  ],
);

export const categoryAttributes = pgTable(
  'category_attributes',
  {
    id: serial('id').primaryKey(),
    categoryId: integer('category_id')
      .notNull()
      .references(() => categories.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    labelFa: text('label_fa').notNull(),
    fieldType: text('field_type').notNull(),
    isRequired: boolean('is_required').notNull().default(false),
    isFilterable: boolean('is_filterable').notNull().default(false),
    options: jsonb('options').$type<Array<{ label: string; value: string }> | null>(),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('category_attributes_cat_key_uidx').on(table.categoryId, table.key),
    index('category_attributes_cat_idx').on(table.categoryId),
  ],
);

// 4. Unified Products, Private Assets, and License Key Inventory
export const products = pgTable(
  'products',
  {
    id: serial('id').primaryKey(),
    sellerId: integer('seller_id').references(() => sellers.id, { onDelete: 'set null' }),
    isPlatformOwned: boolean('is_platform_owned').notNull().default(false),
    categoryId: integer('category_id')
      .notNull()
      .references(() => categories.id, { onDelete: 'restrict' }),
    title: text('title').notNull(),
    slug: text('slug').notNull().unique(),
    summary: text('summary').notNull(),
    description: text('description').notNull(),
    productType: text('product_type').notNull(),
    deliveryType: text('delivery_type').notNull(),
    priceIrr: bigint('price_irr', { mode: 'number' }).notNull(),
    compareAtPriceIrr: bigint('compare_at_price_irr', { mode: 'number' }),
    priceCurrencyCode: text('price_currency_code').notNull().default('IRR'),
    priceAmountMinor: bigint('price_amount_minor', { mode: 'number' }).notNull().default(0),
    compareAtPriceAmountMinor: bigint('compare_at_price_amount_minor', { mode: 'number' }),
    status: text('status').notNull().default('pending_review'),
    attributes: jsonb('attributes').$type<Record<string, unknown>>().notNull().default({}),
    autoPayloadTemplate: text('auto_payload_template'),
    manualInstructions: text('manual_instructions'),
    reviewNote: text('review_note'),
    reviewedBy: integer('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamp('reviewed_at'),
    salesCount: integer('sales_count').notNull().default(0),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('products_seller_id_idx').on(table.sellerId),
    index('products_category_id_idx').on(table.categoryId),
    index('products_status_idx').on(table.status),
    index('products_type_idx').on(table.productType),
  ],
);

export const productAssets = pgTable(
  'product_assets',
  {
    id: serial('id').primaryKey(),
    productId: integer('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    uploadedBy: integer('uploaded_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    originalFilename: text('original_filename').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    storageDriver: text('storage_driver').notNull(),
    storageKey: text('storage_key').notNull().unique(),
    isPublicPreview: boolean('is_public_preview').notNull().default(false),
    scanStatus: text('scan_status').notNull().default('pending_scan'),
    scanEngine: text('scan_engine'),
    scanSummary: text('scan_summary'),
    scannedAt: timestamp('scanned_at'),
    quarantinedAt: timestamp('quarantined_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('product_assets_product_idx').on(table.productId),
    index('product_assets_scan_status_idx').on(table.scanStatus),
  ],
);

export const licenseKeys = pgTable(
  'license_keys',
  {
    id: serial('id').primaryKey(),
    productId: integer('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    keyCiphertext: text('key_ciphertext').notNull(),
    keyFingerprint: text('key_fingerprint').notNull(),
    status: text('status').notNull().default('available'),
    orderItemId: integer('order_item_id'),
    reservedAt: timestamp('reserved_at'),
    allocatedAt: timestamp('allocated_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('license_keys_product_fingerprint_uidx').on(table.productId, table.keyFingerprint),
    index('license_keys_status_idx').on(table.productId, table.status),
  ],
);

// 5. Cart, Orders, Payments, Deliveries & Disputes
export const cartItems = pgTable(
  'cart_items',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    productId: integer('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    quantity: integer('quantity').notNull().default(1),
    buyerNotes: text('buyer_notes'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [uniqueIndex('cart_items_user_product_uidx').on(table.userId, table.productId)],
);

export const orders = pgTable(
  'orders',
  {
    id: serial('id').primaryKey(),
    orderNumber: text('order_number').notNull().unique(),
    buyerId: integer('buyer_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    status: text('status').notNull().default('pending_payment'),
    paymentStatus: text('payment_status').notNull().default('unpaid'),
    subtotalIrr: bigint('subtotal_irr', { mode: 'number' }).notNull(),
    totalIrr: bigint('total_irr', { mode: 'number' }).notNull(),
    currencyCode: text('currency_code').notNull().default('IRR'),
    subtotalMinor: bigint('subtotal_minor', { mode: 'number' }).notNull().default(0),
    totalMinor: bigint('total_minor', { mode: 'number' }).notNull().default(0),
    buyerNotes: text('buyer_notes'),
    paidAt: timestamp('paid_at'),
    cancelledAt: timestamp('cancelled_at'),
    expiresAt: timestamp('expires_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('orders_buyer_id_idx').on(table.buyerId),
    index('orders_status_idx').on(table.status),
    index('orders_created_at_idx').on(table.createdAt),
    index('orders_unpaid_expires_idx').on(table.status, table.expiresAt),
  ],
);

export const orderItems = pgTable(
  'order_items',
  {
    id: serial('id').primaryKey(),
    orderId: integer('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    productId: integer('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    sellerId: integer('seller_id').references(() => sellers.id, { onDelete: 'set null' }),
    isPlatformOwned: boolean('is_platform_owned').notNull().default(false),
    productTitleSnapshot: text('product_title_snapshot').notNull(),
    productSlugSnapshot: text('product_slug_snapshot').notNull(),
    productTypeSnapshot: text('product_type_snapshot').notNull(),
    deliveryTypeSnapshot: text('delivery_type_snapshot').notNull(),
    attributesSnapshot: jsonb('attributes_snapshot').$type<Record<string, unknown>>().notNull().default({}),
    unitPriceIrr: bigint('unit_price_irr', { mode: 'number' }).notNull(),
    currencyCode: text('currency_code').notNull().default('IRR'),
    unitPriceMinor: bigint('unit_price_minor', { mode: 'number' }).notNull().default(0),
    quantity: integer('quantity').notNull(),
    lineTotalIrr: bigint('line_total_irr', { mode: 'number' }).notNull(),
    lineTotalMinor: bigint('line_total_minor', { mode: 'number' }).notNull().default(0),
    commissionBpsSnapshot: integer('commission_bps_snapshot').notNull(),
    commissionAmountIrr: bigint('commission_amount_irr', { mode: 'number' }).notNull(),
    commissionAmountMinor: bigint('commission_amount_minor', { mode: 'number' }).notNull().default(0),
    sellerNetAmountIrr: bigint('seller_net_amount_irr', { mode: 'number' }).notNull(),
    sellerNetAmountMinor: bigint('seller_net_amount_minor', { mode: 'number' }).notNull().default(0),
    refundedAmountIrr: bigint('refunded_amount_irr', { mode: 'number' }).notNull().default(0),
    refundedAmountMinor: bigint('refunded_amount_minor', { mode: 'number' }).notNull().default(0),
    deliveryStatus: text('delivery_status').notNull().default('pending'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('order_items_order_idx').on(table.orderId),
    index('order_items_seller_idx').on(table.sellerId),
  ],
);

export const productReviews = pgTable(
  'product_reviews',
  {
    id: serial('id').primaryKey(),
    productId: integer('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    orderItemId: integer('order_item_id')
      .notNull()
      .references(() => orderItems.id, { onDelete: 'restrict' }),
    buyerId: integer('buyer_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    rating: integer('rating').notNull(),
    title: text('title'),
    body: text('body').notNull(),
    status: text('status').notNull().default('pending'),
    moderationNote: text('moderation_note'),
    reviewedBy: integer('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamp('reviewed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    check('product_reviews_rating_check', sql`${table.rating} BETWEEN 1 AND 5`),
    check('product_reviews_status_check', sql`${table.status} IN ('pending', 'approved', 'rejected')`),
    uniqueIndex('product_reviews_order_item_uidx').on(table.orderItemId),
    index('product_reviews_product_status_created_idx').on(table.productId, table.status, table.createdAt),
    index('product_reviews_status_created_idx').on(table.status, table.createdAt),
    index('product_reviews_buyer_created_idx').on(table.buyerId, table.createdAt),
  ],
);

export const orderStatusHistory = pgTable(
  'order_status_history',
  {
    id: serial('id').primaryKey(),
    orderId: integer('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    fromStatus: text('from_status'),
    toStatus: text('to_status').notNull(),
    changedBy: integer('changed_by').references(() => users.id, { onDelete: 'set null' }),
    note: text('note'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [index('order_status_history_order_idx').on(table.orderId)],
);

export const paymentTransactions = pgTable(
  'payment_transactions',
  {
    id: serial('id').primaryKey(),
    orderId: integer('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    provider: text('provider').notNull(),
    authority: text('authority').notNull().unique(),
    referenceId: text('reference_id'),
    amountIrr: bigint('amount_irr', { mode: 'number' }).notNull(),
    status: text('status').notNull().default('initiated'),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    rawGatewayResponse: jsonb('raw_gateway_response').$type<Record<string, unknown> | null>(),
    verifiedAt: timestamp('verified_at'),
    manualReviewStatus: text('manual_review_status').notNull().default('pending'),
    manualReviewNote: text('manual_review_note'),
    manualReviewedBy: integer('manual_reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    manualReviewedAt: timestamp('manual_reviewed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [index('payment_transactions_order_idx').on(table.orderId)],
);

export const deliveryRecords = pgTable(
  'delivery_records',
  {
    id: serial('id').primaryKey(),
    orderItemId: integer('order_item_id')
      .notNull()
      .references(() => orderItems.id, { onDelete: 'cascade' }),
    deliveryMode: text('delivery_mode').notNull(),
    assetId: integer('asset_id').references(() => productAssets.id, { onDelete: 'set null' }),
    payloadCiphertext: text('payload_ciphertext'),
    downloadTokenHash: text('download_token_hash'),
    downloadExpiresAt: timestamp('download_expires_at'),
    downloadCount: integer('download_count').notNull().default(0),
    maxDownloads: integer('max_downloads').notNull().default(5),
    sellerMessage: text('seller_message'),
    deliveredBy: integer('delivered_by').references(() => users.id, { onDelete: 'set null' }),
    buyerConfirmedAt: timestamp('buyer_confirmed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('delivery_records_order_item_idx').on(table.orderItemId),
    index('delivery_records_token_hash_idx').on(table.downloadTokenHash),
  ],
);

export const disputes = pgTable(
  'disputes',
  {
    id: serial('id').primaryKey(),
    orderId: integer('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    orderItemId: integer('order_item_id')
      .notNull()
      .references(() => orderItems.id, { onDelete: 'cascade' }),
    openedBy: integer('opened_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('open'),
    resolution: text('resolution'),
    adminNote: text('admin_note'),
    resolvedBy: integer('resolved_by').references(() => users.id, { onDelete: 'set null' }),
    resolvedAt: timestamp('resolved_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('disputes_order_idx').on(table.orderId),
    index('disputes_status_idx').on(table.status),
  ],
);

export const refundRequests = pgTable(
  'refund_requests',
  {
    id: serial('id').primaryKey(),
    orderId: integer('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    orderItemId: integer('order_item_id').references(() => orderItems.id, { onDelete: 'set null' }),
    refundType: text('refund_type').notNull().default('full'),
    requestedBy: integer('requested_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    reason: text('reason').notNull(),
    amountIrr: bigint('amount_irr', { mode: 'number' }).notNull(),
    status: text('status').notNull().default('pending'),
    adminNote: text('admin_note'),
    reviewedBy: integer('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamp('reviewed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('refund_requests_order_idx').on(table.orderId),
    index('refund_requests_status_idx').on(table.status),
  ],
);

// 5b. Communications, Email Verification & Seller Governance
export const emailVerificationTokens = pgTable(
  'email_verification_tokens',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at').notNull(),
    usedAt: timestamp('used_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [index('email_verification_tokens_user_idx').on(table.userId)],
);

export const notifications = pgTable(
  'notifications',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    channel: text('channel').notNull().default('in_app'),
    eventType: text('event_type').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}),
    deliveryStatus: text('delivery_status').notNull().default('delivered'),
    deliveryError: text('delivery_error'),
    readAt: timestamp('read_at'),
    sentAt: timestamp('sent_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('notifications_user_created_idx').on(table.userId, table.createdAt),
    index('notifications_user_read_idx').on(table.userId, table.readAt),
  ],
);

export const notificationPreferences = pgTable('notification_preferences', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  emailOrderUpdates: boolean('email_order_updates').notNull().default(true),
  emailSellerUpdates: boolean('email_seller_updates').notNull().default(true),
  emailSecurityAlerts: boolean('email_security_alerts').notNull().default(true),
  smsOrderUpdates: boolean('sms_order_updates').notNull().default(false),
  smsSecurityAlerts: boolean('sms_security_alerts').notNull().default(false),
  inAppEnabled: boolean('in_app_enabled').notNull().default(true),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const sellerRestrictions = pgTable(
  'seller_restrictions',
  {
    id: serial('id').primaryKey(),
    sellerId: integer('seller_id')
      .notNull()
      .references(() => sellers.id, { onDelete: 'cascade' }),
    action: text('action').notNull(),
    reason: text('reason').notNull(),
    imposedBy: integer('imposed_by').references(() => users.id, { onDelete: 'set null' }),
    expiresAt: timestamp('expires_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [index('seller_restrictions_seller_idx').on(table.sellerId)],
);

// 6. Immutable Financial Ledger & Seller Payouts
export const payoutRequests = pgTable(
  'payout_requests',
  {
    id: serial('id').primaryKey(),
    sellerId: integer('seller_id')
      .notNull()
      .references(() => sellers.id, { onDelete: 'restrict' }),
    requestedBy: integer('requested_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    amountIrr: bigint('amount_irr', { mode: 'number' }).notNull(),
    currencyCode: text('currency_code').notNull().default('IRR'),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull().default(0),
    settlementCurrencyCode: text('settlement_currency_code').notNull().default('IRR'),
    settlementAmountMinor: numeric('settlement_amount_minor', { precision: 38, scale: 0 }).notNull().default('0'),
    fxRate: numeric('fx_rate', { precision: 38, scale: 18 }),
    fxRateId: bigint('fx_rate_id', { mode: 'number' }),
    fxSourceSnapshot: text('fx_source_snapshot'),
    fxObservedAtSnapshot: timestamp('fx_observed_at_snapshot', { withTimezone: true }),
    fxValidUntilSnapshot: timestamp('fx_valid_until_snapshot', { withTimezone: true }),
    shebaSnapshot: text('sheba_snapshot').notNull(),
    destinationAddress: text('destination_address'),
    networkCode: text('network_code'),
    networkFeeMinor: numeric('network_fee_minor', { precision: 38, scale: 0 }).notNull().default('0'),
    networkFeeCurrencyCode: text('network_fee_currency_code').notNull().default('USDT'),
    transactionHash: text('transaction_hash'),
    chainVerifiedAt: timestamp('chain_verified_at', { withTimezone: true }),
    chainVerificationProvider: text('chain_verification_provider'),
    settlementEvidence: jsonb('settlement_evidence').$type<Record<string, unknown>>().notNull().default({}),
    failureReason: text('failure_reason'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    status: text('status').notNull().default('pending'),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    bankReference: text('bank_reference'),
    adminNote: text('admin_note'),
    reviewedBy: integer('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamp('reviewed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('payout_requests_seller_idx').on(table.sellerId),
    index('payout_requests_status_idx').on(table.status),
    index('payout_requests_network_status_idx').on(table.networkCode, table.status, table.createdAt),
    uniqueIndex('payout_requests_transaction_hash_uidx').on(table.transactionHash).where(sql`${table.transactionHash} IS NOT NULL`),
    check('payout_requests_status_ck', sql`${table.status} IN ('pending','reviewing','approved','processing','paid','settled','rejected','failed','cancelled')`),
    check('payout_requests_usdt_paid_requires_chain_ck', sql`${table.settlementCurrencyCode} <> 'USDT' OR ${table.status} NOT IN ('paid','settled') OR (${table.transactionHash} IS NOT NULL AND ${table.chainVerifiedAt} IS NOT NULL AND ${table.chainVerificationProvider} IS NOT NULL)`),
  ],
);

export const ledgerEntries = pgTable(
  'ledger_entries',
  {
    id: serial('id').primaryKey(),
    entryNumber: text('entry_number').notNull().unique(),
    sellerId: integer('seller_id').references(() => sellers.id, { onDelete: 'restrict' }),
    accountScope: text('account_scope').notNull(),
    entryType: text('entry_type').notNull(),
    direction: text('direction').notNull(),
    amountIrr: bigint('amount_irr', { mode: 'number' }).notNull(),
    balanceAfterIrr: bigint('balance_after_irr', { mode: 'number' }).notNull(),
    orderId: integer('order_id').references(() => orders.id, { onDelete: 'restrict' }),
    orderItemId: integer('order_item_id').references(() => orderItems.id, { onDelete: 'restrict' }),
    payoutRequestId: integer('payout_request_id').references(() => payoutRequests.id, {
      onDelete: 'restrict',
    }),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    description: text('description').notNull(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('ledger_entries_seller_idx').on(table.sellerId),
    index('ledger_entries_scope_idx').on(table.accountScope),
    index('ledger_entries_order_idx').on(table.orderId),
    index('ledger_entries_created_at_idx').on(table.createdAt),
  ],
);


export const sellerCurrencyLedgerEntries = pgTable('seller_currency_ledger_entries', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedByDefaultAsIdentity(),
  sellerId: integer('seller_id').notNull().references(() => sellers.id, { onDelete: 'restrict' }),
  currencyCode: text('currency_code').notNull().references(() => accountingCurrencies.code, { onDelete: 'restrict' }),
  entryType: text('entry_type').notNull(),
  direction: text('direction').notNull(),
  amountMinor: numeric('amount_minor', { precision: 38, scale: 0 }).notNull(),
  balanceAfterMinor: numeric('balance_after_minor', { precision: 38, scale: 0 }).notNull(),
  orderId: integer('order_id').references(() => orders.id, { onDelete: 'restrict' }),
  orderItemId: integer('order_item_id').references(() => orderItems.id, { onDelete: 'restrict' }),
  payoutRequestId: integer('payout_request_id'),
  idempotencyKey: text('idempotency_key').notNull().unique(),
  description: text('description').notNull(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('seller_currency_ledger_balance_idx').on(table.sellerId, table.currencyCode, table.createdAt, table.id),
]);

export const sellerFinancialBooks = pgTable('seller_financial_books', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedByDefaultAsIdentity(),
  sellerId: integer('seller_id').notNull().references(() => sellers.id, { onDelete: 'restrict' }),
  currencyCode: text('currency_code').notNull().references(() => accountingCurrencies.code, { onDelete: 'restrict' }),
  totalInMinor: numeric('total_in_minor', { precision: 38, scale: 0 }).notNull().default('0'),
  totalOutMinor: numeric('total_out_minor', { precision: 38, scale: 0 }).notNull().default('0'),
  pendingSettlementMinor: numeric('pending_settlement_minor', { precision: 38, scale: 0 }).notNull().default('0'),
  settledIncomeMinor: numeric('settled_income_minor', { precision: 38, scale: 0 }).notNull().default('0'),
  bookBalanceMinor: numeric('book_balance_minor', { precision: 38, scale: 0 }).notNull().default('0'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('seller_financial_books_seller_currency_uidx').on(table.sellerId, table.currencyCode),
  check('seller_financial_books_currency_ck', sql`${table.currencyCode} IN ('IRR', 'USD', 'USDT')`),
  check('seller_financial_books_totals_nonnegative_ck', sql`${table.totalInMinor} >= 0 AND ${table.totalOutMinor} >= 0 AND ${table.pendingSettlementMinor} >= 0 AND ${table.settledIncomeMinor} >= 0`),
]);

export const sellerFinancialLedgerEntries = pgTable('seller_financial_ledger_entries', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedByDefaultAsIdentity(),
  bookId: bigint('book_id', { mode: 'number' }).notNull().references(() => sellerFinancialBooks.id, { onDelete: 'restrict' }),
  sellerId: integer('seller_id').notNull().references(() => sellers.id, { onDelete: 'restrict' }),
  currencyCode: text('currency_code').notNull().references(() => accountingCurrencies.code, { onDelete: 'restrict' }),
  journalId: bigint('journal_id', { mode: 'number' }).notNull().references(() => accountingJournals.id, { onDelete: 'restrict' }),
  entryType: text('entry_type').notNull(),
  direction: text('direction').notNull(),
  amountMinor: numeric('amount_minor', { precision: 38, scale: 0 }).notNull(),
  pendingDeltaMinor: numeric('pending_delta_minor', { precision: 38, scale: 0 }).notNull().default('0'),
  settledDeltaMinor: numeric('settled_delta_minor', { precision: 38, scale: 0 }).notNull().default('0'),
  orderId: integer('order_id').references(() => orders.id, { onDelete: 'restrict' }),
  orderItemId: integer('order_item_id').references(() => orderItems.id, { onDelete: 'restrict' }),
  payoutRequestId: integer('payout_request_id').references(() => payoutRequests.id, { onDelete: 'restrict' }),
  reversalOf: bigint('reversal_of', { mode: 'number' }).references((): AnyPgColumn => sellerFinancialLedgerEntries.id, { onDelete: 'restrict' }),
  idempotencyKey: text('idempotency_key').notNull().unique(),
  description: text('description').notNull(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('seller_financial_ledger_book_idx').on(table.bookId, table.createdAt, table.id),
  index('seller_financial_ledger_seller_currency_idx').on(table.sellerId, table.currencyCode, table.createdAt),
  index('seller_financial_ledger_journal_idx').on(table.journalId),
  check('seller_financial_ledger_currency_ck', sql`${table.currencyCode} IN ('IRR', 'USD', 'USDT')`),
  check('seller_financial_ledger_direction_ck', sql`${table.direction} IN ('in', 'out')`),
  check('seller_financial_ledger_amount_ck', sql`${table.amountMinor} > 0`),
  check('seller_financial_ledger_pending_delta_ck', sql`${table.pendingDeltaMinor} BETWEEN -${table.amountMinor} AND ${table.amountMinor}`),
  check('seller_financial_ledger_settled_delta_ck', sql`${table.settledDeltaMinor} BETWEEN -${table.amountMinor} AND ${table.amountMinor}`),
  check('seller_financial_ledger_entry_type_ck', sql`${table.entryType} IN ('gross_sale', 'commission', 'settlement', 'refund', 'refund_commission_reversal', 'adjustment', 'security_hold', 'security_release')`),
]);

export const accountingCurrencies = pgTable('accounting_currencies', {
  code: text('code').primaryKey(),
  name: text('name').notNull(),
  assetKind: text('asset_kind').notNull(),
  minorUnitDigits: integer('minor_unit_digits').notNull(),
  isEnabled: boolean('is_enabled').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const accountingAccounts = pgTable('accounting_accounts', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedByDefaultAsIdentity(),
  accountCode: text('account_code').notNull(),
  currencyCode: text('currency_code').notNull().references(() => accountingCurrencies.code, { onDelete: 'restrict' }),
  accountName: text('account_name').notNull(),
  accountType: text('account_type').notNull(),
  normalBalance: text('normal_balance').notNull(),
  isSystem: boolean('is_system').notNull().default(true),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('accounting_accounts_code_currency_uidx').on(table.accountCode, table.currencyCode),
]);

export const accountingJournals = pgTable('accounting_journals', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedByDefaultAsIdentity(),
  journalNumber: text('journal_number').notNull().unique(),
  currencyCode: text('currency_code').notNull().references(() => accountingCurrencies.code, { onDelete: 'restrict' }),
  referenceType: text('reference_type'),
  referenceId: text('reference_id'),
  description: text('description').notNull(),
  status: text('status').notNull().default('posted'),
  effectiveAt: timestamp('effective_at', { withTimezone: true }).notNull().defaultNow(),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  reversalOf: bigint('reversal_of', { mode: 'number' }).references((): AnyPgColumn => accountingJournals.id, { onDelete: 'restrict' }),
  idempotencyKey: text('idempotency_key').notNull().unique(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  postedAt: timestamp('posted_at', { withTimezone: true }),
  postingTxid: bigint('posting_txid', { mode: 'number' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('accounting_journals_effective_idx').on(table.effectiveAt, table.id),
  index('accounting_journals_reference_idx').on(table.referenceType, table.referenceId),
]);

export const accountingJournalLines = pgTable('accounting_journal_lines', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedByDefaultAsIdentity(),
  journalId: bigint('journal_id', { mode: 'number' }).notNull().references(() => accountingJournals.id, { onDelete: 'restrict' }),
  accountId: bigint('account_id', { mode: 'number' }).notNull().references(() => accountingAccounts.id, { onDelete: 'restrict' }),
  sellerId: integer('seller_id').references(() => sellers.id, { onDelete: 'restrict' }),
  debitMinor: numeric('debit_minor', { precision: 38, scale: 0 }).notNull().default('0'),
  creditMinor: numeric('credit_minor', { precision: 38, scale: 0 }).notNull().default('0'),
  memo: text('memo'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('accounting_journal_lines_journal_idx').on(table.journalId, table.id),
  index('accounting_journal_lines_account_idx').on(table.accountId, table.journalId),
  index('accounting_journal_lines_seller_idx').on(table.sellerId, table.journalId),
]);

export const accountingFxRates = pgTable('accounting_fx_rates', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedByDefaultAsIdentity(),
  baseCurrencyCode: text('base_currency_code').notNull().references(() => accountingCurrencies.code, { onDelete: 'restrict' }),
  quoteCurrencyCode: text('quote_currency_code').notNull().references(() => accountingCurrencies.code, { onDelete: 'restrict' }),
  rate: numeric('rate', { precision: 38, scale: 18 }).notNull(),
  source: text('source').notNull(),
  observedAt: timestamp('observed_at', { withTimezone: true }).notNull(),
  validUntil: timestamp('valid_until', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('accounting_fx_rates_pair_observed_uidx').on(table.baseCurrencyCode, table.quoteCurrencyCode, table.observedAt, table.source),
  index('accounting_fx_rates_pair_observed_idx').on(table.baseCurrencyCode, table.quoteCurrencyCode, table.observedAt),
  index('accounting_fx_rates_valid_until_idx').on(table.baseCurrencyCode, table.quoteCurrencyCode, table.validUntil),
]);

export const accountingSettings = pgTable('accounting_settings', {
  settingKey: text('setting_key').primaryKey(),
  settingValue: text('setting_value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  updatedBy: integer('updated_by').references(() => users.id, { onDelete: 'set null' }),
});

// Relations
export const usersRelations = relations(users, ({ one, many }) => ({
  sellerProfile: one(sellers, {
    fields: [users.id],
    references: [sellers.userId],
  }),
  sessions: many(sessions),
  orders: many(orders),
  productReviews: many(productReviews, { relationName: 'buyerReviews' }),
  moderatedProductReviews: many(productReviews, { relationName: 'reviewModerations' }),
}));

export const sellersRelations = relations(sellers, ({ one, many }) => ({
  user: one(users, {
    fields: [sellers.userId],
    references: [users.id],
  }),
  products: many(products),
  payoutRequests: many(payoutRequests),
}));

export const categoriesRelations = relations(categories, ({ many }) => ({
  attributes: many(categoryAttributes),
  products: many(products),
}));

export const productReviewsRelations = relations(productReviews, ({ one }) => ({
  product: one(products, {
    fields: [productReviews.productId],
    references: [products.id],
  }),
  orderItem: one(orderItems, {
    fields: [productReviews.orderItemId],
    references: [orderItems.id],
  }),
  buyer: one(users, {
    fields: [productReviews.buyerId],
    references: [users.id],
    relationName: 'buyerReviews',
  }),
  reviewer: one(users, {
    fields: [productReviews.reviewedBy],
    references: [users.id],
    relationName: 'reviewModerations',
  }),
}));

export const productsRelations = relations(products, ({ one, many }) => ({
  seller: one(sellers, {
    fields: [products.sellerId],
    references: [sellers.id],
  }),
  category: one(categories, {
    fields: [products.categoryId],
    references: [categories.id],
  }),
  assets: many(productAssets),
  licenseKeys: many(licenseKeys),
  reviews: many(productReviews),
}));

export const ordersRelations = relations(orders, ({ one, many }) => ({
  buyer: one(users, {
    fields: [orders.buyerId],
    references: [users.id],
  }),
  items: many(orderItems),
  statusHistory: many(orderStatusHistory),
  payments: many(paymentTransactions),
}));

export const orderItemsRelations = relations(orderItems, ({ one, many }) => ({
  order: one(orders, {
    fields: [orderItems.orderId],
    references: [orders.id],
  }),
  product: one(products, {
    fields: [orderItems.productId],
    references: [products.id],
  }),
  seller: one(sellers, {
    fields: [orderItems.sellerId],
    references: [sellers.id],
  }),
  deliveries: many(deliveryRecords),
  review: one(productReviews),
}));
