import cookieParser from 'cookie-parser';
import express from 'express';
import { appConfig } from '../../../packages/config/index.ts';
import { AppError, errorHandler } from './core/errors.ts';
import { createRateLimiter } from './core/rate-limit.ts';
import { adminRouter } from './modules/admin/routes.ts';
import { authRouter } from './modules/auth/routes.ts';
import { categoriesRouter } from './modules/categories/routes.ts';
import { docsRouter } from './modules/docs/openapi.ts';
import { healthRouter } from './modules/health/routes.ts';
import { ledgerRouter } from './modules/ledger/routes.ts';
import { cartRouter, ordersRouter } from './modules/orders/routes.ts';
import { paymentsRouter } from './modules/payments/routes.ts';
import { productsRouter } from './modules/products/routes.ts';
import { sellersRouter } from './modules/sellers/routes.ts';
import { storageRouter } from './modules/storage/routes.ts';

export function createApiApp() {
  const app = express();
  app.set('trust proxy', 1);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(cookieParser());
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
  v1.use('/sellers', sellersRouter);
  v1.use('/categories', categoriesRouter);
  v1.use('/products', productsRouter);
  v1.use('/cart', cartRouter);
  v1.use('/orders', ordersRouter);
  v1.use('/payments', paymentsRouter);
  v1.use('/storage', storageRouter);
  v1.use('/ledger', ledgerRouter);
  v1.use('/admin', adminRouter);
  v1.use('/', docsRouter);

  v1.use((_req, _res, next) => {
    next(new AppError(404, 'ROUTE_NOT_FOUND', 'مسیر درخواستی در API یافت نشد.'));
  });

  app.use(appConfig.apiPrefix, v1);
  app.use('/api', errorHandler);

  return app;
}
