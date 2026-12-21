import { Router } from 'express';
import { appConfig } from '../../../../../packages/config/index.ts';

export const docsRouter = Router();

export const openApiSpec = {
  openapi: '3.1.0',
  info: {
    title: 'Rayan Digital Market API',
    version: '1.0.0',
    description:
      'REST API هسته بازار جامع محصولات دیجیتال (احراز هویت، RBAC، فروشندگان، دسته‌بندی پویا، محصولات، سفارش‌ها، تحویل، دفتر کل مالی و پرداخت)',
  },
  servers: [
    {
      url: `${appConfig.appUrl.replace(/\/+$/, '')}/api/v1`,
      description: 'Active Environment',
    },
  ],
  components: {
    securitySchemes: {
      BearerAuth: { type: 'http', scheme: 'bearer' },
      SessionCookie: { type: 'apiKey', in: 'cookie', name: appConfig.sessionCookieName },
    },
  },
  paths: {
    '/health': { get: { summary: 'Live dependency health check (PostgreSQL, Redis, Storage, Payment Gateway)' } },
    '/auth/register': { post: { summary: 'Register customer account with scrypt password hashing' } },
    '/auth/login': { post: { summary: 'Login with email and password, returns session cookie and CSRF token' } },
    '/auth/firebase': { post: { summary: 'Exchange Firebase Google ID token for platform session' } },
    '/auth/logout': { post: { summary: 'Revoke current session and clear cookie' } },
    '/auth/me': { get: { summary: 'Get authenticated user profile and RBAC permissions' } },
    '/auth/profile': { patch: { summary: 'Update authenticated user profile' } },
    '/auth/sessions': { get: { summary: 'List active and historical sessions' } },
    '/auth/sessions/{id}': { delete: { summary: 'Revoke a specific session' } },
    '/auth/password-reset/request': { post: { summary: 'Issue time-limited password reset token' } },
    '/auth/password-reset/confirm': { post: { summary: 'Reset password using token' } },
    '/auth/bootstrap-admin': { post: { summary: 'First-run Super Admin claim endpoint' } },
    '/notifications': { get: { summary: 'List user in-app notifications and external channel status' } },
    '/notifications/{id}/read': { patch: { summary: 'Mark single notification read' } },
    '/notifications/read-all': { post: { summary: 'Mark all notifications read' } },
    '/notifications/preferences': { get: { summary: 'Get notification preferences' }, patch: { summary: 'Update notification preferences' } },
    '/notifications/email-verification/request': { post: { summary: 'Request real SMTP email verification link' } },
    '/notifications/email-verification/confirm': { post: { summary: 'Confirm email address using verification token' } },
    '/sellers/apply': { post: { summary: 'Submit multi-vendor seller onboarding + KYC application' } },
    '/sellers/me/shop': { get: { summary: 'Seller shop dashboard & ledger balance' }, patch: { summary: 'Update shop settings' } },
    '/sellers/me/report': { get: { summary: 'Seller sales, commission, refunds, and payout report' } },
    '/sellers/{slug}': { get: { summary: 'Public seller storefront and approved products' } },
    '/sellers/{id}/review': { patch: { summary: 'Admin approve/reject/suspend seller' } },
    '/sellers/{id}/restrictions': { get: { summary: 'List seller restriction history' }, post: { summary: 'Admin issue warning/restriction/suspension/reinstatement' } },
    '/categories': { get: { summary: 'List hierarchical categories and attribute schemas' }, post: { summary: 'Admin create category' } },
    '/categories/{id}/attributes': { post: { summary: 'Admin define custom required/filterable attribute for category' } },
    '/products': { get: { summary: 'Unified catalog with dynamic attribute filters, sorting, and pagination' }, post: { summary: 'Create platform or seller product' } },
    '/products/{slug}': { get: { summary: 'Get single product details' } },
    '/products/{id}/inventory': { get: { summary: 'Owner/admin inspect private assets scan status and license key counts' } },
    '/products/{id}/review': { patch: { summary: 'Admin review/approve/reject product' } },
    '/products/{slug}/reviews': { get: { summary: 'List approved verified-purchase reviews' }, post: { summary: 'Submit review after verified payment and delivery' } },
    '/admin/reviews': { get: { summary: 'Admin moderation queue for product reviews' } },
    '/admin/reviews/{id}': { patch: { summary: 'Approve or reject a product review' } },
    '/products/{id}/license-keys': { post: { summary: 'Upload AES-256-GCM encrypted license keys inventory' } },
    '/products/{id}/assets': { post: { summary: 'Upload private digital asset with magic-byte, ZIP, and ClamAV scan' } },
    '/cart': { get: { summary: 'Get user cart' }, post: { summary: 'Add/update cart item' } },
    '/orders': { get: { summary: 'List buyer orders' }, post: { summary: 'Create order snapshot from cart with idempotency and license reservation' } },
    '/orders/{id}': { get: { summary: 'Get order details and authorized delivery records' } },
    '/orders/{id}/cancel': { post: { summary: 'Cancel unpaid order and release reserved license keys' } },
    '/orders/{id}/refund': { post: { summary: 'Request full or partial per-item refund for paid order' } },
    '/orders/items/{itemId}/fulfill': { post: { summary: 'Seller submit manual fulfillment delivery' } },
    '/orders/items/{itemId}/confirm': { post: { summary: 'Buyer confirm delivery receipt' } },
    '/orders/items/{itemId}/dispute': { post: { summary: 'Buyer open delivery dispute' } },
    '/payments/initiate': { post: { summary: 'Initiate payment via Iranian PaymentProviderAdapter' } },
    '/payments/callback': { post: { summary: 'Verify gateway callback server-side and execute delivery + ledger' } },
    '/payments/duplicate-payments': { get: { summary: 'Admin review duplicate/late successful payments' } },
    '/payments/reconciliation/initiated': { get: { summary: 'Admin list stale initiated payment transactions' } },
    '/payments/reconciliation/{id}/verify': { post: { summary: 'Admin re-verify stale payment against gateway' } },
    '/storage/download/{token}': { get: { summary: 'Time-limited authorized private file download with scan gate' } },
    '/ledger': { get: { summary: 'Admin read immutable financial ledger' } },
    '/ledger/reconciliation': { get: { summary: 'Admin ledger-vs-orders-vs-payouts reconciliation report' } },
    '/ledger/export.csv': { get: { summary: 'Admin export auditable ledger CSV (formula-injection protected)' } },
    '/ledger/payouts': { post: { summary: 'Seller request payout settlement' } },
    '/ledger/payouts/{id}': { patch: { summary: 'Admin settle or reject seller payout' } },
    '/admin/overview': { get: { summary: 'Admin platform KPIs and queues' } },
    '/admin/jobs/status': { get: { summary: 'Admin inspect BullMQ background queues status' } },
    '/admin/jobs/expire-unpaid-orders': { post: { summary: 'Admin trigger stale unpaid order expiration & license release' } },
    '/admin/assets': { get: { summary: 'Admin inspect private assets and malware scan statuses' } },
    '/admin/assets/{id}/rescan': { post: { summary: 'Admin trigger real ClamAV rescan on asset' } },
    '/admin/audit-logs': { get: { summary: 'Admin security & operations audit logs' } },
  },
};

docsRouter.get('/openapi.json', (_req, res) => {
  res.json(openApiSpec);
});
