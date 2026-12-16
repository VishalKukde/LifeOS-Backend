import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { createApp } from './app.js';
import { connectMongo, disconnectMongo } from './database/mongo.js';
import { ensureSystemRoles } from './modules/roles/role.service.js';
import { ensureDefaultModules } from './modules/module-catalogue/module.service.js';
import { connectRedis, disconnectRedis } from './redis/redis.js';

async function main() {
  await connectMongo();
  await ensureSystemRoles();
  await ensureDefaultModules();
  connectRedis();

  const server = createApp().listen(env.PORT, () =>
    logger.info(`LifeOS API listening on :${env.PORT}${env.API_PREFIX}`),
  );

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down');
    server.close();
    await Promise.allSettled([disconnectMongo(), disconnectRedis()]);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  // Env validation errors contain variable names only, never values.
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
