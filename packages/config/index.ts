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
  currencyCode: 'USD',
  currencyMinorUnit: 2,
  minPayoutAmountIrr: 1000, // USD cents; minimum payout is $10.00
  maxUploadBytes: 50 * 1024 * 1024, // 50 MB
  orderExpiryMinutes: Math.max(15, Number(process.env['ORDER_EXPIRY_MINUTES'] || 60)),
  emailVerificationTtlHours: 24,
  privateStorageRoot: path.resolve(process.cwd(), '.private_storage'),
  platformAdminEmail: (process.env['PLATFORM_ADMIN_EMAIL'] || '').trim().toLowerCase(),
  allowedOrigins: (process.env['ALLOWED_ORIGINS'] || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  redisUrl: process.env['REDIS_URL'] || '',
  s3: {
    endpoint: process.env['S3_ENDPOINT'] || '',
    region: process.env['S3_REGION'] || 'auto',
    bucket: process.env['S3_BUCKET'] || '',
    accessKeyId: process.env['S3_ACCESS_KEY_ID'] || '',
    secretAccessKey: process.env['S3_SECRET_ACCESS_KEY'] || '',
  },
  tron: {
    network: (process.env['TRON_NETWORK'] || 'mainnet').trim().toLowerCase(),
    gridApiKey: process.env['TRONGRID_API_KEY'] || '',
    revenueWalletAddress: (process.env['PLATFORM_USDT_REVENUE_WALLET'] || '').trim(),
    usdtContractAddress: process.env['TRON_USDT_CONTRACT'] || 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
    escrowContractAddress: (process.env['TRON_ESCROW_CONTRACT'] || '').trim(),
    escrowEnabled: process.env['TRON_ESCROW_ENABLED'] === 'true',
  },
  payment: {
    provider: process.env['PAYMENT_GATEWAY_PROVIDER'] || '',
    merchantId: process.env['PAYMENT_MERCHANT_ID'] || '',
    paypingApiToken: process.env['PAYPING_API_TOKEN'] || '',
    callbackBaseUrl: process.env['PAYMENT_CALLBACK_BASE_URL'] || process.env['APP_URL'] || 'http://localhost:3000',
  },
  smtp: {
    host: process.env['SMTP_HOST'] || '',
    port: Number(process.env['SMTP_PORT'] || 587),
    secure: process.env['SMTP_SECURE'] === 'true',
    user: process.env['SMTP_USER'] || '',
    pass: process.env['SMTP_PASS'] || '',
    from: process.env['SMTP_FROM'] || '',
  },
  sms: {
    provider: process.env['SMS_PROVIDER'] || '',
    apiKey: process.env['SMS_API_KEY'] || '',
    sender: process.env['SMS_SENDER'] || '',
    baseUrl: process.env['SMS_BASE_URL'] || '',
  },
  clamav: {
    host: process.env['CLAMAV_HOST'] || '',
    port: Number(process.env['CLAMAV_PORT'] || 3310),
    timeoutMs: Number(process.env['CLAMAV_TIMEOUT_MS'] || 10000),
    requireCleanForDownload: process.env['REQUIRE_MALWARE_SCAN_FOR_DOWNLOAD'] === 'true',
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
  if (sessionSecret === encryptionKey) {
    throw new Error('SESSION_SECRET and ENCRYPTION_KEY must be different independent secrets in production.');
  }

  const configuredAppUrl = process.env['APP_URL'] || '';
  let parsedAppUrl: URL;
  try {
    parsedAppUrl = new URL(configuredAppUrl);
  } catch {
    throw new Error('APP_URL must be set to the public HTTPS URL of the deployed application in production.');
  }
  if (parsedAppUrl.protocol !== 'https:' || parsedAppUrl.hostname === 'localhost') {
    throw new Error('APP_URL must use HTTPS and must not point to localhost in production.');
  }
}
