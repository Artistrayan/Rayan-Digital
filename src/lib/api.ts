import type { ApiErrorResponse, ApiSuccessResponse, PermissionCode, RoleCode } from '../../packages/contracts/index.ts';

let memoryCsrfToken: string | null = null;
let memorySessionToken: string | null = null;

export function setAuthTokens(csrfToken: string | null, sessionToken?: string | null): void {
  memoryCsrfToken = csrfToken;
  if (sessionToken !== undefined) {
    memorySessionToken = sessionToken;
  }
}

export function clearAuthTokens(): void {
  memoryCsrfToken = null;
  memorySessionToken = null;
}

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: Array<{ field?: string; message: string }>;
  public readonly requestId?: string;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Array<{ field?: string; message: string }>,
    requestId?: string,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (memoryCsrfToken) {
    headers.set('X-CSRF-Token', memoryCsrfToken);
  }
  if (memorySessionToken) {
    headers.set('Authorization', `Bearer ${memorySessionToken}`);
  }

  const res = await fetch(`/api/v1${path}`, {
    ...init,
    credentials: 'include',
    headers,
  });

  const payload = (await res.json()) as ApiSuccessResponse<T> | ApiErrorResponse;
  if (!res.ok || !payload.success) {
    const err = (payload as ApiErrorResponse).error;
    throw new ApiClientError(
      res.status,
      err?.code || 'REQUEST_FAILED',
      err?.message || 'خطا در برقراری ارتباط با سرور',
      err?.details,
      err?.requestId,
    );
  }

  return payload.data;
}

export interface UserDto {
  id: number;
  uid: string;
  email: string;
  fullName: string;
  phone: string | null;
  bio: string | null;
  roleCode: RoleCode;
  isActive: boolean;
  emailVerified: boolean;
  createdAt: string;
}

export interface AuthSessionState {
  user: UserDto;
  permissions: PermissionCode[];
  csrfToken?: string | null;
  sessionToken?: string;
}

export function formatUSD(amountCents: number): string {
  if (!Number.isSafeInteger(amountCents)) return '—';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amountCents / 100);
}
