/**
 * Run CLI (M6): run the generated suite with Playwright and the streaming reporter.
 *   npm run suite -- <itemId>[,<itemId>] [--theme classic|modern|both] [--browsers chromium,firefox]
 *                    [--headed] [--workers 2] [--grep text] [--base-url http://localhost:4000]
 *   npm run suite:samples
 * Blocked when the coverage gate fails. Starts the demo site when it is not running. Output in
 * workspace/runs/<runId>/: events.jsonl, results.json, results.csv, playwright-report/, test-results/.
 */
import path from 'node:path';
import { REPO_ROOT } from '../paths.js';
import type { TcRunStatus } from '../reporter/results.js';
import { RunBlockedError, runSuite } from '../runner/run.js';
import type { RunTarget } from '../runner/run.js';
import { printCoverage } from './print.js';
import { argParser, parseThemes, resolveItems } from './items.js';
import { ensureSite, stopDemoSite } from './site.js';

function usage(): never {
  console.error(
    'Usage: npm run suite -- <itemId>[,<itemId>] | --samples [--theme classic|modern|both] [--browsers chromium,firefox]\n' +
      '                        [--headed] [--workers 2] [--grep text] [--base-url http://localhost:4000]',
  );
  process.exit(2);
}

const LABEL: Record<TcRunStatus, string> = { pass: 'Pass', fail: 'Fail', 'not-run': 'Not run', manual: 'Manual', unverified: 'Unverified' };
const MARK: Record<TcRunStatus, string> = { pass: '✔', fail: '✘', 'not-run': '·', manual: '✋', unverified: '?' };

async function main() {
  const p = argParser(process.argv.slice(2), usage);
  const samples = p.flag('--samples');
  const headed = p.flag('--headed');
  const themes = parseThemes(p.opt('--theme') ?? 'classic') ?? usage();
  const browsers = (p.opt('--browsers') ?? 'chromium').split(',').map((s) => s.trim()).filter(Boolean);
  const workers = Number(p.opt('--workers') ?? 2);
  const grep = p.opt('--grep');
  const baseUrl = p.opt('--base-url') ?? process.env.BASE_URL ?? 'http://localhost:4000';
  if (p.args.some((a) => a.startsWith('--')) || (samples ? p.args.length !== 0 : p.args.length !== 1)) usage();
  if (!Number.isInteger(workers) || workers < 1) usage();
  const ids = await resolveItems(p.args[0], samples);
  const targets: RunTarget[] = ids.flatMap((itemId) => themes.map((theme) => ({ itemId, theme })));

  const site = await ensureSite(baseUrl);
  try {
    console.log(`▶ ${targets.map((t) => `${t.itemId} [${t.theme}]`).join(', ')} · ${browsers.join(', ')}${headed ? ' · headed' : ''} · ${baseUrl}`);
    const { runDir, results, exitCode } = await runSuite({ targets, baseUrl, browsers, headed, workers, ...(grep ? { grep } : {}) });
    const rel = (f: string) => path.relative(REPO_ROOT, path.join(runDir, f));
    if (!results) {
      console.error(`✘ The run produced no results (exit ${exitCode}). See ${path.relative(REPO_ROOT, runDir)}.`);
      process.exitCode = 1;
      return; // not process.exit: `finally` must stop the demo site this run started
    }
    if (results.manifest.bugsOn.length) console.log(`\n⚠ Bug switches on during this run: ${results.manifest.bugsOn.join(', ')}`);
    console.log('\nPer test case');
    for (const r of results.tcs) console.log(`  ${MARK[r.status]} ${r.itemId.split('_')[0]} ${r.theme} ${r.browser} ${r.tcId} ${LABEL[r.status].padEnd(10)} ${r.status === 'pass' ? '' : (r.reason ?? '').slice(0, 160)}`);
    const t = results.totals;
    const c = results.tcTotals;
    console.log(`\n${t.failed ? '✘' : '✔'} ${t.passed}/${t.tests} tests passed${t.failed ? `, ${t.failed} failed` : ''}${t.skipped ? `, ${t.skipped} not run` : ''} · test cases: ${c.pass} pass, ${c.fail} fail, ${c['not-run']} not run, ${c.manual} manual, ${c.unverified} unverified · ${(results.durationMs / 1000).toFixed(1)}s`);
    console.log(`  results   ${rel('results.json')}\n  QA CSV    ${rel('results.csv')}\n  report    npx playwright show-report ${rel('playwright-report')}`);
    process.exitCode = exitCode === 0 && !t.failed ? 0 : 1;
  } catch (err) {
    if (err instanceof RunBlockedError) {
      console.error(`✋ ${err.message}`);
      if (err.coverage) printCoverage(err.coverage);
      process.exitCode = 1;
    } else throw err;
  } finally {
    if (site) stopDemoSite(site);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
