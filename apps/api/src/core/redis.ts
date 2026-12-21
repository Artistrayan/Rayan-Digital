import Redis from 'ioredis';
import { appConfig } from '../../../../packages/config/index.ts';

let redisClient: Redis | null = null;
let connectionAttempted = false;

export function getRedisClient(): Redis | null {
  if (!appConfig.redisUrl) {
    return null;
  }
  if (!redisClient && !connectionAttempted) {
    connectionAttempted = true;
    redisClient = new Redis(appConfig.redisUrl, {
      ...(process.env['REDIS_PASSWORD'] ? { password: process.env['REDIS_PASSWORD'] } : {}),
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 2500,
      enableOfflineQueue: false,
    });
    redisClient.on('error', (err) => {
      console.warn('Redis connection warning:', err.message);
    });
  }
  return redisClient;
}

export async function checkRedisHealth(): Promise<{
  configured: boolean;
  connected: boolean;
  latencyMs?: number;
}> {
  if (!appConfig.redisUrl) {
    return { configured: false, connected: false };
  }
  const client = getRedisClient();
  if (!client) {
    return { configured: true, connected: false };
  }
  const start = Date.now();
  try {
    if (client.status === 'wait') {
      await client.connect();
    }
    const pong = await client.ping();
    return {
      configured: true,
      connected: pong === 'PONG',
      latencyMs: Date.now() - start,
    };
  } catch {
    return { configured: true, connected: false };
  }
}

export async function cacheGetJson<T>(key: string): Promise<T | null> {
  const client = getRedisClient();
  if (!client || client.status !== 'ready') return null;
  try {
    const raw = await client.get(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export async function cacheSetJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  const client = getRedisClient();
  if (!client || client.status !== 'ready') return;
  try {
    await client.set(key, JSON.stringify(value), 'EX', ttlSeconds);
  } catch {
    // Non-fatal cache write failure
  }
}

export async function cacheDelete(key: string): Promise<void> {
  const client = getRedisClient();
  if (!client || client.status !== 'ready') return;
  try {
    await client.del(key);
  } catch {
    // Non-fatal cache delete failure
  }
}
