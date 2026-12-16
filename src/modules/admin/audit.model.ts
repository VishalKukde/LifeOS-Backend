import { Schema, Types, model, type InferSchemaType } from 'mongoose';

const auditSchema = new Schema(
  {
    actorId: { type: Types.ObjectId, ref: 'User', required: true, index: true },
    /** Snapshot, so the log stays readable if the account is later changed. */
    actorEmail: { type: String, required: true },
    actorRole: { type: String, required: true },
    action: { type: String, required: true, index: true },
    targetType: { type: String, required: true },
    targetId: { type: String, index: true },
    reason: { type: String },
    before: { type: Schema.Types.Mixed },
    after: { type: Schema.Types.Mixed },
    ip: { type: String },
    requestId: { type: String },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
auditSchema.index({ createdAt: -1 });

// Audit records are append-only: nothing in the app can edit or delete them.
const BLOCKED = [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'findOneAndReplace',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
] as const;
for (const op of BLOCKED) {
  auditSchema.pre(op, function () {
    throw new Error('Audit records are immutable');
  });
}

export type AuditRecord = InferSchemaType<typeof auditSchema>;
export const AuditLog = model('AuditLog', auditSchema);
