import type { Types } from 'mongoose';
import { badRequest, notFound } from '../../common/errors.js';
import { Project, type ProjectDoc } from './project.model.js';
import { Task } from '../tasks/task.model.js';

export interface PublicProject {
  id: string;
  name: string;
  description: string;
  color: string;
  isArchived: boolean;
  /** Open (not completed, not archived) tasks. Present on list responses. */
  openTaskCount?: number;
  createdAt: Date;
  updatedAt: Date;
}

export function toPublicProject(p: ProjectDoc, openTaskCount?: number): PublicProject {
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    color: p.color,
    isArchived: p.isArchived,
    ...(openTaskCount === undefined ? {} : { openTaskCount }),
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

export function createProject(userId: Types.ObjectId, input: { name: string; description: string; color: string }) {
  return Project.create({ ...input, userId });
}

export async function listProjects(userId: Types.ObjectId, includeArchived = false) {
  const projects = await Project.find({ userId, ...(includeArchived ? {} : { isArchived: false }) }).sort({ name: 1 });
  const counts = await Task.aggregate<{ _id: Types.ObjectId; n: number }>([
    { $match: { userId, projectId: { $in: projects.map((p) => p._id) }, isArchived: false, status: { $ne: 'completed' } } },
    { $group: { _id: '$projectId', n: { $sum: 1 } } },
  ]);
  const byProject = new Map(counts.map((c) => [c._id.toString(), c.n]));
  return projects.map((p) => toPublicProject(p, byProject.get(p.id) ?? 0));
}

export async function getProject(userId: Types.ObjectId, id: Types.ObjectId) {
  const project = await Project.findOne({ _id: id, userId });
  if (!project) throw notFound('Project not found');
  return project;
}

export async function updateProject(
  userId: Types.ObjectId,
  id: Types.ObjectId,
  patch: { name?: string | undefined; description?: string | undefined; color?: string | undefined; isArchived?: boolean | undefined },
) {
  const project = await getProject(userId, id);
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) project.set(key, value);
  }
  return project.save();
}

/** Deleting a project keeps its tasks; they simply lose the project association. */
export async function deleteProject(userId: Types.ObjectId, id: Types.ObjectId): Promise<void> {
  const project = await getProject(userId, id);
  await Task.updateMany({ userId, projectId: project._id }, { $set: { projectId: null } });
  await project.deleteOne();
}

/** Used by the tasks domain: a task may only reference a project the same user owns. */
export async function assertProjectOwned(userId: Types.ObjectId, projectId: Types.ObjectId): Promise<void> {
  const exists = await Project.exists({ _id: projectId, userId });
  if (!exists) throw badRequest('Project not found', 'INVALID_PROJECT');
}
