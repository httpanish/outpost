import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: 'src/web',
  plugins: [react()],
  build: { outDir: '../../dist', emptyOutDir: true, assetsInlineLimit: 0, chunkSizeWarningLimit: 1_000 },
  test: { root: '.', include: ['test/**/*.test.ts'] },
});
