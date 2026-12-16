import { Router } from 'express';
import { healthRouter } from './health.routes.js';
import { authRouter } from '../modules/auth/auth.routes.js';
import { moduleRouter } from '../modules/module-catalogue/module.routes.js';
import { meRouter } from '../modules/entitlements/entitlement.routes.js';
import { taskRouter } from '../modules/tasks/task.routes.js';
import { projectRouter } from '../modules/projects/project.routes.js';
import { orderRouter } from '../modules/orders/order.routes.js';
import { paymentRouter } from '../modules/payments/payment.routes.js';
import { adminRouter } from '../modules/admin/admin.routes.js';
import { csrfProtection } from '../middleware/csrf.js';

export const apiRouter = Router();

apiRouter.use(healthRouter);
// Applies to every state-changing route mounted below.
apiRouter.use(csrfProtection);
apiRouter.use('/auth', authRouter);
apiRouter.use('/modules', moduleRouter);
apiRouter.use('/me', meRouter);
apiRouter.use('/tasks', taskRouter);
apiRouter.use('/projects', projectRouter);
apiRouter.use('/orders', orderRouter);
apiRouter.use('/payments', paymentRouter);
apiRouter.use('/admin', adminRouter);
// Further domain routers (orders, payments, admin, ...) are mounted here in later phases.
