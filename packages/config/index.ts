import crypto from 'node:crypto';
import path from 'node:path';

let ephemeralSigningKey: string | null = null;

export function getSigningSecret(): string {
  const envSecret = process.env['SESSION_SECRET'];
  if (envSecret && envSecret.length >= 32) {
    return envSecret;
  }
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error('SESSION_SECRET must be configured with at least 32 characters in production.');
  }
  if (!ephemeralSigningKey) {
    ephemeralSigningKey = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralSigningKey;
}

export const appConfig = {
  port: Number(process.env['PORT'] || 3000),
  nodeEnv: process.env['NODE_ENV'] || 'development',
  appUrl: process.env['APP_URL'] || 'http://localhost:3000',
  apiPrefix: '/api/v1',
  sessionCookieName: 'rdm_session',
  sessionTtlDays: 14,
  passwordResetTtlMinutes: 30,
  downloadTokenTtlSeconds: 600, // 10 minutes
  defaultCommissionBps: 1000, // 10.00%
  minPayoutAmountIrr: 500_000, // 500,000 IRR (50,000 Toman)
  maxUploadBytes: 50 * 1024 * 1024, // 50 MB
  privateStorageRoot: path.resolve(process.cwd(), '.private_storage'),
  platformAdminEmail: (process.env['PLATFORM_ADMIN_EMAIL'] || '').trim().toLowerCase(),
  redisUrl: process.env['REDIS_URL'] || '',
  s3: {
    endpoint: process.env['S3_ENDPOINT'] || '',
    region: process.env['S3_REGION'] || 'auto',
    bucket: process.env['S3_BUCKET'] || '',
    accessKeyId: process.env['S3_ACCESS_KEY_ID'] || '',
    secretAccessKey: process.env['S3_SECRET_ACCESS_KEY'] || '',
  },
  payment: {
    provider: process.env['PAYMENT_GATEWAY_PROVIDER'] || '',
    merchantId: process.env['PAYMENT_MERCHANT_ID'] || '',
    callbackBaseUrl: process.env['PAYMENT_CALLBACK_BASE_URL'] || process.env['APP_URL'] || 'http://localhost:3000',
  },
} as const;


/** Fail fast before accepting traffic when production cryptographic secrets are missing. */
export function assertRuntimeConfiguration(): void {
  if (appConfig.nodeEnv !== 'production') return;

  const sessionSecret = process.env['SESSION_SECRET'] || '';
  const encryptionKey = process.env['ENCRYPTION_KEY'] || '';
  if (sessionSecret.length < 32) {
    throw new Error('SESSION_SECRET must contain at least 32 characters in production.');
  }
  if (encryptionKey.length < 32) {
    throw new Error('ENCRYPTION_KEY must contain at least 32 characters in production.');
  }
}
