import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { appConfig } from '../../../../../packages/config/index.ts';
import { AppError } from '../../core/errors.ts';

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
  return Boolean(
    appConfig.s3.bucket &&
      appConfig.s3.accessKeyId &&
      appConfig.s3.secretAccessKey,
  );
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

  const fullPath = resolveConfinedLocalPath(params.storageKey);
  try {
    const buffer = await fs.readFile(fullPath);
    return { type: 'buffer', buffer, filename: params.originalFilename };
  } catch {
    throw new AppError(404, 'ASSET_FILE_MISSING', 'فایل محصول روی ذخیره‌ساز یافت نشد.');
  }
}
