/**
 * Run results (spec §5.7): per test, and per test case = the QA hand-off. A test case is Pass when every
 * check it maps to passed, Fail when one failed, Not run when one did not run; Manual and Unverified keep
 * the contract's reason. Pure functions, used by the streaming reporter and the run CLI.
 */
import type { SuiteData } from '../codegen/types.js';

export type TestOutcome = 'passed' | 'failed' | 'timedOut' | 'skipped' | 'interrupted';
export type TcRunStatus = 'pass' | 'fail' | 'not-run' | 'manual' | 'unverified';

export interface RunManifest {
  runId: string;
  startedAt: string;
  baseUrl: string;
  browsers: string[];
  headed: boolean;
  bugsOn: string[];
  items: { itemId: string; ticket: string | null; theme: string; dataFile: string; specFile: string }[];
}

export interface TestRow {
  itemId: string;
  theme: string;
  browser: string;
  checkId: string;
  kind?: string;
  title: string;
  tcs: string[];
  status: TestOutcome;
  durationMs: number;
  retry: number;
  error: string | null;
  attachments: { name: string; path: string }[];
}

export interface TcRow {
  itemId: string;
  theme: string;
  browser: string;
  tcId: string;
  title: string | null;
  status: TcRunStatus;
  reason: string | null;
  checks: string[];
}

export interface RunResults {
  manifest: RunManifest;
  finishedAt: string;
  status: 'passed' | 'failed' | 'interrupted' | 'timedout';
  durationMs: number;
  totals: { tests: number; passed: number; failed: number; skipped: number };
  tcTotals: Record<TcRunStatus, number>;
  tests: TestRow[];
  tcs: TcRow[];
}

/** Per-test-case results for one item / theme / browser. */
export function tcResults(data: SuiteData, browser: string, tests: TestRow[]): TcRow[] {
  const mine = tests.filter((t) => t.itemId === data.itemId && t.theme === data.theme && t.browser === browser);
  const byCheck = new Map(mine.map((t) => [t.checkId, t]));
  return data.traceability.map((t) => {
    const base = { itemId: data.itemId, theme: data.theme, browser, tcId: t.tcId, title: t.title, checks: t.checks };
    if (t.status === 'manual') return { ...base, status: 'manual', reason: t.reason };
    if (t.status === 'unverified') return { ...base, status: 'unverified', reason: t.reason };
    const runs = t.checks.map((id) => ({ id, r: byCheck.get(id) }));
    const failed = runs.find((x) => x.r && (x.r.status === 'failed' || x.r.status === 'timedOut'));
    if (failed) return { ...base, status: 'fail', reason: `${failed.id} failed: ${firstLine(failed.r!.error) ?? failed.r!.status}` };
    const missing = runs.filter((x) => !x.r || x.r.status === 'skipped' || x.r.status === 'interrupted');
    if (missing.length) return { ...base, status: 'not-run', reason: `Not run: ${missing.map((x) => x.id).join(', ')}.` };
    return { ...base, status: 'pass', reason: null };
  });
}

export function firstLine(s: string | null | undefined): string | null {
  if (!s) return null;
  // eslint-disable-next-line no-control-regex
  const clean = s.replace(/\u001b\[[0-9;]*m/g, '');
  return clean.split(/\r?\n/).map((l) => l.trim()).find(Boolean)?.slice(0, 300) ?? null;
}

const csvCell = (v: unknown) => {
  let s = v === null || v === undefined ? '' : Array.isArray(v) ? v.join(' ') : String(v);
  // Titles come from the sheet and reasons from page text: a cell starting with = + - @ (or tab / CR) would run
  // as a formula when QA opens the CSV in Excel, so it is prefixed with ' (shown as text).
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** The QA hand-off as CSV: one row per test case and browser. */
export function tcCsv(rows: TcRow[]): string {
  const head = ['Item', 'Theme', 'Browser', 'Test case', 'Title', 'Status', 'Reason', 'Checks'];
  const label: Record<TcRunStatus, string> = { pass: 'Pass', fail: 'Fail', 'not-run': 'Not run', manual: 'Manual', unverified: 'Unverified' };
  return `${[head, ...rows.map((r) => [r.itemId, r.theme, r.browser, r.tcId, r.title, label[r.status], r.reason, r.checks])].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

export function countTcs(rows: TcRow[]): Record<TcRunStatus, number> {
  const out: Record<TcRunStatus, number> = { pass: 0, fail: 0, 'not-run': 0, manual: 0, unverified: 0 };
  for (const r of rows) out[r.status] += 1;
  return out;
}
