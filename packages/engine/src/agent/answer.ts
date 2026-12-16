/**
 * The agent's final answer: JSON Schema (sent to the model as `response_format: json_schema` and checked
 * with ajv), parsing, and the "no invented facts" check (spec §4, rule 9): every observed text and
 * every selector in the answer must appear in the MCP results of that job, or the answer is rejected.
 */
import { Ajv } from 'ajv';
import type { AgentAnswer } from './types.js';

export const ANSWER_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    tcId: { type: 'string' },
    status: { type: 'string', enum: ['pass', 'fail', 'unverified'] },
    observed: { type: 'array', items: { type: 'string' }, maxItems: 10 },
    selectorsUsed: { type: 'array', items: { type: 'string' }, maxItems: 15 },
    screenshot: { type: ['string', 'null'] },
    reason: { type: 'string' },
  },
  required: ['tcId', 'status', 'observed', 'selectorsUsed', 'screenshot', 'reason'],
  additionalProperties: false,
};

const validateAnswer = new Ajv({ allErrors: true, strict: false }).compile<AgentAnswer>(ANSWER_SCHEMA);

export type ParsedAnswer = { ok: true; answer: AgentAnswer } | { ok: false; error: string };

/** Parse a model reply into an answer: plain JSON, fenced JSON, or the first {...} block in the text. */
export function parseAnswer(text: string | null): ParsedAnswer {
  if (!text?.trim()) return { ok: false, error: 'The reply was empty.' };
  const body = text.trim();
  const candidates = [body, /```(?:json)?\s*([\s\S]*?)```/.exec(body)?.[1], /\{[\s\S]*\}/.exec(body)?.[0]].filter(
    (c): c is string => !!c,
  );
  let lastError = 'No JSON object found.';
  for (const c of candidates) {
    let v: unknown;
    try {
      v = JSON.parse(c);
    } catch (err) {
      lastError = `Not valid JSON: ${(err as Error).message}`;
      continue;
    }
    if (validateAnswer(v)) {
      return { ok: true, answer: { ...v, observed: v.observed.map((s) => s.trim()).filter(Boolean), reason: v.reason.trim() } };
    }
    lastError = `Does not match the answer schema: ${(validateAnswer.errors ?? [])
      .map((e) => `${e.instancePath || '(root)'} ${e.message}`)
      .join('; ')}`;
  }
  return { ok: false, error: lastError };
}

/** Whitespace collapsed; surrounding quotes removed. */
export function normText(s: string): string {
  return s
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, '')
    .trim();
}

/**
 * The same text without snapshot syntax: refs and cursor markers, quotes, and the colon between an
 * element and its text. `paragraph "Please enter ..."` and `paragraph [ref=e87]: Please enter ...`
 * become the same; every word and state marker ([active], [invalid]) still has to be there, in order.
 */
export function looseText(s: string): string {
  return normText(s)
    .replace(/\s*\[(?:ref|cursor)=[^\]]*\]/g, '')
    .replace(/["“”]/g, '')
    .replace(/:(\s|$)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Does `text` appear in the corpus, exactly or apart from snapshot syntax? */
export function seenIn(text: string, corpus: string[]): boolean {
  const t = normText(text);
  if (!t) return true;
  const joined = corpus.join('\n');
  if (normText(joined).includes(t)) return true;
  const loose = looseText(text);
  return !!loose && looseText(joined).includes(loose);
}

/**
 * Texts and selectors of the answer that do not appear in the job's MCP results (`corpus`). A selector
 * may be a snapshot ref ("e35" or "f10e35", found as "[ref=e35]") or any text that appears in a result.
 */
export function unseenFacts(answer: Pick<AgentAnswer, 'observed' | 'selectorsUsed'>, corpus: string[]): string[] {
  const all = normText(corpus.join('\n'));
  const out: string[] = [];
  for (const o of answer.observed) {
    if (!seenIn(o, corpus)) out.push(o);
  }
  for (const s of answer.selectorsUsed) {
    const t = normText(s);
    if (!t) continue;
    // Snapshot refs: "e35", or "f10e35" once the page has been reloaded (frame-prefixed).
    const ref = /^(?:ref=)?((?:f\d+)?e\d+)$/i.exec(t)?.[1];
    if (ref ? !all.includes(`[ref=${ref}]`) : !all.includes(t)) out.push(s);
  }
  return out;
}

export interface CheckedAnswer {
  status: AgentAnswer['status'];
  reason: string;
  unseen: string[];
  rejected: boolean;
}

/**
 * Apply the guardrails to a valid answer: invented facts or a "pass" with no observed evidence turn the
 * answer into `unverified` (never "pass").
 */
export function checkAnswer(answer: AgentAnswer, corpus: string[]): CheckedAnswer {
  const unseen = unseenFacts(answer, corpus);
  if (unseen.length) {
    return {
      status: 'unverified',
      reason: `Rejected: the answer cites ${unseen.map((u) => `"${u}"`).join(', ')}, not seen in this session's MCP results.`,
      unseen,
      rejected: true,
    };
  }
  if (answer.status === 'pass' && !answer.observed.length) {
    return { status: 'unverified', reason: 'Rejected: "pass" without any observed text as evidence.', unseen, rejected: true };
  }
  return { status: answer.status, reason: answer.reason, unseen, rejected: false };
}

export interface TestCaseFacts {
  /** Texts the expected result quotes (see expectedQuotes). */
  expectedQuotes: string[];
  /** Page actions the steps ask for (see actionStepCount). */
  minActions: number;
  /** Page actions the agent actually made (successful action tool calls). */
  actionsDone: number;
}

/**
 * Hold a verdict against the test case itself (deterministic; can only lower trust, never raise it):
 *  - fewer page actions than the steps ask for: steps were skipped, so neither pass nor fail stands;
 *  - "pass" while a text the expected result quotes was never seen;
 *  - "fail" while every text the expected result quotes was seen (the model misread its own result).
 * Returns the reason to turn the verdict into "unverified", or null.
 */
export function checkAgainstTestCase(status: AgentAnswer['status'], corpus: string[], tc: TestCaseFacts): string | null {
  if (status === 'unverified') return null;
  if (tc.actionsDone < tc.minActions) {
    return `Not trusted: the steps ask for ${tc.minActions} page action(s) but the agent made ${tc.actionsDone}, so some steps were not done (the agent said ${status}).`;
  }
  if (!tc.expectedQuotes.length) return null;
  const missing = tc.expectedQuotes.filter((q) => !seenIn(q, corpus));
  if (status === 'pass' && missing.length) {
    return `Not trusted: the expected result quotes ${missing.map((m) => `"${m}"`).join(', ')}, which the page never showed (the agent said pass).`;
  }
  if (status === 'fail' && !missing.length) {
    return `Not trusted: the agent said fail, but the expected text ${tc.expectedQuotes.map((m) => `"${m}"`).join(', ')} was shown on the page.`;
  }
  return null;
}
