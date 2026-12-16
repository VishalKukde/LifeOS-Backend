import type { Types } from 'mongoose';
import { listDefaultModules, listPublishedModules, toPublicModule } from '../module-catalogue/module.service.js';
import { CatalogueModule } from '../module-catalogue/module.model.js';
import { Entitlement, type EntitlementDoc } from './entitlement.model.js';

/** What the user can actually do with a module right now. */
export type AccessState = 'active' | 'pending' | 'expired' | 'revoked' | 'locked';

export interface AccessInfo {
  state: AccessState;
  /** Where the access came from; null when locked. */
  source: string | null;
  startsAt: Date | null;
  expiresAt: Date | null;
}

/** Single source of truth for "does this entitlement grant access right now?". */
export function resolveAccess(ent: EntitlementDoc | null | undefined, now = new Date()): AccessInfo {
  if (!ent) return { state: 'locked', source: null, startsAt: null, expiresAt: null };
  const base = { source: ent.source, startsAt: ent.startsAt, expiresAt: ent.expiresAt ?? null };
  if (ent.status === 'revoked') return { state: 'revoked', ...base };
  if (ent.status === 'pending') return { state: 'pending', ...base };
  if (ent.status === 'expired') return { state: 'expired', ...base };
  if (ent.startsAt.getTime() > now.getTime()) return { state: 'pending', ...base };
  if (ent.expiresAt && ent.expiresAt.getTime() <= now.getTime()) return { state: 'expired', ...base };
  return { state: 'active', ...base };
}

export function findEntitlement(userId: Types.ObjectId | string, moduleId: Types.ObjectId | string) {
  return Entitlement.findOne({ userId, moduleId });
}

export async function getAccess(userId: Types.ObjectId | string, moduleId: Types.ObjectId | string) {
  return resolveAccess(await findEntitlement(userId, moduleId));
}

/** Creates the database entitlement for every default module. Idempotent. */
export async function grantDefaultEntitlements(userId: Types.ObjectId | string): Promise<void> {
  const defaults = await listDefaultModules();
  for (const m of defaults) {
    await Entitlement.updateOne(
      { userId, moduleId: m._id },
      { $setOnInsert: { source: 'default', status: 'active', startsAt: new Date(), expiresAt: null } },
      { upsert: true },
    );
  }
}

export async function listUserEntitlements(userId: Types.ObjectId | string) {
  const entitlements = await Entitlement.find({ userId });
  const modules = await CatalogueModule.find({ _id: { $in: entitlements.map((e) => e.moduleId) } });
  const byId = new Map(modules.map((m) => [m.id, m]));
  return entitlements.flatMap((entitlement) => {
    const module = byId.get(entitlement.moduleId.toString());
    return module ? [{ entitlement, module }] : [];
  });
}

export interface UserModuleView {
  module: ReturnType<typeof toPublicModule>;
  access: AccessInfo;
}

/** Every published module with the user's access state (locked when they have no entitlement). */
export async function getUserModuleViews(userId: Types.ObjectId | string): Promise<UserModuleView[]> {
  const [modules, entitlements] = await Promise.all([
    listPublishedModules(),
    Entitlement.find({ userId }),
  ]);
  const byModule = new Map(entitlements.map((e) => [e.moduleId.toString(), e]));
  return modules.map((m) => ({
    module: toPublicModule(m),
    access: resolveAccess(byModule.get(m.id)),
  }));
}

/**
 * Grants (or re-grants) access for a verified purchase. Idempotent: safe to call repeatedly for
 * the same order. One-time purchases do not expire.
 */
export async function activatePurchasedEntitlement(
  userId: Types.ObjectId | string,
  moduleId: Types.ObjectId | string,
  orderId: Types.ObjectId | string,
): Promise<void> {
  await Entitlement.updateOne(
    { userId, moduleId },
    { $set: { source: 'purchase', status: 'active', startsAt: new Date(), expiresAt: null, orderId } },
    { upsert: true },
  );
}

/** Used when a purchase is fully refunded. Only touches access that came from that order. */
export async function revokePurchasedEntitlement(orderId: Types.ObjectId | string): Promise<void> {
  await Entitlement.updateMany({ orderId, source: 'purchase', status: 'active' }, { $set: { status: 'revoked' } });
}
