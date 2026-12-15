import type { Response } from 'express';

export function sendSuccess<T>(res: Response, data: T, message = 'Request completed', status = 200) {
  res.status(status).json({ success: true, message, data });
}
