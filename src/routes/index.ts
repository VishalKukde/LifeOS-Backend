import { Router } from 'express';
import { healthRouter } from './health.routes.js';

export const apiRouter = Router();

apiRouter.use(healthRouter);
// Domain routers (auth, tasks, ...) are mounted here in later phases.
