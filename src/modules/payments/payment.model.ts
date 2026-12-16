import { Schema, Types, model, type HydratedDocument, type InferSchemaType } from 'mongoose';

export const PAYMENT_STATUSES = ['created', 'authorized', 'captured', 'failed', 'cancelled', 'refunded'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/** A payment never moves to a lower rank (e.g. a late "failed" event cannot undo "captured"). */
export const PAYMENT_RANK: Record<PaymentStatus, number> = {
  created: 0,
  failed: 1,
  cancelled: 1,
  authorized: 1,
  captured: 2,
  refunded: 3,
};

const paymentSchema = new Schema(
  {
    userId: { type: Types.ObjectId, ref: 'User', required: true },
    orderId: { type: Types.ObjectId, ref: 'Order', required: true, index: true },
    gateway: { type: String, default: 'razorpay' },
    gatewayOrderId: { type: String, required: true, index: true },
    gatewayPaymentId: { type: String, required: true, unique: true },
    amount: { type: Number, required: true },
    currency: { type: String, required: true },
    status: { type: String, enum: PAYMENT_STATUSES, required: true },
    /** True once the checkout HMAC signature for this payment has been verified. */
    signatureVerified: { type: Boolean, default: false },
    /** How the final status was established. */
    confirmedBy: { type: String, enum: ['checkout_signature', 'webhook', 'reconciliation'] },
    method: { type: String },
    failureCode: { type: String },
    failureDescription: { type: String },
    capturedAt: { type: Date },
    refundedAmount: { type: Number, default: 0 },
    refundedAt: { type: Date },
  },
  { timestamps: true },
);

export type PaymentRecord = InferSchemaType<typeof paymentSchema>;
export type PaymentDoc = HydratedDocument<PaymentRecord>;
export const Payment = model('Payment', paymentSchema);

/** Idempotency ledger: one row per processed webhook delivery. */
const webhookEventSchema = new Schema(
  {
    eventId: { type: String, required: true, unique: true },
    type: { type: String, required: true },
    createdAt: { type: Date, default: () => new Date(), expires: 60 * 60 * 24 * 30 },
  },
  { versionKey: false },
);
export const WebhookEvent = model('WebhookEvent', webhookEventSchema);
