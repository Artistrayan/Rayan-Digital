import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { appConfig, assertRuntimeConfiguration } from './packages/config/index.ts';
import { createApiApp } from './apps/api/src/app.ts';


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
    console.log(`Rayan Digital Market server running on http://0.0.0.0:${appConfig.port}`);
  });
}

bootstrapServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
