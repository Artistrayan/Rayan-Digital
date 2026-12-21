import { AsyncLocalStorage } from 'node:async_hooks';
import { Client, Pool } from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from './schema.ts';

export type Database = NodePgDatabase<typeof schema>;

const isCloudflareWorker = process.env['RUNTIME_TARGET'] === 'cloudflare-worker';
const requestDatabaseStorage = new AsyncLocalStorage<Database>();

declare global {
  // Node.js server only. Cloudflare Workers use a request-scoped Client.
  var _postgresPool: Pool | undefined;
}

export const createPool = (): Pool => {
  if (isCloudflareWorker) {
    throw new Error('A process-wide PostgreSQL Pool is not supported in Cloudflare Workers. Use withDatabaseClient().');
  }

  if (!global._postgresPool) {
    const databaseUrl = process.env['SQL_DATABASE_URL']?.trim() || undefined;
    const sqlHost = process.env['SQL_HOST']?.trim() || undefined;
    const parsedPort = Number(process.env['SQL_PORT']);
    const sqlPort = Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : 5432;
    const isUnixSocketHost = Boolean(!databaseUrl && sqlHost?.startsWith('/'));

    global._postgresPool = new Pool({
      ...(databaseUrl
        ? { connectionString: databaseUrl }
        : {
            host: sqlHost,
            port: sqlPort,
            user: process.env['SQL_USER'],
            password: process.env['SQL_PASSWORD'],
            database: process.env['SQL_DB_NAME'],
          }),
      max: 10,
      connectionTimeoutMillis: 15000,
      idleTimeoutMillis: 20000,
      ...(process.env['SQL_SSL'] === 'true' && !isUnixSocketHost
        ? { ssl: { rejectUnauthorized: process.env['SQL_SSL_REJECT_UNAUTHORIZED'] !== 'false' } }
        : {}),
    });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

// Keep the conventional pool for Node deployments and test tooling. Workers
// must never retain a pg Pool or Client between invocations.
export const pool = (isCloudflareWorker ? undefined : createPool()) as Pool;
const nodeDatabase: Database | undefined = pool ? drizzle(pool, { schema }) : undefined;

export async function withDatabaseClient<T>(operation: () => Promise<T>): Promise<T> {
  if (!isCloudflareWorker) return operation();

  const connectionString = process.env['SQL_DATABASE_URL']?.trim();
  if (!connectionString) {
    throw new Error('SQL_DATABASE_URL must be initialized from the Hyperdrive binding before querying.');
  }

  // Cloudflare Hyperdrive owns cross-invocation pooling. Create a fresh
  // node-postgres Client for each request context as required by Workers'
  // I/O lifecycle; never cache sockets or pools in module/global scope.
  const client = new Client({ connectionString });
  await client.connect();

  try {
    const requestDatabase = drizzle(client, { schema });
    return await requestDatabaseStorage.run(requestDatabase, operation);
  } finally {
    await client.end().catch((error: unknown) => {
      console.error('Failed to close request-scoped PostgreSQL client:', error);
    });
  }
}

export const db = new Proxy({} as Database, {
  get(_target, property) {
    const activeDatabase = isCloudflareWorker
      ? requestDatabaseStorage.getStore()
      : nodeDatabase;

    if (!activeDatabase) {
      throw new Error('Database access requires an active request-scoped Hyperdrive client in Cloudflare Workers.');
    }

    const value = Reflect.get(activeDatabase, property, activeDatabase) as unknown;
    return typeof value === 'function' ? value.bind(activeDatabase) : value;
  },
});
