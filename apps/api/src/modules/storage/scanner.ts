import net from 'node:net';
import path from 'node:path';
import { appConfig } from '../../../../../packages/config/index.ts';
import { logStructured } from '../../core/logger.ts';

const DANGEROUS_ARCHIVE_EXTENSIONS = new Set([
  '.exe',
  '.dll',
  '.bat',
  '.cmd',
  '.com',
  '.scr',
  '.ps1',
  '.psm1',
  '.vbs',
  '.vbe',
  '.js',
  '.jse',
  '.wsf',
  '.wsh',
  '.msi',
  '.msp',
  '.jar',
  '.sh',
  '.bash',
  '.zsh',
  '.elf',
  '.so',
  '.dylib',
  '.app',
  '.dmg',
  '.pkg',
  '.hta',
  '.cpl',
  '.pif',
  '.lnk',
  '.php',
  '.phtml',
  '.phar',
]);

export interface ZipInspectionResult {
  valid: boolean;
  entryCount: number;
  totalUncompressedBytes: number;
  totalCompressedBytes: number;
  maxCompressionRatio: number;
  reason?: string;
}

/**
 * Parses the ZIP End of Central Directory (EOCD) and Central Directory records
 * strictly without extracting untrusted bytes to disk.
 * Rejects path traversal, nested executables/scripts, excessive entry counts,
 * and zip-bomb compression ratios.
 */
export function inspectZipArchiveBuffer(
  buffer: Buffer,
  limits?: {
    maxEntries?: number;
    maxTotalUncompressedBytes?: number;
    maxCompressionRatio?: number;
  },
): ZipInspectionResult {
  const maxEntries = limits?.maxEntries ?? 1000;
  const maxTotalUncompressedBytes = limits?.maxTotalUncompressedBytes ?? 500 * 1024 * 1024;
  const maxCompressionRatio = limits?.maxCompressionRatio ?? 100;

  // Locate EOCD signature (0x06054b50) within last 65,557 bytes
  const minOffset = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minOffset; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset === -1) {
    return {
      valid: false,
      entryCount: 0,
      totalUncompressedBytes: 0,
      totalCompressedBytes: 0,
      maxCompressionRatio: 0,
      reason: 'ساختار فایل فشرده ZIP نامعتبر است.',
    };
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (totalEntries > maxEntries) {
    return {
      valid: false,
      entryCount: totalEntries,
      totalUncompressedBytes: 0,
      totalCompressedBytes: 0,
      maxCompressionRatio: 0,
      reason: `تعداد فایل‌های داخل آرشیو (${totalEntries}) بیش از حد مجاز (${maxEntries}) است.`,
    };
  }

  if (cdOffset + cdSize > buffer.length) {
    return {
      valid: false,
      entryCount: totalEntries,
      totalUncompressedBytes: 0,
      totalCompressedBytes: 0,
      maxCompressionRatio: 0,
      reason: 'فهرست مرکزی فایل ZIP آسیب‌دیده یا دستکاری شده است.',
    };
  }

  let offset = cdOffset;
  let totalUncompressedBytes = 0;
  let totalCompressedBytes = 0;
  let worstRatio = 0;

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) {
      return {
        valid: false,
        entryCount: idx,
        totalUncompressedBytes,
        totalCompressedBytes,
        maxCompressionRatio: worstRatio,
        reason: 'ساختار داخلی فایل ZIP معتبر نیست.',
      };
    }

    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const filenameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);

    const filenameEnd = offset + 46 + filenameLen;
    if (filenameEnd > buffer.length) {
      return {
        valid: false,
        entryCount: idx,
        totalUncompressedBytes,
        totalCompressedBytes,
        maxCompressionRatio: worstRatio,
        reason: 'نام فایل داخل آرشیو ZIP ناقص است.',
      };
    }

    const entryName = buffer.subarray(offset + 46, filenameEnd).toString('utf8');
    const normalizedName = entryName.replace(/\\/g, '/');

    if (
      normalizedName.startsWith('/') ||
      normalizedName.includes('../') ||
      normalizedName === '..' ||
      normalizedName.includes('\0')
    ) {
      return {
        valid: false,
        entryCount: idx + 1,
        totalUncompressedBytes,
        totalCompressedBytes,
        maxCompressionRatio: worstRatio,
        reason: `مسیر ناامن داخل آرشیو ZIP شناسایی شد: ${entryName.slice(0, 80)}`,
      };
    }

    const ext = path.extname(normalizedName).toLowerCase();
    if (!normalizedName.endsWith('/') && DANGEROUS_ARCHIVE_EXTENSIONS.has(ext)) {
      return {
        valid: false,
        entryCount: idx + 1,
        totalUncompressedBytes,
        totalCompressedBytes,
        maxCompressionRatio: worstRatio,
        reason: `فایل اجرایی یا اسکریپت پرخطر (${ext}) داخل آرشیو مجاز نیست.`,
      };
    }

    totalUncompressedBytes += uncompressedSize;
    totalCompressedBytes += compressedSize;
    if (totalUncompressedBytes > maxTotalUncompressedBytes) {
      return {
        valid: false,
        entryCount: idx + 1,
        totalUncompressedBytes,
        totalCompressedBytes,
        maxCompressionRatio: worstRatio,
        reason: 'حجم پس از استخراج آرشیو از سقف مجاز فراتر می‌رود (احتمال Zip Bomb).',
      };
    }

    if (compressedSize > 0 && uncompressedSize > 1024 * 64) {
      const ratio = uncompressedSize / compressedSize;
      worstRatio = Math.max(worstRatio, ratio);
      if (ratio > maxCompressionRatio) {
        return {
          valid: false,
          entryCount: idx + 1,
          totalUncompressedBytes,
          totalCompressedBytes,
          maxCompressionRatio: worstRatio,
          reason: `نسبت فشرده‌سازی غیرطبیعی (${Math.round(ratio)}:1) شناسایی شد (احتمال Zip Bomb).`,
        };
      }
    }

    offset = filenameEnd + extraLen + commentLen;
  }

  return {
    valid: true,
    entryCount: totalEntries,
    totalUncompressedBytes,
    totalCompressedBytes,
    maxCompressionRatio: Number(worstRatio.toFixed(2)),
  };
}

export interface MalwareScanOutcome {
  status: 'clean' | 'infected' | 'scan_unavailable' | 'scan_failed';
  engine: string;
  summary: string;
}

export function isClamAvConfigured(): boolean {
  return Boolean(appConfig.clamav.host.trim());
}

/**
 * Sends a buffer to a real ClamAV daemon using the TCP INSTREAM protocol.
 * Never fabricates a "clean" result when ClamAV is unconfigured or unreachable.
 */
export async function scanBufferWithClamAv(buffer: Buffer): Promise<MalwareScanOutcome> {
  if (!isClamAvConfigured()) {
    return {
      status: 'scan_unavailable',
      engine: 'clamav_unconfigured',
      summary: 'سرویس ClamAV پیکربندی نشده است (CLAMAV_HOST تنظیم نیست).',
    };
  }

  return new Promise<MalwareScanOutcome>((resolve) => {
    const socket = net.createConnection({
      host: appConfig.clamav.host,
      port: appConfig.clamav.port,
    });

    let responseData = '';
    let settled = false;

    const finish = (outcome: MalwareScanOutcome) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(outcome);
    };

    socket.setTimeout(appConfig.clamav.timeoutMs);

    socket.on('timeout', () => {
      finish({
        status: 'scan_failed',
        engine: 'clamav',
        summary: 'زمان انتظار برای اسکن بدافزار ClamAV به پایان رسید.',
      });
    });

    socket.on('error', (err) => {
      logStructured('warn', 'scanner.clamav_error', { message: err.message });
      finish({
        status: 'scan_failed',
        engine: 'clamav',
        summary: `خطا در ارتباط با سرویس ClamAV: ${err.message}`,
      });
    });

    socket.on('data', (chunk) => {
      responseData += chunk.toString('utf8');
    });

    socket.on('end', () => {
      const reply = responseData.replace(/\0/g, '').trim();
      if (/stream:\s*OK$/i.test(reply)) {
        finish({
          status: 'clean',
          engine: 'clamav',
          summary: 'اسکن بدافزار ClamAV با نتیجه سالم (OK) پایان یافت.',
        });
      } else if (/FOUND$/i.test(reply)) {
        finish({
          status: 'infected',
          engine: 'clamav',
          summary: `بدافزار شناسایی شد: ${reply.slice(0, 200)}`,
        });
      } else {
        finish({
          status: 'scan_failed',
          engine: 'clamav',
          summary: `پاسخ غیرمنتظره از ClamAV: ${reply.slice(0, 200)}`,
        });
      }
    });

    socket.on('connect', () => {
      socket.write('zINSTREAM\0');
      const chunkSize = 64 * 1024;
      for (let i = 0; i < buffer.length; i += chunkSize) {
        const slice = buffer.subarray(i, Math.min(i + chunkSize, buffer.length));
        const lenBuf = Buffer.alloc(4);
        lenBuf.writeUInt32BE(slice.length, 0);
        socket.write(lenBuf);
        socket.write(slice);
      }
      socket.write(Buffer.alloc(4, 0));
    });
  });
}
