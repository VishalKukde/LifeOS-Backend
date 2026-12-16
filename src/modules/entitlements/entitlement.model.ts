import { Schema, Types, model, type HydratedDocument, type InferSchemaType } from 'mongoose';

export const ENTITLEMENT_SOURCES = ['default', 'purchase', 'admin_grant', 'promotion'] as const;
export const ENTITLEMENT_STATUSES = ['active', 'expired', 'revoked', 'pending'] as const;
export type EntitlementSource = (typeof ENTITLEMENT_SOURCES)[number];
export type EntitlementStatus = (typeof ENTITLEMENT_STATUSES)[number];

const entitlementSchema = new Schema(
  {
    userId: { type: Types.ObjectId, ref: 'User', required: true, index: true },
    moduleId: { type: Types.ObjectId, ref: 'Module', required: true },
    source: { type: String, enum: ENTITLEMENT_SOURCES, required: true },
    status: { type: String, enum: ENTITLEMENT_STATUSES, required: true, default: 'active' },
    startsAt: { type: Date, required: true, default: () => new Date() },
    /** Null means the access does not expire. */
    expiresAt: { type: Date, default: null },
    orderId: { type: Types.ObjectId, ref: 'Order', default: null },
    grantedBy: { type: Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);
// One entitlement record per user per module; later changes update it in place.
entitlementSchema.index({ userId: 1, moduleId: 1 }, { unique: true });

export type EntitlementRecord = InferSchemaType<typeof entitlementSchema>;
export type EntitlementDoc = HydratedDocument<EntitlementRecord>;
export const Entitlement = model('Entitlement', entitlementSchema);
