import { Router } from 'express';
import { z } from 'zod';
import { sendSuccess } from '../../common/response.js';
import { parseObjectId } from '../../common/object-id.js';
import { authenticate } from '../../middleware/authenticate.js';
import { paymentLimiter } from '../../middleware/rate-limit.js';
import { validateBody } from '../../middleware/validate.js';
import { createOrder, getOrderView, listOrderViews, toPublicOrder } from './order.service.js';

export const orderRouter = Router();
orderRouter.use(authenticate);

// The client names only the module. Price, tax and total are computed on the server.
const createOrderSchema = z.object({ moduleSlug: z.string().trim().min(1).max(80) });

orderRouter.post('/', paymentLimiter, validateBody(createOrderSchema), async (req, res) => {
  const order = await createOrder(req.auth!.user._id, req.body.moduleSlug);
  sendSuccess(res, { order: toPublicOrder(order) }, 'Order created', 201);
});

orderRouter.get('/', async (req, res) => {
  sendSuccess(res, { orders: await listOrderViews(req.auth!.user._id) });
});

orderRouter.get('/:orderId', async (req, res) => {
  const order = await getOrderView(req.auth!.user._id, parseObjectId(req.params.orderId, 'Order'));
  sendSuccess(res, { order });
});
