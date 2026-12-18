import { appConfig } from '../../../../../packages/config/index.ts';
import { AppError } from '../../core/errors.ts';

export interface GatewayInitiateRequest {
  orderId: number;
  orderNumber: string;
  amountIrr: number;
  callbackUrl: string;
  description: string;
  buyerEmail: string;
  buyerPhone?: string | null;
}

export interface GatewayInitiateResult {
  provider: string;
  authority: string;
  redirectUrl: string;
  rawResponse: Record<string, unknown>;
}

export interface GatewayVerifyRequest {
  authority: string;
  amountIrr: number;
}

export interface GatewayVerifyResult {
  verified: boolean;
  referenceId?: string;
  rawResponse: Record<string, unknown>;
}

export interface PaymentProviderAdapter {
  readonly providerName: string;
  isConfigured(): boolean;
  initiatePayment(input: GatewayInitiateRequest): Promise<GatewayInitiateResult>;
  verifyPayment(input: GatewayVerifyRequest): Promise<GatewayVerifyResult>;
}

class ZarinpalPaymentAdapter implements PaymentProviderAdapter {
  public readonly providerName: string;
  private readonly baseUrl: string;
  private readonly startPayBaseUrl: string;
  private readonly merchantId: string;

  constructor(sandbox: boolean, merchantId: string) {
    this.providerName = sandbox ? 'zarinpal_sandbox' : 'zarinpal';
    this.baseUrl = sandbox
      ? 'https://sandbox.zarinpal.com/pg/v4/payment'
      : 'https://api.zarinpal.com/pg/v4/payment';
    this.startPayBaseUrl = sandbox
      ? 'https://sandbox.zarinpal.com/pg/StartPay'
      : 'https://www.zarinpal.com/pg/StartPay';
    this.merchantId = merchantId;
  }

  public isConfigured(): boolean {
    return Boolean(this.merchantId && this.merchantId.length >= 16);
  }

  public async initiatePayment(input: GatewayInitiateRequest): Promise<GatewayInitiateResult> {
    if (!this.isConfigured()) {
      throw new AppError(
        503,
        'PAYMENT_GATEWAY_NOT_CONFIGURED',
        'کلید پذیرنده (Merchant ID) درگاه پرداخت تنظیم نشده است.',
      );
    }

    const res = await fetch(`${this.baseUrl}/request.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        merchant_id: this.merchantId,
        amount: input.amountIrr,
        currency: 'IRR',
        callback_url: input.callbackUrl,
        description: input.description,
        metadata: {
          order_id: String(input.orderId),
          email: input.buyerEmail,
          ...(input.buyerPhone ? { mobile: input.buyerPhone } : {}),
        },
      }),
    });

    const json = (await res.json()) as {
      data?: { code?: number; authority?: string };
      errors?: unknown;
    };

    if (!res.ok || json.data?.code !== 100 || !json.data.authority) {
      throw new AppError(502, 'GATEWAY_INITIATE_FAILED', 'خطا در ایجاد تراکنش با درگاه پرداخت.', [
        { message: JSON.stringify(json.errors || json) },
      ]);
    }

    return {
      provider: this.providerName,
      authority: json.data.authority,
      redirectUrl: `${this.startPayBaseUrl}/${json.data.authority}`,
      rawResponse: json as Record<string, unknown>,
    };
  }

  public async verifyPayment(input: GatewayVerifyRequest): Promise<GatewayVerifyResult> {
    if (!this.isConfigured()) {
      throw new AppError(
        503,
        'PAYMENT_GATEWAY_NOT_CONFIGURED',
        'کلید پذیرنده (Merchant ID) درگاه پرداخت تنظیم نشده است.',
      );
    }

    const res = await fetch(`${this.baseUrl}/verify.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        merchant_id: this.merchantId,
        amount: input.amountIrr,
        authority: input.authority,
      }),
    });

    const json = (await res.json()) as {
      data?: { code?: number; ref_id?: number | string };
      errors?: unknown;
    };

    const verified = res.ok && (json.data?.code === 100 || json.data?.code === 101);
    return {
      verified,
      referenceId: json.data?.ref_id ? String(json.data.ref_id) : undefined,
      rawResponse: json as Record<string, unknown>,
    };
  }
}

class UnconfiguredPaymentAdapter implements PaymentProviderAdapter {
  public readonly providerName = 'unconfigured';

  public isConfigured(): boolean {
    return false;
  }

  public async initiatePayment(): Promise<GatewayInitiateResult> {
    throw new AppError(
      503,
      'PAYMENT_GATEWAY_NOT_CONFIGURED',
      'درگاه پرداخت اینترنتی ایران هنوز پیکربندی نشده است. برای اتصال واقعی، متغیرهای PAYMENT_GATEWAY_PROVIDER و PAYMENT_MERCHANT_ID را تنظیم کنید.',
    );
  }

  public async verifyPayment(): Promise<GatewayVerifyResult> {
    throw new AppError(
      503,
      'PAYMENT_GATEWAY_NOT_CONFIGURED',
      'درگاه پرداخت اینترنتی ایران پیکربندی نشده است و امکان تأیید جعلی وجود ندارد.',
    );
  }
}

export function getPaymentProviderAdapter(): PaymentProviderAdapter {
  const provider = appConfig.payment.provider.toLowerCase().trim();
  const merchantId = appConfig.payment.merchantId.trim();

  if ((provider === 'zarinpal' || provider === 'zarinpal_sandbox') && merchantId) {
    return new ZarinpalPaymentAdapter(provider === 'zarinpal_sandbox', merchantId);
  }

  return new UnconfiguredPaymentAdapter();
}
