import 'dotenv/config';
import { describe, expect, it, vi } from 'vitest';
import { hasVerifiedFirebaseEmail } from '../apps/api/src/modules/auth/service.ts';
import {
  decryptSensitiveText,
  encryptSensitiveText,
  hashPassword,
  verifyPassword,
} from '../apps/api/src/core/crypto.ts';
import { logStructured } from '../apps/api/src/core/logger.ts';
import {
  calculateOrderItemFinancials,
  computePartialRefundSplit,
} from '../apps/api/src/modules/ledger/service.ts';
import { inspectZipArchiveBuffer } from '../apps/api/src/modules/storage/scanner.ts';
import { validateUploadBuffer } from '../apps/api/src/modules/storage/service.ts';
import { validateProductAttributesAgainstSchema } from '../packages/validation/index.ts';
import { assertBalancedJournalLines } from '../apps/api/src/modules/accounting/service.ts';

function buildMinimalZipBuffer(
  entries: Array<{ name: string; compressedSize: number; uncompressedSize: number }>,
): Buffer {
  const cdChunks: Buffer[] = [];
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const header = Buffer.alloc(46 + nameBuf.length);
    header.writeUInt32LE(0x02014b50, 0); // Central directory file header signature
    header.writeUInt32LE(entry.compressedSize, 20);
    header.writeUInt32LE(entry.uncompressedSize, 24);
    header.writeUInt16LE(nameBuf.length, 28);
    nameBuf.copy(header, 46);
    cdChunks.push(header);
  }
  const cdBuffer = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // EOCD signature
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuffer.length, 12);
  eocd.writeUInt32LE(0, 16); // Central directory starts at offset 0 for synthetic header test
  return Buffer.concat([cdBuffer, eocd]);
}

describe('Security & Cryptography Unit Tests', () => {
  it('rejects reuse of the production session secret as the encryption key', async () => {
    const originalNodeEnv = process.env['NODE_ENV'];
    const originalSessionSecret = process.env['SESSION_SECRET'];
    const originalEncryptionKey = process.env['ENCRYPTION_KEY'];
    const originalAppUrl = process.env['APP_URL'];
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('APP_URL', 'https://market.example.com');
    vi.stubEnv('SESSION_SECRET', 'a'.repeat(48));
    vi.stubEnv('ENCRYPTION_KEY', 'a'.repeat(48));
    vi.resetModules();
    try {
      const { assertRuntimeConfiguration } = await import('../packages/config/index.ts');
      expect(() => assertRuntimeConfiguration()).toThrow(/must be different independent secrets/);
      vi.stubEnv('ENCRYPTION_KEY', 'b'.repeat(48));
      expect(() => assertRuntimeConfiguration()).not.toThrow();
    } finally {
      if (originalNodeEnv === undefined) delete process.env['NODE_ENV']; else vi.stubEnv('NODE_ENV', originalNodeEnv);
      if (originalSessionSecret === undefined) delete process.env['SESSION_SECRET']; else vi.stubEnv('SESSION_SECRET', originalSessionSecret);
      if (originalEncryptionKey === undefined) delete process.env['ENCRYPTION_KEY']; else vi.stubEnv('ENCRYPTION_KEY', originalEncryptionKey);
      if (originalAppUrl === undefined) delete process.env['APP_URL']; else vi.stubEnv('APP_URL', originalAppUrl);
      vi.resetModules();
    }
  });

  it('requires a verified, non-empty Firebase email before account linking', () => {
    expect(hasVerifiedFirebaseEmail({ email: 'owner@example.com', email_verified: true })).toBe(true);
    expect(hasVerifiedFirebaseEmail({ email: 'owner@example.com', email_verified: false })).toBe(false);
    expect(hasVerifiedFirebaseEmail({ email: 'owner@example.com' })).toBe(false);
    expect(hasVerifiedFirebaseEmail({ email: '', email_verified: true })).toBe(false);
    expect(hasVerifiedFirebaseEmail({ email_verified: true })).toBe(false);
  });

  it('hashes and verifies passwords with scrypt and rejects wrong password', async () => {
    const hash = await hashPassword('RayanStrongPass#2026');
    expect(hash.startsWith('scrypt:')).toBe(true);
    expect(await verifyPassword('RayanStrongPass#2026', hash)).toBe(true);
    expect(await verifyPassword('WrongPassword', hash)).toBe(false);
  });

  it('encrypts and decrypts license keys with AES-256-GCM', () => {
    const original = 'RAYAN-KEY-9988-7766-AABB';
    const encrypted = encryptSensitiveText(original);
    expect(encrypted).not.toContain(original);
    expect(decryptSensitiveText(encrypted)).toBe(original);
  });

  it('rejects executable file disguised as PDF via magic byte inspection', () => {
    const fakeExeAsPdf = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]); // MZ header
    expect(() =>
      validateUploadBuffer({
        filename: 'malware.pdf',
        mimeType: 'application/pdf',
        buffer: fakeExeAsPdf,
      }),
    ).toThrow();
  });

  it('accepts valid PDF magic bytes and returns sha256', () => {
    const validPdf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n');
    const result = validateUploadBuffer({
      filename: 'guide.pdf',
      mimeType: 'application/pdf',
      buffer: validPdf,
    });
    expect(result.ext).toBe('.pdf');
    expect(result.sha256).toHaveLength(64);
  });

  it('redacts sensitive secrets inside structured JSON logs', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      logStructured('info', 'unit.redaction', {
        userId: 7,
        password: 'plain-password',
        sessionToken: 'secret-session',
        nested: { apiKey: 'secret-api-key', safeField: 'visible' },
      });
      expect(spy).toHaveBeenCalledTimes(1);
      const parsed = JSON.parse(String(spy.mock.calls[0]?.[0]));
      expect(parsed.userId).toBe(7);
      expect(parsed.password).toBe('[REDACTED]');
      expect(parsed.sessionToken).toBe('[REDACTED]');
      expect(parsed.nested.apiKey).toBe('[REDACTED]');
      expect(parsed.nested.safeField).toBe('visible');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('ZIP Archive Security Scanner Unit Tests', () => {
  it('accepts safe ZIP central directory with normal compression ratio', () => {
    const buf = buildMinimalZipBuffer([
      { name: 'docs/manual.pdf', compressedSize: 50_000, uncompressedSize: 120_000 },
      { name: 'assets/preview.png', compressedSize: 80_000, uncompressedSize: 85_000 },
    ]);
    const res = inspectZipArchiveBuffer(buf);
    expect(res.valid).toBe(true);
    expect(res.entryCount).toBe(2);
  });

  it('rejects path traversal inside ZIP archive entries', () => {
    const buf = buildMinimalZipBuffer([
      { name: '../../etc/passwd', compressedSize: 100, uncompressedSize: 200 },
    ]);
    const res = inspectZipArchiveBuffer(buf);
    expect(res.valid).toBe(false);
    expect(res.reason).toContain('مسیر ناامن');
  });

  it('rejects nested executable and script files inside ZIP archives', () => {
    const buf = buildMinimalZipBuffer([
      { name: 'installer/setup.exe', compressedSize: 10_000, uncompressedSize: 20_000 },
    ]);
    const res = inspectZipArchiveBuffer(buf);
    expect(res.valid).toBe(false);
    expect(res.reason).toContain('.exe');
  });

  it('rejects zip-bomb compression ratios', () => {
    const buf = buildMinimalZipBuffer([
      { name: 'huge.txt', compressedSize: 100, uncompressedSize: 20_000_000 },
    ]);
    const res = inspectZipArchiveBuffer(buf);
    expect(res.valid).toBe(false);
    expect(res.reason).toContain('Zip Bomb');
  });
});

describe('Dynamic Category Attributes & Financial Math', () => {
  it('validates required and typed category attributes dynamically', () => {
    const definitions = [
      {
        key: 'framework',
        labelFa: 'فریم‌ورک',
        fieldType: 'select',
        isRequired: true,
        options: [{ label: 'Next.js', value: 'nextjs' }],
      },
      {
        key: 'rtl_ready',
        labelFa: 'پشتیبانی RTL',
        fieldType: 'boolean',
        isRequired: true,
        options: null,
      },
    ];

    const invalid = validateProductAttributesAgainstSchema({ framework: 'invalid' }, definitions);
    expect(invalid.valid).toBe(false);
    expect(invalid.errors.length).toBe(2);

    const valid = validateProductAttributesAgainstSchema(
      { framework: 'nextjs', rtl_ready: true },
      definitions,
    );
    expect(valid.valid).toBe(true);
    expect(valid.sanitized).toEqual({ framework: 'nextjs', rtl_ready: true });
  });

  it('computes multi-vendor commission and platform direct revenue accurately', () => {
    const vendorCalc = calculateOrderItemFinancials({
      unitPriceIrr: 2_500_000,
      quantity: 2,
      commissionBps: 1200, // 12%
      isPlatformOwned: false,
    });
    expect(vendorCalc.lineTotalIrr).toBe(5_000_000);
    expect(vendorCalc.commissionAmountIrr).toBe(600_000);
    expect(vendorCalc.sellerNetAmountIrr).toBe(4_400_000);

    const platformCalc = calculateOrderItemFinancials({
      unitPriceIrr: 1_000_000,
      quantity: 1,
      commissionBps: 1000,
      isPlatformOwned: true,
    });
    expect(platformCalc.commissionAmountIrr).toBe(1_000_000);
    expect(platformCalc.sellerNetAmountIrr).toBe(0);
  });

  it('splits multi-step partial refunds with zero rounding drift', () => {
    const lineTotalIrr = 1000;
    const commissionAmountIrr = 333;
    const sellerNetAmountIrr = 667;
    const parts = [333, 333, 334];

    let refunded = 0;
    let totalPlatform = 0;
    let totalSeller = 0;

    for (const part of parts) {
      const split = computePartialRefundSplit({
        lineTotalIrr,
        commissionAmountIrr,
        sellerNetAmountIrr,
        refundedAmountIrr: refunded,
        refundAmountIrr: part,
      });
      expect(split.platformReversalIrr + split.sellerReversalIrr).toBe(part);
      totalPlatform += split.platformReversalIrr;
      totalSeller += split.sellerReversalIrr;
      refunded += part;
    }

    expect(totalPlatform).toBe(commissionAmountIrr);
    expect(totalSeller).toBe(sellerNetAmountIrr);
  });
});


describe('Immutable double-entry accounting validation', () => {
  it('accepts a balanced seller sale with commission separated from seller income', () => {
    expect(() => assertBalancedJournalLines([
      { accountCode: '1010', debitMinor: '100000', creditMinor: '0', memo: 'Clearing' },
      { accountCode: '2000', sellerId: 7, debitMinor: '0', creditMinor: '90000', memo: 'Seller net' },
      { accountCode: '4010', debitMinor: '0', creditMinor: '10000', memo: 'Company commission' },
    ])).not.toThrow();
  });

  it('rejects an unbalanced journal', () => {
    expect(() => assertBalancedJournalLines([
      { accountCode: '1010', debitMinor: '100000', creditMinor: '0', memo: 'Clearing' },
      { accountCode: '2000', sellerId: 7, debitMinor: '0', creditMinor: '89999', memo: 'Seller net' },
    ])).toThrow(/باید دقیقاً برابر/);
  });

  it('requires seller identity on the seller payable control account', () => {
    expect(() => assertBalancedJournalLines([
      { accountCode: '1010', debitMinor: '100', creditMinor: '0', memo: 'Clearing' },
      { accountCode: '2000', debitMinor: '0', creditMinor: '100', memo: 'Seller net' },
    ])).toThrow(/شناسه فروشنده/);
  });

  it('rejects a line that has both debit and credit values', () => {
    expect(() => assertBalancedJournalLines([
      { accountCode: '1010', debitMinor: '100', creditMinor: '100', memo: 'Invalid' },
      { accountCode: '2000', sellerId: 7, debitMinor: '0', creditMinor: '200', memo: 'Seller net' },
    ])).toThrow(/فقط یک طرف/);
  });
});
