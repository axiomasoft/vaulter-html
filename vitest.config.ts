import { fileURLToPath, URL } from 'node:url';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@vaulter/html-assets': fileURLToPath(new URL('./packages/assets/src/index.ts', import.meta.url)),
      '@vaulter/html-source': fileURLToPath(new URL('./packages/source/src/index.ts', import.meta.url)),
      '@vaulter/markdown-source': fileURLToPath(new URL('./packages/markdown/src/index.ts', import.meta.url)),
      '@vaulter/html-export': fileURLToPath(new URL('./packages/export/src/index.ts', import.meta.url)),
      '@vaulter/html-vue': fileURLToPath(new URL('./packages/vue/src/index.ts', import.meta.url)),
    },
  },
  test: {
    include: [
      'tests/consumer/**/*.test.ts',
      'packages/*/tests/**/*.test.ts',
    ],
    environment: 'node',
  },
});
