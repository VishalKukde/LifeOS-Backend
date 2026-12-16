import { Schema, Types, model, type HydratedDocument, type InferSchemaType } from 'mongoose';

const sessionSchema = new Schema(
  {
    userId: { type: Types.ObjectId, ref: 'User', required: true, index: true },
    /** Keyed hash of the current refresh secret. The secret itself is never stored. */
    secretHash: { type: String, required: true },
    userAgent: { type: String },
    ip: { type: String },
    expiresAt: { type: Date, required: true },
    lastUsedAt: { type: Date },
    revokedAt: { type: Date },
    revokedReason: { type: String },
  },
  { timestamps: true },
);
// Expired sessions are removed automatically.
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type SessionRecord = InferSchemaType<typeof sessionSchema>;
export type SessionDoc = HydratedDocument<SessionRecord>;
export const Session = model('Session', sessionSchema);
