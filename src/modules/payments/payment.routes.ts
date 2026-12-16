import { Router } from 'express';
import { z } from 'zod';
import { sendSuccess } from '../../common/response.js';
import { parseObjectId } from '../../common/object-id.js';
import { authenticate } from '../../middleware/authenticate.js';
import { paymentLimiter } from '../../middleware/rate-limit.js';
import { validateBody } from '../../middleware/validate.js';
import * as service from './payment.service.js';

export const paymentRouter = Router();
paymentRouter.use(authenticate);

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const orderIdSchema = z.object({ orderId: objectId });
const verifySchema = z.object({
  razorpay_order_id: z.string().min(1).max(100),
  razorpay_payment_id: z.string().min(1).max(100),
  razorpay_signature: z.string().min(1).max(200),
});

// The webhook route is mounted in app.ts with a raw body parser, ahead of JSON parsing.

paymentRouter.post('/razorpay/create-order', paymentLimiter, validateBody(orderIdSchema), async (req, res) => {
  const details = await service.createGatewayOrder(req.auth!.user, parseObjectId(req.body.orderId, 'Order'));
  sendSuccess(res, details);
});

paymentRouter.post('/razorpay/verify', paymentLimiter, validateBody(verifySchema), async (req, res) => {
  sendSuccess(res, await service.verifyCheckoutPayment(req.auth!.user, req.body), 'Payment processed');
});

// Lets a user (or the pending page) settle an order whose outcome is unknown.
paymentRouter.post('/razorpay/reconcile', paymentLimiter, validateBody(orderIdSchema), async (req, res) => {
  const order = await service.reconcileForUser(req.auth!.user._id, parseObjectId(req.body.orderId, 'Order'));
  sendSuccess(res, { order }, 'Status refreshed');
});

paymentRouter.get('/:paymentId/status', async (req, res) => {
  sendSuccess(res, await service.getPaymentStatus(req.auth!.user._id, parseObjectId(req.params.paymentId, 'Payment')));
});
