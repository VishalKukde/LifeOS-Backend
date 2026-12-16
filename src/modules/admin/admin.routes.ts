import { Router } from 'express';
import { Types } from 'mongoose';
import { sendSuccess } from '../../common/response.js';
import { parseObjectId } from '../../common/object-id.js';
import { authenticate } from '../../middleware/authenticate.js';
import { requireAnyPermission, requirePermission } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validate.js';
import { PERMISSIONS } from '../roles/permissions.js';
import * as audit from './audit.service.js';
import * as v from './admin.validation.js';
import * as users from './admin.users.service.js';
import * as roles from './admin.roles.service.js';
import * as modules from './admin.modules.service.js';
import * as orders from './admin.orders.service.js';
import * as entitlements from './admin.entitlements.service.js';
import * as settings from './settings.service.js';
import { getOverview } from './admin.overview.service.js';
import { recordAudit } from './audit.service.js';

export const adminRouter = Router();
// Every admin route needs a signed-in, active account. Each route then names the permission it needs;
// roles alone never grant access.
adminRouter.use(authenticate);
const P = PERMISSIONS;
const oid = (id: unknown, what: string) => parseObjectId(id, what);

adminRouter.get('/overview', requireAnyPermission(...Object.values(P)), async (req, res) => {
  sendSuccess(res, await getOverview(req.auth!.permissions));
});

// Users
adminRouter.get('/users', requirePermission(P.USERS_READ), async (req, res) => {
  sendSuccess(res, await users.listUsers(v.userListQuery.parse(req.query)));
});
adminRouter.get('/users/:id', requirePermission(P.USERS_READ), async (req, res) => {
  sendSuccess(res, { user: await users.getUser(oid(req.params.id, 'User')) });
});
adminRouter.patch('/users/:id/status', requirePermission(P.USERS_MANAGE), validateBody(v.userStatusBody), async (req, res) => {
  const { status, reason } = req.body as { status: 'active' | 'suspended' | 'disabled'; reason: string };
  sendSuccess(res, { user: await users.setUserStatus(req, oid(req.params.id, 'User'), status, reason) }, 'Account status updated');
});
adminRouter.patch('/users/:id/access', requirePermission(P.ROLES_MANAGE), validateBody(v.userAccessBody), async (req, res) => {
  const { reason, ...change } = req.body as { role?: string; permissions?: string[]; reason: string };
  sendSuccess(res, { user: await users.setUserAccess(req, oid(req.params.id, 'User'), change, reason) }, 'Access updated');
});

// Roles and the permission catalogue
adminRouter.get('/roles', requireAnyPermission(P.USERS_READ, P.ROLES_MANAGE), async (_req, res) => {
  sendSuccess(res, { roles: await roles.listRoles(), permissions: Object.values(P) });
});
adminRouter.post('/roles', requirePermission(P.ROLES_MANAGE), validateBody(v.roleCreateBody), async (req, res) => {
  sendSuccess(res, { role: await roles.createRole(req, req.body) }, 'Role created', 201);
});
adminRouter.patch('/roles/:key', requirePermission(P.ROLES_MANAGE), validateBody(v.roleUpdateBody), async (req, res) => {
  sendSuccess(res, { role: await roles.updateRole(req, String(req.params.key), req.body) }, 'Role updated');
});
adminRouter.delete('/roles/:key', requirePermission(P.ROLES_MANAGE), async (req, res) => {
  await roles.deleteRole(req, String(req.params.key));
  sendSuccess(res, null, 'Role deleted');
});

// Modules and pricing
adminRouter.get('/modules', requirePermission(P.MODULES_MANAGE), async (_req, res) => {
  sendSuccess(res, { modules: await modules.listAllModules() });
});
adminRouter.post('/modules', requirePermission(P.MODULES_MANAGE), validateBody(v.moduleCreateBody), async (req, res) => {
  sendSuccess(res, { module: await modules.createModule(req, req.body) }, 'Module created', 201);
});
adminRouter.patch('/modules/:id', requirePermission(P.MODULES_MANAGE), validateBody(v.moduleUpdateBody), async (req, res) => {
  sendSuccess(res, { module: await modules.updateModule(req, oid(req.params.id, 'Module').toString(), req.body) }, 'Module updated');
});

// Orders (read-only)
adminRouter.get('/orders', requirePermission(P.ORDERS_READ), async (req, res) => {
  const q = v.orderListQuery.parse(req.query);
  sendSuccess(res, await orders.listOrders({ ...q, userId: q.userId ? new Types.ObjectId(q.userId) : undefined }));
});
adminRouter.get('/orders/:id', requirePermission(P.ORDERS_READ), async (req, res) => {
  sendSuccess(res, { order: await orders.getOrder(oid(req.params.id, 'Order')) });
});

// Entitlements
adminRouter.get('/entitlements', requirePermission(P.ENTITLEMENTS_MANAGE), async (req, res) => {
  const q = v.entitlementListQuery.parse(req.query);
  sendSuccess(
    res,
    await entitlements.listEntitlements({
      ...q,
      userId: q.userId ? new Types.ObjectId(q.userId) : undefined,
      moduleId: q.moduleId ? new Types.ObjectId(q.moduleId) : undefined,
    }),
  );
});
adminRouter.post('/entitlements/grant', requirePermission(P.ENTITLEMENTS_MANAGE), validateBody(v.grantBody), async (req, res) => {
  const b = req.body as { userId: string; moduleId: string; reason: string; expiresAt?: Date | null };
  const doc = await entitlements.grantAccess(req, {
    userId: new Types.ObjectId(b.userId),
    moduleId: new Types.ObjectId(b.moduleId),
    reason: b.reason,
    expiresAt: b.expiresAt,
  });
  sendSuccess(res, { entitlementId: doc.id }, 'Access granted', 201);
});
adminRouter.post('/entitlements/:id/revoke', requirePermission(P.ENTITLEMENTS_MANAGE), validateBody(v.revokeBody), async (req, res) => {
  const doc = await entitlements.revokeAccess(req, oid(req.params.id, 'Entitlement'), req.body.reason);
  sendSuccess(res, { entitlementId: doc.id }, 'Access revoked');
});

// Audit log (read-only; no write or delete routes exist)
adminRouter.get('/audit', requirePermission(P.AUDIT_READ), async (req, res) => {
  sendSuccess(res, await audit.listAudit(v.auditQuery.parse(req.query)));
});

// Platform settings
adminRouter.get('/settings', requirePermission(P.SETTINGS_MANAGE), async (_req, res) => {
  sendSuccess(res, { settings: await settings.getSettings() });
});
adminRouter.patch('/settings', requirePermission(P.SETTINGS_MANAGE), validateBody(v.settingsBody), async (req, res) => {
  const before = await settings.getSettings();
  const after = await settings.updateSettings(req.body);
  await recordAudit(req, { action: 'settings.updated', targetType: 'settings', targetId: 'platform', before, after });
  sendSuccess(res, { settings: after }, 'Settings updated');
});
