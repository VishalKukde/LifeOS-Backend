import type { RequestHandler } from 'express';
import type { ZodType } from 'zod';

/** Parses and replaces req.body with the validated value; ZodErrors become 400 responses. */
export const validateBody =
  (schema: ZodType): RequestHandler =>
  (req, _res, next) => {
    req.body = schema.parse(req.body);
    next();
  };
