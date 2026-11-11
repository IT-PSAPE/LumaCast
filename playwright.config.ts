import { defineConfig } from '@playwright/test';

const port = Number(process.env.E2E_PORT ?? '4173');
const baseURL = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${port}`;

// Scope: this config drives ONLY Cast's renderer end-to-end tests, served by
// playwright.webserver.cjs from apps/cast/out/renderer (build Cast first).
// Flux's Electron end-to-end is a separate script (`npm run e2e --workspace
// apps/flux`); no other app has an end-to-end suite.
export default defineConfig({
  testDir: './tests/apps/cast/e2e',
  testMatch: '**/*.spec.ts',
  timeout: 60_000,
  outputDir: 'test-results',
  use: {
    baseURL,
    headless: true,
  },
  webServer: {
    command: 'node playwright.webserver.cjs',
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
