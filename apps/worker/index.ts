import { createServer } from 'node:http';
import process from 'node:process';
import { handleAsNodeRequest } from 'cloudflare:node';
import { env } from 'cloudflare:workers';

// Hyperdrive supplies a pooled PostgreSQL connection string without exposing
// database credentials in source control or a client-side bundle.
if (!env.HYPERDRIVE?.connectionString) {
  throw new Error('Cloudflare Hyperdrive binding HYPERDRIVE is required.');
}

process.env['SQL_DATABASE_URL'] = env.HYPERDRIVE.connectionString;
process.env['NODE_ENV'] = 'production';
process.env['RUNTIME_TARGET'] = 'cloudflare-worker';

// Express routers, the PostgreSQL driver and several Node libraries perform
// initialization work (including timers and cryptographic randomness). Workers
// prohibit those operations during module evaluation, so load the API lazily
// from the first request handler and reuse the initialized app thereafter.
type ApiApp = (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void;

let apiAppPromise: Promise<ApiApp> | undefined;

async function getApiApp(): Promise<ApiApp> {
  if (!apiAppPromise) {
    apiAppPromise = (async () => {
      const [{ createApiApp }, { assertRuntimeConfiguration }] = await Promise.all([
        import('../api/src/app.ts'),
        import('../../packages/config/index.ts'),
      ]);

      assertRuntimeConfiguration();
      return createApiApp() as ApiApp;
    })();
  }

  try {
    return await apiAppPromise;
  } catch (error) {
    // Permit a later request to retry initialization after a transient failure.
    apiAppPromise = undefined;
    throw error;
  }
}

// Keep only the Node HTTP bridge at module scope. All application and database
// initialization happens inside the request handler, where Workers permit it.
const server = createServer((req, res) => {
  void getApiApp()
    .then((app) => app(req, res))
    .catch((error: unknown) => {
      console.error('API application initialization failed:', error);
      if (!res.headersSent) {
        res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' });
      }
      if (!res.writableEnded) {
        res.end(JSON.stringify({
          error: {
            code: 'SERVICE_INITIALIZING',
            message: 'سرویس موقتاً در دسترس نیست. دوباره تلاش کنید.',
          },
        }));
      }
    });
});

// Register a deterministic internal port before creating the Worker bridge.
// Passing the Server directly makes the bridge choose an implicit port, which
// can require random-value generation during global-scope validation.
const HTTP_BRIDGE_PORT = 8787;
server.listen(HTTP_BRIDGE_PORT);

export default {
  fetch(request: Request): Promise<Response> {
    return handleAsNodeRequest(HTTP_BRIDGE_PORT, request);
  },

  async scheduled(
    controller: { cron: string; scheduledTime: number },
    _env: unknown,
    _ctx: { waitUntil(promise: Promise<unknown>): void },
  ): Promise<void> {
    try {
      // Reuse the same lazily initialized API runtime and database pool.
      await getApiApp();
      const { expireStaleUnpaidOrders } = await import('../api/src/modules/orders/service.ts');
      const result = await expireStaleUnpaidOrders();
      console.log('Scheduled order expiry completed:', {
        cron: controller.cron,
        expiredOrders: result.expiredOrderIds.length,
        releasedLicenseKeys: result.releasedLicenseKeysCount,
      });
    } catch (error) {
      console.error('Scheduled order expiry failed:', error);
      throw error;
    }
  },
};
