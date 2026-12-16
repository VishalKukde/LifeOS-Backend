import { Router } from 'express';
import { sendSuccess } from '../../common/response.js';
import { authenticate } from '../../middleware/authenticate.js';
import { getUserModuleViews, listUserEntitlements, resolveAccess } from './entitlement.service.js';
import { toPublicModule } from '../module-catalogue/module.service.js';

export const meRouter = Router();
meRouter.use(authenticate);

// Every published module with the caller's access state. Scoped to the authenticated user.
meRouter.get('/modules', async (req, res) => {
  const items = await getUserModuleViews(req.auth!.user._id);
  sendSuccess(res, { modules: items });
});

// The caller's raw entitlement records.
meRouter.get('/entitlements', async (req, res) => {
  const entitlements = await listUserEntitlements(req.auth!.user._id);
  sendSuccess(res, {
    entitlements: entitlements.map(({ entitlement: e, module }) => ({
      id: e.id,
      module: toPublicModule(module),
      source: e.source,
      status: e.status,
      startsAt: e.startsAt,
      expiresAt: e.expiresAt ?? null,
      access: resolveAccess(e),
    })),
  });
});
