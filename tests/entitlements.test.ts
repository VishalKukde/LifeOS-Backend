import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { startTestDb, stopTestDb, syncIndexes } from './helpers/db.js';

let app: Express;
let CatalogueModule: typeof import('../src/modules/module-catalogue/module.model.js').CatalogueModule;
let Entitlement: typeof import('../src/modules/entitlements/entitlement.model.js').Entitlement;
let User: typeof import('../src/modules/users/user.model.js').User;
let counter = 0;

const API = '/api/v1';
const PASSWORD = 'Sup3rSecret1';
const client = () => request.agent(app).set('X-Requested-With', 'lifeos');

async function signup() {
  const agent = client();
  const email = `ent${++counter}@example.com`;
  const res = await agent.post(`${API}/auth/signup`).send({ name: 'E', email, password: PASSWORD });
  return { agent, email, userId: res.body.data.user.id as string };
}

const moduleId = async (slug: string) => (await CatalogueModule.findOne({ slug }))!._id;

async function grant(userId: string, slug: string, patch: Record<string, unknown> = {}) {
  return Entitlement.findOneAndUpdate(
    { userId, moduleId: await moduleId(slug) },
    { $set: { source: 'admin_grant', status: 'active', startsAt: new Date(Date.now() - 1000), expiresAt: null, ...patch } },
    { upsert: true, returnDocument: 'after' },
  );
}

beforeAll(async () => {
  await startTestDb();
  const { createApp } = await import('../src/app.js');
  ({ CatalogueModule } = await import('../src/modules/module-catalogue/module.model.js'));
  ({ Entitlement } = await import('../src/modules/entitlements/entitlement.model.js'));
  ({ User } = await import('../src/modules/users/user.model.js'));
  const { ensureSystemRoles } = await import('../src/modules/roles/role.service.js');
  const { ensureDefaultModules } = await import('../src/modules/module-catalogue/module.service.js');
  await syncIndexes();
  await ensureSystemRoles();
  await ensureDefaultModules();
  app = createApp();
});

afterAll(stopTestDb);

describe('catalogue', () => {
  it('is public and lists published modules in order, Task Tracker first', async () => {
    const res = await request(app).get(`${API}/modules`);
    expect(res.status).toBe(200);
    const modules = res.body.data.modules as { slug: string }[];
    expect(modules[0]?.slug).toBe('tasks');
    expect(modules.map((m) => m.slug)).toEqual(
      expect.arrayContaining(['tasks', 'expenses', 'fitness', 'investments', 'habits', 'goals', 'learning', 'journal']),
    );
  });

  it('does not invent prices: future modules have no price and are not purchasable', async () => {
    const res = await request(app).get(`${API}/modules`);
    for (const m of res.body.data.modules as { slug: string; priceMinor: number | null; isPurchasable: boolean }[]) {
      expect(m.priceMinor).toBeNull();
      expect(m.isPurchasable).toBe(false);
    }
  });

  it('hides unpublished modules from list and detail', async () => {
    await CatalogueModule.create({ slug: 'secret', name: 'Secret', description: 'x', isPublished: false });
    const list = await request(app).get(`${API}/modules`);
    expect((list.body.data.modules as { slug: string }[]).some((m) => m.slug === 'secret')).toBe(false);
    expect((await request(app).get(`${API}/modules/secret`)).status).toBe(404);
  });

  it('returns a module by slug and 404 for unknown', async () => {
    expect((await request(app).get(`${API}/modules/tasks`)).body.data.module.name).toBe('Task Tracker');
    expect((await request(app).get(`${API}/modules/nope`)).status).toBe(404);
  });

  it('seeding is idempotent and never overwrites admin edits', async () => {
    const { ensureDefaultModules } = await import('../src/modules/module-catalogue/module.service.js');
    await CatalogueModule.updateOne({ slug: 'expenses' }, { priceMinor: 49900, isPurchasable: true });
    await ensureDefaultModules();
    const m = await CatalogueModule.findOne({ slug: 'expenses' });
    expect(m?.priceMinor).toBe(49900);
    expect(await CatalogueModule.countDocuments({ slug: 'expenses' })).toBe(1);
    await CatalogueModule.updateOne({ slug: 'expenses' }, { priceMinor: null, isPurchasable: false });
  });

  it('refuses a purchasable module without a price, and non-integer prices', async () => {
    await expect(CatalogueModule.create({ slug: 'bad1', name: 'B', description: 'x', isPurchasable: true })).rejects.toThrow();
    await expect(CatalogueModule.create({ slug: 'bad2', name: 'B', description: 'x', priceMinor: 10.5 })).rejects.toThrow();
  });
});

describe('default entitlement', () => {
  it('gives a new user an active Task Tracker entitlement as a database record', async () => {
    const { userId } = await signup();
    const records = await Entitlement.find({ userId });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ source: 'default', status: 'active' });
    expect(records[0]!.moduleId.toString()).toBe((await moduleId('tasks')).toString());
  });

  it('shows Task Tracker as active and every other module as locked', async () => {
    const { agent } = await signup();
    const res = await agent.get(`${API}/me/modules`);
    const views = res.body.data.modules as { module: { slug: string }; access: { state: string; source: string | null } }[];
    const tasks = views.find((v) => v.module.slug === 'tasks')!;
    expect(tasks.access).toMatchObject({ state: 'active', source: 'default' });
    for (const v of views.filter((v) => v.module.slug !== 'tasks')) {
      expect(v.access.state).toBe('locked');
    }
  });

  it('lists only the caller\'s own entitlements', async () => {
    const a = await signup();
    const b = await signup();
    await grant(b.userId, 'fitness');
    const res = await a.agent.get(`${API}/me/entitlements`);
    expect(res.body.data.entitlements).toHaveLength(1);
    expect(res.body.data.entitlements[0].module.slug).toBe('tasks');
  });

  it('requires authentication', async () => {
    expect((await client().get(`${API}/me/modules`)).status).toBe(401);
    expect((await client().get(`${API}/me/entitlements`)).status).toBe(401);
  });
});

describe('module access enforcement (direct API calls)', () => {
  it('rejects unauthenticated requests', async () => {
    expect((await client().get(`${API}/modules/tasks/access`)).status).toBe(401);
  });

  it('allows the default module and blocks every locked one', async () => {
    const { agent } = await signup();
    expect((await agent.get(`${API}/modules/tasks/access`)).status).toBe(200);
    for (const slug of ['expenses', 'fitness', 'investments', 'habits', 'goals', 'learning', 'journal']) {
      const res = await agent.get(`${API}/modules/${slug}/access`);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('MODULE_LOCKED');
    }
  });

  it('returns 404 for an unknown module', async () => {
    const { agent } = await signup();
    expect((await agent.get(`${API}/modules/unknown/access`)).status).toBe(404);
  });

  it('a Super Admin role does not bypass entitlements', async () => {
    const { agent, email } = await signup();
    await User.updateOne({ email }, { role: 'super_admin' });
    expect((await agent.get(`${API}/modules/expenses/access`)).status).toBe(403);
  });

  it('an active admin grant unlocks the module', async () => {
    const { agent, userId } = await signup();
    await grant(userId, 'expenses');
    expect((await agent.get(`${API}/modules/expenses/access`)).status).toBe(200);
  });

  it.each(['revoked', 'expired', 'pending'])('a %s entitlement does not grant access', async (status) => {
    const { agent, userId } = await signup();
    await grant(userId, 'goals', { status });
    const res = await agent.get(`${API}/modules/goals/access`);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('MODULE_LOCKED');
  });

  it('respects expiry and start dates even when status is still "active"', async () => {
    const { agent, userId } = await signup();
    await grant(userId, 'habits', { expiresAt: new Date(Date.now() - 1000) });
    expect((await agent.get(`${API}/modules/habits/access`)).status).toBe(403);

    await grant(userId, 'habits', { expiresAt: new Date(Date.now() + 60_000) });
    expect((await agent.get(`${API}/modules/habits/access`)).status).toBe(200);

    await grant(userId, 'habits', { startsAt: new Date(Date.now() + 60_000), expiresAt: null });
    expect((await agent.get(`${API}/modules/habits/access`)).status).toBe(403);
  });

  it('blocks access to an unpublished module even with an entitlement', async () => {
    const { agent, userId } = await signup();
    await grant(userId, 'learning');
    await CatalogueModule.updateOne({ slug: 'learning' }, { isPublished: false });
    const res = await agent.get(`${API}/modules/learning/access`);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('MODULE_UNAVAILABLE');
    await CatalogueModule.updateOne({ slug: 'learning' }, { isPublished: true });
  });

  it('one user\'s entitlement does not unlock the module for another', async () => {
    const a = await signup();
    const b = await signup();
    await grant(a.userId, 'journal');
    expect((await a.agent.get(`${API}/modules/journal/access`)).status).toBe(200);
    expect((await b.agent.get(`${API}/modules/journal/access`)).status).toBe(403);
  });

  it('reports revoked/expired states in the user module view', async () => {
    const { agent, userId } = await signup();
    await grant(userId, 'fitness', { status: 'revoked' });
    const res = await agent.get(`${API}/me/modules`);
    const fitness = (res.body.data.modules as { module: { slug: string }; access: { state: string } }[]).find(
      (v) => v.module.slug === 'fitness',
    )!;
    expect(fitness.access.state).toBe('revoked');
  });
});
