import { Router } from 'express';
import { isMongoReady } from '../database/mongo.js';
import { getRedis } from '../redis/redis.js';
import { sendSuccess } from '../common/response.js';

export const healthRouter = Router();

// Liveness: process is up.
healthRouter.get('/health', (_req, res) => sendSuccess(res, { status: 'ok' }));

// Readiness: MongoDB is required; Redis is optional and only reported.
healthRouter.get('/ready', (_req, res) => {
  const mongo = isMongoReady();
  const data = { status: mongo ? 'ready' : 'not_ready', mongo, redis: getRedis() !== null };
  if (!mongo) {
    res.status(503).json({ success: false, message: 'Not ready', code: 'NOT_READY', errors: [], data });
    return;
  }
  sendSuccess(res, data);
});
