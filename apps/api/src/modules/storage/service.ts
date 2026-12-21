import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { eq } from 'drizzle-orm';
import { appConfig } from '../../../../../packages/config/index.ts';
import { db, productAssets } from '../../../../../packages/database/index.ts';
import { AppError } from '../../core/errors.ts';
import { inspectZipArchiveBuffer, scanBufferWithClamAv } from './scanner.ts';

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'application/zip',
  'application/x-zip-compressed',
  'application/gzip',
  'application/json',
  'text/plain',
  'image/png',
  'image/jpeg',
  'image/webp',
  'audio/mpeg',
  'video/mp4',
  'application/octet-stream',
]);

const ALLOWED_EXTENSIONS = new Set([
  '.pdf',
  '.zip',
  '.gz',
  '.json',
  '.txt',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.mp3',
  '.mp4',
  '.glb',
  '.gltf',
]);

function hasExecutableSignature(buf: Buffer): boolean {
  if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) return true; // PE/EXE MZ
  if (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) return true; // ELF
  if (buf.length >= 2 && buf[0] === 0x23 && buf[1] === 0x21) return true; // Shebang #!
  return false;
}

function matchesMagicBytes(buf: Buffer, ext: string): boolean {
  if (buf.length === 0) return false;
  if (hasExecutableSignature(buf)) return false;

  switch (ext) {
    case '.pdf':
      return buf.subarray(0, 4).toString('ascii') === '%PDF';
    case '.zip':
      return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b;
    case '.gz':
      return buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
    case '.png':
      return buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    case '.jpg':
    case '.jpeg':
      return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    case '.webp':
      return buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
    case '.txt':
    case '.json':
      return !buf.subarray(0, 256).includes(0x00);
    default:
      return true;
  }
}

export function isS3Configured(): boolean {
  const credentialsConfigured = Boolean(
    appConfig.s3.bucket &&
      appConfig.s3.accessKeyId &&
      appConfig.s3.secretAccessKey,
  );

  // Cloudflare R2 requires its account-specific S3 endpoint. Do not report
  // storage as ready when credentials exist but requests would target AWS S3.
  if (process.env['RUNTIME_TARGET'] === 'cloudflare-worker') {
    return credentialsConfigured && Boolean(appConfig.s3.endpoint);
  }

  return credentialsConfigured;
}

function assertPersistentStorageAvailable(storageDriver?: string): void {
  if (process.env['RUNTIME_TARGET'] !== 'cloudflare-worker') return;
  if (!isS3Configured() || (storageDriver && storageDriver !== 's3')) {
    throw new AppError(
      503,
      'PERSISTENT_STORAGE_REQUIRED',
      'ذخیره‌ساز پایدار R2 پیکربندی نشده است؛ عملیات فایل تا زمان اتصال R2 در دسترس نیست.',
    );
  }
}

function getS3Client(): S3Client {
  return new S3Client({
    region: appConfig.s3.region || 'auto',
    ...(appConfig.s3.endpoint ? { endpoint: appConfig.s3.endpoint, forcePathStyle: true } : {}),
    credentials: {
      accessKeyId: appConfig.s3.accessKeyId,
      secretAccessKey: appConfig.s3.secretAccessKey,
    },
  });
}

function resolveConfinedLocalPath(storageKey: string): string {
  const root = path.resolve(appConfig.privateStorageRoot);
  const safeRelative = storageKey.replace(/^\/+/, '');
  const resolved = path.resolve(root, safeRelative);
  if (!resolved.startsWith(root + path.sep)) {
    throw new AppError(400, 'INVALID_STORAGE_PATH', 'مسیر فایل نامعتبر است.');
  }
  return resolved;
}

export function validateUploadBuffer(params: {
  filename: string;
  mimeType: string;
  buffer: Buffer;
}): { ext: string; sha256: string } {
  const ext = path.extname(params.filename).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new AppError(400, 'UNSUPPORTED_FILE_EXTENSION', 'پسوند فایل مجاز نیست.');
  }
  if (!ALLOWED_MIME_TYPES.has(params.mimeType)) {
    throw new AppError(400, 'UNSUPPORTED_MIME_TYPE', 'نوع MIME فایل مجاز نیست.');
  }
  if (params.buffer.length === 0 || params.buffer.length > appConfig.maxUploadBytes) {
    throw new AppError(400, 'INVALID_FILE_SIZE', 'حجم فایل خارج از محدوده مجاز است.');
  }
  if (!matchesMagicBytes(params.buffer, ext)) {
    throw new AppError(400, 'FILE_SIGNATURE_MISMATCH', 'محتوای واقعی فایل با پسوند آن همخوانی ندارد یا غیرمجاز است.');
  }
  if (ext === '.zip') {
    const zipCheck = inspectZipArchiveBuffer(params.buffer);
    if (!zipCheck.valid) {
      throw new AppError(400, 'UNSAFE_ZIP_ARCHIVE', zipCheck.reason || 'فایل ZIP ناامن یا نامعتبر است.');
    }
  }

  const sha256 = crypto.createHash('sha256').update(params.buffer).digest('hex');
  return { ext, sha256 };
}

export async function storePrivateAsset(params: {
  productId: number;
  filename: string;
  mimeType: string;
  buffer: Buffer;
}): Promise<{
  storageDriver: 's3' | 'local_private';
  storageKey: string;
  sha256: string;
  sizeBytes: number;
}> {
  const { ext, sha256 } = validateUploadBuffer(params);
  assertPersistentStorageAvailable();
  const storageKey = `products/${params.productId}/${crypto.randomUUID()}${ext}`;

  if (isS3Configured()) {
    const client = getS3Client();
    await client.send(
      new PutObjectCommand({
        Bucket: appConfig.s3.bucket,
        Key: storageKey,
        Body: params.buffer,
        ContentType: params.mimeType,
        Metadata: { sha256 },
      }),
    );
    return {
      storageDriver: 's3',
      storageKey,
      sha256,
      sizeBytes: params.buffer.length,
    };
  }

  const fullPath = resolveConfinedLocalPath(storageKey);
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, params.buffer);

  return {
    storageDriver: 'local_private',
    storageKey,
    sha256,
    sizeBytes: params.buffer.length,
  };
}

export async function readPrivateAssetForDelivery(params: {
  storageDriver: string;
  storageKey: string;
  originalFilename: string;
}): Promise<{ type: 'presigned_url'; url: string } | { type: 'buffer'; buffer: Buffer; filename: string }> {
  if (params.storageDriver === 's3') {
    if (!isS3Configured()) {
      throw new AppError(503, 'STORAGE_NOT_CONFIGURED', 'پیکربندی S3/R2 برای این فایل کامل نیست.');
    }
    const client = getS3Client();
    try {
      await client.send(
        new HeadObjectCommand({
          Bucket: appConfig.s3.bucket,
          Key: params.storageKey,
        }),
      );
    } catch (error) {
      const failure = error as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (failure.name === 'NotFound' || failure.name === 'NoSuchKey' || failure.$metadata?.httpStatusCode === 404) {
        throw new AppError(404, 'ASSET_FILE_MISSING', 'فایل محصول روی ذخیره‌ساز یافت نشد.');
      }
      throw new AppError(503, 'STORAGE_UNAVAILABLE', 'در حال حاضر امکان خواندن فایل از ذخیره‌ساز وجود ندارد.');
    }
    const url = await getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: appConfig.s3.bucket,
        Key: params.storageKey,
        ResponseContentDisposition: `attachment; filename="${encodeURIComponent(params.originalFilename)}"`,
      }),
      { expiresIn: 300 },
    );
    return { type: 'presigned_url', url };
  }

  assertPersistentStorageAvailable(params.storageDriver);
  const fullPath = resolveConfinedLocalPath(params.storageKey);
  try {
    const buffer = await fs.readFile(fullPath);
    return { type: 'buffer', buffer, filename: params.originalFilename };
  } catch {
    throw new AppError(404, 'ASSET_FILE_MISSING', 'فایل محصول روی ذخیره‌ساز یافت نشد.');
  }
}

export async function readRawPrivateAssetBuffer(storageDriver: string, storageKey: string): Promise<Buffer> {
  if (storageDriver === 's3') {
    if (!isS3Configured()) {
      throw new AppError(503, 'STORAGE_NOT_CONFIGURED', 'پیکربندی S3/R2 کامل نیست.');
    }
    const client = getS3Client();
    const output = await client.send(
      new GetObjectCommand({
        Bucket: appConfig.s3.bucket,
        Key: storageKey,
      }),
    );
    const bytes = await output.Body?.transformToByteArray();
    if (!bytes) {
      throw new AppError(404, 'ASSET_FILE_MISSING', 'فایل روی ذخیره‌ساز یافت نشد.');
    }
    return Buffer.from(bytes);
  }
  assertPersistentStorageAvailable(storageDriver);
  const fullPath = resolveConfinedLocalPath(storageKey);
  return fs.readFile(fullPath);
}

export async function deletePrivateAssetObject(storageDriver: string, storageKey: string): Promise<void> {
  if (storageDriver === 's3') {
    if (!isS3Configured()) return;
    const client = getS3Client();
    await client.send(new DeleteObjectCommand({ Bucket: appConfig.s3.bucket, Key: storageKey }));
    return;
  }
  assertPersistentStorageAvailable(storageDriver);
  const fullPath = resolveConfinedLocalPath(storageKey);
  await fs.rm(fullPath, { force: true });
}

export async function scanStoredAssetById(assetId: number) {
  const [asset] = await db.select().from(productAssets).where(eq(productAssets.id, assetId)).limit(1);
  if (!asset) {
    throw new AppError(404, 'ASSET_NOT_FOUND', 'فایل یافت نشد.');
  }

  const buffer = await readRawPrivateAssetBuffer(asset.storageDriver, asset.storageKey);
  const outcome = await scanBufferWithClamAv(buffer);
  const now = new Date();

  const [updated] = await db
    .update(productAssets)
    .set({
      scanStatus: outcome.status,
      scanEngine: outcome.engine,
      scanSummary: outcome.summary,
      scannedAt: now,
      quarantinedAt: outcome.status === 'infected' ? now : asset.quarantinedAt,
    })
    .where(eq(productAssets.id, assetId))
    .returning();

  return updated;
}
