import 'dotenv/config';
import { describe, expect, it } from 'vitest';
import { hasVerifiedFirebaseEmail } from '../apps/api/src/modules/auth/service.ts';
import {
  decryptSensitiveText,
  encryptSensitiveText,
  hashPassword,
  verifyPassword,
} from '../apps/api/src/core/crypto.ts';
import { calculateOrderItemFinancials } from '../apps/api/src/modules/ledger/service.ts';
import { validateUploadBuffer } from '../apps/api/src/modules/storage/service.ts';
import { validateProductAttributesAgainstSchema } from '../packages/validation/index.ts';

describe('Security & Cryptography Unit Tests', () => {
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
});
