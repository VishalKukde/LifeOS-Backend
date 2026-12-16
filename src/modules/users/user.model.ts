import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';

export const USER_STATUSES = ['active', 'suspended', 'disabled'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

const userSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    passwordHash: { type: String, required: true, select: false },
    /** Key of a Role document. */
    role: { type: String, required: true, default: 'user', index: true },
    /** Explicit extra grants (how Admins receive their permissions). */
    permissions: { type: [String], default: [] },
    status: { type: String, enum: USER_STATUSES, default: 'active', index: true },
    emailVerified: { type: Boolean, default: false },
    lastLoginAt: { type: Date },
  },
  { timestamps: true },
);

export type UserRecord = InferSchemaType<typeof userSchema>;
export type UserDoc = HydratedDocument<UserRecord>;
export const User = model('User', userSchema);
