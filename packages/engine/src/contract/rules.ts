/**
 * Rule-based mapping of a test case (or an acceptance criterion) to checks. Deterministic, no LLM: this is
 * the mapping when LM Studio is off, and the baseline the LLM's proposal is compared with.
 *
 * A TC is "automated" only through verified checks (every expectation seen on the page). When the TC needs
 * something discovery did not observe, the TC gets a check with unverified expectations and the status
 * "unverified", with the reason (rule 3: never invent expected text).
 */
import { routeTestCase } from '../agent/prompt.js';
import { handsOffSteps } from '../agent/guard.js';
import type { TcAgentResult } from '../agent/types.js';
import type { Evidence, FieldEvidence } from '../discovery/types.js';
import type { TestCase } from '../ingest/types.js';
import { CheckBook, findControl, seen, unseen } from './catalogue.js';
import type { NewCheck } from './catalogue.js';
import { fieldsMentioned, findField, parseTestData, quotedTexts, relativeDate, sameMessage } from './match.js';
import type { NamedField } from './match.js';
import type { Check, CheckKind, Expectation, ReviewItem, TcContractStatus } from './types.js';

export interface MapContext {
  e: Evidence;
  book: CheckBook;
  /** Evidence fields with the BRD's name for each (when matched). */
  fields: (NamedField & { ev: FieldEvidence })[];
  /** The agent's results for this theme, by TC id (M4), if any. */
  agent: Map<string, TcAgentResult>;
  review: ReviewItem[];
}

export interface RuleMapping {
  status: TcContractStatus;
  checks: string[];
  reason: string | null;
  confidence: 'high' | 'medium' | 'low';
  expectedText: { sheet: string; page: string | null; match: 'exact' | 'differs' | 'not-found' } | null;
}

const has = (t: string, re: RegExp) => re.test(t);

const VERB = '(?:[Cc]lick|[Aa]ctivate|[Cc]hoose|[Pp]ress|[Ss]elect|[Tt]ap)';
const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth'];

/** A "leave alone" phrase that names no field: the whole form. */
const GENERIC_PHRASE = /^(?:any|all|the)?\s*(?:data|details|information|anything|values?|input|fields?)?$/i;

/** Texts the agent observed for a TC, when its answer passed the "no invented facts" check. */
export function agentObserved(ctx: MapContext, tcId: string): string[] {
  const r = ctx.agent.get(tcId);
  if (!r || r.source !== 'agent' || r.rejectedAnswer || !r.checks || r.checks.unseen.length) return [];
  return r.status === 'pass' ? r.observed : [];
}

/** A check made for this TC (its own data or action), added to the book. */
function tcCheck(ctx: MapContext, kind: CheckKind, title: string, over: Partial<NewCheck>): string {
  return ctx.book.add({ kind, title, field: null, step: null, input: null, component: null, actions: [], expected: [], origin: 'test-case', ...over });
}

const ofKind = (ctx: MapContext, kind: CheckKind, pred: (c: Check) => boolean = () => true) => ctx.book.find((c) => c.kind === kind && pred(c));

/** List items written in a sentence: "Options are: A, B and C" → [A, B, C]. */
function listIn(text: string): string[] {
  const m = /(?:options are:?|are:|only|lists?)\s+(.+?)(?:\s+are (?:listed|offered|shown)|;|\.$|$)/i.exec(text) ?? /^(.+?)\s+are\s+(?:offered|listed|shown)/i.exec(text);
  if (!m?.[1]) return [];
  return m[1]
    .split(/,\s*|\s+and\s+/)
    .map((s) => s.replace(/^["“]|["”]$/g, '').trim())
    .filter((s) => s && s.length < 60);
}

const isPlaceholder = (label: string) => /^(select|choose|pick)\b/i.test(label) || label === '';

/** The action that shows a conditional field (tick its checkbox / choose the controlling value). */
function revealActions(ctx: MapContext, x: FieldEvidence): Check['actions'] {
  if (!x.conditional) return [];
  const controller = ctx.fields.find((y) => y.key === x.conditional!.controller)?.ev;
  if (!controller) return [];
  return [{ action: controller.kind === 'select' ? 'select' : 'check', target: controller.key, locator: controller.best, value: x.conditional.when.replace(/^\w+\s+/, '') }];
}

/** Pick the evidence message a value should produce, by what kind of value it is. */
function messageFor(f: FieldEvidence, value: string, rel: string | null): { text: string; seenAt: string } | null {
  const errors = f.messages.invalid.filter((p) => p.outcome === 'error' && p.message);
  const distinct = [...new Set(errors.map((p) => p.message!.text))];
  if (!distinct.length) return null;
  const pick = (rule: string) => errors.find((p) => p.rule === rule);
  let p = undefined as (typeof errors)[number] | undefined;
  if (f.kind === 'date') {
    if (!rel) return null; // a date discovery cannot relate to its probes (e.g. a holiday)
    const days = Number(rel.replace(/^today([+-]\d+)d$/, '$1'));
    p = days <= 0 ? pick('min') : pick('max');
  } else if (f.kind === 'number' && value.trim() !== '' && !Number.isNaN(Number(value))) {
    const n = Number(value);
    const min = f.constraints.min !== null ? Number(f.constraints.min) : null;
    const max = f.constraints.max !== null ? Number(f.constraints.max) : null;
    p = min !== null && n < min ? pick('min') : max !== null && n > max ? pick('max') : undefined;
  } else if (f.constraints.minLength !== null && value.length < f.constraints.minLength && pick('minLength')) {
    p = pick('minLength');
  } else {
    p = pick('pattern') ?? pick('type');
  }
  if (!p && distinct.length === 1) p = errors[0];
  return p?.message ? { text: p.message.text, seenAt: p.message.screenshot ?? p.message.phase } : null;
}

/** Compare what the sheet quotes with what the page showed; adds a review item when they differ. */
function compareText(ctx: MapContext, tcId: string, sheet: string | undefined, page: string | null): RuleMapping['expectedText'] {
  if (!sheet) return null;
  if (page === null) return { sheet, page: null, match: 'not-found' };
  if (sameMessage(sheet, page)) return { sheet, page, match: 'exact' };
  ctx.review.push({ kind: 'message-mismatch', ref: tcId, text: `The sheet expects "${sheet}"; the page shows "${page}". The contract uses the page's text: confirm which one is right.` });
  return { sheet, page, match: 'differs' };
}

/** The step a TC is about (multi-step forms), 0-based, or null. */
function stepOf(ctx: MapContext, text: string): number | null {
  const f = ctx.e.form;
  if (!f?.multiStep) return null;
  const m = /\bstep\s+(\d)\b/i.exec(text);
  if (m?.[1]) return Math.max(0, Number(m[1]) - 1);
  if (f.submit && new RegExp(`\\b${f.submit.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text)) return f.steps.length - 1;
  const mentioned = fieldsMentioned(text, ctx.fields);
  const s = mentioned.find((x) => x.ev.step !== null)?.ev.step;
  return s ?? 0;
}

const result = (status: TcContractStatus, checks: string[], reason: string | null, confidence: RuleMapping['confidence'] = 'high', expectedText: RuleMapping['expectedText'] = null): RuleMapping => ({
  status,
  checks,
  reason,
  confidence,
  expectedText,
});

/** Automated when every check is verified; otherwise unverified, naming what was not observed. */
function settle(ctx: MapContext, tcId: string, checks: string[], confidence: RuleMapping['confidence'], expectedText: RuleMapping['expectedText'] = null, why: string | null = null): RuleMapping {
  const ids = [...new Set(checks)];
  const open = ids.map((id) => ctx.book.get(id)).filter((c): c is Check => !!c && !c.verified);
  if (!ids.length) return result('unverified', [], why ?? 'No check could be built for this test case.', 'low', expectedText);
  if (!open.length) return result('automated', ids, null, confidence, expectedText);
  const missing = open.flatMap((c) => c.expected.filter((x) => !x.verified).map((x) => (Array.isArray(x.value) ? x.value.join(', ') : String(x.value))));
  const reason = why ?? `Not observed on the page yet: ${missing.map((m) => `"${m}"`).join(', ')}. Run the agent for ${tcId} (npm run agent -- <item> --tc ${tcId}) or check it by hand.`;
  for (const c of open) ctx.review.push({ kind: 'not-observed', ref: tcId, text: `${c.id} (${c.title}): ${reason}` });
  return result('unverified', ids, reason, confidence, expectedText);
}

/** Map one test case by rules. */
export function mapByRules(tc: TestCase, ctx: MapContext): RuleMapping {
  const route = routeTestCase(tc);
  if (route.route === 'manual') return result('manual', [], route.reason);

  const steps = tc.steps.join('\n');
  const all = [tc.scenario, tc.description, steps, tc.expected].filter(Boolean).join('\n');
  const t = all.toLowerCase();
  const exp = (tc.expected ?? '').toLowerCase();
  const data = parseTestData(tc.testData);
  const quotes = quotedTexts(tc.expected);
  const f = ctx.e.form;

  // --- Page audits ---------------------------------------------------------------------------
  const audits: string[] = [];
  if (has(t, /accessibility scan|\baxe\b|serious or critical/)) audits.push(...ofKind(ctx, 'audit-a11y').map((c) => c.id));
  if (has(t, /meta description|page source|\bseo\b|page title\b/)) audits.push(...ofKind(ctx, 'audit-seo').map((c) => c.id));
  if (has(t, /console/)) audits.push(...ofKind(ctx, 'audit-console').map((c) => c.id));
  if (has(t, /every link|all links|broken link|link returns|links? (?:on the page )?work/)) audits.push(...ofKind(ctx, 'audit-links').map((c) => c.id));
  if (has(t, /alt text|images? (?:have|has) alt/)) audits.push(...ofKind(ctx, 'audit-images').map((c) => c.id));
  if (has(t, /lighthouse|performance budget|load time|loads? within/)) audits.push(...ofKind(ctx, 'audit-performance').map((c) => c.id));
  if (has(t, /horizontal scroll|at each width|\b\d{3,4}\s*px\b|viewport/)) audits.push(...ofKind(ctx, 'audit-responsive').map((c) => c.id));
  if (audits.length) {
    const partial = has(t, /tab through|can be activated|usable/);
    return settle(ctx, tc.id, audits, partial ? 'medium' : 'high');
  }
  if (route.route === 'audit') return result('unverified', [], route.reason, 'high');

  // --- OTP ----------------------------------------------------------------------------------
  const otpData = data.OTP ?? data.Otp ?? data.otp ?? data.Code;
  if (f?.otp && has(t, /\botp\b|verification code|resend code|6-digit code|\bverify\b/)) {
    if (has(t, /resend/)) return settle(ctx, tc.id, ofKind(ctx, 'otp-resend').map((c) => c.id), has(t, /wait|new code|requested/) ? 'medium' : 'high');
    if (otpData !== undefined) {
      const env = process.env.OTP?.trim() || '000000';
      if (otpData === env || has(t, /automation otp|correct otp|successful/)) return settle(ctx, tc.id, ofKind(ctx, 'otp-success').map((c) => c.id), 'high', compareText(ctx, tc.id, quotes[0], f.otp.success?.region?.heading?.text ?? null));
      const base = otpData.length === 6 && /^\d+$/.test(otpData) ? ofKind(ctx, 'otp-wrong')[0] : ofKind(ctx, 'otp-format')[0];
      if (!base) return settle(ctx, tc.id, [], 'low', null, 'Discovery did not observe this OTP error.');
      const id = base.input?.value === otpData ? base.id : tcCheck(ctx, base.kind, `${base.title.replace(/\(".*"\)/, `("${otpData}")`)}`, { field: base.field, input: { value: otpData, source: 'test-data', relative: null }, expected: base.expected });
      const page = base.expected.find((x) => x.kind === 'message')?.value;
      return settle(ctx, tc.id, [id], 'high', compareText(ctx, tc.id, quotes[0], typeof page === 'string' ? page : null));
    }
    if (has(t, /otp step is shown|shows the otp|sent a/)) {
      const sent = ofKind(ctx, 'otp-sent')[0];
      const page = sent?.expected[0]?.value;
      return settle(ctx, tc.id, sent ? [sent.id] : [], 'high', compareText(ctx, tc.id, quotes[0], typeof page === 'string' ? page : null));
    }
  }

  // --- Focus / error accessibility / reset -----------------------------------------------------
  if (f && has(t, /\bfocus\b/) && has(t, /invalid|error|empty/)) {
    const first = f.fields.find((x) => x.required && x.initial.visible && (x.step === null || x.step === 0) && x.special !== 'otp');
    if (!first) return settle(ctx, tc.id, [], 'low', null, 'No required field found to receive focus.');
    const saw = agentObserved(ctx, tc.id).find((o) => o.includes(`"${first.label}"`) && o.includes('[active]'));
    const e: Expectation = saw ? { kind: 'state', target: first.key, value: 'focused', verified: true, source: 'agent', seenAt: `agent:${tc.id}` } : unseen('state', first.key, 'focused', 'sheet');
    const id = tcCheck(ctx, 'focus-first-invalid', `Submitting the empty form moves focus to ${first.label}`, { field: first.key, step: f.multiStep ? 0 : null, expected: [e] });
    return settle(ctx, tc.id, [id], 'high', null, saw ? null : `Discovery does not record focus. Run the agent for ${tc.id} (npm run agent -- <item> --tc ${tc.id}): its snapshot marks the focused field [active].`);
  }
  if (f && has(t, /aria-invalid|aria-describedby|announced|screen reader|linked to (?:their|its)/)) return settle(ctx, tc.id, ofKind(ctx, 'error-a11y').map((c) => c.id), 'high');
  if (f && has(t, /\bback\b/) && has(t, /refresh|reload/)) return settle(ctx, tc.id, ofKind(ctx, 'reset').map((c) => c.id), 'high');

  // --- Required-error matrix ---------------------------------------------------------------------
  // "without entering (any) data" leaves the whole form empty: that is the required matrix, not one field.
  const leave = handsOffSteps(tc.steps).filter((r) => !GENERIC_PHRASE.test(r.phrase));
  if (f && !leave.length && has(t, /without (?:entering|choosing|any|filling)|empty form|on the empty|required errors|each mandatory|every mandatory|without entering data/)) {
    const s = f.multiStep ? stepOf(ctx, all) : null;
    const c = ofKind(ctx, 'required-empty', (x) => x.step === s)[0];
    return settle(ctx, tc.id, c ? [c.id] : [], 'high', null, c ? null : 'Discovery saw no required messages for this step.');
  }

  // --- Captcha ----------------------------------------------------------------------------------
  if (f && has(t, /captcha/) && has(t, /wrong|incorrect|do not match|invalid/)) {
    const c = ofKind(ctx, 'server-error', (x) => f.fields.find((y) => y.key === x.field)?.special === 'captcha')[0];
    const page = c?.expected[0]?.value;
    return settle(ctx, tc.id, c ? [c.id] : [], 'high', compareText(ctx, tc.id, quotes[0], typeof page === 'string' ? page : null), c ? null : 'Discovery saw no captcha error.');
  }

  // --- A field left alone: required (message) or optional (the form moves on) ---------------------
  if (f && leave.length) {
    for (const r of leave) {
      const target = findField(r.phrase, ctx.fields) ?? fieldsMentioned(r.phrase, ctx.fields)[0] ?? (r.roles.includes('checkbox') ? ctx.fields.find((x) => x.ev.kind === 'checkbox' && x.ev.required) : undefined);
      if (!target) continue;
      const x = target.ev;
      if (x.required && x.messages.required) {
        const id = tcCheck(ctx, 'required-field', `${x.label} is required${x.conditional ? ' when shown' : ''}`, {
          field: x.key,
          step: x.step,
          actions: revealActions(ctx, x),
          expected: [seen('message', x.key, x.messages.required.text, x.messages.required.screenshot ?? x.messages.required.phase)],
        });
        return settle(ctx, tc.id, [id], 'high', compareText(ctx, tc.id, quotes[0], x.messages.required.text));
      }
      if (!x.required) {
        const s = x.step;
        const next = s !== null ? ofKind(ctx, 'step-next', (c) => c.step === s)[0] : ofKind(ctx, 'submit-success')[0];
        if (next) {
          const id = tcCheck(ctx, 'optional-field', `${x.label} is optional`, { field: x.key, step: s, expected: next.expected });
          return settle(ctx, tc.id, [id], 'high');
        }
      }
    }
  }

  // --- Field state and dependencies --------------------------------------------------------------
  const mentioned = fieldsMentioned(all, ctx.fields);
  if (f && has(t, /hidden by default|not visible|is hidden|disabled (?:until|before)|enabled after/)) {
    const ids: string[] = [];
    if (has(t, /fields? (?:listed|are displayed)|all fields/)) ids.push(...ofKind(ctx, 'field-presence').map((c) => c.id));
    for (const m of mentioned) {
      ids.push(...ofKind(ctx, 'field-state', (c) => c.field === m.key).map((c) => c.id));
      if (has(t, /enabled after|disabled until/)) ids.push(...ofKind(ctx, 'dependency', (c) => c.field === m.key && c.expected.some((x) => x.value === 'enabled')).map((c) => c.id));
    }
    if (ids.length) return settle(ctx, tc.id, ids, 'high');
  }
  if (f && has(t, /lists? only|only .{3,80} (?:are )?listed|resets to/)) {
    const field = mentioned.find((m) => m.ev.conditional) ?? mentioned.find((m) => m.ev.kind === 'select');
    const ctl = field?.ev.conditional ? ctx.fields.find((y) => y.key === field.ev.conditional!.controller)?.ev : undefined;
    const value = quotes.find((q) => ctl?.options?.some((o) => o.label === q)) ?? /(?:select|change)\s+\w+(?:\s+to)?\s+"([^"]+)"/i.exec(steps)?.[1] ?? null;
    if (field && ctl && value) {
      const opt = ctl.options?.find((o) => o.label === value);
      const known = ofKind(ctx, 'dependency', (c) => c.field === field.key && c.actions[0]?.value === opt?.value && c.expected.some((x) => x.kind === 'options'))[0];
      const wanted = has(exp, /resets to/) ? quotedTexts(tc.expected) : listIn(tc.expected ?? '');
      const verified = known && wanted.length ? wanted.every((w) => (known.expected[0]?.value as string[]).includes(w)) : false;
      const id = verified && known
        ? known.id
        : tcCheck(ctx, 'dependency', `${ctl.key} = ${value} → ${field.key} ${has(exp, /resets/) ? 'resets' : 'options'}`, {
            field: field.key,
            actions: [{ action: 'select', target: ctl.key, locator: ctl.best, value: opt?.value ?? value }],
            expected: [unseen('options', field.key, wanted.length ? wanted : [tc.expected ?? ''], 'sheet')],
          });
      return settle(ctx, tc.id, [id], 'high');
    }
  }

  // --- Options ------------------------------------------------------------------------------------
  if (has(t, /options|dropdown values|are offered|only one can be selected/)) {
    const field = mentioned.find((m) => m.ev.options?.length);
    if (field) {
      const c = ofKind(ctx, 'field-options', (x) => x.field === field.key)[0];
      if (c) {
        const page = (field.ev.options ?? []).map((o) => o.label).filter((l) => !isPlaceholder(l));
        const sheet = listIn(tc.expected ?? '').filter((l) => !isPlaceholder(l));
        if (sheet.length && (sheet.length !== page.length || sheet.some((s) => !page.some((p) => sameMessage(p, s))))) {
          ctx.review.push({ kind: 'options-mismatch', ref: tc.id, text: `The sheet lists ${sheet.join(', ')}; the page offers ${page.join(', ')}.` });
        }
        return settle(ctx, tc.id, [c.id], sheet.length ? 'high' : 'medium');
      }
    }
  }

  // --- Max length -------------------------------------------------------------------------------
  if (has(t, /at most|no more than|limited to|maximum of|max(?:imum)? length/)) {
    const field = (Object.keys(data)[0] ? findField(Object.keys(data)[0]!, ctx.fields) : null) ?? mentioned[0];
    const c = field ? ofKind(ctx, 'max-length', (x) => x.field === field.key)[0] : undefined;
    if (c) return settle(ctx, tc.id, [c.id], 'high');
  }

  // --- Invalid values (the TC's own test data) ---------------------------------------------------
  const dataKey = Object.keys(data).find((k) => findField(k, ctx.fields));
  const invalidWords = /reject|invalid|not accepted|error|wrong|below the minimum|above the maximum|past date|more than \d+ days|starting with|fewer than|shorter than|minimum|maximum|\bformat\b|please enter a valid/;
  if (f && has(t, invalidWords) && (dataKey || /enter (?:yesterday|a date|today)/i.test(steps))) {
    const field = dataKey ? findField(dataKey, ctx.fields)! : mentioned.find((m) => m.ev.kind === 'date') ?? mentioned[0];
    if (field) {
      const raw = dataKey ? data[dataKey]! : steps;
      const rel = field.ev.kind === 'date' ? relativeDate(raw) ?? relativeDate(steps) : null;
      const value = rel ?? raw;
      const known = field.ev.messages.invalid.find((p) => p.value === value && p.outcome === 'error');
      const msg = messageFor(field.ev, value, rel);
      const expected: Expectation[] = msg ? [seen('message', field.key, msg.text, msg.seenAt)] : [unseen('message', field.key, quotes[0] ?? tc.expected ?? '', 'sheet')];
      const id = known
        ? (ofKind(ctx, 'invalid-value', (c) => c.field === field.key && c.input?.value === value)[0]?.id ?? '')
        : tcCheck(ctx, 'invalid-value', `${field.label} rejects "${value}"`, { field: field.key, step: field.ev.step, input: { value, source: 'test-data', relative: rel }, actions: revealActions(ctx, field.ev), expected });
      return settle(ctx, tc.id, [id].filter(Boolean), 'high', compareText(ctx, tc.id, quotes[0], msg?.text ?? null), msg ? null : `Discovery saw no message for a value like "${raw}" in ${field.label}; the sheet's text is not verified.`);
    }
  }

  // --- Success: submit, next step, OTP step ---------------------------------------------------------
  if (f && has(t, /success|redirect|lands on|is booked|confirmed|thank you|valid submission|moving to step|valid data/)) {
    const nextStep = /moving to step (\d)|step (\d) "?[a-z]*"? is shown/i.exec(all);
    if (f.multiStep && nextStep) {
      const n = Number(nextStep[1] ?? nextStep[2]) - 2;
      const c = ofKind(ctx, 'step-next', (x) => x.step === n)[0];
      if (c) return settle(ctx, tc.id, [c.id], 'high');
    }
    if (f.otp && has(t, /otp|code/)) {
      const c = ofKind(ctx, 'otp-sent')[0];
      if (c) return settle(ctx, tc.id, [c.id], 'high', compareText(ctx, tc.id, quotes[0], typeof c.expected[0]?.value === 'string' ? c.expected[0].value : null));
    }
    const c = ofKind(ctx, 'submit-success')[0] ?? ofKind(ctx, 'otp-success')[0];
    if (c) {
      const page = c.expected.find((x) => x.target === 'heading')?.value;
      return settle(ctx, tc.id, [c.id], 'high', compareText(ctx, tc.id, quotes.find((q) => !q.startsWith('/')), typeof page === 'string' ? page : null));
    }
  }

  // --- Multi-step: which step is shown (on load, or after Back) -----------------------------------
  const shown = f?.multiStep ? /\bstep (\d)\s*(?:"([^"]+)"\s*)?is shown\b/i.exec(tc.expected ?? '') : null;
  if (f && shown) {
    const n = Number(shown[1]) - 1;
    const st = f.steps[n];
    if (st) {
      const back = /\bback\b/i.test(steps) ? f.steps[n + 1]?.back ?? null : null;
      const expected: Expectation[] = [seen('text', 'step', st.title, 'discovery:steps')];
      if (shown[2] && !st.title.toLowerCase().includes(shown[2].toLowerCase())) expected.push(unseen('text', 'step', shown[2], 'sheet'));
      // Whatever else the expected result claims (values kept, progress marks) was not observed by discovery.
      const rest = (tc.expected ?? '').replace(shown[0], '').replace(/^[\s,;.]*(?:and\s+)?/i, '').replace(/[.\s]+$/, '').trim();
      if (rest) expected.push(unseen('state', 'step', rest, 'sheet'));
      const id = back
        ? tcCheck(ctx, 'step-back', `Back on step ${n + 2} shows step ${n + 1}`, { step: n + 1, actions: [{ action: 'click', target: back.name, locator: back.best, value: null }], expected })
        : tcCheck(ctx, 'step-shown', `The page opens on step ${n + 1}`, { step: n, expected });
      return settle(ctx, tc.id, [id], rest ? 'medium' : 'high', null, rest ? `Step ${n + 1} ("${st.title}") was observed, but discovery did not record "${rest}". Run the agent for ${tc.id} (npm run agent -- <item> --tc ${tc.id}) or check it by hand.` : null);
    }
  }

  // --- Components (page items): state on load, actions -------------------------------------------
  const component = mapComponent(tc, ctx, all, quotes);
  if (component) return component;

  // --- Page load / fields shown ----------------------------------------------------------------
  if (has(t, /fields? (?:are|is) displayed|all form fields|fields listed|displayed with labels/) && f) return settle(ctx, tc.id, ofKind(ctx, 'field-presence').map((c) => c.id), 'high');
  if (has(t, /page loads|page opens|opens on step|shows its .*sections|sections are displayed|page (?:is )?shown|\bopen(?:s)? the .* page\b/)) {
    const h1 = ofKind(ctx, 'page-load')[0];
    const ids = h1 ? [h1.id] : [];
    if (!f && has(t, /sections?/)) ids.push(...ofKind(ctx, 'component-state').map((c) => c.id));
    const heading = h1?.expected.find((x) => x.target === 'heading')?.value;
    const partial = has(exp, /progress|indicator|and the .* (?:marks|shows)/);
    return settle(ctx, tc.id, ids, partial ? 'medium' : 'high', compareText(ctx, tc.id, quotes[0], typeof heading === 'string' ? heading : null));
  }

  return result('unverified', [], 'No rule matched this test case: map it in the contract by hand, or build with LM Studio running for a suggestion.', 'low');
}

/** Components: a control's state on load (verified from evidence) or after an action (verified by the agent). */
function mapComponent(tc: TestCase, ctx: MapContext, all: string, quotes: string[]): RuleMapping | null {
  const e = ctx.e;
  if (!e.components.length) return null;
  const exp = tc.expected ?? '';
  // What each step acts on: a key ("Press K"), a quoted control name, or a capitalised control name after
  // an action verb ("Click Next on the carousel", "Choose the Workshops category").
  const acts: { control: ReturnType<typeof findControl>; key: string | null }[] = [];
  for (const s of tc.steps) {
    const k = /\b[Pp]ress\s+([A-Z])(?![\w-])/.exec(s)?.[1];
    if (k) {
      acts.push({ control: null, key: k });
      continue;
    }
    const name =
      new RegExp(`${VERB}\\s+(?:on\\s+)?(?:the\\s+)?"([^"]+)"`).exec(s)?.[1] ??
      new RegExp(`${VERB}\\s+(?:on\\s+)?(?:the\\s+)?([A-Z][\\w ]{1,30}?)(?:\\s+(?:on|in)\\s+(?:the\\s+)?\\w+(?:\\s+\\d+)?|\\s+category|\\s+twice|\\s*$|\\s*\\/)`).exec(s)?.[1]?.trim() ??
      null;
    // "the third slide indicator" → the control named "Show slide 3 of …".
    const ord = /\b(first|second|third|fourth|fifth|sixth|\d+(?:st|nd|rd|th)?)\s+(?:slide\s+)?(?:indicator|dot)\b/i.exec(s)?.[1]?.toLowerCase();
    const n = ord ? (ORDINALS.indexOf(ord) + 1 || Number.parseInt(ord, 10)) : 0;
    const c = n > 0 ? findControl(e, `Show slide ${n} of`) : name ? findControl(e, name) : null;
    if (c) {
      acts.push({ control: c, key: null });
      if (/\btwice\b/i.test(s)) acts.push({ control: c, key: null });
    }
  }
  const acting = new RegExp(`${VERB}\\b`).test(tc.steps.join('\n'));
  const last = acts.at(-1);
  const control = last?.control ?? null;
  const key = last?.key ?? null;

  if (control && control.control.href && acts.length === 1) {
    // A link: where it goes is in the evidence.
    const href = control.control.href;
    const path = (() => {
      try {
        return new URL(href, e.url).pathname;
      } catch {
        return href;
      }
    })();
    const id = tcCheck(ctx, 'link-target', `"${control.control.name}" opens ${path}`, {
      component: control.component,
      actions: [{ action: 'click', target: control.control.name, locator: control.control.best, value: null }],
      expected: [seen('url', 'page', path, 'discovery:components')],
    });
    return settle(ctx, tc.id, [id], 'high');
  }

  if (control || key) {
    const observed = agentObserved(ctx, tc.id);
    const expected: Expectation[] = observed.length
      ? observed.map((o) => ({ kind: 'text', target: control?.component ?? 'page', value: o, verified: true, source: 'agent', seenAt: `agent:${tc.id}` }))
      : [unseen('state', control?.component ?? 'page', exp || '(expected result not given)', 'sheet')];
    const what = acts.map((a) => (a.key ? `Press ${a.key}` : a.control!.option ? `${a.control!.control.name} = "${a.control!.option.label}"` : `"${a.control!.control.name}"`)).join(', then ');
    const id = tcCheck(ctx, 'component-action', `${what}: ${exp}`.slice(0, 160), {
      component: control?.component ?? acts.find((a) => a.control)?.control?.component ?? null,
      actions: acts.map((a) =>
        a.key
          ? { action: 'press', target: 'page', locator: null, value: a.key }
          : a.control!.option
            ? { action: 'select', target: a.control!.control.name, locator: a.control!.control.best, value: a.control!.option.value }
            : { action: 'click', target: a.control!.control.name, locator: a.control!.control.best, value: null },
      ),
      expected,
    });
    if (observed.length) ctx.review.push({ kind: 'agent-steps', ref: tc.id, text: `The expected state comes from the agent's run (${observed.length} observed text(s)): check that it matches "${exp}".` });
    return settle(ctx, tc.id, [id], observed.length ? 'medium' : 'high', null, observed.length ? null : `The state after this action was not observed by discovery. Run the agent for ${tc.id} (npm run agent -- <item> --tc ${tc.id}) so the contract can use what it saw, or check it by hand.`);
  }

  // The steps act on something no discovered control matches: what they expect is not state on load.
  if (acting) {
    const named = tc.steps.map((s) => /"([^"]+)"/.exec(s)?.[1]).find(Boolean);
    const why = named
      ? `"${named}" is not on the page when it loads (it may appear only after another action${tc.preconditions.length ? `: ${tc.preconditions.join('; ')}` : ''}), so discovery has no locator for it.`
      : `The steps act on a control discovery did not find by name ("${tc.steps.join(' / ')}").`;
    return result('unverified', [], `${why} Map it by hand in review, or build with LM Studio running for a suggestion.`, 'low');
  }

  // State on load: quoted control names, disabled controls, slides, media.
  if (/\b(look at|observe|open (?:the )?(?:page|\/)|is shown|are visible|are shown|reads?)\b/i.test(all)) {
    const expected: Expectation[] = [];
    const missing: string[] = [];
    for (const q of quotes) {
      const c = findControl(e, q);
      if (c && c.control.name.toLowerCase() === q.toLowerCase()) {
        expected.push(seen('text', c.component, c.control.name, 'discovery:components'));
        if (new RegExp(`"${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s+is\\s+disabled`, 'i').test(exp) && c.control.disabled) expected.push(seen('state', c.control.name, 'disabled', 'discovery:components'));
      } else if (e.page.headings.some((h) => h.text === q)) expected.push(seen('text', 'heading', q, 'discovery:open'));
      else missing.push(q);
    }
    const slide = /slide (\d+) of (\d+)/i.exec(exp);
    if (slide) {
      // Slide names: "1 of 4" (classic) or "Rooftop Solar 101 (1 of 4)" (modern).
      const s = e.components.flatMap((c) => c.slides).find((x) => new RegExp(`(?:^|\\()${slide[1]} of ${slide[2]}(?:\\)|$)`).test(x.name ?? ''));
      if (s?.visible) expected.push(seen('state', `slide ${slide[1]} of ${slide[2]}`, 'visible', 'discovery:components'));
      else missing.push(`slide ${slide[1]} of ${slide[2]}`);
    }
    const media = e.page.media[0];
    if (media && /\bplaying\b/i.test(exp)) {
      if (media.state.paused === false) expected.push(seen('state', 'video', 'playing', 'discovery:media'));
      else missing.push('video playing');
    }
    if (media && /\bmuted\b/i.test(exp)) {
      if (media.state.muted === true) expected.push(seen('state', 'video', 'muted', 'discovery:media'));
      else missing.push('video muted');
    }
    if (/current month/i.test(exp)) {
      const live = e.components.flatMap((c) => c.liveRegions).find((l) => /\b(19|20)\d\d\b/.test(l.text));
      if (live) expected.push(seen('text', 'calendar', live.text, 'discovery:components'));
    }
    if (/previous month.{0,20}disabled/i.test(exp)) {
      const c = findControl(e, 'Previous month');
      if (c?.control.disabled) expected.push(seen('state', 'Previous month', 'disabled', 'discovery:components'));
      else missing.push('"Previous month" disabled');
    }
    if (!expected.length && !missing.length) return null;
    if (missing.length) expected.push(unseen('state', 'page', missing.join('; '), 'sheet'));
    const id = tcCheck(ctx, 'component-state', `On load: ${exp}`.slice(0, 160), { component: e.components[0]?.name ?? e.components[0]?.kind ?? null, expected });
    return settle(ctx, tc.id, [id], 'medium');
  }
  return null;
}
