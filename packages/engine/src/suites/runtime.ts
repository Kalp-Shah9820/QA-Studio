/**
 * Runtime helpers for the generic suites: turn data-file locators into Playwright locators, fill a form the
 * way discovery did, move through steps, and resolve the outcome of a submit with one race.
 * Rules: error state through aria-invalid / aria-describedby (never colour); no hard waits (web-first
 * assertions only); dependent fields are checked visible and enabled before they are filled.
 */
import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Locator as PwLocator, Page } from '@playwright/test';
import type { CheckAction } from '../contract/types.js';
import type { Locator } from '../discovery/locators.js';
import type { FillValue, SuiteData, SuiteField, SuiteForm } from '../codegen/types.js';

export function loadData(file: string): SuiteData {
  const data = JSON.parse(readFileSync(file, 'utf8')) as SuiteData;
  if (data.schemaVersion !== 1) throw new Error(`${file}: unknown data schema version ${String(data.schemaVersion)}.`);
  return data;
}

type Role = Parameters<Page['getByRole']>[0];

/** A data-file locator on the page (or inside another locator). */
export function at(root: Page | PwLocator, l: Locator | null, what: string): PwLocator {
  if (!l) throw new Error(`The data file has no locator for ${what}: discovery found no unique one. Fix it in the contract.`);
  const exact = /exact:\s*true/.test(l.playwright);
  if (l.strategy === 'role') return root.getByRole(l.role as Role, l.name !== undefined ? { name: l.name, exact } : {});
  // Labels often end with a required marker ("Preferred date *", the "*" aria-hidden): exact on the name, marker optional.
  if (l.strategy === 'label') return root.getByLabel(exact ? new RegExp(`^\\s*${escapeRe(l.name ?? '')}\\s*\\*?\\s*$`) : (l.name ?? ''));
  return root.locator(l.selector ?? '');
}

export const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function isoInDays(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function currentMonth(): string {
  return new Date().toLocaleString('en-GB', { month: 'long', year: 'numeric' });
}

/** The value to type: fixed, a date relative to today, or the OTP from the environment (rule 7). */
export function resolveValue(v: FillValue): string {
  if ('value' in v) return v.value;
  if ('env' in v) return process.env[v.env]?.trim() || v.fallback;
  const m = /^today([+-])(\d+)d$/.exec(v.relative);
  if (!m) throw new Error(`Unknown relative value "${v.relative}".`);
  return isoInDays((m[1] === '-' ? -1 : 1) * Number(m[2]));
}

export type Outcome = 'redirect' | 'inline' | 'otp' | 'error' | 'timeout';

/** Drives one form as described by the data file. */
export interface FillOptions {
  override?: Record<string, string>;
  except?: string[];
  /** Actions on form fields (reveal a conditional field), done on the step of their field. */
  actions?: CheckAction[];
}

export class FormDriver {
  readonly form: SuiteForm;
  /** Values entered so far, by field key (to know which conditional fields are active). */
  private planned = new Map<string, string>();

  constructor(
    readonly page: Page,
    readonly data: SuiteData,
  ) {
    if (!data.form) throw new Error(`${data.itemId} has no form in its data file.`);
    this.form = data.form;
  }

  field(key: string): SuiteField {
    const f = this.form.fields.find((x) => x.key === key) ?? (this.form.otp?.field.key === key ? this.form.otp.field : undefined);
    if (!f) throw new Error(`No field "${key}" in the data file.`);
    return f;
  }

  input(f: SuiteField): PwLocator {
    return at(this.page, f.locator, f.label);
  }

  step(i: number): PwLocator {
    const s = this.form.steps[i];
    if (!s) throw new Error(`No step ${i + 1} in the data file.`);
    return at(this.page, s.locator, `step ${i + 1}`);
  }

  get lastStep(): number {
    return Math.max(0, this.form.steps.length - 1);
  }

  async open(): Promise<void> {
    await this.page.goto(this.data.page.path);
    if (this.form.locator) await expect(at(this.page, this.form.locator, 'the form')).toBeVisible();
  }

  /** The control that carries aria-invalid / aria-describedby (a radio group: its first option's radio). */
  errorControl(f: SuiteField): PwLocator {
    const first = f.options?.find((o) => o.value !== '');
    if (f.kind === 'radio' && first) return this.input(f).getByRole('radio', { name: first.label, exact: true });
    return this.input(f);
  }

  /** Fill one field (rule 6: visible and enabled first). */
  async fill(f: SuiteField, value: string): Promise<void> {
    const l = this.input(f);
    await expect(l, `${f.label} is visible before it is filled`).toBeVisible();
    if (f.kind !== 'radio') await expect(l, `${f.label} is enabled before it is filled`).toBeEnabled();
    if (f.kind === 'select') await l.selectOption(value);
    else if (f.kind === 'checkbox') await (value === 'checked' || value === 'true' ? l.check() : l.uncheck());
    else if (f.kind === 'radio') {
      const label = f.options?.find((o) => o.value === value)?.label ?? value;
      await l.getByRole('radio', { name: label, exact: true }).check();
    } else await l.fill(value);
    this.planned.set(f.key, value);
  }

  /**
   * The step a field is on (multi-step forms). A field outside every step container belongs to the last step,
   * as in the contract's catalogue (a consent box next to the final submit button).
   */
  stepOfField(f: SuiteField): number | null {
    if (!this.form.multiStep) return null;
    return f.step ?? this.lastStep;
  }

  /**
   * Is a conditional field active, given what was entered? A field enabled by a dropdown is active once the
   * dropdown has any value (any state enables City); a field shown for one value or by a checkbox needs that value.
   */
  private active(f: SuiteField): boolean {
    if (!f.conditional) return true;
    const got = this.planned.get(f.conditional.controller);
    if (got === undefined || got === '') return false;
    const controller = this.form.fields.find((x) => x.key === f.conditional!.controller);
    if (f.conditional.effect === 'enabled' && controller?.kind === 'select') return true;
    return got === f.conditional.when.replace(/^\w+\s+/, '');
  }

  /**
   * Fill the required fields of one step (or of the whole single-step form) with the values discovery used.
   * `actions` first (the ones on a field of this step: tick the checkbox, choose the state that reveals a field);
   * `override` sets a field to another value (also an optional or conditional one); `except` leaves fields empty.
   */
  async fillStep(step: number | null, opts: FillOptions = {}): Promise<void> {
    const onStep = (f: SuiteField) => !this.form.multiStep || step === null || this.stepOfField(f) === step;
    const acts = (opts.actions ?? []).filter((a) => {
      const f = this.form.fields.find((x) => x.key === a.target);
      return f !== undefined && onStep(f);
    });
    await this.doActions(acts);
    const acted = new Set(acts.map((a) => a.target));
    // Controllers before the fields they reveal, whatever the page order.
    const fields = this.form.fields.filter(onStep);
    const ordered = [...fields.filter((f) => !f.conditional), ...fields.filter((f) => f.conditional)];
    const overridden: SuiteField[] = [];
    for (const f of ordered) {
      if (f.special === 'otp' || acted.has(f.key)) continue;
      if (opts.except?.includes(f.key)) continue;
      if (opts.override?.[f.key] !== undefined) {
        overridden.push(f);
        continue;
      }
      if (!f.required || !f.fill || !this.active(f)) continue;
      await this.fill(f, resolveValue(f.fill));
    }
    // Invalid values go in last: leaving a field shows its error at once, and the layout shift could make
    // the next click land on the wrong element.
    for (const f of overridden) await this.fill(f, opts.override![f.key]!);
  }

  /** Click Next on a step (located inside the step). */
  async next(step: number): Promise<void> {
    const s = this.form.steps[step];
    await at(this.step(step), s?.next ?? null, `Next on step ${step + 1}`).click();
  }

  async back(step: number): Promise<void> {
    const s = this.form.steps[step];
    await at(this.step(step), s?.back ?? null, `Back on step ${step + 1}`).click();
  }

  submitButton(): PwLocator {
    return at(this.page, this.form.submit?.locator ?? null, 'the submit button');
  }

  /** Press the button that ends a step: Next, or submit on the last step / a single-step form. */
  async press(step: number | null): Promise<void> {
    if (this.form.multiStep && step !== null && step < this.lastStep) await this.next(step);
    else await this.submitButton().click();
  }

  /** Fill steps 1..n-1 validly and move to step n (0-based). */
  async reachStep(n: number, opts: FillOptions = {}): Promise<void> {
    for (let i = 0; i < n; i++) {
      await this.fillStep(i, opts);
      await this.next(i);
      await expect(this.step(i + 1), `step ${i + 2} is shown`).toBeVisible();
    }
  }

  /** Fill the whole form validly (every step), stopping before the final submit. */
  async fillAll(opts: FillOptions = {}): Promise<void> {
    if (this.form.multiStep) {
      await this.reachStep(this.lastStep, opts);
      await this.fillStep(this.lastStep, opts);
    } else await this.fillStep(null, opts);
  }

  /**
   * The outcome of a submit: one race between redirect, inline success (or the OTP step) and an error,
   * with a timeout (rule 5). The first that happens wins.
   */
  async outcome(timeoutMs = 15_000): Promise<Outcome> {
    const s = this.form.success;
    const page = this.page;
    const contenders: Promise<Outcome>[] = [];
    if (s?.path) contenders.push(page.waitForURL((u) => u.pathname === s.path, { timeout: timeoutMs }).then(() => 'redirect' as const));
    if (s?.region) contenders.push(at(page, s.region, 'the success region').waitFor({ state: 'visible', timeout: timeoutMs }).then(() => (s.kind === 'otp' ? 'otp' : 'inline') as Outcome));
    contenders.push(expect(page.locator('[aria-invalid="true"]')).not.toHaveCount(0, { timeout: timeoutMs }).then(() => 'error' as const));
    return Promise.any(contenders).catch(() => 'timeout' as const);
  }

  /** The field shows this message: aria-invalid + its description (aria-describedby), never colour (rule 2). */
  async expectError(key: string, text: string): Promise<void> {
    if (key === 'form') {
      await expect(at(this.page, this.form.errorDisplay.alert, 'the form alert')).toContainText(text);
      return;
    }
    const f = this.field(key);
    const c = this.errorControl(f);
    if (this.form.errorDisplay.ariaInvalid) await expect(c, `${f.label} is marked invalid`).toHaveAttribute('aria-invalid', 'true');
    if (this.form.errorDisplay.describedBy) await expect(c, `${f.label} is described by its message`).toHaveAccessibleDescription(new RegExp(escapeRe(text)));
    else await expect(at(this.page, this.form.locator, 'the form')).toContainText(text);
  }

  /** Fill and submit validly, and get to the OTP step. */
  async reachOtp(): Promise<void> {
    await this.open();
    await this.fillAll();
    await this.press(this.form.multiStep ? this.lastStep : null);
    expect(await this.outcome(), 'a valid submission leads to the OTP step').toBe('otp');
    await expect(this.input(this.form.otp!.field)).toBeVisible();
  }

  /** Actions recorded in a check: reveal a field, choose a value, click a control, press a key. */
  async doActions(actions: CheckAction[], scope?: PwLocator): Promise<void> {
    for (const a of actions) {
      const field = this.form.fields.find((x) => x.key === a.target);
      if (field && (a.action === 'select' || a.action === 'check' || a.action === 'fill')) {
        await this.fill(field, a.value ?? 'checked');
        continue;
      }
      await runAction(this.page, a, scope);
    }
  }
}

/** One page action on a component control. */
export async function runAction(page: Page, a: CheckAction, scope?: PwLocator): Promise<void> {
  if (a.action === 'press') {
    await page.keyboard.press(a.value ?? '');
    return;
  }
  const l = at(scope ?? page, a.locator, a.target);
  if (a.action === 'click') await l.click();
  else if (a.action === 'select') await l.selectOption(a.value ?? '');
  else if (a.action === 'check') await l.check();
  else await l.fill(a.value ?? '');
}

/**
 * A text the agent observed, in snapshot form ('button "Captions" [pressed]'), as an assertion:
 * the element by role and name, with its state markers; plain text otherwise.
 */
export async function expectObserved(page: Page, observed: string): Promise<void> {
  const m = /^-?\s*([a-z]+)\s+"([^"]+)"((?:\s*\[[^\]]+\])*)\s*(?::\s*(.*))?$/.exec(observed.trim());
  if (!m) {
    await expect(page.getByText(observed, { exact: false })).toBeVisible();
    return;
  }
  const l = page.getByRole(m[1] as Role, { name: m[2], exact: true });
  await expect(l).toBeVisible();
  const markers = m[3] ?? '';
  if (/\[pressed\]/.test(markers)) await expect(l).toHaveAttribute('aria-pressed', 'true');
  if (/\[checked\]/.test(markers)) await expect(l).toBeChecked();
  if (/\[disabled\]/.test(markers)) await expect(l).toBeDisabled();
  if (/\[expanded\]/.test(markers)) await expect(l).toHaveAttribute('aria-expanded', 'true');
  if (m[4]) await expect(l).toContainText(m[4]);
}
