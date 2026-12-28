import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'test/browser',
  fullyParallel: true,
  workers: 4,
  timeout: 20_000,
  expect: { timeout: 5_000 },
  // Uses the Chrome already on this computer.
  use: { channel: 'chrome', actionTimeout: 5_000, viewport: { width: 1200, height: 760 }, screenshot: 'only-on-failure' },
});
