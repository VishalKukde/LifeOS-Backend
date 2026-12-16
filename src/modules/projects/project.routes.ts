import { Router } from 'express';
import type { Types } from 'mongoose';
import { sendSuccess } from '../../common/response.js';
import { parseObjectId } from '../../common/object-id.js';
import { authenticate } from '../../middleware/authenticate.js';
import { requireModuleAccess } from '../../middleware/module-access.js';
import { validateBody } from '../../middleware/validate.js';
import * as service from './project.service.js';
import { createProjectSchema, updateProjectSchema } from './project.validation.js';

export const projectRouter = Router();

// Projects belong to the Task Tracker module, so its entitlement is required.
projectRouter.use(authenticate, requireModuleAccess('tasks'));

const owner = (req: { auth?: { user: { _id: Types.ObjectId } } }) => req.auth!.user._id;

projectRouter.post('/', validateBody(createProjectSchema), async (req, res) => {
  const project = await service.createProject(owner(req), req.body);
  sendSuccess(res, { project: service.toPublicProject(project) }, 'Project created', 201);
});

projectRouter.get('/', async (req, res) => {
  const includeArchived = req.query.archived === 'true';
  sendSuccess(res, { projects: await service.listProjects(owner(req), includeArchived) });
});

projectRouter.get('/:id', async (req, res) => {
  const project = await service.getProject(owner(req), parseObjectId(req.params.id, 'Project'));
  sendSuccess(res, { project: service.toPublicProject(project) });
});

projectRouter.patch('/:id', validateBody(updateProjectSchema), async (req, res) => {
  const project = await service.updateProject(owner(req), parseObjectId(req.params.id, 'Project'), req.body);
  sendSuccess(res, { project: service.toPublicProject(project) }, 'Project updated');
});

projectRouter.delete('/:id', async (req, res) => {
  await service.deleteProject(owner(req), parseObjectId(req.params.id, 'Project'));
  sendSuccess(res, null, 'Project deleted');
});
