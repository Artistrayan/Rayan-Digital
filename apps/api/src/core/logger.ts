import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const REDACTED_KEYS = new Set([
  'password',
  'passwordHash',
  'newPassword',
  'token',
  'sessionToken',
  'csrfToken',
  'idToken',
  'passcode',
  'secret',
  'apiKey',
  'authorization',
  'cookie',
  'keyCiphertext',
  'payloadCiphertext',
  'contentBase64',
]);

function redact(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => redact(item, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (REDACTED_KEYS.has(key) || /password|secret|token|apikey|authorization|cookie/i.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redact(val, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export type LogLevel = 'info' | 'warn' | 'error';

export function logStructured(level: LogLevel, event: string, context: Record<string, unknown> = {}): void {
  const payload = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    service: 'rayan-digital-market-api',
    event,
    ...(redact(context) as Record<string, unknown>),
  });

  if (level === 'error') {
    console.error(payload);
  } else if (level === 'warn') {
    console.warn(payload);
  } else {
    console.log(payload);
  }
}

export function requestContextMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incomingId = req.headers['x-request-id'];
  const requestId =
    typeof incomingId === 'string' && incomingId.trim().length >= 8 && incomingId.trim().length <= 128
      ? incomingId.trim()
      : crypto.randomUUID();

  req.headers['x-request-id'] = requestId;
  res.setHeader('X-Request-Id', requestId);

  const startedAt = Date.now();
  res.on('finish', () => {
    const durationMs = Date.now() - startedAt;
    if (req.originalUrl.startsWith('/api/')) {
      logStructured(res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info', 'http.request', {
        requestId,
        method: req.method,
        path: req.originalUrl.split('?')[0],
        statusCode: res.statusCode,
        durationMs,
        ip: req.ip || req.socket.remoteAddress || null,
      });
    }
  });

  next();
}
