import { Types } from 'mongoose';
import { notFound } from './errors.js';

/** Parses a path parameter. A malformed id is reported as 404, the same as a missing record. */
export function parseObjectId(value: unknown, what = 'Resource'): Types.ObjectId {
  if (typeof value !== 'string' || !Types.ObjectId.isValid(value) || String(new Types.ObjectId(value)) !== value.toLowerCase()) {
    throw notFound(`${what} not found`);
  }
  return new Types.ObjectId(value);
}
