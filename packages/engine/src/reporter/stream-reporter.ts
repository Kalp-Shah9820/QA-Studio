/**
 * Streaming Playwright reporter (spec §5.6): every event is appended to <runDir>/events.jsonl as it happens
 * (the API of M7 tails it for the live run console) and a short line is printed. At the end it writes
 * results.json (per test and per test case) and results.csv (the QA hand-off).
 * Options: { runDir } (or env QA_RUN_DIR). The run manifest (run.json) names the data files.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { FullConfig, FullResult, Reporter, Suite, TestCase, TestResult } from '@playwright/test/reporter';
import type { SuiteData } from '../codegen/types.js';
import { countTcs, firstLine, tcCsv, tcResults } from './results.js';
import type { RunManifest, RunResults, TestRow } from './results.js';

const ann = (t: TestCase, type: string) => t.annotations.filter((a) => a.type === type).map((a) => a.description ?? '');
const MARK: Record<string, string> = { passed: '✔', failed: '✘', timedOut: '⏱', skipped: '·', interrupted: '■' };

export default class StreamReporter implements Reporter {
  private runDir: string;
  private events: string;
  private rows: TestRow[] = [];
  private total = 0;
  private done = 0;
  private started = Date.now();

  constructor(options: { runDir?: string } = {}) {
    const dir = options.runDir ?? process.env.QA_RUN_DIR;
    if (!dir) throw new Error('StreamReporter needs a runDir (option or env QA_RUN_DIR).');
    this.runDir = dir;
    // `npx playwright test -c …` without the runner: the ad-hoc run folder may not exist yet.
    mkdirSync(dir, { recursive: true });
    this.events = path.join(dir, 'events.jsonl');
  }

  private emit(event: Record<string, unknown>): void {
    const entry = { at: new Date().toISOString(), ...event };
    appendFileSync(this.events, `${JSON.stringify(entry)}\n`);
    if (process.connected) process.send?.(entry);
  }

  printsToStdio(): boolean {
    return true;
  }

  onBegin(_config: FullConfig, suite: Suite): void {
    this.total = suite.allTests().length;
    this.started = Date.now();
    this.emit({ type: 'begin', total: this.total });
    console.log(`Running ${this.total} tests`);
  }

  onTestBegin(test: TestCase): void {
    this.emit({ type: 'test-begin', id: test.id, title: test.title, browser: test.parent.project()?.name ?? '', item: ann(test, 'item')[0], theme: ann(test, 'theme')[0] });
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const browser = test.parent.project()?.name ?? '';
    const row: TestRow = {
      itemId: ann(test, 'item')[0] ?? '',
      theme: ann(test, 'theme')[0] ?? '',
      browser,
      checkId: ann(test, 'check')[0] ?? test.title.split(' ')[0] ?? '',
      title: test.title,
      kind: ann(test, 'kind')[0],
      tcs: ann(test, 'tc'),
      status: result.status,
      durationMs: result.duration,
      retry: result.retry,
      error: result.error?.message ?? result.errors[0]?.message ?? null,
      attachments: result.attachments.filter((a) => a.path).map((a) => ({ name: a.name, path: path.relative(this.runDir, a.path!) })),
    };
    // A retried test keeps its last result.
    this.rows = this.rows.filter((r) => !(r.itemId === row.itemId && r.theme === row.theme && r.browser === row.browser && r.checkId === row.checkId));
    this.rows.push(row);
    this.done += 1;
    this.emit({ type: 'test-end', ...row, done: this.done, total: this.total });
    const err = row.status === 'passed' || row.status === 'skipped' ? '' : `\n      ${firstLine(row.error) ?? row.status}`;
    console.log(`  ${MARK[row.status] ?? '?'} [${this.done}/${this.total}] ${row.itemId} ${row.theme} ${browser} ${test.title} (${row.durationMs} ms)${err}`);
  }

  onError(error: { message?: string }): void {
    this.emit({ type: 'error', message: error.message ?? String(error) });
  }

  onEnd(result: FullResult): void {
    const manifestFile = path.join(this.runDir, 'run.json');
    const manifest = existsSync(manifestFile) ? (JSON.parse(readFileSync(manifestFile, 'utf8')) as RunManifest) : null;
    const tcs = manifest
      ? manifest.items.flatMap((it) => {
          const data = JSON.parse(readFileSync(it.dataFile, 'utf8')) as SuiteData;
          return manifest.browsers.flatMap((b) => tcResults(data, b, this.rows));
        })
      : [];
    const results: RunResults = {
      manifest: manifest ?? { runId: path.basename(this.runDir), startedAt: new Date(this.started).toISOString(), baseUrl: '', browsers: [], headed: false, bugsOn: [], items: [] },
      finishedAt: new Date().toISOString(),
      status: result.status,
      durationMs: Date.now() - this.started,
      totals: {
        tests: this.rows.length,
        passed: this.rows.filter((r) => r.status === 'passed').length,
        failed: this.rows.filter((r) => r.status === 'failed' || r.status === 'timedOut').length,
        skipped: this.rows.filter((r) => r.status === 'skipped' || r.status === 'interrupted').length,
      },
      tcTotals: countTcs(tcs),
      tests: this.rows,
      tcs,
    };
    writeFileSync(path.join(this.runDir, 'results.json'), `${JSON.stringify(results, null, 2)}\n`);
    writeFileSync(path.join(this.runDir, 'results.csv'), tcCsv(tcs));
    this.emit({ type: 'end', status: result.status, totals: results.totals, tcTotals: results.tcTotals });
  }
}
