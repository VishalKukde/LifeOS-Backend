import { Router } from 'express';
import { sendSuccess } from '../../common/response.js';
import { authenticate } from '../../middleware/authenticate.js';
import { requireModuleAccess } from '../../middleware/module-access.js';
import { getPublishedModuleOrThrow, listPublishedModules, toPublicModule } from './module.service.js';

export const moduleRouter = Router();

// Public catalogue: published modules only. No user data.
moduleRouter.get('/', async (_req, res) => {
  const modules = await listPublishedModules();
  sendSuccess(res, { modules: modules.map(toPublicModule) });
});

moduleRouter.get('/:slug', async (req, res) => {
  const module = await getPublishedModuleOrThrow(String(req.params.slug));
  sendSuccess(res, { module: toPublicModule(module) });
});

// Succeeds only with an active entitlement. Frontends use it to gate module pages; it also
// demonstrates the guard that every module's own API routes use.
moduleRouter.get(
  '/:slug/access',
  authenticate,
  requireModuleAccess((req) => String(req.params.slug)),
  (_req, res) => sendSuccess(res, { access: true }),
);
