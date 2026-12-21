import { createServer } from 'node:http';
import process from 'node:process';
import { httpServerHandler } from 'cloudflare:node';
import { env } from 'cloudflare:workers';

// Hyperdrive supplies a pooled PostgreSQL connection string without exposing
// database credentials in source control or a client-side bundle.
if (!env.HYPERDRIVE?.connectionString) {
  throw new Error('Cloudflare Hyperdrive binding HYPERDRIVE is required.');
}

process.env['SQL_DATABASE_URL'] = env.HYPERDRIVE.connectionString;
process.env['NODE_ENV'] = 'production';
process.env['RUNTIME_TARGET'] = 'cloudflare-worker';

// Load the existing Express API only after the runtime bindings are available,
// because the application configuration and PostgreSQL pool are initialized
// during module evaluation.
const [{ createApiApp }, { assertRuntimeConfiguration }] = await Promise.all([
  import('../api/src/app.ts'),
  import('../../packages/config/index.ts'),
]);

assertRuntimeConfiguration();

const server = createServer(createApiApp());

// Cloudflare's Node HTTP bridge adapts the existing Express server to Workers.
export default httpServerHandler(server);
