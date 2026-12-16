import type { Request } from 'express';
import type { QueryFilter } from 'mongoose';
import { Types } from 'mongoose';
import { AuditLog, type AuditRecord } from './audit.model.js';

const SECRET_KEY = /pass(word)?|token|secret|hash|signature/i;

/** Deep copy with secret-looking fields removed, so credentials can never reach the audit log. */
export function sanitize(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return value;
  if (value instanceof Types.ObjectId) return String(value);
  if (Array.isArray(value)) return depth > 6 ? [] : value.map((v) => sanitize(v, depth + 1));
  if (typeof value === 'object') {
    if (depth > 6) return {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY.test(k)) continue;
      out[k] = sanitize(v, depth + 1);
    }
    return out;
  }
  return value;
}

export interface AuditEntry {
  action: string;
  targetType: string;
  targetId?: string | undefined;
  reason?: string | undefined;
  before?: unknown;
  after?: unknown;
}

/** Records who did what to what. Call after the change succeeds, with the authenticated request. */
export async function recordAudit(req: Request, entry: AuditEntry): Promise<void> {
  const actor = req.auth!.user;
  await AuditLog.create({
    actorId: actor._id,
    actorEmail: actor.email,
    actorRole: actor.role,
    action: entry.action,
    targetType: entry.targetType,
    targetId: entry.targetId,
    reason: entry.reason,
    before: sanitize(entry.before),
    after: sanitize(entry.after),
    ip: req.ip,
    requestId: typeof req.id === 'string' ? req.id : undefined,
  });
}

export interface AuditQuery {
  page: number;
  limit: number;
  action?: string | undefined;
  actorId?: string | undefined;
  targetType?: string | undefined;
  targetId?: string | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
}

export async function listAudit(q: AuditQuery) {
  const filter: QueryFilter<AuditRecord> = {};
  if (q.action) filter.action = q.action;
  if (q.actorId) filter.actorId = new Types.ObjectId(q.actorId);
  if (q.targetType) filter.targetType = q.targetType;
  if (q.targetId) filter.targetId = q.targetId;
  if (q.from || q.to) {
    filter.createdAt = { ...(q.from && { $gte: q.from }), ...(q.to && { $lte: q.to }) };
  }
  const [rows, total] = await Promise.all([
    AuditLog.find(filter)
      .sort({ createdAt: -1 })
      .skip((q.page - 1) * q.limit)
      .limit(q.limit)
      .lean(),
    AuditLog.countDocuments(filter),
  ]);
  return {
    total,
    page: q.page,
    limit: q.limit,
    entries: rows.map((r) => ({
      id: String(r._id),
      actorId: String(r.actorId),
      actorEmail: r.actorEmail,
      actorRole: r.actorRole,
      action: r.action,
      targetType: r.targetType,
      targetId: r.targetId ?? null,
      reason: r.reason ?? null,
      before: r.before ?? null,
      after: r.after ?? null,
      ip: r.ip ?? null,
      createdAt: r.createdAt,
    })),
  };
}
