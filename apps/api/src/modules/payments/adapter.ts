import { appConfig } from '../../../../../packages/config/index.ts';
import { AppError } from '../../core/errors.ts';

export interface GatewayInitiateRequest {
  orderId: number;
  orderNumber: string;
  amountIrr: number;
  callbackUrl: string;
  description: string;
  buyerEmail: string;
  buyerName: string;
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
  referenceId?: string | null;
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

class PayPingPaymentAdapter implements PaymentProviderAdapter {
  public readonly providerName = 'payping';
  private readonly token: string;
  private readonly baseUrl = 'https://api.payping.ir/v3/pay';

  constructor(token: string) { this.token = token; }

  public isConfigured(): boolean { return this.token.trim().length > 20; }

  public async initiatePayment(input: GatewayInitiateRequest): Promise<GatewayInitiateResult> {
    if (!this.isConfigured()) throw new AppError(503, 'PAYPING_NOT_CONFIGURED', 'توکن درگاه پی‌پینگ تنظیم نشده است.');
    if (!Number.isSafeInteger(input.amountIrr) || input.amountIrr <= 0 || input.amountIrr % 10 !== 0) {
      throw new AppError(400, 'PAYPING_AMOUNT_NOT_TOMAN_ALIGNED', 'مبلغ ریالی سفارش باید بدون اعشار تومان باشد؛ مبلغ باید مضربی از ۱۰ ریال باشد.');
    }
    if (!input.buyerName.trim() || !(input.buyerPhone || input.buyerEmail).trim()) {
      throw new AppError(422, 'PAYPING_PAYER_IDENTITY_REQUIRED', 'برای پرداخت پی‌پینگ نام و شماره تماس یا ایمیل معتبر خریدار لازم است.');
    }
    const amountToman = input.amountIrr / 10;
    const response = await fetch(this.baseUrl, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${this.token}`,
        'cache-control': 'no-cache',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        amount: amountToman,
        returnUrl: input.callbackUrl,
        payerIdentity: input.buyerPhone || input.buyerEmail,
        payerName: input.buyerName,
        description: input.description,
        clientRefId: String(input.orderNumber),
      }),
    });
    const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
    const paymentCode = typeof payload.paymentCode === 'string' || typeof payload.paymentCode === 'number'
      ? String(payload.paymentCode) : '';
    const redirectUrl = typeof payload.url === 'string' ? payload.url : '';
    if (!response.ok || !paymentCode || !/^https:\/\//i.test(redirectUrl)) {
      const metaData = payload.metaData && typeof payload.metaData === 'object'
        ? payload.metaData as Record<string, unknown> : {};
      const providerCode = metaData.code ?? payload.errorCode ?? payload.code;
      const providerMessage = [payload.detail, payload.title, payload.message, metaData.message]
        .find((value): value is string => typeof value === 'string' && value.trim().length > 0);
      const safeProviderMessage = providerMessage
        ? providerMessage.replace(/(?:Bearer\s+)?[A-Za-z0-9._~-]{32,}/g, '[REDACTED]').slice(0, 180)
        : '';
      throw new AppError(
        502,
        'PAYPING_INITIATE_FAILED',
        `پی‌پینگ درخواست پرداخت را نپذیرفت (HTTP ${response.status}${providerCode !== undefined ? `, کد ${String(providerCode).slice(0, 40)}` : ''}). ${safeProviderMessage}`.trim(),
      );
    }
    return { provider: this.providerName, authority: paymentCode, redirectUrl, rawResponse: { paymentCode, amount: amountToman } };
  }

  public async verifyPayment(input: GatewayVerifyRequest): Promise<GatewayVerifyResult> {
    if (!this.isConfigured()) throw new AppError(503, 'PAYPING_NOT_CONFIGURED', 'توکن درگاه پی‌پینگ تنظیم نشده است.');
    if (!input.referenceId?.trim()) {
      return { verified: false, rawResponse: { reason: 'PAYPING_PAYMENT_REF_ID_MISSING' } };
    }
    if (!Number.isSafeInteger(input.amountIrr) || input.amountIrr <= 0 || input.amountIrr % 10 !== 0) {
      throw new AppError(400, 'PAYPING_AMOUNT_INVALID', 'مبلغ ریالی سفارش برای تطبیق با درگاه معتبر نیست.');
    }
    const amountToman = input.amountIrr / 10;
    const response = await fetch(`${this.baseUrl}/verify`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${this.token}`,
        'cache-control': 'no-cache',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ paymentRefId: input.referenceId, paymentCode: input.authority, amount: amountToman }),
    });
    const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
    const metaData = payload.metaData && typeof payload.metaData === 'object'
      ? payload.metaData as Record<string, unknown> : {};
    const alreadyVerified = response.status === 409 && Number(metaData.code) === 110;
    if (response.status === 202 || response.status === 502) {
      return { verified: false, rawResponse: { httpStatus: response.status, pending: true } };
    }
    if (!response.ok && !alreadyVerified) {
      return { verified: false, rawResponse: { httpStatus: response.status, providerCode: metaData.code ?? null } };
    }
    return {
      verified: response.ok || alreadyVerified,
      referenceId: String(input.referenceId),
      rawResponse: { httpStatus: response.status, alreadyVerified },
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

  if (provider === 'payping' && appConfig.payment.paypingApiToken) {
    return new PayPingPaymentAdapter(appConfig.payment.paypingApiToken);
  }

  if ((provider === 'zarinpal' || provider === 'zarinpal_sandbox') && merchantId) {
    return new ZarinpalPaymentAdapter(provider === 'zarinpal_sandbox', merchantId);
  }

  return new UnconfiguredPaymentAdapter();
}
