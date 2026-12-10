import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';
import type { SmokeOptions } from './fixtures.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = 4100;

/** Smoke tests for the demo site itself (not generated QA Studio tests). */
export default defineConfig<SmokeOptions>({
  testDir: here,
  outputDir: path.join(here, '..', 'test-results', 'smoke'),
  fullyParallel: false,
  workers: 1, // bug switches are global server state
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'classic', use: { theme: 'classic' } },
    { name: 'modern', use: { theme: 'modern' } },
  ],
  webServer: {
    command: 'npx tsx src/server.ts',
    cwd: path.join(here, '..'),
    url: `http://localhost:${PORT}/__health`,
    reuseExistingServer: false,
    env: { PORT: String(PORT), DEMO_MODE: '1', SLOW_API_MS: '1500', OTP_COOLDOWN_SECONDS: '30' },
  },
});
