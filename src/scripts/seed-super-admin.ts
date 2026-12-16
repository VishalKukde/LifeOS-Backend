import { env } from '../config/env.js';
import { connectMongo, disconnectMongo } from '../database/mongo.js';
import { ensureSystemRoles } from '../modules/roles/role.service.js';
import { ensureDefaultModules } from '../modules/module-catalogue/module.service.js';
import { grantDefaultEntitlements } from '../modules/entitlements/entitlement.service.js';
import { User } from '../modules/users/user.model.js';
import { hashPassword } from '../modules/users/user.service.js';
import { ROLE_KEYS } from '../modules/roles/permissions.js';
import { signupSchema } from '../modules/auth/auth.validation.js';

/**
 * Creates the first Super Admin from SUPER_ADMIN_EMAIL / SUPER_ADMIN_PASSWORD in .env.
 * Refuses to touch an existing account that is not already a Super Admin.
 */
async function main() {
  if (!env.SUPER_ADMIN_EMAIL || !env.SUPER_ADMIN_PASSWORD) {
    throw new Error('Set SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD in .env first.');
  }
  const input = signupSchema.parse({
    name: 'Super Admin',
    email: env.SUPER_ADMIN_EMAIL,
    password: env.SUPER_ADMIN_PASSWORD,
  });

  await connectMongo();
  await ensureSystemRoles();
  await ensureDefaultModules();

  const existing = await User.findOne({ email: input.email });
  if (existing) {
    if (existing.role === ROLE_KEYS.SUPER_ADMIN) {
      console.log('Super Admin already exists; nothing to do.');
    } else {
      console.error('An account with that email already exists and is not a Super Admin. Aborting.');
      process.exitCode = 1;
    }
  } else {
    const created = await User.create({
      name: input.name,
      email: input.email,
      passwordHash: await hashPassword(input.password),
      role: ROLE_KEYS.SUPER_ADMIN,
      emailVerified: true,
    });
    await grantDefaultEntitlements(created._id);
    console.log(`Super Admin created: ${input.email}`);
  }
  await disconnectMongo();
}

main().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  await disconnectMongo().catch(() => undefined);
  process.exit(1);
});
