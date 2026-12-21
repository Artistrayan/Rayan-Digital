import { Router } from 'express';
import { sql } from 'drizzle-orm';
import { db } from '../../../../../packages/database/index.ts';
import { checkRedisHealth } from '../../core/redis.ts';
import { getQueuesStatus } from '../jobs/queues.ts';
import { isSmsConfigured, isSmtpConfigured } from '../notifications/service.ts';
import { isClamAvConfigured } from '../storage/scanner.ts';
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
  } catch (err) {
    dbHealthy = false;
    const errCode = typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code: unknown }).code)
      : undefined;
    console.error(JSON.stringify({
      ts: new Date().toISOString(),
      level: 'error',
      service: 'rayan-digital-market-api',
      event: 'health.postgresql_failed',
      code: errCode,
      errorName: err instanceof Error ? err.name : typeof err,
    }));
  }

  const [redis, queues] = await Promise.all([checkRedisHealth(), getQueuesStatus()]);
  const paymentAdapter = getPaymentProviderAdapter();

  const statusCode = dbHealthy ? 200 : 503;
  res.status(statusCode).json({
    success: dbHealthy,
    data: {
      service: 'rayan-digital-market-api',
      version: '1.1.0',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      totalCheckMs: Date.now() - startedAt,
      dependencies: {
        postgresql: {
          connected: dbHealthy,
          latencyMs: dbLatencyMs,
        },
        redis,
        queues,
        storage: {
          driver: isS3Configured()
            ? 's3_r2'
            : process.env['RUNTIME_TARGET'] === 'cloudflare-worker'
              ? 'unavailable'
              : 'local_private',
          available: isS3Configured() || process.env['RUNTIME_TARGET'] !== 'cloudflare-worker',
          s3Configured: isS3Configured(),
        },
        malwareScanner: {
          engine: 'clamav',
          configured: isClamAvConfigured(),
        },
        email: {
          driver: 'smtp',
          configured: isSmtpConfigured(),
        },
        sms: {
          configured: isSmsConfigured(),
        },
        paymentGateway: {
          provider: paymentAdapter.providerName,
          configured: paymentAdapter.isConfigured(),
        },
      },
    },
  });
});
