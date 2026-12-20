/**
 * The check catalogue: every check the generated suite can run, built from discovery evidence only.
 * Base checks are what every suite runs (spec §5.4: field presence, required-error matrix, invalid cases per
 * field, OTP success / failure / resend, one happy-path submit, reset via back + refresh; page audits).
 * Test cases add their own checks on top (their test data, a component action) through the same book, so
 * equal checks are shared, not repeated.
 */
import type { Locator } from '../discovery/locators.js';
import type { Evidence, FieldEvidence } from '../discovery/types.js';
import { discoveryDay } from '../discovery/values.js';
import type { Check, CheckAction, CheckKind, ContractComponent, ContractField, ContractForm, Expectation, ExpectSource } from './types.js';

/** An expectation seen during discovery. */
export const seen = (kind: Expectation['kind'], target: string | null, value: Expectation['value'], seenAt: string | null): Expectation => ({
  kind,
  target,
  value,
  verified: true,
  source: 'evidence',
  seenAt,
});

/** An audit rule (not page text): verified by definition. */
const rule = (target: string, value: string): Expectation => ({ kind: 'rule', target, value, verified: true, source: 'rule', seenAt: null });

/** An expectation nobody has seen on the page yet: from the sheet or the BRD, never verified. */
export const unseen = (kind: Expectation['kind'], target: string | null, value: Expectation['value'], source: ExpectSource): Expectation => ({
  kind,
  target,
  value,
  verified: false,
  source,
  seenAt: null,
});

export type NewCheck = Omit<Check, 'id' | 'verified'>;

/** The contract's checks, with stable ids and no duplicates. */
export class CheckBook {
  readonly checks: Check[] = [];
  private byKey = new Map<string, string>();

  private key(c: NewCheck): string {
    return JSON.stringify([c.kind, c.field, c.step, c.input?.value ?? null, c.component, c.actions.map((a) => [a.action, a.target, a.value]), c.expected.map((e) => [e.kind, e.target, e.value])]);
  }

  add(c: NewCheck): string {
    const k = this.key(c);
    const known = this.byKey.get(k);
    if (known) return known;
    const id = `CHK-${String(this.checks.length + 1).padStart(3, '0')}`;
    this.checks.push({ ...c, id, verified: c.expected.length > 0 && c.expected.every((e) => e.verified) });
    this.byKey.set(k, id);
    return id;
  }

  get(id: string): Check | undefined {
    return this.checks.find((c) => c.id === id);
  }

  find(pred: (c: Check) => boolean): Check[] {
    return this.checks.filter(pred);
  }
}

const base = (kind: CheckKind, title: string, over: Partial<NewCheck> = {}): NewCheck => ({
  kind,
  title,
  field: null,
  step: null,
  input: null,
  component: null,
  actions: [],
  expected: [],
  origin: 'catalogue',
  ...over,
});

const pathOf = (url: string) => {
  try {
    return new URL(url, 'http://x').pathname;
  } catch {
    return url.split('?')[0] ?? url;
  }
};

/** A date the discovery run used, as a date relative to the day it ran ("today+61d"). */
export function relativeTo(day: string, value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d0 = Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10));
  const d1 = Date.UTC(+value.slice(0, 4), +value.slice(5, 7) - 1, +value.slice(8, 10));
  const n = Math.round((d1 - d0) / 86_400_000);
  return `today${n < 0 ? '-' : '+'}${Math.abs(n)}d`;
}

export function contractField(f: FieldEvidence, brdName: string | null): ContractField {
  return {
    key: f.key,
    label: f.label,
    brdName,
    kind: f.kind,
    required: f.required,
    step: f.step,
    locator: f.best,
    options: f.options?.map((o) => ({ value: o.value, label: o.label })) ?? null,
    constraints: { pattern: f.constraints.pattern, minLength: f.constraints.minLength, maxLength: f.constraints.maxLength, min: f.constraints.min, max: f.constraints.max },
    initial: f.initial,
    conditional: f.conditional,
    validValue: f.validValue?.value ?? null,
    special: f.special,
  };
}

/** A step's Next / Back button: unique on the page, else unique within its step (steps[].locator). */
export const stepButton = (b: { best: Locator | null; withinStep?: { best: Locator | null } | null } | null): Locator | null => b?.best ?? b?.withinStep?.best ?? null;

/** A button whose name counts down ("Resend code in 27s"): match its stable start, not the live number. */
function stableName(l: Locator | null): Locator | null {
  if (!l?.name || l.strategy !== 'role') return l;
  const name = l.name.replace(/\s+in\s+\d+\s*s(?:econds?)?$/i, '');
  if (name === l.name) return l;
  return { ...l, name, playwright: `getByRole('${l.role}', { name: '${name.replace(/'/g, "\\'")}' })` };
}

export function contractForm(e: Evidence, brdNames: Map<string, string>): ContractForm | null {
  const f = e.form;
  if (!f) return null;
  const otp = f.otp;
  return {
    name: f.name,
    locator: f.best,
    multiStep: f.multiStep,
    steps: f.steps.map((s) => ({ index: s.index, title: s.title, locator: s.best, next: stepButton(s.next), back: stepButton(s.back) })),
    submit: f.submit ? { name: f.submit.name, locator: f.submit.best } : null,
    errorDisplay: {
      ariaInvalid: f.errorDisplay.ariaInvalid,
      describedBy: f.errorDisplay.describedBy,
      wrapperErrorClass: f.errorDisplay.wrapperErrorClass,
      messageClass: f.errorDisplay.messageClass,
      alert: f.errorDisplay.alert?.best ?? null,
    },
    fields: f.fields.map((x) => contractField(x, brdNames.get(x.key) ?? null)),
    success: f.success
      ? {
          kind: f.success.kind,
          path: f.success.kind === 'redirect' ? pathOf(f.success.url) : null,
          heading: f.success.h1 && f.success.kind === 'redirect' ? f.success.h1 : (f.success.region?.heading?.text ?? null),
          texts: f.success.region?.texts.map((t) => t.text) ?? [],
          region: f.success.region?.best ?? null,
        }
      : null,
    otp: otp
      ? {
          field: { key: otp.field.key, locator: otp.field.best },
          verify: otp.verify?.best ?? null,
          resend: stableName(otp.resend.button?.best ?? null),
          cooldownSeconds: otp.resend.cooldownSeconds,
          successKind: otp.success?.kind ?? null,
        }
      : null,
  };
}

export function contractComponents(e: Evidence): ContractComponent[] {
  return e.components.map((c) => ({
    kind: c.kind,
    name: c.name,
    locator: c.best,
    controls: c.controls.map((x) => ({ name: x.name, role: x.role, locator: x.best, disabled: x.disabled, pressed: x.aria.pressed ?? null, href: x.href })),
  }));
}

/** The action that shows / enables a conditional field: tick its checkbox, or choose the controlling value. */
export function revealActions(f: NonNullable<Evidence['form']>, x: FieldEvidence): CheckAction[] {
  if (!x.conditional) return [];
  const controller = f.fields.find((y) => y.key === x.conditional!.controller);
  if (!controller) return [];
  return [{ action: controller.kind === 'select' ? 'select' : 'check', target: controller.key, locator: controller.best, value: x.conditional.when.replace(/^\w+\s+/, '') }];
}

/** Expectations for a success that was seen: redirect path + heading, or the inline region's heading/text. */
function successExpect(s: NonNullable<Evidence['form']>['success'], label: string): Expectation[] {
  if (!s) return [];
  const at = s.screenshot ?? label;
  const out: Expectation[] = [];
  if (s.kind === 'redirect') out.push(seen('url', 'page', pathOf(s.url), at));
  const heading = s.kind === 'redirect' ? s.h1 : s.region?.heading?.text;
  if (heading) out.push(seen('text', 'heading', heading, at));
  return out;
}

/** The base catalogue for one item and theme. */
export function buildCatalogue(e: Evidence, ingestPath: string, book: CheckBook): void {
  const page = e.page;
  const h1 = page.headings.find((h) => h.level === 1)?.text ?? null;
  const day = discoveryDay(e.generatedAt);

  // Page load: the page answers at its path with its title and heading.
  book.add(
    base('page-load', `The page ${ingestPath} loads`, {
      expected: [
        seen('url', 'page', ingestPath, 'discovery:open'),
        seen('title', 'page', page.title, 'discovery:open'),
        ...(h1 ? [seen('text', 'heading', h1, 'discovery:open')] : []),
        ...(e.form ? [seen('state', 'form', 'visible', 'discovery:inventory')] : []),
      ],
    }),
  );

  const f = e.form;
  if (f) {
    const visible = f.fields.filter((x) => x.initial.visible && x.special !== 'otp');
    book.add(
      base('field-presence', 'Every field is shown with its label', {
        expected: visible.map((x) => seen('text', x.key, x.label, 'discovery:inventory')),
      }),
    );
    for (const x of f.fields) {
      if (x.special === 'otp') continue;
      if (!x.initial.visible || !x.initial.enabled) {
        book.add(
          base('field-state', `${x.label} is ${!x.initial.visible ? 'hidden' : 'disabled'} at first`, {
            field: x.key,
            step: x.step,
            expected: [seen('state', x.key, !x.initial.visible ? 'hidden' : 'disabled', 'discovery:inventory')],
          }),
        );
      }
      if (x.options?.length) {
        book.add(
          base('field-options', `${x.label} offers its options`, {
            field: x.key,
            step: x.step,
            expected: [seen('options', x.key, x.options.map((o) => o.label), 'discovery:inventory')],
          }),
        );
      }
    }

    // Required-error matrix: one per step (multi-step) or one for the form.
    const steps = f.multiStep ? f.steps.map((s) => s.index) : [null];
    for (const s of steps) {
      const inStep = f.fields.filter((x) => (s === null ? true : x.step === s || (x.step === null && s === steps.length - 1)));
      // Later steps are hidden on load because their step is not shown yet; only conditional fields stay out.
      const shownWithStep = (x: (typeof inStep)[number]) => x.initial.visible || (s !== null && !x.conditional);
      // Conditional fields are validated only once shown / enabled: they get their own check below.
      const msgs = inStep.filter((x) => x.required && !x.conditional && shownWithStep(x) && x.messages.required && x.special !== 'otp');
      if (!msgs.length) continue;
      const alert = f.errorDisplay.alert?.messages.find((m) => s === null || m.phase.includes(`step-${s}`) || m.phase === 'required');
      const button = s !== null && s === steps.length - 1 ? (f.submit?.name ?? 'Submit') : 'Next';
      book.add(
        base('required-empty', s === null ? 'Submitting the empty form shows every required message' : `Step ${s + 1}: ${button} on the empty step shows its required messages`, {
          step: s,
          expected: [
            ...msgs.map((x) => seen('message', x.key, x.messages.required!.text, x.messages.required!.screenshot ?? x.messages.required!.phase)),
            ...(alert && s === null ? [seen('message', 'form', alert.text, alert.screenshot ?? alert.phase)] : []),
          ],
        }),
      );
    }

    // Conditional required fields: required once shown / enabled.
    for (const x of f.fields.filter((y) => y.required && y.conditional && y.messages.required && y.special !== 'otp')) {
      book.add(
        base('required-field', `${x.label} is required once it is ${x.conditional!.effect === 'shown' ? 'shown' : 'enabled'}`, {
          field: x.key,
          step: x.step,
          actions: revealActions(f, x),
          expected: [seen('message', x.key, x.messages.required!.text, x.messages.required!.screenshot ?? x.messages.required!.phase)],
        }),
      );
    }

    // Invalid values, max length, server-side errors: as discovery probed them (conditional fields shown first).
    for (const x of f.fields) {
      const actions = revealActions(f, x);
      for (const p of x.messages.invalid) {
        if (p.outcome === 'error' && p.message) {
          book.add(
            base('invalid-value', `${x.label} rejects "${p.value}" (${p.rule})`, {
              actions,
              field: x.key,
              step: x.step,
              input: { value: p.value, source: 'evidence', relative: x.kind === 'date' ? relativeTo(day, p.value) : null },
              expected: [seen('message', x.key, p.message.text, p.message.screenshot ?? p.message.phase)],
            }),
          );
        }
        if (p.outcome === 'truncated' && typeof p.acceptedLength === 'number') {
          book.add(
            base('max-length', `${x.label} keeps at most ${p.acceptedLength} characters`, {
              actions,
              field: x.key,
              step: x.step,
              input: { value: p.value, source: 'evidence', relative: null },
              expected: [seen('length', x.key, p.acceptedLength, `invalid:${p.rule}`)],
            }),
          );
        }
      }
      for (const m of x.messages.server) {
        book.add(
          base('server-error', `${x.label}: a wrong value is refused by the server`, {
              actions,
            field: x.key,
            step: x.step,
            input: { value: m.value, source: 'evidence', relative: null },
            expected: [seen('message', x.key, m.text, m.screenshot ?? m.phase)],
          }),
        );
      }
    }

    // Dependencies: changing a controller shows / enables / fills another field.
    for (const d of f.dependencies) {
      for (const eff of d.effects) {
        const to = eff.change === 'options' ? (eff.options ?? []).map((o) => o.label) : eff.change;
        book.add(
          base('dependency', `${d.controller} = ${d.action.value} → ${eff.field} ${eff.change}`, {
            field: eff.field,
            actions: [{ action: d.action.kind === 'select' ? 'select' : 'check', target: d.controller, locator: f.fields.find((x) => x.key === d.controller)?.best ?? null, value: d.action.value }],
            expected: [seen(eff.change === 'options' ? 'options' : 'state', eff.field, to, 'discovery:dependencies')],
          }),
        );
        if (eff.change === 'enabled' || eff.change === 'shown') {
          const opts = (eff.options ?? []).map((o) => o.label);
          if (opts.length) {
            book.add(
              base('dependency', `${d.controller} = ${d.action.value} → ${eff.field} options`, {
                field: eff.field,
                actions: [{ action: d.action.kind === 'select' ? 'select' : 'check', target: d.controller, locator: f.fields.find((x) => x.key === d.controller)?.best ?? null, value: d.action.value }],
                expected: [seen('options', eff.field, opts, 'discovery:dependencies')],
              }),
            );
          }
        }
      }
    }

    // Multi-step: Next moves on.
    for (const s of f.steps) {
      const next = f.steps.find((x) => x.index === s.index + 1);
      if (s.advanced && next) {
        book.add(base('step-next', `Step ${s.index + 1}: valid data and Next shows step ${next.index + 1}`, { step: s.index, expected: [seen('text', 'step', next.title, 'discovery:steps')] }));
      }
    }

    // The happy path.
    if (f.success && f.success.kind !== 'otp' && f.success.kind !== 'error' && f.success.kind !== 'none') {
      book.add(base('submit-success', 'A valid submission succeeds', { expected: successExpect(f.success, 'discovery:submit') }));
    }

    // OTP (spec rule 7: OTP success and failure in every form suite that has one).
    const o = f.otp;
    if (o) {
      if (o.sentMessage) book.add(base('otp-sent', 'A valid submission shows the OTP step', { expected: [seen('message', 'otp', o.sentMessage.text, o.sentMessage.screenshot ?? o.sentMessage.phase)] }));
      if (o.probes.required) book.add(base('otp-required', 'Verify with an empty code is refused', { field: o.field.key, expected: [seen('message', o.field.key, o.probes.required.text, o.probes.required.screenshot ?? o.probes.required.phase)] }));
      if (o.probes.invalidFormat?.message) {
        book.add(
          base('otp-format', `A code that is not 6 digits ("${o.probes.invalidFormat.value}") is refused`, {
            field: o.field.key,
            input: { value: o.probes.invalidFormat.value, source: 'evidence', relative: null },
            expected: [seen('message', o.field.key, o.probes.invalidFormat.message.text, o.probes.invalidFormat.message.screenshot ?? 'otp:invalid-format')],
          }),
        );
      }
      if (o.probes.wrongCode?.message) {
        book.add(
          base('otp-wrong', `A wrong code ("${o.probes.wrongCode.value}") is refused`, {
            field: o.field.key,
            input: { value: o.probes.wrongCode.value, source: 'evidence', relative: null },
            expected: [seen('message', o.field.key, o.probes.wrongCode.message.text, o.probes.wrongCode.message.screenshot ?? 'otp:wrong')],
          }),
        );
      }
      const r = o.resend;
      const resendExp: Expectation[] = [];
      if (r.initiallyDisabled) resendExp.push(seen('state', 'resend', 'disabled', 'otp:resend'));
      if (r.cooldownSeconds) resendExp.push(seen('state', 'resend', `countdown ${r.cooldownSeconds}s`, 'otp:resend'));
      if (r.message) resendExp.push(seen('message', 'resend', r.message.text, r.message.screenshot ?? r.message.phase));
      if (resendExp.length) book.add(base('otp-resend', 'Resend is disabled during the cooldown, then sends a new code', { expected: resendExp }));
      if (o.probes.correctCode?.accepted && o.success) {
        book.add(
          base('otp-success', 'The right code (env OTP) completes the form', {
            field: o.field.key,
            input: { value: 'env:OTP', source: 'evidence', relative: null },
            expected: successExpect(o.success, 'otp:success'),
          }),
        );
      }
    }

    // How errors are announced (never by colour, rule 2).
    const a11y: Expectation[] = [];
    if (f.errorDisplay.ariaInvalid) a11y.push(seen('state', 'invalid fields', 'aria-invalid="true"', 'discovery:required'));
    if (f.errorDisplay.describedBy) a11y.push(seen('state', 'invalid fields', 'aria-describedby → message', 'discovery:required'));
    if (a11y.length) book.add(base('error-a11y', 'Invalid fields are marked invalid and linked to their message', { expected: a11y }));

    // Reset after the success page: back, then reload.
    if (f.reset.length) {
      book.add(
        base('reset', 'Form state after browser Back and after a reload', {
          expected: f.reset.map((r) => seen('values', r.method, r.filledAfter, `discovery:reset:${r.method}`)),
        }),
      );
    }
  }

  // Page items: each component with its controls.
  for (const c of e.components) {
    book.add(
      base('component-state', `${c.name ?? c.kind} is shown with its controls`, {
        component: c.name ?? c.kind,
        expected: [seen('state', c.name ?? c.kind, 'visible', 'discovery:components'), ...c.controls.filter((x) => x.visible).slice(0, 12).map((x) => seen('text', c.name ?? c.kind, x.name, 'discovery:components'))],
      }),
    );
  }

  // Page audits (spec §5.4), for every item: rules, not page text.
  book.add(base('audit-a11y', 'Accessibility scan (axe): no serious or critical violations', { expected: [rule('page', 'no serious or critical axe violations')] }));
  book.add(
    base('audit-seo', 'Title and meta description', {
      expected: [seen('title', 'page', page.title, 'discovery:open'), ...(page.meta.description ? [seen('text', 'meta description', page.meta.description, 'discovery:open')] : [rule('meta description', 'present')])],
    }),
  );
  book.add(base('audit-links', `Links answer without errors (${page.links.length} found)`, { expected: [rule('links', 'every internal link answers 2xx/3xx; #anchors exist')] }));
  book.add(base('audit-images', `Images have alt text or are decorative (${page.images.length} found)`, { expected: [rule('images', 'every image has alt text or is marked decorative, and loads')] }));
  book.add(base('audit-console', 'No console errors', { expected: [rule('console', 'no console errors or failed requests')] }));
  book.add(base('audit-performance', 'Performance budget', { expected: [rule('page', 'load event within 3000 ms')] }));
  const widths = [...new Set([375, 768, 1440, ...page.responsive.map((r) => r.width)])].sort((a, b) => a - b);
  book.add(base('audit-responsive', `No horizontal scrolling at ${widths.join(', ')} px`, { expected: [rule('page', `no horizontal scroll at ${widths.join(', ')} px`)] }));
}

/** The locator of a component control, by name (exact, then contains). */
export function findControl(e: Evidence, name: string): { component: string; control: { name: string; best: Locator | null; disabled: boolean; aria: Record<string, string | null>; href: string | null }; option?: { value: string; label: string } } | null {
  const n = name.toLowerCase().trim();
  if (!n) return null;
  for (const pass of [(x: string) => x === n, (x: string) => n.length >= 3 && x.startsWith(n), (x: string) => n.length >= 4 && x.includes(n)]) {
    for (const c of e.components) {
      const hit = c.controls.find((x) => pass(x.name.toLowerCase().trim()));
      if (hit) return { component: c.name ?? c.kind, control: hit };
    }
  }
  // An option of a select control ("Choose the Workshops category" on a Category dropdown).
  for (const c of e.components) {
    for (const x of c.controls) {
      const opt = x.options?.find((o) => o.label.toLowerCase().trim() === n);
      if (opt) return { component: c.name ?? c.kind, control: x, option: opt };
    }
  }
  return null;
}
