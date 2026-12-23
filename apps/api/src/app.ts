import cookieParser from 'cookie-parser';
import express from 'express';
import { appConfig } from '../../../packages/config/index.ts';
import { withDatabaseClient } from '../../../packages/database/index.ts';
import { AppError, errorHandler } from './core/errors.ts';
import { requestContextMiddleware } from './core/logger.ts';
import { createRateLimiter } from './core/rate-limit.ts';
import { adminRouter } from './modules/admin/routes.ts';
import { authRouter } from './modules/auth/routes.ts';
import { accountingRouter } from './modules/accounting/routes.ts';
import { categoriesRouter } from './modules/categories/routes.ts';
import { docsRouter } from './modules/docs/openapi.ts';
import { healthRouter } from './modules/health/routes.ts';
import { ledgerRouter } from './modules/ledger/routes.ts';
import { notificationsRouter } from './modules/notifications/routes.ts';
import { cartRouter, ordersRouter } from './modules/orders/routes.ts';
import { paymentsRouter } from './modules/payments/routes.ts';
import { productsRouter } from './modules/products/routes.ts';
import { sellersRouter } from './modules/sellers/routes.ts';
import { storageRouter } from './modules/storage/routes.ts';

function buildAllowedOriginSet(): Set<string> {
  const set = new Set<string>(appConfig.allowedOrigins);
  if (appConfig.appUrl) {
    try {
      set.add(new URL(appConfig.appUrl).origin);
    } catch {
      // ignore invalid APP_URL format
    }
  }
  return set;
}

export function createApiApp() {
  const app = express();
  app.set('trust proxy', 1);

  const allowedOrigins = buildAllowedOriginSet();

  app.use(requestContextMiddleware);

  // Hyperdrive manages pooling outside the Worker. Keep each PostgreSQL
  // Client scoped to this HTTP request and close it when the response ends.
  app.use((req, res, next) => {
    if (process.env['RUNTIME_TARGET'] !== 'cloudflare-worker') {
      next();
      return;
    }

    void withDatabaseClient(
      () => new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve();
        };

        res.once('finish', finish);
        res.once('close', finish);
        next();
      }),
    ).catch(next);
  });

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

    const origin = req.headers.origin;
    if (origin && allowedOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type,Authorization,X-CSRF-Token,X-Requested-With,X-Request-Id',
      );
      res.setHeader('Vary', 'Origin');
    }

    if (req.method === 'OPTIONS') {
      res.status(origin && allowedOrigins.has(origin) ? 204 : 403).end();
      return;
    }

    next();
  });

  app.use(cookieParser());
  app.use(express.urlencoded({ extended: false, limit: '64kb' }));
  app.use(express.json({ limit: '12mb' }));

  const globalApiLimiter = createRateLimiter({
    keyPrefix: 'api_global',
    windowMs: 60_000,
    maxRequests: 240,
  });

  const v1 = express.Router();
  v1.use(globalApiLimiter);

  v1.use('/health', healthRouter);
  v1.use('/auth', authRouter);
  v1.use('/notifications', notificationsRouter);
  v1.use('/sellers', sellersRouter);
  v1.use('/categories', categoriesRouter);
  v1.use('/products', productsRouter);
  v1.use('/cart', cartRouter);
  v1.use('/orders', ordersRouter);
  v1.use('/payments', paymentsRouter);
  v1.use('/storage', storageRouter);
  v1.use('/ledger', ledgerRouter);
  v1.use('/ledger/accounting', accountingRouter);
  v1.use('/admin', adminRouter);
  v1.use('/', docsRouter);

  v1.use((_req, _res, next) => {
    next(new AppError(404, 'ROUTE_NOT_FOUND', 'مسیر درخواستی در API یافت نشد.'));
  });

  app.use(appConfig.apiPrefix, v1);
  app.use('/api', errorHandler);

  return app;
}
