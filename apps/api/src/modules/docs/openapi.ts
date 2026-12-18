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
    '/sellers/apply': { post: { summary: 'Submit multi-vendor seller onboarding + KYC application' } },
    '/sellers/me/shop': { get: { summary: 'Seller shop dashboard & ledger balance' }, patch: { summary: 'Update shop settings' } },
    '/sellers/{slug}': { get: { summary: 'Public seller storefront and approved products' } },
    '/sellers/{id}/review': { patch: { summary: 'Admin approve/reject/suspend seller' } },
    '/categories': { get: { summary: 'List hierarchical categories and attribute schemas' }, post: { summary: 'Admin create category' } },
    '/categories/{id}/attributes': { post: { summary: 'Admin define custom required/filterable attribute for category' } },
    '/products': { get: { summary: 'Unified catalog with dynamic attribute filters' }, post: { summary: 'Create platform or seller product' } },
    '/products/{slug}': { get: { summary: 'Get single product details' } },
    '/products/{id}/review': { patch: { summary: 'Admin review/approve/reject product' } },
    '/products/{id}/license-keys': { post: { summary: 'Upload AES-256-GCM encrypted license keys inventory' } },
    '/products/{id}/assets': { post: { summary: 'Upload private digital asset with magic-byte verification' } },
    '/cart': { get: { summary: 'Get user cart' }, post: { summary: 'Add/update cart item' } },
    '/orders': { get: { summary: 'List buyer orders' }, post: { summary: 'Create order snapshot from cart with idempotency' } },
    '/orders/{id}': { get: { summary: 'Get order details and authorized delivery records' } },
    '/orders/{id}/cancel': { post: { summary: 'Cancel unpaid order' } },
    '/orders/{id}/refund': { post: { summary: 'Request refund for paid order' } },
    '/orders/items/{itemId}/fulfill': { post: { summary: 'Seller submit manual fulfillment delivery' } },
    '/orders/items/{itemId}/confirm': { post: { summary: 'Buyer confirm delivery receipt' } },
    '/orders/items/{itemId}/dispute': { post: { summary: 'Buyer open delivery dispute' } },
    '/payments/initiate': { post: { summary: 'Initiate payment via Iranian PaymentProviderAdapter' } },
    '/payments/callback': { post: { summary: 'Verify gateway callback server-side and execute delivery + ledger' } },
    '/storage/download/{token}': { get: { summary: 'Time-limited authorized private file download' } },
    '/ledger': { get: { summary: 'Admin read immutable financial ledger' } },
    '/ledger/payouts': { post: { summary: 'Seller request payout settlement' } },
    '/ledger/payouts/{id}': { patch: { summary: 'Admin settle or reject seller payout' } },
    '/admin/overview': { get: { summary: 'Admin platform KPIs and queues' } },
    '/admin/audit-logs': { get: { summary: 'Admin security & operations audit logs' } },
  },
};

docsRouter.get('/openapi.json', (_req, res) => {
  res.json(openApiSpec);
});
