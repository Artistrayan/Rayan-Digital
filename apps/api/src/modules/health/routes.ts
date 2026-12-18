import { Router } from 'express';
import { sql } from 'drizzle-orm';
import { db } from '../../../../../packages/database/index.ts';
import { checkRedisHealth } from '../../core/redis.ts';
import { isS3Configured } from '../storage/service.ts';
import { getPaymentProviderAdapter } from '../payments/adapter.ts';

export const healthRouter = Router();

healthRouter.get('/', async (_req, res) => {
  const startedAt = Date.now();
  let dbHealthy = false;
  let dbLatencyMs: number | null = null;

  try {
    const dbStart = Date.now();
    await db.execute(sql`SELECT 1`);
    dbHealthy = true;
    dbLatencyMs = Date.now() - dbStart;
  } catch {
    dbHealthy = false;
  }

  const redis = await checkRedisHealth();
  const paymentAdapter = getPaymentProviderAdapter();

  const statusCode = dbHealthy ? 200 : 503;
  res.status(statusCode).json({
    success: dbHealthy,
    data: {
      service: 'rayan-digital-market-api',
      version: '1.0.0',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      totalCheckMs: Date.now() - startedAt,
      dependencies: {
        postgresql: {
          connected: dbHealthy,
          latencyMs: dbLatencyMs,
        },
        redis,
        storage: {
          driver: isS3Configured() ? 's3_r2' : 'local_private',
          s3Configured: isS3Configured(),
        },
        paymentGateway: {
          provider: paymentAdapter.providerName,
          configured: paymentAdapter.isConfigured(),
        },
      },
    },
  });
});
