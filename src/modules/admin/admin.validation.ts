import { z } from 'zod';
import { USER_STATUSES } from '../users/user.model.js';
import { ENTITLEMENT_STATUSES } from '../entitlements/entitlement.model.js';
import { ORDER_STATUSES } from '../orders/order.model.js';
import { BILLING_INTERVALS, BILLING_TYPES } from '../module-catalogue/module.model.js';

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const reason = z.string().trim().min(3, 'A reason of at least 3 characters is required').max(500);
const page = { page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(20) };

export const userListQuery = z.object({
  ...page,
  search: z.string().trim().max(100).optional(),
  role: z.string().trim().max(40).optional(),
  status: z.enum(USER_STATUSES).optional(),
});
export const userStatusBody = z.object({ status: z.enum(USER_STATUSES), reason });
export const userAccessBody = z
  .object({ role: z.string().trim().min(1).max(40).optional(), permissions: z.array(z.string().trim().min(1).max(60)).max(50).optional(), reason })
  .refine((b) => b.role !== undefined || b.permissions !== undefined, { message: 'Provide a role or permissions' });

const roleKey = z.string().regex(/^[a-z][a-z0-9_]{1,29}$/, 'Use 2-30 lowercase letters, digits or underscores, starting with a letter');
export const roleCreateBody = z.object({
  key: roleKey,
  name: z.string().trim().min(1).max(60),
  permissions: z.array(z.string().trim().min(1).max(60)).max(50).default([]),
});
export const roleUpdateBody = z
  .object({ name: z.string().trim().min(1).max(60).optional(), permissions: z.array(z.string().trim().min(1).max(60)).max(50).optional() })
  .refine((b) => b.name !== undefined || b.permissions !== undefined, { message: 'Nothing to update' });

const slug = z.string().regex(/^[a-z][a-z0-9-]{1,39}$/, 'Use lowercase letters, digits and hyphens');
const moduleFields = {
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(500),
  icon: z.string().trim().min(1).max(40),
  features: z.array(z.string().trim().min(1).max(120)).max(30),
  sortOrder: z.number().int().min(0).max(10000),
  /** Integer minor units (paise); null clears the price. */
  priceMinor: z.number().int().min(0).max(100_000_000).nullable(),
  currency: z.string().trim().length(3).transform((s) => s.toUpperCase()),
  billingType: z.enum(BILLING_TYPES),
  billingInterval: z.enum(BILLING_INTERVALS).nullable(),
  isPublished: z.boolean(),
  isPurchasable: z.boolean(),
};
export const moduleCreateBody = z.object({
  slug,
  name: moduleFields.name,
  description: moduleFields.description,
  icon: moduleFields.icon.default('layers'),
  features: moduleFields.features.default([]),
  sortOrder: moduleFields.sortOrder.default(100),
  priceMinor: moduleFields.priceMinor.default(null),
  currency: moduleFields.currency.default('INR'),
  billingType: moduleFields.billingType.default('one_time'),
  billingInterval: moduleFields.billingInterval.default(null),
  isPublished: moduleFields.isPublished.default(false),
  isPurchasable: moduleFields.isPurchasable.default(false),
});
export const moduleUpdateBody = z.object(moduleFields).partial().strict().refine((b) => Object.keys(b).length > 0, { message: 'Nothing to update' });

export const orderListQuery = z.object({ ...page, status: z.enum(ORDER_STATUSES).optional(), userId: objectId.optional(), search: z.string().trim().max(60).optional() });

export const entitlementListQuery = z.object({ ...page, userId: objectId.optional(), moduleId: objectId.optional(), status: z.enum(ENTITLEMENT_STATUSES).optional() });
export const grantBody = z.object({
  userId: objectId,
  moduleId: objectId,
  reason,
  expiresAt: z.iso.datetime().transform((s) => new Date(s)).nullable().optional(),
});
export const revokeBody = z.object({ reason });

export const auditQuery = z.object({
  ...page,
  action: z.string().trim().max(60).optional(),
  actorId: objectId.optional(),
  targetType: z.string().trim().max(40).optional(),
  targetId: z.string().trim().max(60).optional(),
  from: z.iso.datetime().transform((s) => new Date(s)).optional(),
  to: z.iso.datetime().transform((s) => new Date(s)).optional(),
});

export const settingsBody = z.object({ signupEnabled: z.boolean() }).partial().strict().refine((b) => Object.keys(b).length > 0, { message: 'Nothing to update' });
