import type { Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { env } from '../config/env.js';

const limiter = (windowMs: number, limit: number, message: string, extraSkip?: (req: Request) => boolean) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: (req) => env.NODE_ENV === 'test' || Boolean(extraSkip?.(req)),
    handler: (_req, res) => {
      res.status(429).json({ success: false, message, code: 'RATE_LIMITED', errors: [] });
    },
  });

const MIN = 60 * 1000;

export const loginLimiter = limiter(15 * MIN, 10, 'Too many attempts. Try again later.');
export const signupLimiter = limiter(60 * MIN, 10, 'Too many sign-up attempts. Try again later.');
export const passwordResetLimiter = limiter(60 * MIN, 5, 'Too many requests. Try again later.');
/**
 * A refresh request without a refresh cookie cannot be guessing a token and is rejected straight away,
 * so it does not count. Otherwise signed-out visitors (whose pages probe /auth/refresh) behind a shared
 * IP could exhaust the limit and stop signed-in users from refreshing their session.
 */
export const refreshHasNoCookie = (req: Request): boolean => !req.cookies?.refresh_token;
export const refreshLimiter = limiter(15 * MIN, 60, 'Too many requests. Try again later.', refreshHasNoCookie);
export const paymentLimiter = limiter(15 * MIN, 40, 'Too many payment requests. Try again later.');
