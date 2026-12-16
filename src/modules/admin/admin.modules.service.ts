import type { Request } from 'express';
import { Error as MongooseError } from 'mongoose';
import { badRequest, conflict, notFound } from '../../common/errors.js';
import { CatalogueModule, type ModuleDoc } from '../module-catalogue/module.model.js';
import { recordAudit } from './audit.service.js';

export function toAdminModule(m: ModuleDoc) {
  return {
    id: m.id,
    slug: m.slug,
    name: m.name,
    description: m.description,
    icon: m.icon,
    priceMinor: m.priceMinor ?? null,
    currency: m.currency,
    billingType: m.billingType,
    billingInterval: m.billingInterval ?? null,
    isPublished: m.isPublished,
    isPurchasable: m.isPurchasable,
    includedByDefault: m.includedByDefault,
    sortOrder: m.sortOrder,
    features: m.features,
    updatedAt: (m as { updatedAt?: Date }).updatedAt ?? null,
  };
}

export async function listAllModules() {
  const modules = await CatalogueModule.find().sort({ sortOrder: 1, name: 1 });
  return modules.map(toAdminModule);
}

async function save(m: ModuleDoc) {
  try {
    await m.save();
  } catch (err) {
    if (err instanceof MongooseError.ValidationError) {
      throw badRequest(Object.values(err.errors).map((e) => e.message).join('; '), 'INVALID_MODULE');
    }
    throw err;
  }
}

export interface ModuleInput {
  name: string;
  description: string;
  icon: string;
  features: string[];
  sortOrder: number;
  priceMinor: number | null;
  currency: string;
  billingType: 'one_time' | 'subscription';
  billingInterval: 'month' | 'year' | null;
  isPublished: boolean;
  isPurchasable: boolean;
}

export async function createModule(req: Request, input: ModuleInput & { slug: string }) {
  if (await CatalogueModule.exists({ slug: input.slug })) throw conflict('A module with this slug already exists', 'SLUG_IN_USE');
  const m = new CatalogueModule({ ...input, includedByDefault: false });
  await save(m);
  await recordAudit(req, { action: 'module.created', targetType: 'module', targetId: m.id, after: toAdminModule(m) });
  return toAdminModule(m);
}

export async function updateModule(req: Request, id: string, patch: Partial<ModuleInput>) {
  const m = await CatalogueModule.findById(id);
  if (!m) throw notFound('Module not found');
  // Hiding or disabling a module every user receives by default would break their access.
  if (m.includedByDefault && (patch.isPublished === false || patch.isPurchasable === true)) {
    throw badRequest('A module included for every user must stay published and cannot be sold', 'DEFAULT_MODULE');
  }
  const before = toAdminModule(m);
  m.set(patch);
  await save(m);
  const after = toAdminModule(m);
  const priceChanged = before.priceMinor !== after.priceMinor || before.billingType !== after.billingType || before.currency !== after.currency;
  await recordAudit(req, {
    action: priceChanged ? 'module.pricing_changed' : 'module.updated',
    targetType: 'module',
    targetId: m.id,
    before,
    after,
  });
  return after;
}
