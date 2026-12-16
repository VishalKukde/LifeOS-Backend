import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { startTestDb, stopTestDb, syncIndexes } from './helpers/db.js';

let app: Express;
let User: typeof import('../src/modules/users/user.model.js').User;
let AuditLog: typeof import('../src/modules/admin/audit.model.js').AuditLog;
let CatalogueModule: typeof import('../src/modules/module-catalogue/module.model.js').CatalogueModule;
let Entitlement: typeof import('../src/modules/entitlements/entitlement.model.js').Entitlement;
let PERMISSIONS: typeof import('../src/modules/roles/permissions.js').PERMISSIONS;
let counter = 0;

const API = '/api/v1';
const PASSWORD = 'Sup3rSecret1';
const client = () => request.agent(app).set('X-Requested-With', 'lifeos');

interface Actor {
  agent: ReturnType<typeof client>;
  id: string;
  email: string;
}

/** Signs up through the real API, then sets role and permissions directly in the database. */
async function actor(role = 'user', permissions: string[] = []): Promise<Actor> {
  const agent = client();
  const email = `adm${++counter}@example.com`;
  const res = await agent.post(`${API}/auth/signup`).send({ name: 'Actor', email, password: PASSWORD });
  const id = res.body.data.user.id as string;
  if (role !== 'user' || permissions.length) await User.updateOne({ _id: id }, { $set: { role, permissions } });
  return { agent, id, email };
}

const P = () => PERMISSIONS;
const audit = (action: string, targetId?: string) => AuditLog.find({ action, ...(targetId && { targetId }) }).lean();
const moduleDoc = (slug: string) => CatalogueModule.findOne({ slug }).then((m) => m!);

beforeAll(async () => {
  await startTestDb();
  const { createApp } = await import('../src/app.js');
  ({ User } = await import('../src/modules/users/user.model.js'));
  ({ AuditLog } = await import('../src/modules/admin/audit.model.js'));
  ({ CatalogueModule } = await import('../src/modules/module-catalogue/module.model.js'));
  ({ Entitlement } = await import('../src/modules/entitlements/entitlement.model.js'));
  ({ PERMISSIONS } = await import('../src/modules/roles/permissions.js'));
  const { ensureSystemRoles } = await import('../src/modules/roles/role.service.js');
  const { ensureDefaultModules } = await import('../src/modules/module-catalogue/module.service.js');
  await syncIndexes();
  await ensureSystemRoles();
  await ensureDefaultModules();
  app = createApp();
});

afterAll(stopTestDb);

describe('permission boundaries', () => {
  const READ_ROUTES: [string, keyof typeof PERMISSIONS][] = [
    ['/admin/users', 'USERS_READ'],
    ['/admin/orders', 'ORDERS_READ'],
    ['/admin/entitlements', 'ENTITLEMENTS_MANAGE'],
    ['/admin/modules', 'MODULES_MANAGE'],
    ['/admin/audit', 'AUDIT_READ'],
    ['/admin/settings', 'SETTINGS_MANAGE'],
  ];

  it('rejects unauthenticated callers on every admin route', async () => {
    for (const [path] of [...READ_ROUTES, ['/admin/overview'], ['/admin/roles']] as [string][]) {
      expect((await request(app).get(`${API}${path}`)).status, path).toBe(401);
    }
  });

  it('rejects a plain user and an admin holding no permissions', async () => {
    const user = await actor();
    const bare = await actor('admin');
    for (const who of [user, bare]) {
      for (const [path] of [...READ_ROUTES, ['/admin/overview'], ['/admin/roles']] as [string][]) {
        expect((await who.agent.get(`${API}${path}`)).status, path).toBe(403);
      }
    }
  });

  it('a permission opens only its own routes', async () => {
    for (const [path, perm] of READ_ROUTES) {
      const holder = await actor('admin', [P()[perm]]);
      expect((await holder.agent.get(`${API}${path}`)).status, `${perm} -> ${path}`).toBe(200);
      for (const [other] of READ_ROUTES.filter(([p]) => p !== path)) {
        expect((await holder.agent.get(`${API}${other}`)).status, `${perm} must not open ${other}`).toBe(403);
      }
    }
  });

  it('reading users does not allow changing them', async () => {
    const reader = await actor('admin', [P().USERS_READ]);
    const target = await actor();
    const res = await reader.agent.patch(`${API}/admin/users/${target.id}/status`).send({ status: 'suspended', reason: 'testing' });
    expect(res.status).toBe(403);
    expect((await User.findById(target.id))!.status).toBe('active');
  });

  it('super admin passes every gate', async () => {
    const sa = await actor('super_admin');
    for (const [path] of READ_ROUTES) expect((await sa.agent.get(`${API}${path}`)).status, path).toBe(200);
  });

  it('the overview only reveals sections the caller may see', async () => {
    const holder = await actor('admin', [P().ORDERS_READ]);
    const data = (await holder.agent.get(`${API}/admin/overview`)).body.data;
    expect(data.orders).toBeDefined();
    expect(data.users).toBeUndefined();
    expect(data.audit).toBeUndefined();
  });
});

describe('user management', () => {
  it('suspends an account, ends its sessions at once, and audits it with the reason', async () => {
    const admin = await actor('admin', [P().USERS_MANAGE]);
    const target = await actor();
    expect((await target.agent.get(`${API}/auth/me`)).status).toBe(200);

    const res = await admin.agent.patch(`${API}/admin/users/${target.id}/status`).send({ status: 'suspended', reason: 'Chargeback review' });
    expect(res.status).toBe(200);
    expect(res.body.data.user.status).toBe('suspended');
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash/);

    expect((await target.agent.get(`${API}/auth/me`)).status).toBeGreaterThanOrEqual(401);
    const [entry] = await audit('user.status_changed', target.id);
    expect(entry).toMatchObject({ actorEmail: admin.email, reason: 'Chargeback review', before: { status: 'active' }, after: { status: 'suspended' } });
  });

  it('requires a reason', async () => {
    const admin = await actor('admin', [P().USERS_MANAGE]);
    const target = await actor();
    expect((await admin.agent.patch(`${API}/admin/users/${target.id}/status`).send({ status: 'suspended' })).status).toBe(400);
    expect((await admin.agent.patch(`${API}/admin/users/${target.id}/status`).send({ status: 'suspended', reason: ' ' })).status).toBe(400);
  });

  it('cannot change your own account', async () => {
    const admin = await actor('admin', [P().USERS_MANAGE, P().ROLES_MANAGE]);
    const status = await admin.agent.patch(`${API}/admin/users/${admin.id}/status`).send({ status: 'disabled', reason: 'oops' });
    expect(status.status).toBe(403);
    expect(status.body.code).toBe('SELF_MODIFICATION');
    const access = await admin.agent.patch(`${API}/admin/users/${admin.id}/access`).send({ permissions: [P().USERS_READ], reason: 'self' });
    expect(access.status).toBe(403);
  });

  it('cannot change a Super Admin, even as another Super Admin', async () => {
    const sa1 = await actor('super_admin');
    const sa2 = await actor('super_admin');
    const res = await sa1.agent.patch(`${API}/admin/users/${sa2.id}/status`).send({ status: 'suspended', reason: 'nope' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('PROTECTED_ACCOUNT');
  });

  it('lists users with search and never exposes password hashes', async () => {
    const admin = await actor('admin', [P().USERS_READ]);
    const t = await actor();
    const res = await admin.agent.get(`${API}/admin/users`).query({ search: t.email });
    expect(res.status).toBe(200);
    expect(res.body.data.users).toHaveLength(1);
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash/);
    // A regex metacharacter in search must not blow up or match everything.
    const weird = await admin.agent.get(`${API}/admin/users`).query({ search: '.*' });
    expect(weird.status).toBe(200);
    expect(weird.body.data.users).toHaveLength(0);
  });

  it('answers 404 for a malformed or unknown user id', async () => {
    const admin = await actor('admin', [P().USERS_READ]);
    expect((await admin.agent.get(`${API}/admin/users/not-an-id`)).status).toBe(404);
    expect((await admin.agent.get(`${API}/admin/users/${'a'.repeat(24)}`)).status).toBe(404);
  });
});

describe('role and permission changes (privilege escalation)', () => {
  it('an admin cannot hand out a permission they do not hold', async () => {
    const admin = await actor('admin', [P().ROLES_MANAGE]);
    const target = await actor();
    const res = await admin.agent.patch(`${API}/admin/users/${target.id}/access`).send({ permissions: [P().SETTINGS_MANAGE], reason: 'sneaky' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('PERMISSION_ESCALATION');
    expect((await User.findById(target.id))!.permissions).toEqual([]);
  });

  it('an admin can hand out permissions they hold, and it is audited', async () => {
    const admin = await actor('admin', [P().ROLES_MANAGE, P().USERS_READ]);
    const target = await actor('admin');
    const res = await admin.agent.patch(`${API}/admin/users/${target.id}/access`).send({ permissions: [P().USERS_READ], reason: 'Support rota' });
    expect(res.status).toBe(200);
    // The permission takes effect on the very next request.
    expect((await target.agent.get(`${API}/admin/users`)).status).toBe(200);
    const [entry] = await audit('user.access_changed', target.id);
    expect(entry).toMatchObject({ reason: 'Support rota', before: { role: 'admin', permissions: [] }, after: { permissions: [P().USERS_READ] } });
  });

  it('cannot remove a permission the caller lacks either', async () => {
    const admin = await actor('admin', [P().ROLES_MANAGE]);
    const target = await actor('admin', [P().AUDIT_READ]);
    const res = await admin.agent.patch(`${API}/admin/users/${target.id}/access`).send({ permissions: [], reason: 'strip' });
    expect(res.status).toBe(403);
  });

  it('nobody can assign Super Admin through the API', async () => {
    const sa = await actor('super_admin');
    const target = await actor();
    const res = await sa.agent.patch(`${API}/admin/users/${target.id}/access`).send({ role: 'super_admin', reason: 'promote' });
    expect(res.status).toBe(403);
    expect((await User.findById(target.id))!.role).toBe('user');
  });

  it('rejects unknown roles and permissions', async () => {
    const sa = await actor('super_admin');
    const target = await actor();
    expect((await sa.agent.patch(`${API}/admin/users/${target.id}/access`).send({ role: 'ghost', reason: 'x y z' })).status).toBe(400);
    expect((await sa.agent.patch(`${API}/admin/users/${target.id}/access`).send({ permissions: ['everything:all'], reason: 'x y z' })).status).toBe(400);
  });

  it('manages custom roles but never built-in ones', async () => {
    const sa = await actor('super_admin');
    const created = await sa.agent.post(`${API}/admin/roles`).send({ key: 'support', name: 'Support', permissions: [P().USERS_READ] });
    expect(created.status).toBe(201);
    expect((await sa.agent.post(`${API}/admin/roles`).send({ key: 'support', name: 'Dup', permissions: [] })).status).toBe(409);
    expect((await sa.agent.patch(`${API}/admin/roles/admin`).send({ permissions: [P().USERS_READ] })).status).toBe(403);
    expect((await sa.agent.delete(`${API}/admin/roles/super_admin`)).status).toBe(403);

    const target = await actor();
    expect((await sa.agent.patch(`${API}/admin/users/${target.id}/access`).send({ role: 'support', reason: 'Join support' })).status).toBe(200);
    expect((await sa.agent.delete(`${API}/admin/roles/support`)).status).toBe(409); // still in use
    await sa.agent.patch(`${API}/admin/users/${target.id}/access`).send({ role: 'user', reason: 'Leave support' });
    expect((await sa.agent.delete(`${API}/admin/roles/support`)).status).toBe(200);
    expect((await audit('role.deleted', 'support')).length).toBe(1);
  });

  it('an admin cannot create a role carrying permissions they lack', async () => {
    const admin = await actor('admin', [P().ROLES_MANAGE]);
    const res = await admin.agent.post(`${API}/admin/roles`).send({ key: 'power', name: 'Power', permissions: [P().SETTINGS_MANAGE] });
    expect(res.status).toBe(403);
  });
});

describe('module and pricing management', () => {
  it('sets a price in integer paise and records it as a pricing change', async () => {
    const admin = await actor('admin', [P().MODULES_MANAGE]);
    const m = await moduleDoc('expenses');
    const res = await admin.agent.patch(`${API}/admin/modules/${m.id}`).send({ priceMinor: 49900, isPurchasable: true, isPublished: true });
    expect(res.status).toBe(200);
    expect(res.body.data.module).toMatchObject({ priceMinor: 49900, isPurchasable: true });
    const [entry] = await audit('module.pricing_changed', m.id);
    expect(entry).toMatchObject({ before: { priceMinor: null }, after: { priceMinor: 49900 } });
  });

  it('rejects fractional, negative and string prices', async () => {
    const admin = await actor('admin', [P().MODULES_MANAGE]);
    const m = await moduleDoc('fitness');
    for (const priceMinor of [499.5, -1, '499']) {
      expect((await admin.agent.patch(`${API}/admin/modules/${m.id}`).send({ priceMinor })).status).toBe(400);
    }
    expect((await moduleDoc('fitness')).priceMinor).toBeNull();
  });

  it('refuses to make a module purchasable without a price', async () => {
    const admin = await actor('admin', [P().MODULES_MANAGE]);
    const m = await moduleDoc('habits');
    const res = await admin.agent.patch(`${API}/admin/modules/${m.id}`).send({ isPurchasable: true });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_MODULE');
  });

  it('protects the module every user receives by default', async () => {
    const admin = await actor('admin', [P().MODULES_MANAGE]);
    const tasks = await moduleDoc('tasks');
    expect((await admin.agent.patch(`${API}/admin/modules/${tasks.id}`).send({ isPublished: false })).status).toBe(400);
    expect((await admin.agent.patch(`${API}/admin/modules/${tasks.id}`).send({ isPurchasable: true, priceMinor: 100 })).status).toBe(400);
  });

  it('ignores attempts to change slug or default-inclusion', async () => {
    const admin = await actor('admin', [P().MODULES_MANAGE]);
    const m = await moduleDoc('goals');
    const res = await admin.agent.patch(`${API}/admin/modules/${m.id}`).send({ slug: 'renamed', includedByDefault: true });
    expect(res.status).toBe(400);
    const after = await moduleDoc('goals');
    expect(after.slug).toBe('goals');
    expect(after.includedByDefault).toBe(false);
  });

  it('creates and deactivates a module', async () => {
    const admin = await actor('admin', [P().MODULES_MANAGE]);
    const created = await admin.agent.post(`${API}/admin/modules`).send({ slug: 'reading', name: 'Reading', description: 'Track books' });
    expect(created.status).toBe(201);
    expect(created.body.data.module).toMatchObject({ isPublished: false, isPurchasable: false, includedByDefault: false });
    expect((await admin.agent.post(`${API}/admin/modules`).send({ slug: 'reading', name: 'Again', description: 'dup' })).status).toBe(409);
    const id = created.body.data.module.id as string;
    expect((await admin.agent.patch(`${API}/admin/modules/${id}`).send({ isPublished: true })).status).toBe(200);
    expect((await admin.agent.patch(`${API}/admin/modules/${id}`).send({ isPublished: false })).status).toBe(200);
    expect((await audit('module.created', id)).length).toBe(1);
  });
});

describe('entitlement grants and revocations', () => {
  it('grants access with a reason, which unlocks the module and is audited', async () => {
    const admin = await actor('admin', [P().ENTITLEMENTS_MANAGE]);
    const user = await actor();
    const m = await moduleDoc('learning');
    expect((await user.agent.get(`${API}/modules/learning/access`)).status).toBe(403);

    const res = await admin.agent.post(`${API}/admin/entitlements/grant`).send({ userId: user.id, moduleId: m.id, reason: 'Beta tester' });
    expect(res.status).toBe(201);
    expect((await user.agent.get(`${API}/modules/learning/access`)).status).toBe(200);

    const ent = await Entitlement.findOne({ userId: user.id, moduleId: m._id });
    expect(ent).toMatchObject({ source: 'admin_grant', status: 'active' });
    expect(String(ent!.grantedBy)).toBe(admin.id);
    const [entry] = await audit('entitlement.granted', ent!.id);
    expect(entry).toMatchObject({ actorEmail: admin.email, reason: 'Beta tester' });
  });

  it('requires a reason and a future expiry', async () => {
    const admin = await actor('admin', [P().ENTITLEMENTS_MANAGE]);
    const user = await actor();
    const m = await moduleDoc('journal');
    expect((await admin.agent.post(`${API}/admin/entitlements/grant`).send({ userId: user.id, moduleId: m.id })).status).toBe(400);
    const past = new Date(Date.now() - 86_400_000).toISOString();
    const res = await admin.agent.post(`${API}/admin/entitlements/grant`).send({ userId: user.id, moduleId: m.id, reason: 'expired?', expiresAt: past });
    expect(res.status).toBe(400);
    expect(await Entitlement.countDocuments({ userId: user.id, moduleId: m._id })).toBe(0);
  });

  it('does not double-grant, and rejects unknown users or modules', async () => {
    const admin = await actor('admin', [P().ENTITLEMENTS_MANAGE]);
    const user = await actor();
    const m = await moduleDoc('tasks'); // every user already holds this
    const dup = await admin.agent.post(`${API}/admin/entitlements/grant`).send({ userId: user.id, moduleId: m.id, reason: 'again' });
    expect(dup.status).toBe(409);
    const ghost = 'b'.repeat(24);
    expect((await admin.agent.post(`${API}/admin/entitlements/grant`).send({ userId: ghost, moduleId: m.id, reason: 'who' })).status).toBe(404);
    expect((await admin.agent.post(`${API}/admin/entitlements/grant`).send({ userId: user.id, moduleId: ghost, reason: 'what' })).status).toBe(404);
  });

  it('revokes access immediately and audits the before/after', async () => {
    const admin = await actor('admin', [P().ENTITLEMENTS_MANAGE]);
    const user = await actor();
    const m = await moduleDoc('investments');
    await admin.agent.post(`${API}/admin/entitlements/grant`).send({ userId: user.id, moduleId: m.id, reason: 'Trial' });
    const ent = (await Entitlement.findOne({ userId: user.id, moduleId: m._id }))!;
    expect((await user.agent.get(`${API}/modules/investments/access`)).status).toBe(200);

    expect((await admin.agent.post(`${API}/admin/entitlements/${ent.id}/revoke`).send({})).status).toBe(400); // reason required
    expect((await admin.agent.post(`${API}/admin/entitlements/${ent.id}/revoke`).send({ reason: 'Trial over' })).status).toBe(200);
    expect((await user.agent.get(`${API}/modules/investments/access`)).status).toBe(403);
    expect((await admin.agent.post(`${API}/admin/entitlements/${ent.id}/revoke`).send({ reason: 'twice' })).status).toBe(409);

    const [entry] = await audit('entitlement.revoked', ent.id);
    expect(entry).toMatchObject({ reason: 'Trial over', before: { entitlement: { status: 'active' } }, after: { entitlement: { status: 'revoked' } } });
  });

  it('a plain user cannot grant themselves access', async () => {
    const user = await actor();
    const m = await moduleDoc('expenses');
    const res = await user.agent.post(`${API}/admin/entitlements/grant`).send({ userId: user.id, moduleId: m.id, reason: 'please' });
    expect(res.status).toBe(403);
  });
});

describe('orders (read-only)', () => {
  it('lists orders for a permitted admin and offers no way to change them', async () => {
    const admin = await actor('admin', [P().ORDERS_READ]);
    const list = await admin.agent.get(`${API}/admin/orders`);
    expect(list.status).toBe(200);
    expect(Array.isArray(list.body.data.orders)).toBe(true);
    expect((await admin.agent.post(`${API}/admin/orders`).send({})).status).toBe(404);
    expect((await admin.agent.patch(`${API}/admin/orders/${'c'.repeat(24)}`).send({ status: 'paid' })).status).toBe(404);
    expect((await admin.agent.get(`${API}/admin/orders/${'c'.repeat(24)}`)).status).toBe(404);
  });
});

describe('audit log', () => {
  it('is readable only with audit:read and lists newest first with filters', async () => {
    const reader = await actor('admin', [P().AUDIT_READ]);
    const res = await reader.agent.get(`${API}/admin/audit`).query({ action: 'entitlement.granted' });
    expect(res.status).toBe(200);
    expect(res.body.data.entries.length).toBeGreaterThan(0);
    expect(res.body.data.entries.every((e: { action: string }) => e.action === 'entitlement.granted')).toBe(true);
    const nobody = await actor('admin', [P().USERS_READ]);
    expect((await nobody.agent.get(`${API}/admin/audit`)).status).toBe(403);
  });

  it('cannot be edited or deleted', async () => {
    await expect(AuditLog.updateOne({}, { $set: { reason: 'tampered' } })).rejects.toThrow(/immutable/);
    await expect(AuditLog.deleteMany({})).rejects.toThrow(/immutable/);
    await expect(AuditLog.findOneAndUpdate({}, { $set: { reason: 'x' } })).rejects.toThrow(/immutable/);
    const sa = await actor('super_admin');
    expect((await sa.agent.delete(`${API}/admin/audit`)).status).toBe(404);
    expect((await sa.agent.patch(`${API}/admin/audit/${'d'.repeat(24)}`).send({})).status).toBe(404);
  });

  it('strips secrets from recorded values', async () => {
    const { sanitize } = await import('../src/modules/admin/audit.service.js');
    const clean = sanitize({ a: 1, passwordHash: 'x', nested: { token: 't', razorpay_signature: 's', keep: 'ok' }, list: [{ secret: 'z', n: 2 }] });
    expect(clean).toEqual({ a: 1, nested: { keep: 'ok' }, list: [{ n: 2 }] });
  });

  it('no recorded audit entry contains a password hash', async () => {
    const dump = JSON.stringify(await AuditLog.find().lean());
    expect(dump).not.toMatch(/passwordHash|\$2[aby]\$/);
  });
});

describe('platform settings', () => {
  it('can close sign-ups, which the signup endpoint then enforces', async () => {
    const admin = await actor('admin', [P().SETTINGS_MANAGE]);
    expect((await admin.agent.patch(`${API}/admin/settings`).send({ signupEnabled: false })).status).toBe(200);
    const blocked = await client().post(`${API}/auth/signup`).send({ name: 'Late', email: 'late@example.com', password: PASSWORD });
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('SIGNUP_DISABLED');
    await admin.agent.patch(`${API}/admin/settings`).send({ signupEnabled: true });
    const ok = await client().post(`${API}/auth/signup`).send({ name: 'Late', email: 'late@example.com', password: PASSWORD });
    expect(ok.status).toBe(201);
    expect((await audit('settings.updated')).length).toBe(2);
  });

  it('rejects unknown setting keys and non-admins', async () => {
    const admin = await actor('admin', [P().SETTINGS_MANAGE]);
    expect((await admin.agent.patch(`${API}/admin/settings`).send({ taxRate: 1800 })).status).toBe(400);
    const user = await actor();
    expect((await user.agent.patch(`${API}/admin/settings`).send({ signupEnabled: false })).status).toBe(403);
  });
});

describe('csrf on admin writes', () => {
  it('refuses state changes without the required header', async () => {
    const sa = await actor('super_admin');
    const target = await actor();
    // Same session cookies, but no X-Requested-With header.
    const bare = request.agent(app);
    const login = await bare.post(`${API}/auth/login`).set('X-Requested-With', 'lifeos').send({ email: sa.email, password: PASSWORD });
    expect(login.status).toBe(200);
    const res = await bare.patch(`${API}/admin/users/${target.id}/status`).send({ status: 'suspended', reason: 'csrf test' });
    expect(res.status).toBe(403);
    expect((await User.findById(target.id))!.status).toBe('active');
  });
});
