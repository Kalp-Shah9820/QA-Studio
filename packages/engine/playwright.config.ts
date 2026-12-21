/**
 * Playwright config for the generated suite (workspace/generated/tests). Started by `npm run suite`
 * (src/cli/suite.ts), which sets:
 *   QA_RUN_DIR    workspace/runs/<runId>   (events, results, HTML report, traces)
 *   BASE_URL      the site under test      (default http://localhost:4000)
 *   QA_BROWSERS   chromium,firefox,chrome,msedge   (default chromium)
 *   QA_HEADED     1 to watch the browser
 *   QA_WORKERS    parallel workers         (default 2)
 *   OTP           the automation OTP       (default 000000)
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import type { Project } from '@playwright/test';

const here = path.dirname(fileURLToPath(import.meta.url));
const workspace = path.resolve(here, '..', '..', process.env.QA_WORKSPACE_DIR || 'workspace');
const runDir = process.env.QA_RUN_DIR ?? path.join(workspace, 'runs', 'adhoc');
const headed = process.env.QA_HEADED === '1';

const BROWSERS: Record<string, Project['use']> = {
  chromium: { ...devices['Desktop Chrome'] },
  firefox: { ...devices['Desktop Firefox'] },
  webkit: { ...devices['Desktop Safari'] },
  chrome: { ...devices['Desktop Chrome'], channel: 'chrome' },
  msedge: { ...devices['Desktop Edge'], channel: 'msedge' },
};
const browsers = (process.env.QA_BROWSERS ?? 'chromium').split(',').map((b) => b.trim()).filter(Boolean);
for (const b of browsers) if (!BROWSERS[b]) throw new Error(`Unknown browser "${b}". Use: ${Object.keys(BROWSERS).join(', ')}.`);

export default defineConfig({
  testDir: path.join(workspace, 'generated', 'tests'),
  outputDir: path.join(runDir, 'test-results'),
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: Number(process.env.QA_WORKERS ?? 2),
  retries: 0,
  reporter: [
    [path.join(here, 'src', 'reporter', 'stream-reporter.ts'), { runDir }],
    ['html', { outputFolder: path.join(runDir, 'playwright-report'), open: 'never' }],
  ],
  use: {
    baseURL: process.env.BASE_URL ?? 'http://localhost:4000',
    headless: !headed,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: browsers.map((name) => ({ name, use: BROWSERS[name] })),
});
