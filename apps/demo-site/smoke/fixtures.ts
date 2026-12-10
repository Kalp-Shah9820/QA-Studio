import { test as base } from '@playwright/test';

export interface SmokeOptions {
  theme: 'classic' | 'modern';
}

interface SmokeFixtures {
  /** Switch bugs on for this test; all bugs are reset before and after every test. */
  bugs: (flags: Record<string, boolean>) => Promise<void>;
  /** Console errors and uncaught page errors seen so far. */
  consoleErrors: string[];
}

export const test = base.extend<SmokeOptions & SmokeFixtures>({
  theme: ['classic', { option: true }],

  context: async ({ context, theme, baseURL }, use) => {
    await context.addCookies([{ name: 'nhs_theme', value: theme, url: baseURL ?? 'http://localhost:4100' }]);
    await use(context);
  },

  bugs: [
    async ({ request }, use) => {
      await request.post('/__bugs/api/reset');
      await use(async (flags) => {
        const res = await request.put('/__bugs/api', { data: flags });
        if (!res.ok()) throw new Error(`Could not set bugs: ${await res.text()}`);
      });
      await request.post('/__bugs/api/reset');
    },
    { auto: true },
  ],

  consoleErrors: async ({ page }, use) => {
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    page.on('pageerror', (err) => errors.push(err.message));
    await use(errors);
  },
});

export { expect } from '@playwright/test';

export function isoInDays(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
