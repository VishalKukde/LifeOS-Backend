import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'src/**/*.test.ts'],
    pool: 'forks',
    exclude: ['dist', 'node_modules'],
    testTimeout: 30_000,
    hookTimeout: 120_000, // first run downloads the in-memory MongoDB binary
    env: {
      NODE_ENV: 'test',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/lifeos-test-unused',
      JWT_ACCESS_SECRET: 'test-access-secret-test-access-secret-0123456789',
      JWT_REFRESH_SECRET: 'test-refresh-secret-test-refresh-secret-0123456789',
      COOKIE_SECURE: 'false',
      BCRYPT_SALT_ROUNDS: '10',
      REDIS_URL: '',
      SMTP_HOST: '',
      // Dummy values used only by tests; the gateway is faked and nothing leaves the machine.
      RAZORPAY_KEY_ID: 'rzp_test_dummy',
      RAZORPAY_KEY_SECRET: 'key_secret_for_tests',
      RAZORPAY_WEBHOOK_SECRET: 'webhook_secret_for_tests',
      TAX_RATE_BASIS_POINTS: '1800', // test fixture only, not a business rate
      REFUND_POLICY_TEXT: 'Test refund policy',
    },
  },
});
