import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export const createPool = (): Pool => {
  if (!global._postgresPool) {
    const databaseUrl = process.env['SQL_DATABASE_URL'];
    global._postgresPool = new Pool({
      ...(databaseUrl
        ? { connectionString: databaseUrl }
        : {
            host: process.env['SQL_HOST'],
            port: Number(process.env['SQL_PORT'] || 5432),
            user: process.env['SQL_USER'],
            password: process.env['SQL_PASSWORD'],
            database: process.env['SQL_DB_NAME'],
          }),
      // Hyperdrive owns cross-isolate connection pooling for the Workers runtime.
      // Keep the per-isolate client pool deliberately small.
      max: process.env['RUNTIME_TARGET'] === 'cloudflare-worker' ? 2 : 10,
      connectionTimeoutMillis: 15000,
      idleTimeoutMillis: 20000,
      ...(process.env['SQL_SSL'] === 'true'
        ? { ssl: { rejectUnauthorized: process.env['SQL_SSL_REJECT_UNAUTHORIZED'] !== 'false' } }
        : {}),
    });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

export const pool = createPool();
export const db = drizzle(pool, { schema });
export type Database = typeof db;
