import { connectMongo, disconnectMongo } from '../database/mongo.js';
import { reconcilePendingOrders } from '../modules/payments/payment.service.js';

/** Run manually or from a scheduler: asks Razorpay about stale unpaid orders and settles them. */
async function main() {
  await connectMongo();
  const settled = await reconcilePendingOrders();
  console.log(`Reconciled pending orders. Orders whose status changed: ${settled}`);
  await disconnectMongo();
}

main().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  await disconnectMongo().catch(() => undefined);
  process.exit(1);
});
