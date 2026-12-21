import { createServer } from 'node:http';
import process from 'node:process';
import { handleAsNodeRequest } from 'cloudflare:node';
import { env } from 'cloudflare:workers';

type ApiApp = (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void;

const HTTP_BRIDGE_PORT = 8787;
let apiApp: ApiApp | undefined;
let runtimeEnvironmentInitialization: Promise<void> | undefined;
let apiInitialization: Promise<void> | undefined;

let server: ReturnType<typeof createServer> | undefined;

async function ensureRuntimeEnvironment(): Promise<void> {
  if (!runtimeEnvironmentInitialization) {
    runtimeEnvironmentInitialization = (async () => {
      const hyperdriveConnectionString = env.HYPERDRIVE?.connectionString;
      if (!hyperdriveConnectionString) {
        throw new Error('Cloudflare Hyperdrive binding HYPERDRIVE is required.');
      }

      process.env['SQL_DATABASE_URL'] = hyperdriveConnectionString;
      process.env['NODE_ENV'] = 'production';
      process.env['RUNTIME_TARGET'] = 'cloudflare-worker';

      const { assertRuntimeConfiguration } = await import('../../packages/config/index.ts');
      assertRuntimeConfiguration();
    })();
  }

  try {
    await runtimeEnvironmentInitialization;
  } catch (error) {
    runtimeEnvironmentInitialization = undefined;
    throw error;
  }
}

async function ensureApiReady(): Promise<void> {
  await ensureRuntimeEnvironment();

  if (!apiInitialization) {
    apiInitialization = (async () => {
      const { createApiApp } = await import('../api/src/app.ts');
      apiApp = createApiApp();

      if (!server) {
        server = createServer((req, res) => {
          if (!apiApp) {
            res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({
              error: {
                code: 'SERVICE_INITIALIZING',
                message: 'سرویس موقتاً در دسترس نیست. دوباره تلاش کنید.',
              },
            }));
            return;
          }

          apiApp(req, res);
        });
      }

      if (!server.listening) {
        server.listen(HTTP_BRIDGE_PORT);
      }
    })();
  }

  try {
    await apiInitialization;
  } catch (error) {
    apiInitialization = undefined;
    apiApp = undefined;
    throw error;
  }
}

async function handleRequest(request: Request): Promise<Response> {
  try {
    await ensureApiReady();
    return await handleAsNodeRequest(HTTP_BRIDGE_PORT, request);
  } catch (error) {
    console.error('API application initialization failed:', error);
    return Response.json(
      {
        error: {
          code: 'SERVICE_INITIALIZING',
          message: 'سرویس موقتاً در دسترس نیست. دوباره تلاش کنید.',
        },
      },
      { status: 503 },
    );
  }
}

export default {
  fetch(request: Request): Promise<Response> {
    return handleRequest(request);
  },

  async scheduled(
    controller: { cron: string; scheduledTime: number },
    _workerEnv: unknown,
    _ctx: { waitUntil(promise: Promise<unknown>): void },
  ): Promise<void> {
    // Cron jobs need the database/configuration only. Do not initialize the
    // Express HTTP app (and its body-parser/iconv-lite dependency chain).
    await ensureRuntimeEnvironment();
    const { withDatabaseClient } = await import('../../packages/database/index.ts');
    await withDatabaseClient(async () => {
      const { expireStaleUnpaidOrders } = await import('../api/src/modules/orders/service.ts');
      const result = await expireStaleUnpaidOrders();
      console.log('Scheduled order expiry completed:', {
        cron: controller.cron,
        expiredOrders: result.expiredOrderIds.length,
        releasedLicenseKeys: result.releasedLicenseKeysCount,
      });
    });
  },
};
