import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';

export const BILLING_TYPES = ['one_time', 'subscription'] as const;
export const BILLING_INTERVALS = ['month', 'year'] as const;

const moduleSchema = new Schema(
  {
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, required: true, trim: true },
    /** Icon key resolved by the frontend (e.g. "check-square"). */
    icon: { type: String, default: 'layers' },
    /** Price in minor currency units (paise for INR). Null until a price is configured. */
    priceMinor: {
      type: Number,
      default: null,
      min: 0,
      validate: { validator: (v: number | null) => v === null || Number.isInteger(v), message: 'priceMinor must be an integer' },
    },
    currency: { type: String, default: 'INR', uppercase: true, trim: true },
    billingType: { type: String, enum: BILLING_TYPES, default: 'one_time' },
    /** Only meaningful for subscriptions. */
    billingInterval: { type: String, enum: [...BILLING_INTERVALS, null], default: null },
    /** Visible in the public catalogue. */
    isPublished: { type: Boolean, default: false, index: true },
    /** Can be bought. Requires a price. */
    isPurchasable: { type: Boolean, default: false },
    /** Granted to every new user as a database entitlement. */
    includedByDefault: { type: Boolean, default: false },
    sortOrder: { type: Number, default: 100 },
    features: { type: [String], default: [] },
  },
  { timestamps: true },
);

moduleSchema.pre('validate', function () {
  if (this.isPurchasable && this.priceMinor === null) {
    this.invalidate('isPurchasable', 'A module needs a price before it can be purchasable');
  }
  if (this.billingType === 'subscription' && !this.billingInterval) {
    this.invalidate('billingInterval', 'Subscriptions need a billing interval');
  }
});

export type ModuleRecord = InferSchemaType<typeof moduleSchema>;
export type ModuleDoc = HydratedDocument<ModuleRecord>;
export const CatalogueModule = model('Module', moduleSchema);
