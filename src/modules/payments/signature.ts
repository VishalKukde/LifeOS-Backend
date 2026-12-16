import { createHmac } from 'node:crypto';
import { env } from '../../config/env.js';
import { AppError } from '../../common/errors.js';
import { safeEqual } from '../../utils/crypto.js';

const hmac = (secret: string, payload: string | Buffer) => createHmac('sha256', secret).update(payload).digest('hex');

/**
 * Checkout callback signature: HMAC-SHA256 of "<razorpay_order_id>|<razorpay_payment_id>"
 * keyed with the API key secret.
 */
export function verifyCheckoutSignature(gatewayOrderId: string, gatewayPaymentId: string, signature: string): boolean {
  if (!env.RAZORPAY_KEY_SECRET) throw new AppError(503, 'PAYMENTS_NOT_CONFIGURED', 'Payments are not configured');
  return safeEqual(hmac(env.RAZORPAY_KEY_SECRET, `${gatewayOrderId}|${gatewayPaymentId}`), signature);
}

/** Webhook signature: HMAC-SHA256 of the exact raw request body, keyed with the webhook secret. */
export function verifyWebhookSignature(rawBody: Buffer, signature: string | undefined): boolean {
  if (!env.RAZORPAY_WEBHOOK_SECRET) throw new AppError(503, 'PAYMENTS_NOT_CONFIGURED', 'Webhooks are not configured');
  if (!signature) return false;
  return safeEqual(hmac(env.RAZORPAY_WEBHOOK_SECRET, rawBody), signature);
}
