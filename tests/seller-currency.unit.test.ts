import { describe, expect, it } from 'vitest';
import { createProductSchema, sellerSettingsSchema } from '../packages/validation/index.ts';

const productInput = {
  categoryId: 1,
  title: 'Digital software license',
  slug: 'digital-software-license',
  summary: 'A valid product summary',
  description: 'A sufficiently long description for this product.',
  productType: 'software' as const,
  deliveryType: 'auto_file' as const,
  priceCurrencyCode: 'IRR' as const,
  priceAmountMinor: 0,
  attributes: {},
};

describe('seller pricing and receiving currency policy', () => {
  it('accepts a structurally valid TRC20 USDT receiving address', () => {
    const parsed = sellerSettingsSchema.parse({
      usdtWalletAddress: 'T' + 'a'.repeat(33),
      usdtNetworkCode: 'TRC20',
    });
    expect(parsed.usdtNetworkCode).toBe('TRC20');
  });

  it('rejects malformed wallet addresses and unsupported networks', () => {
    expect(() => sellerSettingsSchema.parse({ usdtWalletAddress: 'not-a-wallet', usdtNetworkCode: 'TRC20' })).toThrow();
    expect(() => sellerSettingsSchema.parse({ usdtWalletAddress: 'T' + 'a'.repeat(33), usdtNetworkCode: 'ERC20' })).toThrow();
  });

  it('allows sellers to save an empty wallet address to clear it', () => {
    expect(sellerSettingsSchema.parse({ usdtWalletAddress: '', usdtNetworkCode: 'TRC20' }).usdtWalletAddress).toBe('');
  });

  it('accepts zero-priced IRR products without changing the amount', () => {
    const parsed = createProductSchema.parse(productInput);
    expect(parsed.priceCurrencyCode).toBe('IRR');
    expect(parsed.priceAmountMinor).toBe(0);
  });

  it('accepts USD as a product display price, not a payment currency', () => {
    const parsed = createProductSchema.parse({ ...productInput, priceCurrencyCode: 'USD', priceAmountMinor: 1299 });
    expect(parsed.priceCurrencyCode).toBe('USD');
    expect(parsed.priceAmountMinor).toBe(1299);
  });
});
