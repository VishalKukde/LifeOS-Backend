import { Schema, model } from 'mongoose';

/** Single-document platform settings. Only technical switches live here; no business terms. */
const settingsSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, default: 'platform' },
    signupEnabled: { type: Boolean, default: true },
  },
  { timestamps: true },
);

export const PlatformSettings = model('PlatformSettings', settingsSchema);
