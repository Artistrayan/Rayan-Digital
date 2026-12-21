import { createServer } from 'node:http';
import process from 'node:process';
import { handleAsNodeRequest } from 'cloudflare:node';
import { env } from 'cloudflare:workers';

type ApiApp = (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void;

const HTTP_BRIDGE_PORT = 8787;
let apiApp: ApiApp | undefined;
let runtimeInitialization: Promise<void> | undefined;

// Creating the server is safe during module evaluation. Registering the server,
// reading bindings and initializing Node-dependent application modules are
// deliberately deferred until a Worker invocation is active.
const server = createServer((req, res) => {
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

async function ensureRuntimeReady(): Promise<void> {
  if (!runtimeInitialization) {
    runtimeInitialization = (async () => {
      const hyperdriveConnectionString = env.HYPERDRIVE?.connectionString;
      if (!hyperdriveConnectionString) {
        throw new Error('Cloudflare Hyperdrive binding HYPERDRIVE is required.');
      }

      // Populate runtime configuration before importing modules that snapshot
      // process.env during evaluation.
      process.env['SQL_DATABASE_URL'] = hyperdriveConnectionString;
      process.env['NODE_ENV'] = 'production';
      process.env['RUNTIME_TARGET'] = 'cloudflare-worker';

      const [{ createApiApp }, { assertRuntimeConfiguration }] = await Promise.all([
        import('../api/src/app.ts'),
        import('../../packages/config/index.ts'),
      ]);

      assertRuntimeConfiguration();
      apiApp = createApiApp();

      if (!server.listening) {
        server.listen(HTTP_BRIDGE_PORT);
      }
    })();
  }

  try {
    await runtimeInitialization;
  } catch (error) {
    // A later invocation can retry after a transient startup/configuration error.
    runtimeInitialization = undefined;
    apiApp = undefined;
    throw error;
  }
}

async function handleRequest(request: Request): Promise<Response> {
  try {
    await ensureRuntimeReady();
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
    await ensureRuntimeReady();
    const { expireStaleUnpaidOrders } = await import('../api/src/modules/orders/service.ts');
    const result = await expireStaleUnpaidOrders();
    console.log('Scheduled order expiry completed:', {
      cron: controller.cron,
      expiredOrders: result.expiredOrderIds.length,
      releasedLicenseKeys: result.releasedLicenseKeysCount,
    });
  },
};
