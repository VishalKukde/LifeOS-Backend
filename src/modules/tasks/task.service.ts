import { Types, type PipelineStage } from 'mongoose';
import { notFound } from '../../common/errors.js';
import { assertProjectOwned } from '../projects/project.service.js';
import {
  PRIORITY_RANK,
  STATUS_RANK,
  Task,
  type TaskPriority,
  type TaskRecord,
  type TaskStatus,
} from './task.model.js';
import type { CreateTaskInput, ListQuery, UpdateTaskInput } from './task.validation.js';

type TaskLean = TaskRecord & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };

export interface PublicTask {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate: Date | null;
  tags: string[];
  projectId: string | null;
  isArchived: boolean;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export function toPublicTask(t: TaskLean): PublicTask {
  return {
    id: t._id.toString(),
    title: t.title,
    description: t.description,
    status: t.status,
    priority: t.priority,
    dueDate: t.dueDate ?? null,
    tags: t.tags,
    projectId: t.projectId ? t.projectId.toString() : null,
    isArchived: t.isArchived,
    completedAt: t.completedAt ?? null,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

const DAY_MS = 86_400_000;
export const startOfTodayUtc = (now = new Date()) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function findOwned(userId: Types.ObjectId, id: Types.ObjectId) {
  const task = await Task.findOne({ _id: id, userId });
  if (!task) throw notFound('Task not found');
  return task;
}

export async function createTask(userId: Types.ObjectId, input: CreateTaskInput): Promise<PublicTask> {
  const projectId = input.projectId ? new Types.ObjectId(input.projectId) : null;
  if (projectId) await assertProjectOwned(userId, projectId);

  const task = await Task.create({
    userId, // always from the session, never from the request body
    projectId,
    title: input.title,
    description: input.description,
    status: input.status,
    priority: input.priority,
    dueDate: input.dueDate ?? null,
    tags: input.tags,
    completedAt: input.status === 'completed' ? new Date() : null,
    statusRank: STATUS_RANK[input.status],
    priorityRank: PRIORITY_RANK[input.priority],
  });
  return toPublicTask(task.toObject());
}

export async function getTask(userId: Types.ObjectId, id: Types.ObjectId): Promise<PublicTask> {
  return toPublicTask((await findOwned(userId, id)).toObject());
}

function applyStatus(task: InstanceType<typeof Task>, status: TaskStatus) {
  if (task.status !== status) {
    task.completedAt = status === 'completed' ? new Date() : null;
  }
  task.status = status;
  task.statusRank = STATUS_RANK[status];
}

export async function updateTask(
  userId: Types.ObjectId,
  id: Types.ObjectId,
  patch: UpdateTaskInput,
): Promise<PublicTask> {
  const task = await findOwned(userId, id);

  if (patch.projectId) await assertProjectOwned(userId, new Types.ObjectId(patch.projectId));
  if (patch.title !== undefined) task.title = patch.title;
  if (patch.description !== undefined) task.description = patch.description;
  if (patch.dueDate !== undefined) task.dueDate = patch.dueDate;
  if (patch.tags !== undefined) task.tags = patch.tags;
  if (patch.isArchived !== undefined) task.isArchived = patch.isArchived;
  if (patch.projectId !== undefined) {
    task.projectId = patch.projectId ? new Types.ObjectId(patch.projectId) : null;
  }
  if (patch.priority !== undefined) {
    task.priority = patch.priority;
    task.priorityRank = PRIORITY_RANK[patch.priority];
  }
  if (patch.status !== undefined) applyStatus(task, patch.status);

  await task.save();
  return toPublicTask(task.toObject());
}

export async function setTaskStatus(
  userId: Types.ObjectId,
  id: Types.ObjectId,
  status: TaskStatus,
): Promise<PublicTask> {
  const task = await findOwned(userId, id);
  applyStatus(task, status);
  await task.save();
  return toPublicTask(task.toObject());
}

export async function deleteTask(userId: Types.ObjectId, id: Types.ObjectId): Promise<void> {
  const result = await Task.deleteOne({ _id: id, userId });
  if (result.deletedCount === 0) throw notFound('Task not found');
}

function buildFilter(userId: Types.ObjectId, q: ListQuery): Record<string, unknown> {
  const filter: Record<string, unknown> = { userId };

  if (q.archived !== 'all') filter.isArchived = q.archived === 'true';
  if (q.status) filter.status = q.status;
  if (q.priority) filter.priority = q.priority;
  if (q.projectId) filter.projectId = q.projectId === 'none' ? null : new Types.ObjectId(q.projectId);
  if (q.tag) filter.tags = q.tag.toLowerCase();
  if (q.search) {
    const rx = new RegExp(escapeRegex(q.search), 'i');
    filter.$or = [{ title: rx }, { description: rx }];
  }

  const due: Record<string, Date> = {};
  if (q.dueFrom) due.$gte = q.dueFrom;
  if (q.dueTo) due.$lte = q.dueTo;
  if (q.overdue === 'true') {
    due.$lt = startOfTodayUtc();
    if (!q.status) filter.status = { $ne: 'completed' as TaskStatus };
  }
  if (Object.keys(due).length) filter.dueDate = due;
  return filter;
}

const DEFAULT_ORDER: Record<ListQuery['sortBy'], 1 | -1> = {
  createdAt: -1,
  updatedAt: -1,
  dueDate: 1,
  priority: -1, // most urgent first
  status: 1,
};

export async function listTasks(userId: Types.ObjectId, q: ListQuery) {
  const filter = buildFilter(userId, q);
  const dir = q.order ? (q.order === 'asc' ? 1 : -1) : DEFAULT_ORDER[q.sortBy];
  const skip = (q.page - 1) * q.limit;

  let rows: TaskLean[];
  if (q.sortBy === 'dueDate') {
    // Tasks without a due date always sort last, in either direction.
    const sentinel = dir === 1 ? new Date(8.64e15) : new Date(-8.64e15);
    const pipeline: PipelineStage[] = [
      { $match: filter },
      { $addFields: { _dueSort: { $ifNull: ['$dueDate', sentinel] } } },
      { $sort: { _dueSort: dir, _id: 1 } },
      { $skip: skip },
      { $limit: q.limit },
      { $project: { _dueSort: 0 } },
    ];
    rows = await Task.aggregate<TaskLean>(pipeline);
  } else {
    const sort: Record<string, 1 | -1> =
      q.sortBy === 'priority'
        ? { priorityRank: dir, createdAt: -1 }
        : q.sortBy === 'status'
          ? { statusRank: dir, createdAt: -1 }
          : { [q.sortBy]: dir };
    rows = (await Task.find(filter).sort({ ...sort, _id: 1 }).skip(skip).limit(q.limit).lean()) as TaskLean[];
  }

  const total = await Task.countDocuments(filter);
  return {
    tasks: rows.map(toPublicTask),
    pagination: { page: q.page, limit: q.limit, total, totalPages: Math.max(1, Math.ceil(total / q.limit)) },
  };
}

export async function getUpcoming(userId: Types.ObjectId, days: number, limit: number) {
  const today = startOfTodayUtc();
  const open = { userId, isArchived: false, status: { $ne: 'completed' as TaskStatus } };
  const [overdue, upcoming] = await Promise.all([
    Task.find({ ...open, dueDate: { $lt: today } }).sort({ dueDate: 1, _id: 1 }).limit(limit).lean(),
    Task.find({ ...open, dueDate: { $gte: today, $lt: new Date(today.getTime() + days * DAY_MS) } })
      .sort({ dueDate: 1, _id: 1 })
      .limit(limit)
      .lean(),
  ]);
  return {
    overdue: (overdue as TaskLean[]).map(toPublicTask),
    upcoming: (upcoming as TaskLean[]).map(toPublicTask),
  };
}

export async function getStats(userId: Types.ObjectId) {
  const today = startOfTodayUtc();
  const active = { userId, isArchived: false };
  const open = { ...active, status: { $ne: 'completed' as TaskStatus } };

  const [byStatus, byPriority, overdue, dueSoon, completedLast7Days] = await Promise.all([
    Task.aggregate<{ _id: TaskStatus; n: number }>([{ $match: active }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    Task.aggregate<{ _id: TaskPriority; n: number }>([{ $match: open }, { $group: { _id: '$priority', n: { $sum: 1 } } }]),
    Task.countDocuments({ ...open, dueDate: { $lt: today } }),
    Task.countDocuments({ ...open, dueDate: { $gte: today, $lt: new Date(today.getTime() + 7 * DAY_MS) } }),
    Task.countDocuments({ ...active, status: 'completed', completedAt: { $gte: new Date(Date.now() - 7 * DAY_MS) } }),
  ]);

  const status = { todo: 0, in_progress: 0, completed: 0 };
  for (const row of byStatus) status[row._id] = row.n;
  const priority = { low: 0, medium: 0, high: 0, urgent: 0 };
  for (const row of byPriority) priority[row._id] = row.n;

  const total = status.todo + status.in_progress + status.completed;
  return {
    total,
    byStatus: status,
    openByPriority: priority,
    overdue,
    dueSoon,
    completedLast7Days,
    completionRate: total === 0 ? 0 : Math.round((status.completed / total) * 100),
  };
}
