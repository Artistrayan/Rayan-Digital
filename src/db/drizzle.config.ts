import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';

dotenv.config();

const databaseUrl = process.env['SQL_DATABASE_URL']?.trim() || undefined;
const sqlHost = process.env['SQL_HOST']?.trim() || undefined;
const sqlDbName = process.env['SQL_DB_NAME']?.trim() || undefined;
const user = process.env['SQL_ADMIN_USER'];
const password = process.env['SQL_ADMIN_PASSWORD'];
const parsedPort = Number(process.env['SQL_PORT']);
const sqlPort = Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : 5432;
const isUnixSocketHost = Boolean(!databaseUrl && sqlHost?.startsWith('/'));

if (!databaseUrl) {
  if (!sqlHost) throw new Error('SQL_HOST or SQL_DATABASE_URL must be set in environment variables.');
  if (!sqlDbName) throw new Error('SQL_DB_NAME must be set in environment variables.');
  if (!user) throw new Error('SQL_ADMIN_USER must be set in environment variables.');
  if (!password) throw new Error('SQL_ADMIN_PASSWORD must be set in environment variables.');
}

const dbCredentials = databaseUrl
  ? { url: databaseUrl }
  : {
      // The required values are narrowed by the validation above.
      host: sqlHost!,
      port: sqlPort,
      user: user!,
      password: password!,
      database: sqlDbName!,
      ssl: process.env['SQL_SSL'] === 'true' && !isUnixSocketHost
        ? { rejectUnauthorized: process.env['SQL_SSL_REJECT_UNAUTHORIZED'] !== 'false' }
        : false,
    };

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  schemaFilter: ['public'],
  dbCredentials,
  verbose: true,
});
