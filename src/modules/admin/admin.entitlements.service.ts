import type { Request } from 'express';
import type { QueryFilter, Types } from 'mongoose';
import { badRequest, conflict, notFound } from '../../common/errors.js';
import { Entitlement, type EntitlementDoc, type EntitlementRecord, type EntitlementStatus } from '../entitlements/entitlement.model.js';
import { resolveAccess } from '../entitlements/entitlement.service.js';
import { CatalogueModule } from '../module-catalogue/module.model.js';
import { User } from '../users/user.model.js';
import { recordAudit } from './audit.service.js';

const snapshot = (e: EntitlementDoc) => ({
  status: e.status,
  source: e.source,
  startsAt: e.startsAt,
  expiresAt: e.expiresAt ?? null,
  orderId: e.orderId ? String(e.orderId) : null,
  grantedBy: e.grantedBy ? String(e.grantedBy) : null,
});

export async function listEntitlements(q: { page: number; limit: number; userId?: Types.ObjectId | undefined; moduleId?: Types.ObjectId | undefined; status?: EntitlementStatus | undefined }) {
  const filter: QueryFilter<EntitlementRecord> = {};
  if (q.userId) filter.userId = q.userId;
  if (q.moduleId) filter.moduleId = q.moduleId;
  if (q.status) filter.status = q.status;
  const [rows, total] = await Promise.all([
    Entitlement.find(filter)
      .sort({ updatedAt: -1 })
      .skip((q.page - 1) * q.limit)
      .limit(q.limit),
    Entitlement.countDocuments(filter),
  ]);
  const [users, modules] = await Promise.all([
    User.find({ _id: { $in: rows.map((r) => r.userId) } }).select('email name').lean(),
    CatalogueModule.find({ _id: { $in: rows.map((r) => r.moduleId) } }).select('slug name').lean(),
  ]);
  const u = new Map(users.map((x) => [String(x._id), x]));
  const m = new Map(modules.map((x) => [String(x._id), x]));
  return {
    total,
    page: q.page,
    limit: q.limit,
    entitlements: rows.map((e) => ({
      id: e.id,
      userId: String(e.userId),
      userEmail: u.get(String(e.userId))?.email ?? null,
      userName: u.get(String(e.userId))?.name ?? null,
      moduleId: String(e.moduleId),
      moduleSlug: m.get(String(e.moduleId))?.slug ?? null,
      moduleName: m.get(String(e.moduleId))?.name ?? null,
      // What the user actually experiences now (an "active" record past its end date is expired).
      effectiveState: resolveAccess(e).state,
      ...snapshot(e),
    })),
  };
}

export async function grantAccess(
  req: Request,
  input: { userId: Types.ObjectId; moduleId: Types.ObjectId; reason: string; expiresAt?: Date | null | undefined },
) {
  const [user, mod] = await Promise.all([User.findById(input.userId), CatalogueModule.findById(input.moduleId)]);
  if (!user) throw notFound('User not found');
  if (!mod) throw notFound('Module not found');
  if (input.expiresAt && input.expiresAt.getTime() <= Date.now()) throw badRequest('Expiry must be in the future', 'INVALID_EXPIRY');

  const existing = await Entitlement.findOne({ userId: user._id, moduleId: mod._id });
  if (existing && resolveAccess(existing).state === 'active') {
    throw conflict('This user already has access to this module', 'ALREADY_ACTIVE');
  }
  const actor = req.auth!.user;
  const before = existing ? snapshot(existing) : null;
  const next = {
    source: 'admin_grant' as const,
    status: 'active' as const,
    startsAt: new Date(),
    expiresAt: input.expiresAt ?? null,
    grantedBy: actor._id,
  };
  // Upsert on the unique (user, module) pair; a concurrent grant cannot create a duplicate.
  const doc = await Entitlement.findOneAndUpdate(
    { userId: user._id, moduleId: mod._id },
    { $set: next, $setOnInsert: { userId: user._id, moduleId: mod._id } },
    { upsert: true, returnDocument: 'after' },
  );
  await recordAudit(req, {
    action: 'entitlement.granted',
    targetType: 'entitlement',
    targetId: doc.id,
    reason: input.reason,
    before: { user: user.email, module: mod.slug, entitlement: before },
    after: { user: user.email, module: mod.slug, entitlement: snapshot(doc) },
  });
  return doc;
}

export async function revokeAccess(req: Request, entitlementId: Types.ObjectId, reason: string) {
  const ent = await Entitlement.findById(entitlementId);
  if (!ent) throw notFound('Entitlement not found');
  if (ent.status === 'revoked') throw conflict('Access is already revoked', 'ALREADY_REVOKED');
  const [user, mod] = await Promise.all([User.findById(ent.userId).select('email').lean(), CatalogueModule.findById(ent.moduleId).select('slug').lean()]);
  const before = snapshot(ent);
  ent.status = 'revoked';
  await ent.save();
  await recordAudit(req, {
    action: 'entitlement.revoked',
    targetType: 'entitlement',
    targetId: ent.id,
    reason,
    before: { user: user?.email, module: mod?.slug, entitlement: before },
    after: { user: user?.email, module: mod?.slug, entitlement: snapshot(ent) },
  });
  return ent;
}
