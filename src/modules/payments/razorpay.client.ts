import Razorpay from 'razorpay';
import { env } from '../../config/env.js';
import { AppError } from '../../common/errors.js';

/** The subset of a Razorpay payment entity this app relies on. */
export interface GatewayPayment {
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: string;
  method?: string | undefined;
  /** Total refunded so far, in minor units. */
  amount_refunded?: number | undefined;
  error_code?: string | null | undefined;
  error_description?: string | null | undefined;
}

export interface PaymentGateway {
  createOrder(params: {
    amount: number;
    currency: string;
    receipt: string;
    notes: Record<string, string>;
  }): Promise<{ id: string; amount: number; currency: string }>;
  fetchPayment(paymentId: string): Promise<GatewayPayment>;
  fetchOrderPayments(gatewayOrderId: string): Promise<GatewayPayment[]>;
}

let instance: Razorpay | undefined;

function sdk(): Razorpay {
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    throw new AppError(503, 'PAYMENTS_NOT_CONFIGURED', 'Payments are not configured');
  }
  instance ??= new Razorpay({ key_id: env.RAZORPAY_KEY_ID, key_secret: env.RAZORPAY_KEY_SECRET });
  return instance;
}

function gatewayError(err: unknown): AppError {
  // Gateway errors can carry request details; only a generic message reaches clients.
  const detail = (err as { error?: { description?: string } })?.error?.description;
  return new AppError(502, 'GATEWAY_ERROR', 'The payment provider could not be reached. Please try again.', detail ? [{ message: detail }] : []);
}

const toGatewayPayment = (p: {
  id: string;
  order_id: string;
  amount: number | string;
  currency: string;
  status: string;
  method?: string;
  amount_refunded?: number | string;
  error_code?: string | null;
  error_description?: string | null;
}): GatewayPayment => ({
  id: p.id,
  order_id: p.order_id,
  amount: Number(p.amount),
  currency: p.currency,
  status: p.status,
  method: p.method,
  amount_refunded: p.amount_refunded === undefined ? undefined : Number(p.amount_refunded),
  error_code: p.error_code,
  error_description: p.error_description,
});

/** Real gateway. Tests replace this module with a fake. */
export function getGateway(): PaymentGateway {
  return {
    async createOrder(params) {
      try {
        const order = await sdk().orders.create(params);
        return { id: order.id, amount: Number(order.amount), currency: order.currency };
      } catch (err) {
        if (err instanceof AppError) throw err;
        throw gatewayError(err);
      }
    },
    async fetchPayment(paymentId) {
      try {
        return toGatewayPayment(await sdk().payments.fetch(paymentId));
      } catch (err) {
        if (err instanceof AppError) throw err;
        throw gatewayError(err);
      }
    },
    async fetchOrderPayments(gatewayOrderId) {
      try {
        const res = await sdk().orders.fetchPayments(gatewayOrderId);
        return res.items.map(toGatewayPayment);
      } catch (err) {
        if (err instanceof AppError) throw err;
        throw gatewayError(err);
      }
    },
  };
}
