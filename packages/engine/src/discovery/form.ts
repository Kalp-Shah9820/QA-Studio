/**
 * Form discovery (spec §5.2, form mode), deterministic, through MCP tool calls only:
 * inventory → required errors → dependencies → required errors for revealed fields → invalid
 * probes → valid fill (per step) → server-side checks → submit → success shape → OTP probe → reset.
 */
import { McpToolError } from '../mcp/client.js';
import { located, sleep } from './driver.js';
import type { Driver } from './driver.js';
import type { RawCandidate } from './locators.js';
import type {
  ButtonEvidence,
  Dependency,
  DependencyEffect,
  FieldEvidence,
  FormEvidence,
  InvalidProbeResult,
  ObservedText,
  OtpEvidence,
  RegionEvidence,
  StepEvidence,
  SuccessEvidence,
} from './types.js';
import {
  invalidProbes,
  isCaptcha,
  isOtp,
  isTextLike,
  validValue,
  wrongButWellFormed,
} from './values.js';
import type { FieldFacts, ValueChoice } from './values.js';

// ---------- shapes returned by inpage.js ----------

interface RawDescribed {
  id: string;
  text: string;
  visible: boolean;
  found: boolean;
}
interface RawOption {
  value: string;
  label: string;
  disabled?: boolean;
  ref?: string;
  candidates?: RawCandidate[];
}
export interface RawField {
  ref: string;
  controlRef: string;
  wrapperRef: string | null;
  key: string;
  name: string | null;
  id: string | null;
  tag: string;
  type: string;
  role: string | null;
  label: string;
  labelText: string;
  required: boolean;
  pattern: string | null;
  minLength: number | null;
  maxLength: number | null;
  min: string | null;
  max: string | null;
  inputMode: string | null;
  autocomplete: string | null;
  placeholder: string | null;
  options: RawOption[] | null;
  visible: boolean;
  enabled: boolean;
  describedBy: RawDescribed[];
  messageAttributes: Record<string, string>;
  controls: { attribute: string; value: string; targetRef: string | null } | null;
  wrapperClasses: string[];
  controlClasses: string[];
  stepIndex: number | null;
  value: string | null;
  checked: boolean | null;
  candidates: RawCandidate[];
}
interface RawButton {
  ref: string;
  tag: string;
  type: string;
  name: string;
  disabled: boolean;
  visible: boolean;
  stepIndex: number | null;
  candidates: RawCandidate[];
  stepCandidates?: RawCandidate[] | null;
}
interface RawLive {
  ref: string;
  role: string | null;
  ariaLive: string | null;
  text: string;
  visible: boolean;
  candidates: RawCandidate[];
}
interface RawStep {
  index: number;
  ref: string;
  title: string;
  visible: boolean;
  candidates: RawCandidate[];
}
export interface RawForm {
  ref: string;
  id: string | null;
  name: string;
  visible: boolean;
  candidates: RawCandidate[];
  steps: RawStep[];
  fields: RawField[];
  buttons: RawButton[];
  liveRegions: RawLive[];
}
interface FieldState {
  key: string;
  ref: string;
  visible: boolean;
  enabled: boolean;
  value: string;
  checked: boolean | null;
  invalid: boolean;
  describedBy: RawDescribed[];
  wrapperClasses: string[];
  controlClasses: string[];
  errorTexts: { ref: string; text: string; classes: string[] }[];
  options: RawOption[] | null;
}
interface FormState {
  url: string;
  visible: boolean;
  steps: { index: number; ref: string; visible: boolean }[];
  fields: FieldState[];
  liveRegions: RawLive[];
  buttons: { ref: string; name: string; disabled: boolean; visible: boolean }[];
}
interface RawRegion {
  ref: string;
  visible: boolean;
  heading: { ref: string; text: string; level: number | null; candidates: RawCandidate[] } | null;
  text: string;
  paragraphs: { ref: string; text: string; candidates: RawCandidate[] }[];
  forms: string[];
  inputs: { ref: string; name: string | null; accName: string; autocomplete: string | null; inputMode: string | null; type: string }[];
  buttons: { ref: string; name: string; type: string; disabled: boolean; visible: boolean; candidates: RawCandidate[] }[];
  candidates: RawCandidate[];
}
interface RawOutcome {
  url: string;
  title: string;
  h1: string | null;
  urlChanged: boolean;
  shown: RawRegion[];
  invalidRefs: string[];
  alerts: { ref: string; text: string }[];
  inflight: number;
  quietMs: number;
  ms: number;
}

export interface FormContext {
  pageUrl: string;
  otp: string;
  otpSource: 'env OTP' | 'default 000000';
  resendWait: boolean;
  today: Date;
}

// ---------- helpers ----------

export function normKey(name: string): string {
  return name.replace(/^\.\//, '');
}

function kindOf(type: string): FieldEvidence['kind'] {
  const known = ['text', 'email', 'tel', 'url', 'number', 'date', 'textarea', 'select', 'checkbox', 'radio'];
  if (known.includes(type)) return type as FieldEvidence['kind'];
  if (type === 'search' || type === 'password') return 'text';
  return 'other';
}

export function factsOf(f: RawField): FieldFacts {
  return {
    key: f.key,
    label: f.label,
    type: f.type,
    pattern: f.pattern,
    minLength: f.minLength,
    maxLength: f.maxLength,
    min: f.min,
    max: f.max,
    autocomplete: f.autocomplete,
    inputMode: f.inputMode,
    options: f.options?.map((o) => ({ value: o.value, label: o.label, disabled: o.disabled ?? false })) ?? null,
    hints: f.describedBy.filter((x) => x.visible && x.text).map((x) => x.text),
  };
}

const obs = (text: string, phase: string, screenshot: string | null = null): ObservedText => ({ text, phase, screenshot });

function button(b: RawButton): ButtonEvidence {
  return {
    name: b.name,
    type: b.type,
    disabled: b.disabled,
    visible: b.visible,
    step: b.stepIndex !== null && b.stepIndex >= 0 ? b.stepIndex : null,
    withinStep: b.stepCandidates ? located(b.stepCandidates) : null,
    ...located(b.candidates),
  };
}

function region(r: RawRegion): RegionEvidence {
  return {
    ...located(r.candidates),
    heading: r.heading
      ? { text: r.heading.text, level: r.heading.level, ...located(r.heading.candidates) }
      : null,
    texts: r.paragraphs.map((p) => ({ text: p.text, ...located(p.candidates) })),
  };
}

function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}`;
  } catch {
    return url;
  }
}

/** The error text shown for a field: aria-describedby texts that are not hints; else an error-class element. */
function errorText(s: FieldState | undefined, hintIds: Set<string>): { text: string; messageClass: string | null } | null {
  if (!s) return null;
  const described = s.describedBy.filter((x) => x.visible && x.text && !hintIds.has(x.id)).map((x) => x.text);
  const cls = s.errorTexts[0]?.classes.find((c) => /error|invalid/i.test(c)) ?? null;
  if (described.length) return { text: described.join(' '), messageClass: cls };
  const fallback = s.errorTexts.find((e) => e.text);
  return fallback ? { text: fallback.text, messageClass: cls } : null;
}

/** Click a button and wait until the page is idle (requests done, DOM quiet). */
async function press(d: Driver, b: { ref: string; name: string }, idleMs = 4000): Promise<void> {
  await d.click(b.ref, `${b.name} button`);
  await d.waitIdle(idleMs, 300);
}

async function awaitOutcome(d: Driver, beforeUrl: string, regions: string[], maxMs = 12000): Promise<RawOutcome> {
  const start = Date.now();
  let last: RawOutcome | null = null;
  while (Date.now() - start < maxMs) {
    const left = maxMs - (Date.now() - start);
    last = await d.qa<RawOutcome>('waitOutcome', beforeUrl, regions, Math.min(4000, Math.max(200, left)), 400);
    const idle = last.inflight === 0 && last.quietMs >= 400;
    if (last.urlChanged || (idle && (last.shown.length || last.invalidRefs.length || last.alerts.length))) break;
  }
  if (!last) last = await d.qa<RawOutcome>('outcome', beforeUrl, regions);
  last.ms = Date.now() - start;
  return last;
}

function stateMap(s: FormState): Map<string, FieldState> {
  return new Map(s.fields.map((f) => [f.key, f]));
}

/** The form's ref no longer resolves (a navigation happened: refs restart on every new document). */
export class FormGoneError extends Error {
  constructor(readonly url: string) {
    super(`The form is no longer on the page (${url}).`);
  }
}

/** A validation probe press really submitted the form; `outcome` is what the submit led to. */
export class ProbeSubmittedError extends Error {
  constructor(
    readonly phase: string,
    readonly outcome: RawOutcome,
  ) {
    super(`The "${phase}" press submitted the form.`);
  }
}

/** Current state of a form; throws FormGoneError when the form is not on the page any more. */
async function stateOf(d: Driver, formRef: string): Promise<FormState> {
  const st = await d.qa<FormState | null>('formState', formRef);
  if (!st) {
    const { url } = await d.qa<{ url: string }>('outcome', '', []);
    throw new FormGoneError(url);
  }
  return st;
}

/** Ids of aria-describedby targets that are VISIBLE hints at load. A hidden pre-rendered error is no hint. */
function visibleHintIds(described: RawDescribed[]): Set<string> {
  return new Set(described.filter((x) => x.visible && x.text).map((x) => x.id));
}

/**
 * Whether the page after a press shows that the form was really submitted: a URL change, the form gone or
 * hidden, a verification panel, or a revealed panel while no field shows an error. A revealed panel that
 * reads as an error ("does not match", "try again") is an error banner, not a submit.
 */
export function looksSubmitted(
  out: Pick<RawOutcome, 'urlChanged' | 'shown' | 'invalidRefs'>,
  st: Pick<FormState, 'visible'> | null,
  fieldErrors: boolean,
): boolean {
  if (out.urlChanged || !st || !st.visible) return true;
  const shown = out.shown.filter((r) => r.visible);
  if (shown.some(isOtpRegion)) return true;
  if (out.invalidRefs.length || fieldErrors) return false;
  return shown.some((r) => r.text && !ERROR_WORDS.test(r.text));
}

const ERROR_WORDS =
  /\b(error|errors|invalid|incorrect|wrong|failed|failure|does not match|did not match|doesn't match|try again|could not|couldn't|cannot|can't|unable|required|please (enter|check|correct|fix|select))\b/i;

// ---------- discovery ----------

export async function discoverForm(d: Driver, ctx: FormContext): Promise<FormEvidence | null> {
  d.phase('form:inventory');
  const forms = await d.qa<RawForm[]>('forms');
  const form = forms
    .filter((f) => f.visible && f.fields.length)
    .sort((a, b) => b.fields.filter((x) => x.visible).length - a.fields.filter((x) => x.visible).length)[0];
  if (!form) {
    d.warn('No visible form with fields was found on the page.');
    return null;
  }
  d.phase('form:found', `${form.name || form.id || form.ref}: ${form.fields.length} fields, ${form.steps.length || 1} step(s)`);
  await d.screenshot('form-initial', 'Form as loaded', 'inventory');
  await d.snapshot('form-initial');

  const raw = new Map(form.fields.map((f) => [f.key, f]));
  const baselineWrapper = new Map(form.fields.map((f) => [f.key, new Set(f.wrapperClasses)]));
  const ev = new Map<string, FieldEvidence>();
  for (const f of form.fields) ev.set(f.key, initialField(f, ctx.today));
  /**
   * A field's hints: the aria-describedby texts it shows the first time it is seen visible, before any press
   * for it. A field in a hidden step or a hidden conditional field is learned when it appears. A pre-rendered
   * error that is still hidden then is not a hint, so it is read as the error later.
   */
  const hintIds = new Map<string, Set<string>>();
  const learnHints = (fields: { key: string; visible: boolean; describedBy: RawDescribed[] }[]) => {
    for (const f of fields) {
      if (!f.visible || hintIds.has(f.key)) continue;
      hintIds.set(f.key, visibleHintIds(f.describedBy));
      const e = ev.get(f.key);
      const text = f.describedBy.filter((x) => x.visible && x.text).map((x) => x.text).join(' ');
      if (e && !e.hint && text) e.hint = text;
    }
  };
  learnHints(form.fields);

  const alertMessages: ObservedText[] = [];
  const addedClasses = new Map<string, number>();
  let messageClass: string | null = null;
  let describedByUsed = false;
  let ariaInvalidUsed = false;

  /** Read errors for `keys` from the current state; returns key → text. */
  const readErrors = async (keys: string[], phase: string, shot: string | null) => {
    const st = await stateOf(d, form.ref);
    const map = stateMap(st);
    const out = new Map<string, string>();
    for (const k of keys) {
      const s = map.get(k);
      const e = errorText(s, hintIds.get(k) ?? new Set());
      if (!s || !e) continue;
      out.set(k, e.text);
      if (s.invalid) ariaInvalidUsed = true;
      if (s.describedBy.some((x) => x.visible && x.text === e.text)) describedByUsed = true;
      messageClass ??= e.messageClass;
      const base = baselineWrapper.get(k) ?? new Set();
      for (const c of s.wrapperClasses) if (!base.has(c)) addedClasses.set(c, (addedClasses.get(c) ?? 0) + 1);
    }
    for (const lr of st.liveRegions) {
      if (lr.visible && lr.text && lr.role === 'alert' && !alertMessages.some((m) => m.text === lr.text)) {
        alertMessages.push(obs(lr.text, phase, shot));
      }
    }
    return { errors: out, state: st };
  };

  const steps: StepEvidence[] = [];
  const dependencies: Dependency[] = [];
  const stepCount = Math.max(1, form.steps.length);
  const multi = form.steps.length >= 2;
  const inStep = (f: RawField, i: number) => fieldInStep(f.stepIndex, i, multi, stepCount);
  const submitRaw = form.buttons.find((b) => b.type === 'submit') ?? null;
  const finish = (out: RawOutcome | null) =>
    finishForm(d, form, ev, steps, dependencies, alertMessages, addedClasses, messageClass, describedByUsed, ariaInvalidUsed, ctx, out);

  /**
   * Press the step's trigger for a validation probe. When that trigger can really submit the form (the
   * submit button, or the last step), check afterwards that it did not: a step with no required field, or
   * an "invalid" value the site accepts, would otherwise post the form and leave discovery on the wrong page.
   */
  /** Whether the outcome of a press means the form was really posted (see looksSubmitted). */
  const submittedAfter = async (out: RawOutcome) => {
    const st = await d.qa<FormState | null>('formState', form.ref);
    const fieldErrors = (st?.fields ?? []).some((f) => f.invalid || errorText(f, hintIds.get(f.key) ?? new Set()) !== null);
    return looksSubmitted(out, st, fieldErrors);
  };

  const probePress = async (trigger: RawButton, canSubmit: boolean, phase: string, idleMs = 4000) => {
    // A disabled trigger (some forms enable Submit only when valid) cannot be pressed: that is the result.
    if (!(await isEnabled(d, trigger.ref))) {
      d.session.emit({ type: 'finding', message: `"${trigger.name}" is disabled (${phase}); not pressed.` });
      return;
    }
    if (!canSubmit) {
      await press(d, trigger, idleMs);
      return;
    }
    const before = await stateOf(d, form.ref);
    const regions = await d.qa<string[]>('hiddenRegions');
    await press(d, trigger, idleMs);
    const out = await d.qa<RawOutcome>('outcome', before.url, regions);
    if (await submittedAfter(out)) {
      out.ms = 0;
      throw new ProbeSubmittedError(phase, out);
    }
  };

  /** Set when the walk through the steps cannot go on: later steps are hidden, so there is nothing to submit. */
  let stopped = false;
  try {
    for (let i = 0; i < stepCount; i++) {
      const label = multi ? `step ${i + 1}` : 'form';
      const last = i === stepCount - 1;
      const stepFields = form.fields.filter((f) => inStep(f, i));
      const trigger = form.buttons[pickTrigger(form.buttons, i, multi, last)] ?? null;
      const back = multi
        ? (form.buttons.find((b) => b.stepIndex === i && /back|previous|prev\b/i.test(b.name)) ??
          (i > 0 ? form.buttons.find((b) => b.stepIndex === -1 && /back|previous|prev\b/i.test(b.name)) : undefined) ??
          null)
        : null;
      const rawStep = form.steps[i];
      const step: StepEvidence = {
        index: i,
        title: rawStep?.title ?? '',
        fields: stepFields.map((f) => normKey(f.key)),
        next: multi && trigger && trigger.type !== 'submit' ? button(trigger) : null,
        back: back ? button(back) : null,
        advanced: null,
        ...located(rawStep?.candidates),
      };
      steps.push(step);
      if (!trigger) {
        d.warn(`No submit or Next button found for ${label}; validation was not probed.`);
        if (multi && !last) {
          stopped = true;
          break;
        }
        continue;
      }
      // Can this press post the form? The submit button, or anything on the last step.
      const canSubmit = !multi || last || trigger.type === 'submit';

      // 1. Required errors on an empty submit.
      const startState = await stateOf(d, form.ref);
      learnHints(startState.fields);
      const atStart = stateMap(startState);
      d.phase('form:required', label);
      await probePress(trigger, canSubmit, `${label} empty submit`);
      let shot = await d.screenshot(`${label}-required`, `Errors after an empty submit (${label})`, 'required');
      const req1 = await readErrors(stepFields.map((f) => f.key), 'required', shot);
      for (const [k, text] of req1.errors) setRequired(ev.get(k), text, shot);

      // 2. Dependencies: change each controller and watch the other fields.
      d.phase('form:dependencies', label);
      for (const ctl of stepFields) {
        const dep = await probeDependency(d, form, ctl, i, multi);
        if (dep) dependencies.push(dep);
      }

      // 3. Required errors for fields that became active.
      const active = (await stateOf(d, form.ref)).fields;
      learnHints(active);
      const revealed = stepFields.filter((f) => {
        const s = active.find((a) => a.key === f.key);
        const s0 = atStart.get(f.key);
        return s && s.visible && s.enabled && (!s0?.visible || !s0.enabled) && !ev.get(f.key)?.messages.required;
      });
      if (revealed.length) {
        d.phase('form:required-revealed', revealed.map((f) => normKey(f.key)).join(', '));
        await probePress(trigger, canSubmit, `${label} revealed-fields submit`);
        shot = await d.screenshot(`${label}-required-revealed`, `Errors for revealed fields (${label})`, 'required');
        const req2 = await readErrors(revealed.map((f) => f.key), 'required:revealed', shot);
        for (const [k, text] of req2.errors) setRequired(ev.get(k), text, shot);
      }

      // 4. Invalid values, one rule at a time.
      d.phase('form:invalid', label);
      for (const f of stepFields) {
        const s = active.find((a) => a.key === f.key);
        if (!s?.visible || !s.enabled) continue;
        if (!isTextLike(f.type) && f.type !== 'number' && f.type !== 'date') continue;
        const e = ev.get(f.key);
        if (!e || e.special === 'otp') continue;
        for (const p of invalidProbes(factsOf(f), e.validValue?.value ?? null)) {
          const pressIt = () => probePress(trigger, canSubmit, `${normKey(f.key)} ${p.rule} probe`, 3000);
          e.messages.invalid.push(await probeInvalid(d, f, p.rule, p.value, pressIt, readErrors));
        }
      }

      // 5. Fill valid values in DOM order.
      d.phase('form:fill', label);
      await fillValid(d, form, stepFields, ev);
      const after = await readErrors(stepFields.map((f) => f.key), 'fill', null);
      for (const [k, text] of after.errors) {
        const visible = after.state.fields.find((x) => x.key === k)?.visible;
        if (visible) d.warn(`Field "${normKey(k)}" still shows an error after a valid fill: ${text}`);
      }

      if (multi && !last) {
        d.phase('form:next', label);
        if (await isEnabled(d, trigger.ref)) await press(d, trigger);
        const st = await stateOf(d, form.ref);
        step.advanced = st.steps[i + 1]?.visible === true;
        if (!step.advanced) {
          d.warn(`Step ${i + 2} did not appear after a valid fill and "${trigger.name}".`);
          stopped = true;
          break;
        }
        await d.screenshot(`step ${i + 2}`, `Step ${i + 2} after Next`, 'steps');
      }
    }

    // 6. Server-side checks (a captcha that only the server verifies).
    for (const e of ev.values()) {
      if (e.special !== 'captcha' || !e.validValue) continue;
      const f = raw.get(rawKey(form, e.key));
      if (!f || !submitRaw) continue;
      const wrong = wrongButWellFormed(factsOf(f), e.validValue.value);
      if (!wrong) continue;
      d.phase('form:server-check', e.key);
      await d.type(f.controlRef, wrong, `${f.label} field`);
      const before = await stateOf(d, form.ref);
      const regions = await d.qa<string[]>('hiddenRegions');
      await d.click(submitRaw.ref, `${submitRaw.name} button`);
      const out = await awaitOutcome(d, before.url, regions, 10000);
      // Accepted only if it looks like a real submit: a revealed error banner is not acceptance.
      if (await submittedAfter(out)) {
        d.warn(`A wrong ${e.label} ("${wrong}") was accepted by the server.`);
        e.messages.server.push({ ...obs('(accepted)', 'server'), value: wrong });
        return finish(out);
      }
      const shotS = await d.screenshot(`server-${e.key}`, `Server error for ${e.label}`, 'server', { ref: f.wrapperRef ?? f.ref });
      const r = await readErrors([f.key], 'server', shotS);
      const text = r.errors.get(f.key);
      if (text) e.messages.server.push({ ...obs(text, 'server', shotS), value: wrong });
      else d.warn(`No error was shown for a wrong ${e.label}.`);
      await d.type(f.controlRef, e.validValue.value, `${f.label} field`);
    }
  } catch (err) {
    if (err instanceof ProbeSubmittedError) {
      // The form was posted by a probe: what it led to is the real submit result; stop probing validation.
      d.warn(`${err.message} Validation probing stopped there; that result is recorded as the submit result.`);
      return finish(err.outcome);
    }
    if (err instanceof FormGoneError || err instanceof McpToolError) {
      d.warn(`${err.message} Form discovery stopped; the evidence covers what was probed until then.`);
      return finish(null);
    }
    throw err;
  }
  if (stopped) {
    d.warn('The later steps could not be reached, so the form was not submitted.');
    return finish(null);
  }

  // 7. Submit with valid values.
  if (!submitRaw) {
    d.warn('No submit button found; success was not probed.');
    return finish(null);
  }
  d.phase('form:submit');
  try {
    if (!(await isEnabled(d, submitRaw.ref))) {
      d.warn(`"${submitRaw.name}" is still disabled after a valid fill; the form was not submitted.`);
      return finish(null);
    }
    const before = await stateOf(d, form.ref);
    const regions = await d.qa<string[]>('hiddenRegions');
    await d.click(submitRaw.ref, `${submitRaw.name} button`);
    return finish(await awaitOutcome(d, before.url, regions));
  } catch (err) {
    if (!(err instanceof FormGoneError) && !(err instanceof McpToolError)) throw err;
    d.warn(`${err.message} The form could not be submitted.`);
    return finish(null);
  }
}

/** Whether a button (by ref) is on the page, visible and enabled, so a click can work. */
async function isEnabled(d: Driver, ref: string): Promise<boolean> {
  const x = await d.qa<{ exists: boolean; enabled: boolean; visible?: boolean }>('exists', ref);
  return x.exists && x.enabled && x.visible !== false;
}

function rawKey(form: RawForm, key: string): string {
  return form.fields.find((f) => normKey(f.key) === key)?.key ?? key;
}

function initialField(f: RawField, today: Date): FieldEvidence {
  const facts = factsOf(f);
  const special = isOtp(facts) ? 'otp' : isCaptcha(facts) ? 'captcha' : null;
  const valid: ValueChoice | null = special === 'otp' ? null : validValue(facts, today);
  const hint = f.describedBy.filter((x) => x.visible && x.text).map((x) => x.text).join(' ') || null;
  const loc = located(f.candidates);
  return {
    key: normKey(f.key),
    name: f.name,
    label: f.label,
    kind: kindOf(f.type),
    inputType: f.type,
    role: f.role,
    step: f.stepIndex !== null && f.stepIndex >= 0 ? f.stepIndex : null,
    required: f.required,
    requiredSource: f.required ? 'attribute' : 'none',
    constraints: {
      pattern: f.pattern,
      minLength: f.minLength,
      maxLength: f.maxLength,
      min: f.min,
      max: f.max,
      inputMode: f.inputMode,
      autocomplete: f.autocomplete,
      placeholder: f.placeholder,
    },
    options:
      f.options?.map((o) => ({
        value: o.value,
        label: o.label,
        ...(o.candidates ? located(o.candidates) : {}),
      })) ?? null,
    hint,
    initial: { visible: f.visible, enabled: f.enabled },
    conditional: null,
    messageAttributes: f.messageAttributes,
    messages: { required: null, invalid: [], server: [] },
    validValue: valid,
    idHashed: f.id ? /\d{5,}/.test(f.id) || /^\d/.test(f.id) : false,
    special,
    ...loc,
  };
}

function setRequired(e: FieldEvidence | undefined, text: string, shot: string | null): void {
  if (!e || e.messages.required) return;
  e.messages.required = obs(text, 'required', shot);
  e.required = true;
  e.requiredSource = e.requiredSource === 'attribute' ? 'attribute+observed' : 'observed';
}

/**
 * The button that moves a step on: Next on a middle step, Submit on the last one (or a single-step form).
 * Buttons inside the step come first; a button outside every step container (stepIndex -1, e.g. one shared
 * Next or a Submit below the steps) is used when the step has none of its own.
 */
export function pickTrigger(
  buttons: Pick<RawButton, 'type' | 'name' | 'stepIndex'>[],
  step: number,
  multi: boolean,
  last: boolean,
): number {
  const own = (b: Pick<RawButton, 'stepIndex'>) => !multi || b.stepIndex === step;
  const shared = (b: Pick<RawButton, 'stepIndex'>) => multi && b.stepIndex === -1;
  const isNext = (b: Pick<RawButton, 'type' | 'name'>) => b.type !== 'submit' && /next|continue/i.test(b.name);
  const isSubmit = (b: Pick<RawButton, 'type'>) => b.type === 'submit';
  const named = (b: Pick<RawButton, 'name'>) => /submit|send|continue|save|confirm/i.test(b.name);
  const order: [(b: Pick<RawButton, 'stepIndex'>) => boolean, (b: Pick<RawButton, 'type' | 'name'>) => boolean][] =
    multi && !last
      ? [[own, isNext], [own, isSubmit], [own, named], [shared, isNext], [shared, isSubmit], [shared, named]]
      : [[own, isSubmit], [own, named], [shared, isSubmit], [shared, named]];
  for (const [where, what] of order) {
    const j = buttons.findIndex((b) => where(b) && what(b));
    if (j >= 0) return j;
  }
  return -1;
}

/** Fields of step `i`. A field outside every step container (stepIndex -1) is filled with the last step. */
export function fieldInStep(stepIndex: number | null, i: number, multi: boolean, stepCount: number): boolean {
  return !multi || stepIndex === i || (stepIndex === -1 && i === stepCount - 1);
}

type ReadErrors = (keys: string[], phase: string, shot: string | null) => Promise<{ errors: Map<string, string>; state: FormState }>;

async function probeInvalid(
  d: Driver,
  f: RawField,
  rule: InvalidProbeResult['rule'],
  value: string,
  pressTrigger: () => Promise<void>,
  readErrors: ReadErrors,
): Promise<InvalidProbeResult> {
  const desc = `${f.label} field`;
  try {
    await d.type(f.controlRef, value, desc);
    if (rule === 'maxLength') {
      const v = await d.qa<{ length: number } | null>('valueOf', f.controlRef);
      const kept = v?.length ?? value.length;
      if (kept < value.length) {
        await d.type(f.controlRef, '', desc);
        return { rule, value, message: null, acceptedLength: kept, outcome: 'truncated' };
      }
    }
    await pressTrigger();
    const shot = await d.screenshot(`invalid-${normKey(f.key)}-${rule}`, `${f.label}: ${rule} (${value})`, `invalid:${rule}`, {
      ref: f.wrapperRef ?? f.ref,
    });
    const r = await readErrors([f.key], `invalid:${rule}`, shot);
    const text = r.errors.get(f.key);
    await d.type(f.controlRef, '', desc);
    if (rule === 'maxLength') {
      const length = value.length;
      return text
        ? { rule, value, message: obs(text, `invalid:${rule}`, shot), acceptedLength: length, outcome: 'error' }
        : { rule, value, message: null, acceptedLength: length, outcome: 'accepted', note: 'The field kept every character and showed no error.' };
    }
    return text
      ? { rule, value, message: obs(text, `invalid:${rule}`, shot), outcome: 'error' }
      : { rule, value, message: null, outcome: 'accepted', note: 'No error was shown for this value.' };
  } catch (err) {
    // A real submit or a lost form ends validation probing as a whole, not just this probe.
    if (err instanceof ProbeSubmittedError || err instanceof FormGoneError) throw err;
    d.warn(`Invalid probe ${normKey(f.key)}/${rule} failed: ${(err as Error).message}`);
    return { rule, value, message: null, outcome: 'not-tested', note: (err as Error).message.slice(0, 200) };
  }
}

function snapshotOf(st: FormState): Map<string, DependencyEffect['before']> {
  return new Map(
    st.fields.map((f) => [f.key, { visible: f.visible, enabled: f.enabled, optionCount: f.options ? f.options.length : null }]),
  );
}

function diffEffects(
  before: Map<string, DependencyEffect['before']>,
  after: FormState,
  skip: string,
  ms: number,
): DependencyEffect[] {
  const out: DependencyEffect[] = [];
  for (const f of after.fields) {
    if (f.key === skip) continue;
    const b = before.get(f.key);
    if (!b) continue;
    const a = { visible: f.visible, enabled: f.enabled, optionCount: f.options ? f.options.length : null };
    let change: DependencyEffect['change'] | null = null;
    if (b.visible !== a.visible) change = a.visible ? 'shown' : 'hidden';
    else if (b.enabled !== a.enabled) change = a.enabled ? 'enabled' : 'disabled';
    else if (b.optionCount !== a.optionCount) change = 'options';
    if (!change) continue;
    const effect: DependencyEffect = { field: normKey(f.key), change, before: b, after: a, ms };
    if (f.options && (change === 'options' || change === 'enabled')) {
      effect.options = f.options.map((o) => ({ value: o.value, label: o.label }));
    }
    out.push(effect);
  }
  return out;
}

async function probeDependency(d: Driver, form: RawForm, f: RawField, step: number, multi: boolean): Promise<Dependency | null> {
  const isSelect = f.type === 'select';
  const isCheck = f.type === 'checkbox';
  const isRadio = f.type === 'radio';
  if (!isSelect && !isCheck && !isRadio) return null;
  const st0 = await stateOf(d, form.ref);
  const s0 = st0.fields.find((x) => x.key === f.key);
  if (!s0?.visible || !s0.enabled) return null;
  if (multi && !st0.steps[step]?.visible) return null;
  const before = snapshotOf(st0);
  const desc = `${f.label} ${isSelect ? 'dropdown' : isCheck ? 'checkbox' : 'option'}`;
  let action: Dependency['action'];
  try {
    if (isSelect) {
      const opt = (s0.options ?? f.options ?? []).find((o) => o.value && !o.disabled);
      if (!opt) return null;
      if (s0.value === opt.value) return null;
      await d.select(f.controlRef, opt.value, desc);
      action = { kind: 'select', value: opt.value };
    } else if (isCheck) {
      if (s0.checked) return null;
      await d.click(f.controlRef, desc);
      action = { kind: 'check', value: 'checked' };
    } else {
      const opt = (f.options ?? []).find((o) => o.ref);
      if (!opt?.ref || s0.value === opt.value) return null;
      await d.click(opt.ref, `${opt.label} option of ${f.label}`);
      action = { kind: 'radio', value: opt.value };
    }
  } catch (err) {
    d.warn(`Could not change ${normKey(f.key)} to look for dependent fields: ${(err as Error).message}`);
    return null;
  }
  const t0 = Date.now();
  await d.waitIdle(6000, 400);
  const st1 = await stateOf(d, form.ref);
  const effects = diffEffects(before, st1, f.key, Date.now() - t0);
  let reverts: boolean | null = null;
  if (isCheck && effects.length) {
    // Uncheck: do the effects go away? Then check again so the revealed fields stay active.
    try {
      await d.click(f.controlRef, desc);
      await d.waitIdle(4000, 300);
      const st2 = await stateOf(d, form.ref);
      const back = snapshotOf(st2);
      reverts = effects.every((e) => {
        const k = rawKey(form, e.field);
        const now = back.get(k);
        return now?.visible === e.before.visible && now?.enabled === e.before.enabled;
      });
      await d.click(f.controlRef, desc);
      await d.waitIdle(4000, 300);
    } catch (err) {
      if (!(err instanceof McpToolError)) throw err;
      reverts = null;
      d.warn(`Could not uncheck and re-check ${normKey(f.key)}: ${err.message}`);
    }
  }
  if (!effects.length) {
    // Nothing depends on it: put the old value back, so later required checks still see it empty.
    try {
      if (isSelect) await d.select(f.controlRef, s0.value, desc);
      else if (isCheck) await d.click(f.controlRef, desc);
      await d.waitIdle(3000, 300);
    } catch (err) {
      d.warn(`Could not restore ${normKey(f.key)}: ${(err as Error).message}`);
    }
    return null;
  }
  const shot = await d.screenshot(`dependency-${normKey(f.key)}`, `After changing ${f.label}`, 'dependencies');
  void shot;
  d.session.emit({
    type: 'finding',
    message: `${normKey(f.key)} → ${effects.map((e) => `${e.field} ${e.change}`).join(', ')}`,
  });
  return {
    controller: normKey(f.key),
    action,
    declaredBy: f.controls ? f.controls.attribute : null,
    effects,
    reverts,
  };
}

async function fillValid(d: Driver, form: RawForm, fields: RawField[], ev: Map<string, FieldEvidence>): Promise<void> {
  for (const f of fields) {
    const st = await stateOf(d, form.ref);
    const s = st.fields.find((x) => x.key === f.key);
    const e = ev.get(f.key);
    if (!s || !e || !s.visible || !s.enabled) continue;
    const desc = `${f.label} field`;
    try {
      if (f.type === 'checkbox') {
        if (!s.checked) await d.click(f.controlRef, desc);
        continue;
      }
      if (f.type === 'radio') {
        const opt = (f.options ?? []).find((o) => o.ref && !o.disabled);
        if (opt?.ref && s.value !== opt.value) await d.click(opt.ref, `${opt.label} option of ${f.label}`);
        e.validValue ??= opt ? { value: opt.value, source: 'options', fits: true } : null;
        continue;
      }
      if (f.type === 'select') {
        // Options may have been loaded after a controller changed: use the current list.
        const opt = (s.options ?? []).find((o) => o.value && !o.disabled);
        if (!opt) {
          d.warn(`No option to choose in ${normKey(f.key)}.`);
          continue;
        }
        e.validValue = { value: opt.value, source: 'options', fits: true };
        if (s.value !== opt.value) {
          await d.select(f.controlRef, opt.value, desc);
          await d.waitIdle(6000, 400);
        }
        continue;
      }
      if (!e.validValue) continue;
      if (!e.validValue.fits) d.warn(`The value chosen for ${normKey(f.key)} may not meet its constraints: "${e.validValue.value}".`);
      await d.type(f.controlRef, e.validValue.value, desc);
    } catch (err) {
      d.warn(`Could not fill ${normKey(f.key)}: ${(err as Error).message}`);
    }
  }
  await d.waitIdle(3000, 300);
}

// ---------- after submit ----------

function isOtpRegion(r: Pick<RawRegion, 'inputs'>): boolean {
  return r.inputs.some(
    (i) =>
      i.autocomplete === 'one-time-code' ||
      /\b(otp|one.?time|code|passcode|verification)\b/i.test(`${i.name ?? ''} ${i.accName}`),
  );
}

async function successFrom(d: Driver, out: RawOutcome, form: RawForm, label: string): Promise<SuccessEvidence> {
  const base = {
    ms: out.ms,
    url: out.url,
    path: pathOf(out.url),
    title: out.title || null,
    h1: out.h1,
    region: null as RegionEvidence | null,
    errors: [] as SuccessEvidence['errors'],
    alerts: out.alerts.map((a) => a.text),
    screenshot: null as string | null,
  };
  if (out.urlChanged) {
    base.screenshot = await d.screenshot(`${label}-redirect`, `Page after ${label} (redirect)`, 'success');
    return { kind: 'redirect', ...base };
  }
  const shown = out.shown.filter((r) => r.visible);
  const otp = shown.find(isOtpRegion);
  if (otp) {
    base.region = region(otp);
    base.screenshot = await d.screenshot(`${label}-otp`, `Verification step after ${label}`, 'success');
    return { kind: 'otp', ...base };
  }
  const panel = shown.find((r) => r.text);
  if (panel) {
    base.region = region(panel);
    base.screenshot = await d.screenshot(`${label}-inline`, `Inline message after ${label}`, 'success');
    return { kind: 'inline', ...base };
  }
  if (out.invalidRefs.length || out.alerts.length) {
    const st = await d.qa<FormState | null>('formState', form.ref).catch(() => null);
    for (const f of st?.fields ?? []) {
      if (!f.invalid) continue;
      const e = errorText(f, new Set());
      base.errors.push({ field: normKey(f.key), text: e?.text ?? '' });
    }
    base.screenshot = await d.screenshot(`${label}-errors`, `Errors after ${label}`, 'success');
    return { kind: 'error', ...base };
  }
  base.screenshot = await d.screenshot(`${label}-none`, `Nothing changed after ${label}`, 'success');
  return { kind: 'none', ...base };
}

async function finishForm(
  d: Driver,
  form: RawForm,
  ev: Map<string, FieldEvidence>,
  steps: StepEvidence[],
  dependencies: Dependency[],
  alertMessages: ObservedText[],
  addedClasses: Map<string, number>,
  messageClass: string | null,
  describedByUsed: boolean,
  ariaInvalidUsed: boolean,
  ctx: FormContext,
  out: RawOutcome | null,
): Promise<FormEvidence> {
  let success: SuccessEvidence | null = null;
  let otp: OtpEvidence | null = null;
  if (out) {
    success = await successFrom(d, out, form, 'submit');
    d.session.emit({ type: 'finding', message: `Submit result: ${success.kind}` });
    if (success.kind === 'otp') {
      const r = out.shown.find(isOtpRegion);
      if (r) otp = await probeOtp(d, r, ctx);
    } else if (success.kind === 'error') {
      d.warn(`The form showed errors after a valid submit: ${success.errors.map((e) => `${e.field}: ${e.text}`).join('; ') || success.alerts.join('; ')}`);
    } else if (success.kind === 'none') {
      d.warn('Nothing visible happened after a valid submit.');
    }
  }

  // Conditional fields, from the dependencies seen.
  for (const dep of dependencies) {
    for (const e of dep.effects) {
      const f = ev.get(rawKey(form, e.field));
      if (f && !f.conditional && (e.change === 'shown' || e.change === 'enabled')) {
        f.conditional = { controller: dep.controller, effect: e.change, when: `${dep.action.kind} ${dep.action.value}` };
      }
    }
  }

  const reset = success ? await probeReset(d, form, success, ctx) : [];

  const wrapperErrorClass =
    [...addedClasses.entries()].sort((a, b) => Number(/error|invalid/i.test(b[0])) - Number(/error|invalid/i.test(a[0])) || b[1] - a[1])[0]?.[0] ?? null;
  const alertRaw = form.liveRegions.find((l) => l.role === 'alert') ?? null;
  return {
    name: form.name,
    id: form.id,
    multiStep: form.steps.length >= 2,
    steps,
    fields: [...ev.values()],
    submit: (() => {
      const b = form.buttons.find((x) => x.type === 'submit');
      return b ? button(b) : null;
    })(),
    buttons: form.buttons.map(button),
    errorDisplay: {
      ariaInvalid: ariaInvalidUsed,
      describedBy: describedByUsed,
      wrapperErrorClass,
      messageClass,
      alert: alertRaw ? { ...located(alertRaw.candidates), messages: alertMessages } : null,
    },
    dependencies,
    success,
    otp,
    reset,
    ...located(form.candidates),
  };
}

/** After success: go back (redirects only), then reload the form page; record which fields keep a value. */
async function probeReset(d: Driver, form: RawForm, success: SuccessEvidence, ctx: FormContext): Promise<FormEvidence['reset']> {
  d.phase('form:reset');
  const methods: ('back' | 'reload')[] = success.kind === 'redirect' ? ['back', 'reload'] : ['reload'];
  const out: FormEvidence['reset'] = [];
  for (const method of methods) {
    try {
      if (method === 'back') await d.session.call('browser_navigate_back', {});
      else await d.navigate(ctx.pageUrl);
      await d.waitIdle(3000, 300);
      const forms = await d.qa<RawForm[]>('forms');
      const again = forms.find((f) => (form.id && f.id === form.id) || (form.name && f.name === form.name));
      const { url } = await d.qa<{ url: string }>('outcome', '', []);
      if (!again) d.warn(`The form was not found after ${method}.`);
      const filled = (again?.fields ?? [])
        .filter((f) => (f.type === 'checkbox' ? f.checked === true : (f.value ?? '') !== ''))
        .map((f) => normKey(f.key));
      await d.screenshot(`after-${method}`, `Form after ${method}`, 'reset');
      out.push({ method, url, formFound: !!again, filledAfter: filled });
    } catch (err) {
      d.warn(`Reset probe (${method}) failed: ${(err as Error).message}`);
    }
  }
  return out;
}

// ---------- OTP ----------

async function probeOtp(d: Driver, r: RawRegion, ctx: FormContext): Promise<OtpEvidence | null> {
  d.phase('otp:inventory');
  await d.waitIdle(5000, 400);
  const forms = await d.qa<RawForm[]>('forms');
  const otpForm = forms.find((f) => r.forms.includes(f.ref));
  const panel0 = (await d.qa<RawRegion | null>('regionInfo', r.ref)) ?? r;
  if (!otpForm) {
    d.warn('The verification step has no form; OTP was not probed.');
    return null;
  }
  const rawField = otpForm.fields.find((f) => isOtp(factsOf(f))) ?? otpForm.fields[0];
  if (!rawField) return null;
  const field = initialField(rawField, ctx.today);
  field.special = 'otp';
  field.validValue = { value: ctx.otp, source: ctx.otpSource, fits: true };
  const verifyRaw = otpForm.buttons.find((b) => b.type === 'submit') ?? null;
  const resendRaw = panel0.buttons.find((b) => /resend|send (it |the code )?again|new code/i.test(b.name)) ?? null;
  const resendBtn = resendRaw
    ? button({ ...resendRaw, tag: 'button', stepIndex: null })
    : null;
  const sentText = panel0.paragraphs.find((p) => p.text && p.text !== panel0.heading?.text)?.text ?? null;
  const shotSent = await d.screenshot('otp-sent', 'Verification step: code sent', 'otp');
  const sentAt = Date.now();
  const cooldown = resendRaw ? Number(/(\d+)\s*s(?:ec(?:onds?)?)?\b/i.exec(resendRaw.name)?.[1] ?? NaN) : NaN;

  const evd: OtpEvidence = {
    panel: region(panel0),
    form: { name: otpForm.name, ...located(otpForm.candidates) },
    field,
    verify: verifyRaw ? button(verifyRaw) : null,
    sentMessage: sentText ? obs(sentText, 'otp:sent', shotSent) : null,
    resend: {
      button: resendBtn,
      initiallyDisabled: resendRaw ? resendRaw.disabled : null,
      initialLabel: resendRaw ? resendRaw.name : null,
      cooldownSeconds: Number.isFinite(cooldown) ? cooldown : null,
      probed: false,
      enabledAfterMs: null,
      message: null,
      labelAfterResend: null,
    },
    probes: { required: null, invalidFormat: null, wrongCode: null, correctCode: null },
    success: null,
  };
  if (!verifyRaw) {
    d.warn('No Verify button found in the verification step.');
    return evd;
  }
  const hint = visibleHintIds(rawField.describedBy);
  const readOtpError = async (phase: string, shot: string | null) => {
    const st = await stateOf(d, otpForm.ref);
    const s = st.fields.find((x) => x.key === rawField.key);
    const e = errorText(s, hint);
    return e ? obs(e.text, phase, shot) : null;
  };
  try {
    await probeOtpSteps(d, r, ctx, { evd, field, rawField, otpForm, verifyRaw, resendRaw, sentText, sentAt, readOtpError });
  } catch (err) {
    if (!(err instanceof FormGoneError) && !(err instanceof McpToolError)) throw err;
    d.warn(`${err.message} OTP probing stopped; the evidence covers what was probed until then.`);
  }
  return evd;
}

interface OtpProbeState {
  evd: OtpEvidence;
  field: FieldEvidence;
  rawField: RawField;
  otpForm: RawForm;
  verifyRaw: RawButton;
  resendRaw: RegionButton | null;
  sentText: string | null;
  sentAt: number;
  readOtpError: (phase: string, shot: string | null) => Promise<ObservedText | null>;
}
type RegionButton = RawRegion['buttons'][number];

async function probeOtpSteps(d: Driver, r: RawRegion, ctx: FormContext, o: OtpProbeState): Promise<void> {
  const { evd, field, rawField, otpForm, verifyRaw, resendRaw, sentText, sentAt, readOtpError } = o;
  const desc = `${rawField.label} field`;
  const target = rawField.wrapperRef ?? rawField.ref;

  /** Press Verify unless it is disabled (some sites enable it only for a complete code): then say so. */
  const pressVerify = async (phase: string, idleMs?: number) => {
    if (await isEnabled(d, verifyRaw.ref)) {
      await press(d, verifyRaw, idleMs);
      return true;
    }
    d.session.emit({ type: 'finding', message: `"${verifyRaw.name}" is disabled (${phase}); not pressed.` });
    return false;
  };

  // Required.
  d.phase('otp:required');
  await pressVerify('empty code');
  let shot = await d.screenshot('otp-required', 'Verification: empty code', 'otp', { ref: target });
  evd.probes.required = await readOtpError('otp:required', shot);
  if (evd.probes.required) field.messages.required = evd.probes.required;

  // Wrong format.
  const bad = invalidProbes(factsOf(rawField), ctx.otp).find((p) => p.rule === 'pattern' || p.rule === 'minLength');
  if (bad) {
    d.phase('otp:invalid-format');
    await d.type(rawField.controlRef, bad.value, desc);
    await pressVerify(`code "${bad.value}"`);
    shot = await d.screenshot('otp-invalid-format', `Verification: code "${bad.value}"`, 'otp', { ref: target });
    const m = await readOtpError('otp:invalid-format', shot);
    evd.probes.invalidFormat = { value: bad.value, message: m };
    field.messages.invalid.push({ rule: bad.rule, value: bad.value, message: m, outcome: m ? 'error' : 'accepted' });
  }

  // Wrong code (server).
  const wrong = wrongButWellFormed(factsOf(rawField), ctx.otp);
  if (wrong) {
    d.phase('otp:wrong-code');
    await d.type(rawField.controlRef, wrong, desc);
    await pressVerify(`wrong code ${wrong}`, 8000);
    shot = await d.screenshot('otp-wrong-code', `Verification: wrong code ${wrong}`, 'otp');
    const m = await readOtpError('otp:wrong', shot);
    const st = await stateOf(d, otpForm.ref);
    evd.probes.wrongCode = {
      value: wrong,
      message: m,
      alerts: st.liveRegions.filter((l) => l.visible && l.text).map((l) => l.text),
    };
    if (m) field.messages.server.push({ ...m, value: wrong });
    await d.type(rawField.controlRef, '', desc);
  }

  // Resend after the cooldown.
  if (resendRaw) {
    if (!ctx.resendWait) {
      evd.resend.note = 'Skipped: run without --no-resend-wait to wait for the cooldown and press Resend.';
    } else {
      d.phase('otp:resend-wait', evd.resend.cooldownSeconds ? `${evd.resend.cooldownSeconds}s` : undefined);
      const limit = ((evd.resend.cooldownSeconds ?? 60) + 15) * 1000;
      let enabled = false;
      while (Date.now() - sentAt < limit) {
        const x = await d.qa<{ exists: boolean; enabled: boolean }>('exists', resendRaw.ref);
        if (x.exists && x.enabled) {
          enabled = true;
          break;
        }
        await sleep(1000);
      }
      if (!enabled) {
        evd.resend.note = `Resend stayed disabled for ${Math.round(limit / 1000)}s.`;
        d.warn(evd.resend.note);
      } else {
        evd.resend.enabledAfterMs = Date.now() - sentAt;
        d.phase('otp:resend');
        await d.click(resendRaw.ref, 'Resend button');
        // Read the countdown as soon as the request is done: that is the full cooldown.
        await d.qa('waitIdle', 6000, 50);
        const first =
          (await d.qa<RawRegion | null>('regionInfo', r.ref))?.buttons.find((b) => b.ref === resendRaw.ref)?.name ?? null;
        const full = Number(/(\d+)\s*s(?:ec(?:onds?)?)?\b/i.exec(first ?? '')?.[1] ?? NaN);
        if (Number.isFinite(full)) evd.resend.cooldownSeconds = Math.max(full, evd.resend.cooldownSeconds ?? 0);
        await d.waitIdle(4000, 300);
        const p = await d.qa<RawRegion | null>('regionInfo', r.ref);
        shot = await d.screenshot('otp-resent', 'Verification: code sent again', 'otp');
        const texts = (p?.paragraphs ?? []).map((x) => x.text).filter((t) => t && t !== p?.heading?.text);
        const msg = texts.find((t) => t !== sentText) ?? texts[0] ?? null;
        evd.resend.probed = true;
        evd.resend.message = msg ? obs(msg, 'otp:resend', shot) : null;
        evd.resend.labelAfterResend = p?.buttons.find((b) => b.ref === resendRaw.ref)?.name ?? null;
      }
    }
  }

  // Correct code.
  d.phase('otp:correct-code');
  await d.type(rawField.controlRef, ctx.otp, desc);
  const before = await stateOf(d, otpForm.ref);
  const regions = (await d.qa<string[]>('hiddenRegions')).filter((x) => x !== r.ref);
  await d.click(verifyRaw.ref, `${verifyRaw.name} button`);
  const out = await awaitOutcome(d, before.url, regions);
  evd.success = await successFrom(d, out, otpForm, 'otp');
  evd.probes.correctCode = { source: ctx.otpSource, accepted: evd.success.kind === 'inline' || evd.success.kind === 'redirect' };
  if (!evd.probes.correctCode.accepted) d.warn(`The code from ${ctx.otpSource} was not accepted (${evd.success.kind}).`);
}
