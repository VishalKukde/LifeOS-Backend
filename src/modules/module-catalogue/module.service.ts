import { notFound } from '../../common/errors.js';
import { CatalogueModule, type ModuleDoc } from './module.model.js';
import { DEFAULT_MODULES } from './module.seed.js';

/**
 * Idempotent. Creates missing catalogue entries only ($setOnInsert), so later edits made by an
 * administrator (price, publish state, copy) are never overwritten on restart.
 */
export async function ensureDefaultModules(): Promise<void> {
  for (const m of DEFAULT_MODULES) {
    await CatalogueModule.updateOne(
      { slug: m.slug },
      { $setOnInsert: { ...m, isPublished: true, isPurchasable: false } },
      { upsert: true },
    );
  }
}

export function listPublishedModules() {
  return CatalogueModule.find({ isPublished: true }).sort({ sortOrder: 1, name: 1 });
}

export function listDefaultModules() {
  return CatalogueModule.find({ includedByDefault: true });
}

export function findModuleBySlug(slug: string) {
  return CatalogueModule.findOne({ slug: slug.toLowerCase() });
}

export async function getPublishedModuleOrThrow(slug: string): Promise<ModuleDoc> {
  const module = await findModuleBySlug(slug);
  if (!module || !module.isPublished) throw notFound('Module not found');
  return module;
}

export interface PublicModule {
  id: string;
  slug: string;
  name: string;
  description: string;
  icon: string;
  priceMinor: number | null;
  currency: string;
  billingType: string;
  billingInterval: string | null;
  isPurchasable: boolean;
  includedByDefault: boolean;
  features: string[];
}

export function toPublicModule(m: ModuleDoc): PublicModule {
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
    isPurchasable: m.isPurchasable,
    includedByDefault: m.includedByDefault,
    features: m.features,
  };
}
