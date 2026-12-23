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
      .references(() => products.