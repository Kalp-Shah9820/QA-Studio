/**
 * Coverage gate (spec §5.5): every ingested test case appears exactly once in the traceability; the ones that
 * are not automated have a reason; each automated one is covered by generated tests. Plus a lint of what
 * codegen wrote and of the generic suites (no hard waits, no positional or hashed locators, no colour asserts).
 * A failing gate blocks the run.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Contract } from '../contract/types.js';
import { BAD_LOCATOR, contractHash } from '../contract/validate.js';
import type { IngestResult } from '../ingest/types.js';
import type { SuiteData } from './types.js';

export interface CoverageRule {
  id: 'approved' | 'every-tc-once' | 'reasons' | 'automated-covered' | 'lint';
  title: string;
  ok: boolean;
  details: string[];
}

export interface Coverage {
  ok: boolean;
  itemId: string;
  theme: string;
  checkedAt: string;
  counts: { testCases: number; automated: number; manual: number; unverified: number; tests: number; notRun: number };
  rules: CoverageRule[];
}

const suitesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'suites');

/** Patterns no generated or generic test code may contain (rules 2, 4, 5). */
const CODE_LINT: [RegExp, string][] = [
  [/waitForTimeout\s*\(/, 'waitForTimeout (hard wait)'],
  [/(?<![.\w])setTimeout\s*\(/, 'setTimeout (hard wait)'],
  [/nth-child|nth-of-type|\.nth\(/, 'positional locator'],
  [/toHaveCSS\(\s*['"](?:background-)?colou?r/, 'colour assertion'],
];

function lintCode(name: string, text: string): string[] {
  const out: string[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (/^\s*(\/\/|\*)/.test(line)) return; // comments may name what is forbidden
    for (const [re, what] of CODE_LINT) if (re.test(line)) out.push(`${name}:${i + 1}: ${what}`);
  });
  return out;
}

function locators(v: unknown, where: string, out: { where: string; playwright: string }[]): void {
  if (Array.isArray(v)) v.forEach((x, i) => locators(x, `${where}/${i}`, out));
  else if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o.playwright === 'string' && typeof o.strategy === 'string') out.push({ where, playwright: o.playwright });
    else for (const [k, x] of Object.entries(o)) locators(x, `${where}/${k}`, out);
  }
}

export function checkCoverage(input: {
  contract: Contract;
  ingest: Pick<IngestResult, 'testCases'>;
  data: SuiteData;
  spec: string;
  /** checkContract errors against the current ingest and evidence (the run gate passes them). */
  contractErrors?: string[];
}): Coverage {
  const { contract: c, ingest, data, spec } = input;
  const rules: CoverageRule[] = [];

  const approved: string[] = [];
  if (c.status !== 'approved' || !c.approval) approved.push('The contract is not approved.');
  else if (c.approval.hash !== contractHash(c)) approved.push('The contract changed after it was approved.');
  else if (data.contract.hash !== c.approval.hash) approved.push('The generated data is from another version of the contract: run codegen again.');
  for (const e of input.contractErrors ?? []) approved.push(`The contract no longer validates: ${e}`);
  rules.push({ id: 'approved', title: 'Generated from the approved contract', ok: !approved.length, details: approved });

  const once: string[] = [];
  const count = new Map<string, number>();
  for (const t of data.traceability) count.set(t.tcId, (count.get(t.tcId) ?? 0) + 1);
  for (const t of ingest.testCases) {
    const n = count.get(t.id) ?? 0;
    if (n !== 1) once.push(`${t.id} appears ${n} times (must be exactly once).`);
  }
  for (const id of count.keys()) if (!ingest.testCases.some((t) => t.id === id)) once.push(`${id} is not a test case of the sheet.`);
  rules.push({ id: 'every-tc-once', title: 'Every test case of the sheet appears exactly once', ok: !once.length, details: once });

  const reasons = data.traceability.filter((t) => t.status !== 'automated' && !t.reason?.trim()).map((t) => `${t.tcId} is ${t.status} without a reason.`);
  rules.push({ id: 'reasons', title: 'Every manual or unverified test case has a reason', ok: !reasons.length, details: reasons });

  const covered: string[] = [];
  const tests = new Map(data.tests.map((t) => [t.id, t]));
  for (const t of data.traceability.filter((x) => x.status === 'automated')) {
    if (!t.checks.length) covered.push(`${t.tcId} is automated but names no check.`);
    for (const id of t.checks) {
      const test = tests.get(id);
      if (!test) covered.push(`${t.tcId}: ${id} has no generated test.`);
      else if (!test.tcs.includes(t.tcId)) covered.push(`${t.tcId}: the test for ${id} does not reference it.`);
    }
  }
  rules.push({ id: 'automated-covered', title: 'Every automated test case is covered by generated tests', ok: !covered.length, details: covered });

  const lint: string[] = [...lintCode('spec', spec)];
  const locs: { where: string; playwright: string }[] = [];
  locators(data, 'data', locs);
  for (const l of locs) if (BAD_LOCATOR.test(l.playwright)) lint.push(`${l.where}: ${l.playwright} (positional, #digit id or XPath locator)`);
  for (const f of readdirSync(suitesDir).filter((x) => x.endsWith('.ts'))) lint.push(...lintCode(`suites/${f}`, readFileSync(path.join(suitesDir, f), 'utf8')));
  rules.push({ id: 'lint', title: 'Test code and data follow the rules (no hard waits, positional locators or colour asserts)', ok: !lint.length, details: lint });

  const tc = data.traceability;
  return {
    ok: rules.every((r) => r.ok),
    itemId: c.itemId,
    theme: c.theme,
    checkedAt: new Date().toISOString(),
    counts: {
      testCases: tc.length,
      automated: tc.filter((t) => t.status === 'automated').length,
      manual: tc.filter((t) => t.status === 'manual').length,
      unverified: tc.filter((t) => t.status === 'unverified').length,
      tests: data.tests.length,
      notRun: data.notRun.length,
    },
    rules,
  };
}
