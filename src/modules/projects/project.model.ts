import { Schema, Types, model, type HydratedDocument, type InferSchemaType } from 'mongoose';

const projectSchema = new Schema(
  {
    userId: { type: Types.ObjectId, ref: 'User', required: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, default: '', trim: true, maxlength: 500 },
    /** Hex colour for UI accents, e.g. "#4f46e5". */
    color: { type: String, default: '#4f46e5', match: /^#[0-9a-fA-F]{6}$/ },
    isArchived: { type: Boolean, default: false },
  },
  { timestamps: true },
);
projectSchema.index({ userId: 1, isArchived: 1, name: 1 });

export type ProjectRecord = InferSchemaType<typeof projectSchema>;
export type ProjectDoc = HydratedDocument<ProjectRecord>;
export const Project = model('Project', projectSchema);
