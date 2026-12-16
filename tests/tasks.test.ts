import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { startTestDb, stopTestDb, syncIndexes } from './helpers/db.js';

let app: Express;
let Entitlement: typeof import('../src/modules/entitlements/entitlement.model.js').Entitlement;
let CatalogueModule: typeof import('../src/modules/module-catalogue/module.model.js').CatalogueModule;
let Task: typeof import('../src/modules/tasks/task.model.js').Task;
let counter = 0;

const API = '/api/v1';
const PASSWORD = 'Sup3rSecret1';
const client = () => request.agent(app).set('X-Requested-With', 'lifeos');

type Agent = ReturnType<typeof client>;
interface TestUser {
  agent: Agent;
  userId: string;
}

async function signup(): Promise<TestUser> {
  const agent = client();
  const res = await agent
    .post(`${API}/auth/signup`)
    .send({ name: 'T', email: `task${++counter}@example.com`, password: PASSWORD });
  return { agent, userId: res.body.data.user.id as string };
}

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function mk(u: TestUser, body: Record<string, unknown>) {
  const res = await u.agent.post(`${API}/tasks`).send({ title: 'Task', ...body });
  expect(res.status).toBe(201);
  return res.body.data.task as { id: string; [k: string]: unknown };
}

const titles = (res: request.Response) => (res.body.data.tasks as { title: string }[]).map((t) => t.title);

beforeAll(async () => {
  await startTestDb();
  const { createApp } = await import('../src/app.js');
  ({ Entitlement } = await import('../src/modules/entitlements/entitlement.model.js'));
  ({ CatalogueModule } = await import('../src/modules/module-catalogue/module.model.js'));
  ({ Task } = await import('../src/modules/tasks/task.model.js'));
  const { ensureSystemRoles } = await import('../src/modules/roles/role.service.js');
  const { ensureDefaultModules } = await import('../src/modules/module-catalogue/module.service.js');
  await syncIndexes();
  await ensureSystemRoles();
  await ensureDefaultModules();
  app = createApp();
});

afterAll(stopTestDb);

describe('access control', () => {
  it('requires authentication', async () => {
    expect((await client().get(`${API}/tasks`)).status).toBe(401);
    expect((await client().post(`${API}/tasks`).send({ title: 'x' })).status).toBe(401);
    expect((await client().get(`${API}/projects`)).status).toBe(401);
  });

  it('requires an active Task Tracker entitlement on every route', async () => {
    const u = await signup();
    const t = await mk(u, {});
    const tasksModule = await CatalogueModule.findOne({ slug: 'tasks' });
    await Entitlement.updateOne({ userId: u.userId, moduleId: tasksModule!._id }, { status: 'revoked' });

    for (const [method, path] of [
      ['get', '/tasks'],
      ['post', '/tasks'],
      ['get', `/tasks/${t.id}`],
      ['patch', `/tasks/${t.id}`],
      ['patch', `/tasks/${t.id}/status`],
      ['delete', `/tasks/${t.id}`],
      ['get', '/tasks/stats'],
      ['get', '/tasks/upcoming'],
      ['get', '/projects'],
      ['post', '/projects'],
    ] as const) {
      const res = await u.agent[method](`${API}${path}`).send({ title: 'x', name: 'x', status: 'todo' });
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(res.body.code).toBe('MODULE_LOCKED');
    }
  });
});

describe('create / read', () => {
  it('creates a task with defaults and returns the public shape', async () => {
    const u = await signup();
    const t = await mk(u, { title: '  Write report  ' });
    expect(t).toMatchObject({ title: 'Write report', status: 'todo', priority: 'medium', tags: [], isArchived: false, projectId: null, dueDate: null });
    expect(t).not.toHaveProperty('userId');
    expect(t).not.toHaveProperty('statusRank');
    const got = await u.agent.get(`${API}/tasks/${t.id}`);
    expect(got.body.data.task.id).toBe(t.id);
  });

  it('validates input', async () => {
    const u = await signup();
    const bad = async (body: Record<string, unknown>) => (await u.agent.post(`${API}/tasks`).send(body)).status;
    expect(await bad({})).toBe(400);
    expect(await bad({ title: '   ' })).toBe(400);
    expect(await bad({ title: 'x'.repeat(201) })).toBe(400);
    expect(await bad({ title: 'x', status: 'done' })).toBe(400);
    expect(await bad({ title: 'x', priority: 'asap' })).toBe(400);
    expect(await bad({ title: 'x', dueDate: 'tomorrow' })).toBe(400);
    expect(await bad({ title: 'x', projectId: 'nope' })).toBe(400);
  });

  it('normalises tags (trim, lowercase, dedupe)', async () => {
    const u = await signup();
    const t = await mk(u, { tags: ['Work', ' work ', 'Home'] });
    expect(t.tags).toEqual(['work', 'home']);
  });

  it('ignores a client-supplied userId (no mass assignment)', async () => {
    const a = await signup();
    const b = await signup();
    const t = await mk(a, { userId: b.userId });
    expect((await Task.findById(t.id))!.userId.toString()).toBe(a.userId);
    expect(await Task.countDocuments({ userId: b.userId })).toBe(0);
  });

  it('sets completedAt when created as completed', async () => {
    const u = await signup();
    expect((await mk(u, { status: 'completed' })).completedAt).toBeTruthy();
  });
});

describe('ownership', () => {
  it('another user gets 404 for read, update, status, delete and never sees the task in lists', async () => {
    const a = await signup();
    const b = await signup();
    const t = await mk(a, { title: 'Private' });

    expect((await b.agent.get(`${API}/tasks/${t.id}`)).status).toBe(404);
    expect((await b.agent.patch(`${API}/tasks/${t.id}`).send({ title: 'hacked' })).status).toBe(404);
    expect((await b.agent.patch(`${API}/tasks/${t.id}/status`).send({ status: 'completed' })).status).toBe(404);
    expect((await b.agent.delete(`${API}/tasks/${t.id}`)).status).toBe(404);
    expect(titles(await b.agent.get(`${API}/tasks`))).toEqual([]);

    const still = await Task.findById(t.id);
    expect(still).toMatchObject({ title: 'Private', status: 'todo' });
  });

  it('treats malformed ids as not found', async () => {
    const u = await signup();
    expect((await u.agent.get(`${API}/tasks/not-an-id`)).status).toBe(404);
    expect((await u.agent.delete(`${API}/tasks/123`)).status).toBe(404);
  });

  it('cannot attach a task to another user\'s project', async () => {
    const a = await signup();
    const b = await signup();
    const project = (await a.agent.post(`${API}/projects`).send({ name: 'Mine' })).body.data.project;
    const res = await b.agent.post(`${API}/tasks`).send({ title: 'x', projectId: project.id });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_PROJECT');

    const own = await mk(b, {});
    expect((await b.agent.patch(`${API}/tasks/${own.id}`).send({ projectId: project.id })).status).toBe(400);
  });
});

describe('update / status / delete', () => {
  it('updates fields and clears nullable ones', async () => {
    const u = await signup();
    const t = await mk(u, { dueDate: day(3), description: 'old' });
    const res = await u.agent.patch(`${API}/tasks/${t.id}`).send({ title: 'New', priority: 'urgent', dueDate: null, description: 'new' });
    expect(res.status).toBe(200);
    expect(res.body.data.task).toMatchObject({ title: 'New', priority: 'urgent', dueDate: null, description: 'new' });
  });

  it('sets and clears completedAt as the status changes', async () => {
    const u = await signup();
    const t = await mk(u, {});
    const done = await u.agent.patch(`${API}/tasks/${t.id}/status`).send({ status: 'completed' });
    expect(done.body.data.task.completedAt).toBeTruthy();
    const reopened = await u.agent.patch(`${API}/tasks/${t.id}`).send({ status: 'in_progress' });
    expect(reopened.body.data.task).toMatchObject({ status: 'in_progress', completedAt: null });
    expect((await u.agent.patch(`${API}/tasks/${t.id}/status`).send({ status: 'bogus' })).status).toBe(400);
  });

  it('deletes a task', async () => {
    const u = await signup();
    const t = await mk(u, {});
    expect((await u.agent.delete(`${API}/tasks/${t.id}`)).status).toBe(200);
    expect((await u.agent.get(`${API}/tasks/${t.id}`)).status).toBe(404);
  });

  it('archives and hides archived tasks from the default list', async () => {
    const u = await signup();
    const t = await mk(u, { title: 'Old one' });
    await u.agent.patch(`${API}/tasks/${t.id}`).send({ isArchived: true });
    expect(titles(await u.agent.get(`${API}/tasks`))).toEqual([]);
    expect(titles(await u.agent.get(`${API}/tasks?archived=true`))).toEqual(['Old one']);
    expect(titles(await u.agent.get(`${API}/tasks?archived=all`))).toEqual(['Old one']);
  });
});

describe('list: search, filter, sort, paginate', () => {
  let u: TestUser;
  let projectId: string;

  beforeAll(async () => {
    u = await signup();
    projectId = (await u.agent.post(`${API}/projects`).send({ name: 'Alpha' })).body.data.project.id;
    await mk(u, { title: 'Buy milk', priority: 'low', status: 'todo', dueDate: day(5), tags: ['home'] });
    await mk(u, { title: 'Ship release', description: 'quarterly', priority: 'urgent', status: 'in_progress', dueDate: day(1), tags: ['work'], projectId });
    await mk(u, { title: 'Plan trip', priority: 'medium', status: 'completed', tags: ['home', 'fun'] });
    await mk(u, { title: 'Pay rent', priority: 'high', status: 'todo', dueDate: day(-3), tags: ['home'] });
    await mk(u, { title: 'Read book', priority: 'low', status: 'todo' });
  });

  it('searches title and description case-insensitively, treating input literally', async () => {
    expect(titles(await u.agent.get(`${API}/tasks?search=MILK`))).toEqual(['Buy milk']);
    expect(titles(await u.agent.get(`${API}/tasks?search=quarterly`))).toEqual(['Ship release']);
    expect(titles(await u.agent.get(`${API}/tasks?search=${encodeURIComponent('.*')}`))).toEqual([]);
  });

  it('filters by status, priority, tag and project', async () => {
    expect(titles(await u.agent.get(`${API}/tasks?status=completed`))).toEqual(['Plan trip']);
    expect(titles(await u.agent.get(`${API}/tasks?priority=urgent`))).toEqual(['Ship release']);
    expect((await u.agent.get(`${API}/tasks?tag=home&sortBy=createdAt&order=asc`)).body.data.tasks).toHaveLength(3);
    expect(titles(await u.agent.get(`${API}/tasks?projectId=${projectId}`))).toEqual(['Ship release']);
    expect((await u.agent.get(`${API}/tasks?projectId=none`)).body.data.tasks).toHaveLength(4);
  });

  it('filters by due date range and by overdue', async () => {
    expect(titles(await u.agent.get(`${API}/tasks?dueFrom=${day(0)}&dueTo=${day(2)}`))).toEqual(['Ship release']);
    expect(titles(await u.agent.get(`${API}/tasks?overdue=true`))).toEqual(['Pay rent']);
  });

  it('sorts by priority by meaning (urgent first), not alphabetically', async () => {
    const res = await u.agent.get(`${API}/tasks?sortBy=priority`);
    const priorities = (res.body.data.tasks as { priority: string }[]).map((t) => t.priority);
    expect(priorities).toEqual(['urgent', 'high', 'medium', 'low', 'low']);
    const asc = await u.agent.get(`${API}/tasks?sortBy=priority&order=asc`);
    expect((asc.body.data.tasks as { priority: string }[])[0]!.priority).toBe('low');
  });

  it('sorts by status in workflow order', async () => {
    const res = await u.agent.get(`${API}/tasks?sortBy=status`);
    const statuses = (res.body.data.tasks as { status: string }[]).map((t) => t.status);
    expect(statuses[0]).toBe('todo');
    expect(statuses.at(-1)).toBe('completed');
  });

  it('sorts by due date with tasks lacking a due date last, in both directions', async () => {
    const asc = titles(await u.agent.get(`${API}/tasks?sortBy=dueDate&order=asc`));
    expect(asc.slice(0, 3)).toEqual(['Pay rent', 'Ship release', 'Buy milk']);
    expect(asc.slice(3).sort()).toEqual(['Plan trip', 'Read book']);
    const desc = titles(await u.agent.get(`${API}/tasks?sortBy=dueDate&order=desc`));
    expect(desc.slice(0, 3)).toEqual(['Buy milk', 'Ship release', 'Pay rent']);
  });

  it('paginates with stable totals', async () => {
    const p1 = await u.agent.get(`${API}/tasks?limit=2&page=1&sortBy=createdAt&order=asc`);
    const p3 = await u.agent.get(`${API}/tasks?limit=2&page=3&sortBy=createdAt&order=asc`);
    expect(p1.body.data.pagination).toEqual({ page: 1, limit: 2, total: 5, totalPages: 3 });
    expect(titles(p1)).toEqual(['Buy milk', 'Ship release']);
    expect(titles(p3)).toEqual(['Read book']);
  });

  it('rejects invalid query parameters', async () => {
    expect((await u.agent.get(`${API}/tasks?limit=1000`)).status).toBe(400);
    expect((await u.agent.get(`${API}/tasks?sortBy=password`)).status).toBe(400);
    expect((await u.agent.get(`${API}/tasks?status=weird`)).status).toBe(400);
  });
});

describe('stats and upcoming', () => {
  it('computes counts, overdue, due soon and completion rate for the caller only', async () => {
    const u = await signup();
    const other = await signup();
    await mk(other, { status: 'completed' });
    await mk(u, { status: 'todo', priority: 'high', dueDate: day(-2) });
    await mk(u, { status: 'in_progress', dueDate: day(2) });
    await mk(u, { status: 'completed', dueDate: day(-5) });
    await mk(u, { status: 'completed' });
    const archived = await mk(u, { status: 'todo' });
    await u.agent.patch(`${API}/tasks/${archived.id}`).send({ isArchived: true });

    const { stats } = (await u.agent.get(`${API}/tasks/stats`)).body.data;
    expect(stats.total).toBe(4);
    expect(stats.byStatus).toEqual({ todo: 1, in_progress: 1, completed: 2 });
    expect(stats.overdue).toBe(1); // the completed past-due task does not count
    expect(stats.dueSoon).toBe(1);
    expect(stats.completedLast7Days).toBe(2);
    expect(stats.completionRate).toBe(50);
    expect(stats.openByPriority.high).toBe(1);
  });

  it('returns zeros for a user with no tasks', async () => {
    const u = await signup();
    const { stats } = (await u.agent.get(`${API}/tasks/stats`)).body.data;
    expect(stats).toMatchObject({ total: 0, overdue: 0, completionRate: 0 });
  });

  it('returns overdue and upcoming lists, excluding completed and archived tasks', async () => {
    const u = await signup();
    await mk(u, { title: 'late', dueDate: day(-1) });
    await mk(u, { title: 'soon', dueDate: day(2) });
    await mk(u, { title: 'far', dueDate: day(30) });
    await mk(u, { title: 'done late', dueDate: day(-1), status: 'completed' });
    const res = await u.agent.get(`${API}/tasks/upcoming?days=7`);
    expect(res.body.data.overdue.map((t: { title: string }) => t.title)).toEqual(['late']);
    expect(res.body.data.upcoming.map((t: { title: string }) => t.title)).toEqual(['soon']);
  });
});

describe('projects', () => {
  it('supports CRUD scoped to the owner', async () => {
    const a = await signup();
    const b = await signup();
    const created = await a.agent.post(`${API}/projects`).send({ name: 'Work', color: '#112233' });
    expect(created.status).toBe(201);
    const id = created.body.data.project.id as string;

    expect((await a.agent.patch(`${API}/projects/${id}`).send({ name: 'Job' })).body.data.project.name).toBe('Job');
    expect((await b.agent.get(`${API}/projects/${id}`)).status).toBe(404);
    expect((await b.agent.patch(`${API}/projects/${id}`).send({ name: 'x' })).status).toBe(404);
    expect((await b.agent.delete(`${API}/projects/${id}`)).status).toBe(404);
    expect((await b.agent.get(`${API}/projects`)).body.data.projects).toEqual([]);
    expect((await a.agent.post(`${API}/projects`).send({ name: 'x', color: 'red' })).status).toBe(400);
  });

  it('reports open task counts and keeps tasks when a project is deleted', async () => {
    const u = await signup();
    const id = (await u.agent.post(`${API}/projects`).send({ name: 'P' })).body.data.project.id as string;
    const t = await mk(u, { projectId: id });
    await mk(u, { projectId: id, status: 'completed' });

    const list = (await u.agent.get(`${API}/projects`)).body.data.projects;
    expect(list[0].openTaskCount).toBe(1);

    expect((await u.agent.delete(`${API}/projects/${id}`)).status).toBe(200);
    const after = await u.agent.get(`${API}/tasks/${t.id}`);
    expect(after.status).toBe(200);
    expect(after.body.data.task.projectId).toBeNull();
  });
});
