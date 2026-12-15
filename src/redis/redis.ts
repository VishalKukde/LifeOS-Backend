import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

let client: Redis | null = null;

/** Redis is optional. If it is not configured or unreachable the app keeps working. */
export function connectRedis(): void {
  if (!env.REDIS_URL) {
    logger.info('REDIS_URL not set; running without Redis');
    return;
  }
  client = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: 1,
    lazyConnect: false,
    retryStrategy: (times) => Math.min(times * 500, 10_000),
  });
  client.on('ready', () => logger.info('Redis connected'));
  client.on('error', (err) => logger.warn({ err: err.message }, 'Redis error (continuing without cache)'));
}

export function getRedis(): Redis | null {
  return client && client.status === 'ready' ? client : null;
}

export async function disconnectRedis(): Promise<void> {
  if (client) {
    client.disconnect();
    client = null;
  }
}
