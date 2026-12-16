import { Router } from 'express';
import { sendSuccess } from '../../common/response.js';
import { parseObjectId } from '../../common/object-id.js';
import { authenticate } from '../../middleware/authenticate.js';
import { requireModuleAccess } from '../../middleware/module-access.js';
import { validateBody } from '../../middleware/validate.js';
import * as service from './task.service.js';
import {
  createTaskSchema,
  listQuerySchema,
  statusSchema,
  updateTaskSchema,
  upcomingQuerySchema,
} from './task.validation.js';

export const taskRouter = Router();

// Authentication, then an active Task Tracker entitlement, for every route below.
taskRouter.use(authenticate, requireModuleAccess('tasks'));

const owner = (req: { auth?: { user: { _id: import('mongoose').Types.ObjectId } } }) => req.auth!.user._id;

taskRouter.post('/', validateBody(createTaskSchema), async (req, res) => {
  sendSuccess(res, { task: await service.createTask(owner(req), req.body) }, 'Task created', 201);
});

taskRouter.get('/', async (req, res) => {
  sendSuccess(res, await service.listTasks(owner(req), listQuerySchema.parse(req.query)));
});

// Fixed paths must be registered before "/:id".
taskRouter.get('/stats', async (req, res) => {
  sendSuccess(res, { stats: await service.getStats(owner(req)) });
});

taskRouter.get('/upcoming', async (req, res) => {
  const { days, limit } = upcomingQuerySchema.parse(req.query);
  sendSuccess(res, await service.getUpcoming(owner(req), days, limit));
});

taskRouter.get('/:id', async (req, res) => {
  sendSuccess(res, { task: await service.getTask(owner(req), parseObjectId(req.params.id, 'Task')) });
});

taskRouter.patch('/:id', validateBody(updateTaskSchema), async (req, res) => {
  const task = await service.updateTask(owner(req), parseObjectId(req.params.id, 'Task'), req.body);
  sendSuccess(res, { task }, 'Task updated');
});

taskRouter.patch('/:id/status', validateBody(statusSchema), async (req, res) => {
  const task = await service.setTaskStatus(owner(req), parseObjectId(req.params.id, 'Task'), req.body.status);
  sendSuccess(res, { task }, 'Status updated');
});

taskRouter.delete('/:id', async (req, res) => {
  await service.deleteTask(owner(req), parseObjectId(req.params.id, 'Task'));
  sendSuccess(res, null, 'Task deleted');
});
