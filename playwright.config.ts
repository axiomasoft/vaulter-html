import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/consumer',
  testMatch: '**/*.spec.ts',
  use: {
    headless: true,
  },
});
