/// <reference lib="dom" />
// Callbacks passed to page.evaluate run in the browser: they use DOM types.
/**
 * Generic suites (spec §5.4): formSuite(data) and pageSuite(data). One Playwright test per check of the
 * approved contract, titled "<check id> <title>" and annotated with the test cases it verifies, so the
 * reporter can hand back a per-test-case result. Everything page-specific comes from the data file.
 */
import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import type { CheckAction, CheckKind } from '../contract/types.js';
import type { SuiteData, SuiteExpectation, SuiteField, SuiteTest } from '../codegen/types.js';
import { auditA11y, auditConsole, auditImages, auditLinks, auditPerformance, auditResponsive, auditSeo } from './audits.js';
import { at, currentMonth, escapeRe, expectObserved, FormDriver, loadData, resolveValue, runAction, type FillOptions } from './runtime.js';

interface Ctx {
  page: Page;
  request: APIRequestContext;
  data: SuiteData;
  t: SuiteTest;
  /** The form driver (form items only). */
  form: () => FormDriver;
}

const str = (v: SuiteExpectation['value']) => (Array.isArray(v) ? v.join(', ') : String(v));
const textOf = (e: SuiteExpectation) => (e.relative === 'current-month' ? currentMonth() : str(e.value));
const pathRe = (p: string) => new RegExp(`^[a-z]+://[^/]+${escapeRe(p)}(?:[?#].*)?$`);

/** Step of a check's field (multi-step forms). */
function stepOf(d: FormDriver, t: SuiteTest): number | null {
  if (!d.form.multiStep) return null;
  if (t.step !== null) return t.step;
  return t.field ? (d.stepOfField(d.field(t.field)) ?? 0) : 0;
}

const onField = (d: FormDriver, a: CheckAction) => d.form.fields.find((f) => f.key === a.target);

/**
 * Fill everything up to (and including) the step, with overrides / fields left empty, then press its button.
 * The check's actions on form fields are done on the step of their field (the checkbox that reveals a field);
 * other actions just before the step is filled.
 */
async function submitStep(d: FormDriver, step: number | null, opts: FillOptions = {}): Promise<void> {
  const multi = step !== null && d.form.multiStep;
  if (multi) await d.reachStep(step, opts);
  await d.doActions((opts.actions ?? []).filter((a) => !onField(d, a)));
  await d.fillStep(multi ? step : null, opts);
  await d.press(step);
}

/** Move to a step (multi-step forms) and do the check's actions there: earlier steps get theirs on the way. */
async function goToStep(d: FormDriver, step: number | null, actions: CheckAction[]): Promise<void> {
  let rest = actions;
  if (step) {
    await d.reachStep(step, { actions });
    rest = actions.filter((a) => {
      const f = onField(d, a);
      return !f || (d.stepOfField(f) ?? 0) >= step;
    });
  }
  await d.doActions(rest);
}

async function expectSuccess(c: Ctx, expected: SuiteExpectation[]): Promise<void> {
  const d = c.form();
  const want = expected.some((e) => e.kind === 'url') ? 'redirect' : 'inline';
  expect(await d.outcome(), 'the submission outcome').toBe(want);
  for (const e of expected) {
    if (e.kind === 'url') await expect(c.page).toHaveURL(pathRe(str(e.value)));
    if (e.kind === 'text' && e.target === 'heading') await expect(c.page.getByRole('heading', { name: str(e.value), exact: true })).toBeVisible();
    if (e.kind === 'text' && e.target === 'step') await expect(c.page.getByText(str(e.value), { exact: true })).toBeVisible();
  }
}

async function expectFieldState(d: FormDriver, f: SuiteField, state: string): Promise<void> {
  const l = d.input(f);
  if (state === 'hidden') await expect(l, `${f.label} is hidden`).toBeHidden();
  else if (state === 'shown' || state === 'visible') await expect(l, `${f.label} is shown`).toBeVisible();
  else if (state === 'disabled') await expect(l, `${f.label} is disabled`).toBeDisabled();
  else if (state === 'enabled') await expect(l, `${f.label} is enabled`).toBeEnabled();
  else throw new Error(`Unknown field state "${state}" for ${f.label}.`);
}

async function expectOptions(d: FormDriver, f: SuiteField, labels: string[]): Promise<void> {
  const l = d.input(f);
  if (f.kind === 'select') await expect(l.locator('option'), `${f.label} options`).toHaveText(labels);
  else for (const label of labels) await expect(l.getByRole('radio', { name: label, exact: true }), `${f.label} offers "${label}"`).toBeVisible();
}

async function expectKept(d: FormDriver, f: SuiteField, kept: boolean): Promise<void> {
  const l = d.input(f);
  const what = `${f.label} ${kept ? 'keeps' : 'loses'} its value`;
  if (f.kind === 'checkbox') await (kept ? expect(l, what).toBeChecked() : expect(l, what).not.toBeChecked());
  else if (f.kind === 'radio') await expect(l.getByRole('radio', { checked: true }), what).toHaveCount(kept ? 1 : 0);
  else if (kept) await expect(l, what).not.toHaveValue('');
  else await expect(l, what).toHaveValue('');
}

/** The element a component expectation names: a control by name, a heading, a slide, or visible text. */
async function expectComponent(c: Ctx, e: SuiteExpectation): Promise<void> {
  const page = c.page;
  const target = e.target ?? 'page';
  const comp = c.data.components.find((x) => x.name === target || x.kind === target);
  const control = (name: string) => c.data.components.flatMap((x) => x.controls).find((x) => x.name === name);
  if (e.kind === 'state') {
    const v = str(e.value);
    const slide = /^slide (\d+) of (\d+)$/.exec(target);
    if (slide) {
      await expect(page.getByRole('group', { name: new RegExp(`(?:^|\\()${slide[1]} of ${slide[2]}(?:\\)|$)`) })).toBeVisible();
      return;
    }
    if (target === 'video' && (v === 'playing' || v === 'paused' || v === 'muted')) {
      const video = (comp ? at(page, comp.locator, target) : page).locator('video');
      if (v === 'muted') await expect.poll(() => video.evaluate((m: HTMLVideoElement) => m.muted), { message: 'the video is muted' }).toBe(true);
      else await expect.poll(() => video.evaluate((m: HTMLVideoElement) => !m.paused), { message: `the video is ${v}` }).toBe(v === 'playing');
      return;
    }
    if (comp && v === 'visible') {
      await expect(at(page, comp.locator, target)).toBeVisible();
      return;
    }
    const ctl = control(target);
    if (ctl && v === 'disabled') {
      await expect(at(page, ctl.locator, target)).toBeDisabled();
      return;
    }
    throw new Error(`No way to check state "${v}" of "${target}" from the data file.`);
  }
  const text = textOf(e);
  if (target === 'heading') {
    await expect(page.getByRole('heading', { name: text, exact: true })).toBeVisible();
    return;
  }
  const ctl = control(text);
  if (ctl?.locator) await expect(at(page, ctl.locator, text)).toBeVisible();
  else if (comp) await expect(at(page, comp.locator, target), `${target} shows "${text}"`).toContainText(text);
  else await expect(page.locator('body'), `the page shows "${text}"`).toContainText(text);
}

const RUN: Record<CheckKind, (c: Ctx) => Promise<void>> = {
  'page-load': async (c) => {
    await c.page.goto(c.data.page.path);
    for (const e of c.t.expected) {
      if (e.kind === 'url') await expect(c.page).toHaveURL(pathRe(str(e.value)));
      else if (e.kind === 'title') await expect(c.page).toHaveTitle(str(e.value));
      else if (e.kind === 'text' && e.target === 'heading') await expect(c.page.getByRole('heading', { level: 1, name: str(e.value), exact: true })).toBeVisible();
      else if (e.kind === 'state' && e.target === 'form') await expect(at(c.page, c.data.form?.locator ?? null, 'the form')).toBeVisible();
    }
  },

  'field-presence': async (c) => {
    const d = c.form();
    await d.open();
    for (const e of c.t.expected) if (e.target) await expect(d.input(d.field(e.target)), `${str(e.value)} is shown`).toBeVisible();
  },

  'field-state': async (c) => {
    const d = c.form();
    await d.open();
    for (const e of c.t.expected) await expectFieldState(d, d.field(e.target ?? c.t.field!), str(e.value));
  },

  'field-options': async (c) => {
    const d = c.form();
    await d.open();
    const f = d.field(c.t.field!);
    await goToStep(d, d.stepOfField(f), []);
    for (const e of c.t.expected) await expectOptions(d, f, e.value as string[]);
  },

  'required-empty': async (c) => {
    const d = c.form();
    await d.open();
    const step = d.form.multiStep ? (c.t.step ?? 0) : null;
    if (step) await d.reachStep(step);
    await d.press(step);
    for (const e of c.t.expected) await d.expectError(e.target!, str(e.value));
  },

  'required-field': async (c) => {
    const d = c.form();
    await d.open();
    await submitStep(d, stepOf(d, c.t), { except: [c.t.field!], actions: c.t.actions });
    for (const e of c.t.expected) await d.expectError(e.target!, str(e.value));
  },

  'invalid-value': async (c) => {
    const d = c.form();
    await d.open();
    await submitStep(d, stepOf(d, c.t), { override: { [c.t.field!]: resolveValue(c.t.input!) }, actions: c.t.actions });
    for (const e of c.t.expected) await d.expectError(e.target!, str(e.value));
  },

  'server-error': async (c) => RUN['invalid-value'](c),

  'max-length': async (c) => {
    const d = c.form();
    await d.open();
    const f = d.field(c.t.field!);
    await goToStep(d, d.stepOfField(f), c.t.actions);
    const value = resolveValue(c.t.input!);
    await d.fill(f, value);
    const n = Number(c.t.expected[0]?.value);
    await expect(d.input(f), `${f.label} keeps ${n} characters`).toHaveValue(value.slice(0, n));
  },

  'optional-field': async (c) => {
    const d = c.form();
    await d.open();
    const step = stepOf(d, c.t);
    await submitStep(d, step, { except: [c.t.field!] });
    if (c.t.expected.some((e) => e.target === 'step')) {
      for (const e of c.t.expected) await expect(d.step((step ?? 0) + 1)).toContainText(str(e.value));
    } else await expectSuccess(c, c.t.expected);
  },

  dependency: async (c) => {
    const d = c.form();
    await d.open();
    const f = d.field(c.t.field!);
    await goToStep(d, d.stepOfField(f), c.t.actions);
    for (const e of c.t.expected) {
      if (e.kind === 'options') await expectOptions(d, f, e.value as string[]);
      else await expectFieldState(d, f, str(e.value));
    }
  },

  'submit-success': async (c) => {
    const d = c.form();
    await d.open();
    await submitStep(d, d.form.multiStep ? d.lastStep : null);
    await expectSuccess(c, c.t.expected);
  },

  'step-next': async (c) => {
    const d = c.form();
    await d.open();
    const s = c.t.step ?? 0;
    await d.reachStep(s);
    await d.fillStep(s);
    await d.next(s);
    await expect(d.step(s + 1), `step ${s + 2} is shown`).toBeVisible();
    for (const e of c.t.expected) await expect(d.step(s + 1)).toContainText(str(e.value));
  },

  'step-shown': async (c) => {
    const d = c.form();
    await d.open();
    const s = c.t.step ?? 0;
    await expect(d.step(s)).toBeVisible();
    for (const e of c.t.expected) if (e.target === 'step') await expect(d.step(s)).toContainText(str(e.value));
  },

  'step-back': async (c) => {
    const d = c.form();
    await d.open();
    const s = c.t.step ?? 1;
    await d.reachStep(s);
    await d.back(s);
    await expect(d.step(s - 1), `step ${s} is shown again`).toBeVisible();
    for (const e of c.t.expected) if (e.target === 'step') await expect(d.step(s - 1)).toContainText(str(e.value));
  },

  'otp-sent': async (c) => {
    const d = c.form();
    await d.reachOtp();
    const panel = at(c.page, d.form.success?.region ?? null, 'the OTP step');
    for (const e of c.t.expected) await expect(panel).toContainText(str(e.value));
  },

  'otp-required': async (c) => {
    const d = c.form();
    await d.reachOtp();
    await at(c.page, d.form.otp!.verify, 'Verify').click();
    for (const e of c.t.expected) await d.expectError(e.target!, str(e.value));
  },

  'otp-format': async (c) => {
    const d = c.form();
    await d.reachOtp();
    await d.fill(d.form.otp!.field, resolveValue(c.t.input!));
    await at(c.page, d.form.otp!.verify, 'Verify').click();
    for (const e of c.t.expected) await d.expectError(e.target!, str(e.value));
  },

  'otp-wrong': async (c) => RUN['otp-format'](c),

  'otp-resend': async (c) => {
    const d = c.form();
    await d.reachOtp();
    const resend = at(c.page, d.form.otp!.resend, 'Resend');
    const panel = at(c.page, d.form.success?.region ?? null, 'the OTP step');
    for (const e of c.t.expected.filter((x) => x.target === 'resend')) {
      const v = str(e.value);
      if (v === 'disabled') await expect(resend, 'Resend is disabled during the cooldown').toBeDisabled();
      else if (v.startsWith('countdown')) await expect(resend, 'Resend shows the countdown').toHaveText(/\d+\s*s/);
    }
    const cooldown = (d.form.otp!.cooldownSeconds ?? 30) + 15;
    await expect(resend, 'Resend is enabled after the cooldown').toBeEnabled({ timeout: cooldown * 1000 });
    await resend.click();
    for (const e of c.t.expected.filter((x) => x.kind === 'message')) await expect(panel).toContainText(str(e.value));
  },

  'otp-success': async (c) => {
    const d = c.form();
    await d.reachOtp();
    await d.fill(d.form.otp!.field, resolveValue(c.t.input ?? d.form.otp!.field.fill!));
    await at(c.page, d.form.otp!.verify, 'Verify').click();
    for (const e of c.t.expected) {
      if (e.kind === 'text' && e.target === 'heading') await expect(c.page.getByRole('heading', { name: str(e.value), exact: true })).toBeVisible();
      if (e.kind === 'url') await expect(c.page).toHaveURL(pathRe(str(e.value)));
    }
  },

  'focus-first-invalid': async (c) => {
    const d = c.form();
    await d.open();
    await d.press(d.form.multiStep ? 0 : null);
    await expect(d.input(d.field(c.t.field!)), 'focus moves to the first invalid field').toBeFocused();
  },

  'error-a11y': async (c) => {
    const d = c.form();
    await d.open();
    await d.press(d.form.multiStep ? 0 : null);
    const fields = d.form.fields.filter((f) => f.required && !f.conditional && f.special !== 'otp' && (!d.form.multiStep || d.stepOfField(f) === 0));
    for (const f of fields) {
      const ctl = d.errorControl(f);
      if (c.t.expected.some((e) => str(e.value).startsWith('aria-invalid'))) await expect(ctl, `${f.label} is marked invalid`).toHaveAttribute('aria-invalid', 'true');
      if (c.t.expected.some((e) => str(e.value).startsWith('aria-describedby'))) await expect(ctl, `${f.label} is described by its message`).toHaveAccessibleDescription(/\S/);
    }
  },

  reset: async (c) => {
    const d = c.form();
    await d.open();
    await submitStep(d, d.form.multiStep ? d.lastStep : null);
    expect(await d.outcome(), 'the form was submitted').toMatch(/redirect|inline|otp/);
    // A multi-step form starts again on its first step: only that step's fields can be looked at.
    const first = d.form.steps[0]?.index ?? null;
    const fields = d.form.fields.filter((f) => f.required && !f.conditional && f.special === null && f.fill && (!d.form.multiStep || d.stepOfField(f) === first));
    for (const e of c.t.expected) {
      if (e.target === 'back') await c.page.goBack();
      else await c.page.reload();
      if (d.form.locator) await expect(at(c.page, d.form.locator, 'the form')).toBeVisible();
      const kept = e.value as string[];
      for (const f of fields) await expectKept(d, f, kept.includes(f.key));
    }
  },

  'component-state': async (c) => {
    await c.page.goto(c.data.page.path);
    for (const e of c.t.expected) await expectComponent(c, e);
  },

  'component-action': async (c) => {
    await c.page.goto(c.data.page.path);
    for (const a of c.t.actions) await runAction(c.page, a);
    for (const e of c.t.expected) {
      if (e.source === 'agent') await expectObserved(c.page, str(e.value));
      else await expectComponent(c, e);
    }
  },

  'link-target': async (c) => {
    await c.page.goto(c.data.page.path);
    for (const a of c.t.actions) await runAction(c.page, a);
    for (const e of c.t.expected) if (e.kind === 'url') await expect(c.page).toHaveURL(pathRe(str(e.value)));
  },

  'audit-a11y': (c) => auditA11y(c.page, c.data),
  'audit-seo': (c) => auditSeo(c.page, c.data, c.t),
  'audit-links': (c) => auditLinks(c.page, c.request, c.data),
  'audit-images': (c) => auditImages(c.page, c.request, c.data),
  'audit-console': (c) => auditConsole(c.page, c.data),
  'audit-performance': (c) => auditPerformance(c.page, c.data),
  'audit-responsive': (c) => auditResponsive(c.page, c.data),
};

function defineSuite(data: SuiteData): void {
  test.describe(`${data.itemId} [${data.theme}]`, () => {
    for (const t of data.tests) {
      const tags = [`@${t.id}`, ...t.tcs.map((x) => `@${x}`), `@${data.ticket ?? data.itemId}`, `@${data.theme}`];
      const annotation = [
        { type: 'item', description: data.itemId },
        { type: 'theme', description: data.theme },
        { type: 'check', description: t.id },
        { type: 'kind', description: t.kind },
        ...t.tcs.map((x) => ({ type: 'tc', description: x })),
      ];
      test(`${t.id} ${t.title}`, { tag: tags, annotation }, async ({ page, request }) => {
        if (t.timeoutMs) test.setTimeout(t.timeoutMs);
        let driver: FormDriver | null = null;
        await RUN[t.kind]({ page, request, data, t, form: () => (driver ??= new FormDriver(page, data)) });
      });
    }
  });
}

/** Form items: field presence, required matrix, invalid values, OTP, success, reset, audits. */
export function formSuite(dataFile: string): void {
  const data = loadData(dataFile);
  if (data.kind !== 'form') throw new Error(`${data.itemId} is a page item: use pageSuite.`);
  defineSuite(data);
}

/** Page items: components, links, and the page audits. */
export function pageSuite(dataFile: string): void {
  const data = loadData(dataFile);
  if (data.kind !== 'page') throw new Error(`${data.itemId} is a form item: use formSuite.`);
  defineSuite(data);
}
