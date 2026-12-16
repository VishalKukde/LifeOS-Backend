import { Schema, model, type InferSchemaType } from 'mongoose';

const roleSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true },
    permissions: { type: [String], default: [] },
    isSystem: { type: Boolean, default: false },
  },
  { timestamps: true },
);

export type RoleRecord = InferSchemaType<typeof roleSchema>;
export const Role = model('Role', roleSchema);
