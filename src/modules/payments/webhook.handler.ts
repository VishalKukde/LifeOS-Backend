import { createHash } from 'node:crypto';
import type { RequestHandler } from 'express';
import { logger } from '../../config/logger.js';
import { Order } from '../orders/order.model.js';
import { WebhookEvent } from './payment.model.js';
import { getGateway, type GatewayPayment } from './razorpay.client.js';
import { applyOrderOutcome, recordGatewayPayment } from './payment.service.js';
import { verifyWebhookSignature } from './signature.js';

interface WebhookBody {
  event?: string;
  payload?: {
    payment?: { entity?: GatewayPayment & { amount_refunded?: number } };
    refund?: { entity?: { payment_id?: string } };
  };
}

async function processEvent(body: WebhookBody): Promise<void> {
  const type = body.event ?? '';

  if (type === 'refund.processed' || type === 'refund.created') {
    // Take refund amounts from the gateway rather than from the event body.
    const paymentId = body.payload?.refund?.entity?.payment_id ?? body.payload?.payment?.entity?.id;
    if (!paymentId) return;
    const gp = await getGateway().fetchPayment(paymentId);
    const order = await Order.findOne({ razorpayOrderId: gp.order_id });
    if (!order) return;
    await applyOrderOutcome(order, await recordGatewayPayment(order, gp, 'webhook'));
    return;
  }

  if (!['payment.captured', 'payment.authorized', 'payment.failed', 'order.paid'].includes(type)) return;

  const entity = body.payload?.payment?.entity;
  if (!entity?.order_id) return;
  const order = await Order.findOne({ razorpayOrderId: entity.order_id });
  if (!order) {
    logger.info({ type }, 'Webhook for an unknown order ignored');
    return;
  }
  // `order.paid` also carries the payment entity; its status is "captured".
  await applyOrderOutcome(order, await recordGatewayPayment(order, entity, 'webhook'));
}

/**
 * POST /payments/razorpay/webhook. Mounted with a raw body parser: the signature covers the
 * exact bytes Razorpay sent, so the body must not be parsed or re-serialised first.
 */
export const razorpayWebhook: RequestHandler = async (req, res) => {
  const raw = req.body as unknown;
  if (!Buffer.isBuffer(raw)) {
    res.status(400).json({ success: false, message: 'Invalid payload', code: 'BAD_REQUEST', errors: [] });
    return;
  }

  const signature = req.get('x-razorpay-signature');
  if (!verifyWebhookSignature(raw, signature)) {
    logger.warn('Webhook signature verification failed');
    res.status(400).json({ success: false, message: 'Invalid signature', code: 'INVALID_SIGNATURE', errors: [] });
    return;
  }

  let body: WebhookBody;
  try {
    body = JSON.parse(raw.toString('utf8')) as WebhookBody;
  } catch {
    res.status(400).json({ success: false, message: 'Invalid payload', code: 'BAD_REQUEST', errors: [] });
    return;
  }

  // Razorpay retries deliveries and reuses the event id, so it is the idempotency key.
  const eventId = req.get('x-razorpay-event-id') ?? createHash('sha256').update(raw).digest('hex');
  try {
    await WebhookEvent.create({ eventId, type: body.event ?? 'unknown' });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) {
      res.status(200).json({ success: true, message: 'Duplicate delivery ignored', data: { duplicate: true } });
      return;
    }
    throw err;
  }

  try {
    await processEvent(body);
  } catch (err) {
    // Forget the event so Razorpay's retry is processed instead of being skipped as a duplicate.
    await WebhookEvent.deleteOne({ eventId });
    throw err;
  }
  res.status(200).json({ success: true, message: 'Processed', data: { duplicate: false } });
};
