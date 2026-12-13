import path from 'node:path';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(__dirname, 'migrations'));
  return {
    plugins: [
      cloudflareTest({
        miniflare: {
          compatibilityDate: '2026-05-03',
          d1Databases: ['DB'],
          bindings: {
            APP_NAME: 'Formwell',
            IP_SALT: 'test-salt',
            TEST_MIGRATIONS: migrations,
            LEMONSQUEEZY_WEBHOOK_SECRET: 'ls_test_secret',
            LS_VARIANT_PRO: '111',
            LS_VARIANT_BUSINESS: '222',
            LS_CHECKOUT_PRO: 'https://store.example.com/buy/pro',
          },
        },
      }),
    ],
    test: {
      setupFiles: ['./test/setup.ts'],
      coverage: {
        provider: 'istanbul',
        include: ['src/**/*.ts'],
        reporter: ['text', 'text-summary'],
      },
    },
  };
});
