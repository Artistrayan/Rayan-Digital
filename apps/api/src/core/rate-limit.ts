import type { NextFunction, Request, Response } from 'express';
import { AppError } from './errors.ts';
import { getRedisClient } from './redis.ts';

interface Bucket {
  count: number;
  resetAt: number;
}

const memoryBuckets = new Map<string, Bucket>();

function cleanupExpiredBuckets(now: number): void {
  if (memoryBuckets.size < 2000) return;
  for (const [k, v] of memoryBuckets.entries()) {
    if (v.resetAt <= now) {
      memoryBuckets.delete(k);
    }
  }
}

export function createRateLimiter(options: {
  keyPrefix: string;
  windowMs: number;
  maxRequests: number;
}) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `rl:${options.keyPrefix}:${ip}`;
    const now = Date.now();

    const redis = getRedisClient();
    if (redis && redis.status === 'ready') {
      try {
        const count = await redis.incr(key);
        if (count === 1) {
          await redis.pexpire(key, options.windowMs);
        }
        res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
        res.setHeader('X-RateLimit-Remaining', String(Math.max(0, options.maxRequests - count)));
        if (count > options.maxRequests) {
          next(new AppError(429, 'RATE_LIMITED', 'تعداد درخواست‌ها بیش از حد مجاز است. کمی صبر کنید.'));
          return;
        }
        next();
        return;
      } catch {
        // Fallback to in-memory window if Redis fails mid-flight
      }
    }

    cleanupExpiredBuckets(now);
    const existing = memoryBuckets.get(key);
    if (!existing || existing.resetAt <= now) {
      memoryBuckets.set(key, { count: 1, resetAt: now + options.windowMs });
      res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
      res.setHeader('X-RateLimit-Remaining', String(options.maxRequests - 1));
      next();
      return;
    }

    existing.count += 1;
    res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, options.maxRequests - existing.count)));

    if (existing.count > options.maxRequests) {
      next(new AppError(429, 'RATE_LIMITED', 'تعداد درخواست‌ها بیش از حد مجاز است. کمی صبر کنید.'));
      return;
    }

    next();
  };
}
