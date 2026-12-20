/**
 * Prompts for the per-TC agent job, and the deterministic routing of test cases: which ones go to the
 * browser agent and which are manual or belong to the page audits (no LLM involved in that choice).
 */
import type { Evidence } from '../discovery/types.js';
import type { TestCase } from '../ingest/types.js';
import { handsOffSteps } from './guard.js';
import { extraToolsFor } from './tools.js';

export type TcRoute = { route: 'agent' } | { route: 'manual' | 'audit'; reason: string };

const MANUAL: [RegExp, string][] = [
  [/\bfigma\b|approved design|matches the design|visual design/i, 'Compares the page with a design file: needs a person.'],
  [/\bcms\b|\bauthor(ing|s)?\b|content editor/i, 'Needs the CMS / an author: outside the browser under test.'],
  [/mailbox|\binbox\b|confirmation e-?mail|e-?mail (arrives|is received)|receives? an? [\w ]*e-?mail/i, 'Needs a real mailbox.'],
  [/\bcrm\b|log ?in to the/i, 'Needs a back-office system outside the site.'],
  [/brand (?:\w+ )?guidelines|storyboard|\bvoice-over\b|\blisten to\b|in sync with/i, "Needs a person's judgement (brand rules, storyboard or audio): the page alone cannot show it."],
  [/\bsms\b|real (device|phone)|screen reader|voiceover|nvda|jaws/i, 'Needs a real device or assistive technology.'],
];

const AUDIT: [RegExp, string][] = [
  [/accessibility scan|\baxe\b|automated accessibility|serious or critical violations/i, 'Checked by the accessibility audit of the generated page suite (M6).'],
  [/meta description|page source|\bseo\b|canonical|\bpage title\b/i, 'Checked by the SEO audit of the generated page suite (M6).'],
  [/lighthouse|performance budget|page load time|load(s)? within \d/i, 'Checked by the performance audit of the generated page suite (M6).'],
  [/broken links?|all links (work|open)|images? (have|has) alt/i, 'Checked by the link and image audits of the generated page suite (M6).'],
  [/data ?layer|analytics event|tracking event/i, 'Analytics events are checked from the data layer, not by the browser agent.'],
];

/** Route a TC: manual (needs a person), audit (a generated audit checks it) or agent. */
export function routeTestCase(tc: TestCase): TcRoute {
  const text = [tc.scenario, tc.description, ...tc.steps, tc.expected, tc.type].filter(Boolean).join(' \n ');
  for (const [re, reason] of MANUAL) if (re.test(text)) return { route: 'manual', reason };
  for (const [re, reason] of AUDIT) if (re.test(text)) return { route: 'audit', reason };
  return { route: 'agent' };
}

export const SYSTEM_PROMPT = `You are a QA test agent. You check ONE test case on a web page with browser tools, then report what you saw.

Rules:
- Use only the tools you are given. Find elements in the snapshot and pass their ref (for example "e35") as target.
- Do exactly what the steps say, in order, with the test data. Do not click, tick, type or press keys that no step asks for.
- If a step says to leave a field empty or unticked, never touch that field.
- Use only the test data and the values listed under "Useful values".
- After each action, read the tool result: it shows what changed on the page (new messages, new URL).
- In snapshots, [active] marks the focused element, [checked] a ticked box, [selected] the chosen option, [invalid] a field with an error.
- If you need to see the whole page again, call browser_snapshot. The page title is in the "Page Title:" line; browser_wait_for only finds text shown on the page.
- Stop calling tools as soon as the expected result is clearly seen or clearly not met, or the steps cannot be done.
- Never guess. Only report texts that appear in tool results.
- When you are done, reply WITHOUT any tool call, in one or two sentences. You will then be asked for the final JSON.`;

export function finalPrompt(tcId: string, expected: string | null = null): string {
  const exp = expected
    ? `Expected result of ${tcId}: ${expected}\nCompare what you saw with this expected result only. In a negative test the expected result is often an error message: seeing that error means "pass".\n\n`
    : '';
  return `${exp}Now give your final answer as one JSON object with these keys:
- "tcId": "${tcId}"
- "status": "pass" if the expected result was seen, "fail" if the page did something else, "unverified" if the steps could not be done or the result could not be seen
- "observed": texts copied character for character from the tool results that prove the status: messages, headings, URLs, or snapshot lines such as textbox "Full name" [active] [invalid]. Never describe or summarise. At most 10
- "selectorsUsed": the refs (for example "e35") of the elements you used
- "screenshot": the file name from a browser_take_screenshot result, or null
- "reason": one short sentence
Reply with the JSON only.`;
}

/** A short description of the form or page from deterministic evidence: labels and useful values only. */
export function evidenceContext(e: Evidence | null, otp: string): string {
  if (!e) return '(No discovery evidence for this page: run `npm run discover` first for better results.)';
  const lines: string[] = [];
  if (e.form) {
    const f = e.form;
    lines.push(`Form: "${f.name || f.id || 'form'}"${f.multiStep ? `, ${f.steps.length} steps (use the Next button between steps)` : ''}.`);
    lines.push('Fields:');
    for (const x of f.fields.slice(0, 25)) {
      const extra = [x.kind, x.required ? 'required' : 'optional', x.conditional ? `shown when ${x.conditional.controller} changes` : '']
        .filter(Boolean)
        .join(', ');
      lines.push(`- ${x.label || x.key} (${extra})${x.options?.length ? `: options ${x.options.slice(0, 8).map((o) => o.label).join(' | ')}` : ''}`);
    }
    const useful: string[] = [];
    for (const x of f.fields) if (x.special === 'captcha' && x.validValue) useful.push(`- ${x.label}: ${x.validValue.value}`);
    if (f.otp) useful.push(`- Verification code (OTP): ${otp}`);
    if (useful.length) lines.push('Useful values:', ...useful);
  } else {
    lines.push(`Page "${e.page.title}". Components: ${e.components.map((c) => c.name || c.kind).join(', ') || 'none found'}.`);
  }
  return lines.join('\n');
}

/** Notes that turn easily-missed parts of the steps into plain instructions (tools to use, fields to leave). */
export function stepNotes(tc: TestCase, tools: string[]): string[] {
  const text = [tc.scenario, tc.description, ...tc.steps].filter(Boolean).join('\n');
  const notes = handsOffSteps(tc.steps).map(
    (r) => `Important: step ${r.step} says "${r.text}". Do not click, tick, type into or select the ${r.phrase}.`,
  );
  if (tools.includes('browser_navigate_back') && extraToolsFor(text).includes('browser_navigate_back')) {
    notes.push('To press the browser Back button, call browser_navigate_back.');
  }
  if (/\b(refresh|reload)/i.test(text)) notes.push('To refresh the page, call browser_navigate with the current page URL.');
  return notes;
}

export function testCasePrompt(tc: TestCase, pageUrl: string, context: string, snapshot: string, tools: string[] = []): string {
  const steps = tc.steps.length ? tc.steps.map((s, i) => `${i + 1}. ${s}`).join('\n') : '(no steps given)';
  const notes = stepNotes(tc, tools);
  return [
    `Test case ${tc.id}: ${tc.scenario ?? tc.description ?? ''}`.trim(),
    tc.preconditions.length ? `Preconditions:\n${tc.preconditions.map((p) => `- ${p}`).join('\n')}` : '',
    `Steps:\n${steps}`,
    notes.join('\n'),
    tc.testData ? `Test data:\n${tc.testData}` : 'Test data: none',
    `Expected result: ${tc.expected ?? '(not given)'}`,
    `The page ${pageUrl} is already open.`,
    context,
    `Current page:\n${snapshot}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/**
 * Snapshot anchors for the region of interest, from deterministic evidence. The form itself, unless its
 * result appears outside it (an inline success panel or an OTP step next to the form): then the main
 * landmark, which holds both. Page items: the main landmark (the default when no anchor matches).
 */
export function snapshotAnchors(e: Evidence | null): string[] {
  const f = e?.form;
  if (!f) return [];
  const kinds = [f.success?.kind, f.otp?.success?.kind];
  if (kinds.includes('inline') || kinds.includes('otp')) return [];
  return f.name ? [`form "${f.name}"`, 'form'] : ['form'];
}
