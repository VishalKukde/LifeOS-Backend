import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { AppError, notFound } from '../common/errors.js';
import { logger } from '../config/logger.js';

export const notFoundHandler: RequestHandler = (_req, _res, next) => next(notFound('Route not found'));

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (err instanceof ZodError) {
    res.status(400).json({
      success: false,
      message: 'Validation failed',
      code: 'VALIDATION_ERROR',
      errors: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
    return;
  }
  if (err instanceof AppError) {
    res
      .status(err.statusCode)
      .json({ success: false, message: err.message, code: err.code, errors: err.errors });
    return;
  }
  // Body-parser failures carry their own client-error status.
  const parserError = err as { type?: string; status?: number };
  if (parserError?.type === 'entity.parse.failed') {
    res.status(400).json({ success: false, message: 'Request body is not valid JSON', code: 'INVALID_JSON', errors: [] });
    return;
  }
  if (parserError?.type === 'entity.too.large') {
    res.status(413).json({ success: false, message: 'Request body is too large', code: 'PAYLOAD_TOO_LARGE', errors: [] });
    return;
  }
  if (typeof parserError?.type === 'string' && parserError.type.startsWith('encoding.') || parserError?.type === 'charset.unsupported') {
    res.status(415).json({ success: false, message: 'Unsupported request encoding', code: 'UNSUPPORTED_ENCODING', errors: [] });
    return;
  }
  logger.error({ err, requestId: req.id }, 'Unhandled error');
  res.status(500).json({
    success: false,
    message: 'Something went wrong',
    code: 'INTERNAL_ERROR',
    errors: [],
  });
};
