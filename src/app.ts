import { randomUUID } from 'node:crypto';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { pinoHttp } from 'pino-http';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { apiRouter } from './routes/index.js';
import { razorpayWebhook } from './modules/payments/webhook.handler.js';
import { errorHandler, notFoundHandler } from './middleware/error.middleware.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (env.TRUST_PROXY > 0) app.set('trust proxy', env.TRUST_PROXY);

  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const id = (req.headers['x-request-id'] as string | undefined) ?? randomUUID();
        res.setHeader('x-request-id', id);
        return id;
      },
    }),
  );
  app.use(helmet());
  app.use(cors({ origin: [env.FRONTEND_URL], credentials: true }));
  // Razorpay signs the exact bytes it sends, so this route gets the raw body and must be
  // mounted before express.json(). It is authenticated by signature, not cookies, so it is
  // outside the CSRF check.
  app.post(`${env.API_PREFIX}/payments/razorpay/webhook`, express.raw({ type: () => true, limit: '1mb' }), razorpayWebhook);
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.use(env.API_PREFIX, apiRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
