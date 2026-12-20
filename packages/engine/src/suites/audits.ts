/// <reference lib="dom" />
// Callbacks passed to page.evaluate run in the browser: they use DOM types.
/**
 * Page audits (spec §5.4), run for every item: axe accessibility, SEO metadata, links, images, console errors,
 * performance budget, responsive widths. Each opens the page itself and reports what it found in the
 * assertion message, so a failure explains itself in the report.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import type { SuiteData, SuiteTest } from '../codegen/types.js';

export async function auditA11y(page: Page, data: SuiteData): Promise<void> {
  await page.goto(data.page.path);
  const result = await new AxeBuilder({ page }).analyze();
  const bad = result.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id} (${v.impact}): ${v.help} — ${v.nodes.length} element(s), e.g. ${v.nodes[0]?.target.join(' ') ?? ''}`);
  expect(bad, 'serious or critical axe violations').toEqual([]);
}

export async function auditSeo(page: Page, data: SuiteData, t: SuiteTest): Promise<void> {
  await page.goto(data.page.path);
  const title = t.expected.find((e) => e.kind === 'title')?.value;
  if (typeof title === 'string') await expect(page).toHaveTitle(title);
  const meta = page.locator('meta[name="description"]');
  const described = t.expected.find((e) => e.target === 'meta description');
  await expect(meta, 'the page has a meta description').toHaveCount(1);
  if (described && described.kind === 'text' && typeof described.value === 'string') await expect(meta).toHaveAttribute('content', described.value);
  else await expect(meta).toHaveAttribute('content', /\S/);
}

/** Every same-origin link answers 2xx/3xx; every #anchor has its target. External links are not fetched. */
export async function auditLinks(page: Page, request: APIRequestContext, data: SuiteData): Promise<void> {
  await page.goto(data.page.path);
  const links = await page.locator('a[href]').evaluateAll((els) =>
    els.map((a) => {
      const href = a.getAttribute('href') ?? '';
      const url = new URL(href, location.href);
      const sameDoc = url.origin === location.origin && url.pathname === location.pathname && url.search === location.search;
      return {
        text: (a.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 60),
        href,
        url: url.href.split('#')[0] ?? url.href,
        internal: url.origin === location.origin,
        hash: url.hash.slice(1),
        hashFound: url.hash.length > 1 && sameDoc ? document.getElementById(decodeURIComponent(url.hash.slice(1))) !== null : null,
        sameDoc,
      };
    }),
  );
  const broken: string[] = [];
  const checked = new Map<string, number>();
  for (const l of links) {
    if (l.hashFound === false) broken.push(`"${l.text}" → ${l.href}: no element with id "${l.hash}"`);
    if (!l.internal || l.sameDoc || /^(mailto|tel|javascript):/i.test(l.href)) continue;
    let status = checked.get(l.url);
    if (status === undefined) {
      const res = await request.get(l.url, { maxRedirects: 5 });
      status = res.status();
      checked.set(l.url, status);
    }
    if (status >= 400) broken.push(`"${l.text}" → ${l.href}: HTTP ${status}`);
  }
  expect(broken, `broken links (${links.length} links, ${checked.size} pages fetched)`).toEqual([]);
}

/** Every image has alt text (or is marked decorative) and loads. */
export async function auditImages(page: Page, request: APIRequestContext, data: SuiteData): Promise<void> {
  await page.goto(data.page.path);
  const images = await page.locator('img').evaluateAll((els) =>
    els.map((img) => ({
      src: (img as HTMLImageElement).currentSrc || img.getAttribute('src') || '',
      alt: img.getAttribute('alt'),
      decorative: img.getAttribute('role') === 'presentation' || img.getAttribute('role') === 'none' || img.getAttribute('aria-hidden') === 'true',
    })),
  );
  const problems: string[] = [];
  for (const img of images) {
    if (img.alt === null && !img.decorative) problems.push(`${img.src}: no alt attribute`);
    if (img.src && !img.src.startsWith('data:')) {
      const res = await request.get(img.src);
      if (res.status() >= 400) problems.push(`${img.src}: HTTP ${res.status()}`);
    }
  }
  expect(problems, `image problems (${images.length} images)`).toEqual([]);
}

/** No console errors, page errors or failed same-origin requests while the page loads. */
export async function auditConsole(page: Page, data: SuiteData): Promise<void> {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`page error: ${e.message}`));
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(`HTTP ${r.status()}: ${r.url()}`);
  });
  await page.goto(data.page.path, { waitUntil: 'load' });
  // Scripts that log on start have run by the load event; give pending requests the chance to settle.
  await page.waitForLoadState('networkidle');
  expect(errors, 'console errors and failed requests').toEqual([]);
}

/** The load event within the budget (navigation timing). */
export async function auditPerformance(page: Page, data: SuiteData): Promise<void> {
  await page.goto(data.page.path, { waitUntil: 'load' });
  const ms = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    return nav ? Math.round(nav.loadEventEnd - nav.startTime) : null;
  });
  expect(ms, 'navigation timing is available').not.toBeNull();
  expect(ms!, `load event at ${ms} ms (budget ${data.audits.performanceBudgetMs} ms)`).toBeLessThanOrEqual(data.audits.performanceBudgetMs);
}

/** No horizontal scrolling at each width. */
export async function auditResponsive(page: Page, data: SuiteData): Promise<void> {
  const wide: string[] = [];
  for (const width of data.audits.widths) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(data.page.path);
    const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
    if (scroll > client + 1) wide.push(`${width}px: page is ${scroll}px wide`);
  }
  expect(wide, 'horizontal scrolling').toEqual([]);
}
