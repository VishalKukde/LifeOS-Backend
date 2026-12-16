import { z } from 'zod';
import { TASK_PRIORITIES, TASK_STATUSES } from './task.model.js';

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');

/** Accepts "YYYY-MM-DD" (stored as UTC midnight) or a full ISO datetime. */
const dateInput = z.union([z.iso.date(), z.iso.datetime()]).transform((s) => new Date(s));

const tags = z
  .array(z.string().trim().min(1).max(30))
  .max(20, 'At most 20 tags')
  .transform((list) => [...new Set(list.map((t) => t.toLowerCase()))]);

export const createTaskSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(200),
  description: z.string().trim().max(5000).default(''),
  status: z.enum(TASK_STATUSES).default('todo'),
  priority: z.enum(TASK_PRIORITIES).default('medium'),
  dueDate: dateInput.nullable().optional(),
  tags: tags.default([]),
  projectId: objectId.nullable().optional(),
});

export const updateTaskSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(200).optional(),
  description: z.string().trim().max(5000).optional(),
  status: z.enum(TASK_STATUSES).optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  dueDate: dateInput.nullable().optional(),
  tags: tags.optional(),
  projectId: objectId.nullable().optional(),
  isArchived: z.boolean().optional(),
});

export const statusSchema = z.object({ status: z.enum(TASK_STATUSES) });

export const SORT_FIELDS = ['createdAt', 'updatedAt', 'dueDate', 'priority', 'status'] as const;

export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
  status: z.enum(TASK_STATUSES).optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  /** A project id, or "none" for tasks without a project. */
  projectId: z.union([objectId, z.literal('none')]).optional(),
  tag: z.string().trim().max(30).optional(),
  dueFrom: dateInput.optional(),
  dueTo: dateInput.optional(),
  overdue: z.enum(['true', 'false']).optional(),
  archived: z.enum(['true', 'false', 'all']).default('false'),
  sortBy: z.enum(SORT_FIELDS).default('createdAt'),
  order: z.enum(['asc', 'desc']).optional(),
});

export const upcomingQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(60).default(7),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

export type CreateTaskInput = z.output<typeof createTaskSchema>;
export type UpdateTaskInput = z.output<typeof updateTaskSchema>;
export type ListQuery = z.output<typeof listQuerySchema>;
