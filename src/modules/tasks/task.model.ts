import { Schema, Types, model, type InferSchemaType } from 'mongoose';

export const TASK_STATUSES = ['todo', 'in_progress', 'completed'] as const;
export const TASK_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

/** Numeric ranks make "sort by priority/status" follow meaning, not alphabetical order. */
export const STATUS_RANK: Record<TaskStatus, number> = { todo: 1, in_progress: 2, completed: 3 };
export const PRIORITY_RANK: Record<TaskPriority, number> = { low: 1, medium: 2, high: 3, urgent: 4 };

const taskSchema = new Schema(
  {
    userId: { type: Types.ObjectId, ref: 'User', required: true },
    projectId: { type: Types.ObjectId, ref: 'Project', default: null },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, default: '', trim: true, maxlength: 5000 },
    status: { type: String, enum: TASK_STATUSES, default: 'todo' },
    priority: { type: String, enum: TASK_PRIORITIES, default: 'medium' },
    dueDate: { type: Date, default: null },
    tags: { type: [String], default: [] },
    isArchived: { type: Boolean, default: false },
    completedAt: { type: Date, default: null },
    statusRank: { type: Number, required: true },
    priorityRank: { type: Number, required: true },
  },
  { timestamps: true },
);

// Every query is scoped by userId first.
taskSchema.index({ userId: 1, status: 1, dueDate: 1 });
taskSchema.index({ userId: 1, createdAt: -1 });
taskSchema.index({ userId: 1, isArchived: 1, updatedAt: -1 });
taskSchema.index({ userId: 1, projectId: 1 });
taskSchema.index({ userId: 1, tags: 1 });

export type TaskRecord = InferSchemaType<typeof taskSchema>;
export const Task = model('Task', taskSchema);
