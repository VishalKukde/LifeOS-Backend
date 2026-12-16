import { Schema, Types, model, type HydratedDocument, type InferSchemaType } from 'mongoose';

export const ORDER_STATUSES = ['created', 'pending_payment', 'paid', 'failed', 'cancelled', 'refunded'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** All money fields are integers in minor currency units (paise for INR). */
const integer = {
  type: Number,
  required: true,
  min: 0,
  validate: { validator: Number.isInteger, message: 'must be an integer number of minor units' },
};

const itemSchema = new Schema(
  {
    moduleId: { type: Types.ObjectId, ref: 'Module', required: true },
    // Snapshots, so later catalogue edits never change purchase history.
    moduleSlug: { type: String, required: true },
    moduleName: { type: String, required: true },
    quantity: { type: Number, default: 1 },
    unitPrice: integer,
  },
  { _id: false },
);

const orderSchema = new Schema(
  {
    userId: { type: Types.ObjectId, ref: 'User', required: true },
    items: { type: [itemSchema], required: true },
    subtotal: integer,
    taxAmount: integer,
    discountAmount: integer,
    totalAmount: integer,
    /** Tax rate used for this order, snapshotted. */
    taxRateBasisPoints: { type: Number, default: 0 },
    currency: { type: String, required: true, uppercase: true },
    billingType: { type: String, required: true },
    /**
     * "failed" orders stay payable: Razorpay allows another attempt on the same gateway order.
     * "paid" is only ever set after a verified, matching capture.
     */
    status: { type: String, enum: ORDER_STATUSES, default: 'created' },
    receipt: { type: String, required: true, unique: true },
    razorpayOrderId: { type: String },
    paidAt: { type: Date },
  },
  { timestamps: true },
);
orderSchema.index({ userId: 1, createdAt: -1 });
orderSchema.index({ razorpayOrderId: 1 }, { unique: true, sparse: true });
orderSchema.index({ status: 1, updatedAt: 1 });

export type OrderRecord = InferSchemaType<typeof orderSchema>;
export type OrderDoc = HydratedDocument<OrderRecord>;
export const Order = model('Order', orderSchema);
