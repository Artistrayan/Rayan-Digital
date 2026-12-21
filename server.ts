import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { appConfig, assertRuntimeConfiguration } from './packages/config/index.ts';
import { createApiApp } from './apps/api/src/app.ts';
import { logStructured } from './apps/api/src/core/logger.ts';
import { isQueueConfigured, startBullWorkers } from './apps/api/src/modules/jobs/queues.ts';
import { createUserNotification } from './apps/api/src/modules/notifications/service.ts';
import { expireStaleUnpaidOrders } from './apps/api/src/modules/orders/service.ts';
import { scanStoredAssetById } from './apps/api/src/modules/storage/service.ts';

async function bootstrapServer() {
  assertRuntimeConfiguration();
  const app = createApiApp();

  if (appConfig.nodeEnv !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(appConfig.port, '0.0.0.0', () => {
    logStructured('info', 'server.started', {
      port: appConfig.port,
      nodeEnv: appConfig.nodeEnv,
      queuesConfigured: isQueueConfigured(),
    });

    if (isQueueConfigured()) {
      startBullWorkers({
        onOrderExpiry: () => expireStaleUnpaidOrders(),
        onFileScan: ({ assetId }) => scanStoredAssetById(assetId),
        onNotification: (payload) => createUserNotification(payload),
      }).catch((err) => {
        logStructured('error', 'jobs.workers_start_failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
  });
}

bootstrapServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
