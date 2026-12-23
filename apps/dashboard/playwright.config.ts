import { defineConfig } from '@playwright/test';

// Needs Postgres (docker compose up -d). Starts the demo target, orchestrator and dashboard if they are
// not already running; each test spawns its own `dev-run` worker with the scripted LLM.
export default defineConfig({
  testDir: 'e2e',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: 'http://localhost:5180',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
    locale: 'en-US',
  },
  webServer: [
    {
      command: 'pnpm --filter @air/demo-target dev',
      url: 'http://localhost:5174/login',
      reuseExistingServer: true,
      timeout: 60_000,
    },
    {
      command: 'pnpm --filter @air/orchestrator start',
      url: 'http://localhost:4100/health',
      reuseExistingServer: true,
      timeout: 60_000,
    },
    { command: 'pnpm dev', url: 'http://localhost:5180/login', reuseExistingServer: true, timeout: 90_000 },
  ],
});
