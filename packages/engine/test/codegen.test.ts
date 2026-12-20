/**
 * Codegen, coverage gate and per-TC results (M6) on the fixture evidence and golden ingest. No browser:
 * the generated suites themselves run with `npm run suite`.
 */
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkCoverage } from '../src/codegen/coverage.js';
import { CodegenBlockedError, generate, specSource, suiteData } from '../src/codegen/generate.js';
import type { SuiteData } from '../src/codegen/types.js';
import { approveContract, buildContract } from '../src/contract/build.js';
import type { Contract } from '../src/contract/types.js';
import type { IngestResult } from '../src/ingest/types.js';
import { discoveryDay } from '../src/discovery/values.js';
import { countTcs, firstLine, tcCsv, tcResults, type TestRow } from '../src/reporter/results.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ITEMS = ['NHS-001_contact-us', 'NHS-002_service-enquiry', 'NHS-003_booking-multistep', 'NHS-004_events-page', 'NHS-005_video-banner'] as const;
type Item = (typeof ITEMS)[number];

const tmpDirs: string[] = [];
after(async () => {
  for (const d of tmpDirs) await rm(d, { recursive: true, force: true });
});
const tmp = async (prefix: string) => {
  const d = await mkdtemp(path.join(os.tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
};

/** Build (no LLM) and optionally approve the classic contract of an item in a throwaway folder. */
async function prepared(item: Item, approve = true): Promise<{ dir: string; out: string; contract: Contract; ingest: IngestResult }> {
  const dir = await tmp(`qa-codegen-${item.slice(0, 7)}-`);
  await copyFile(path.join(here, 'golden', `${item}.ingest.json`), path.join(dir, 'ingest.json'));
  await copyFile(path.join(here, 'fixtures', 'evidence', `${item}.classic.json`), path.join(dir, 'evidence.classic.json'));
  let { contract } = await buildContract({ itemDir: dir, theme: 'classic', model: null, health: null });
  if (approve) contract = (await approveContract(dir, 'classic', 'unit test')).contract;
  const ingest = JSON.parse(await readFile(path.join(dir, 'ingest.json'), 'utf8')) as IngestResult;
  return { dir, out: await tmp('qa-generated-'), contract, ingest };
}

describe('codegen', () => {
  for (const item of ITEMS) {
    it(`${item}: generates data + a thin spec and passes the coverage gate`, async () => {
      const { dir, out, ingest } = await prepared(item);
      const r = await generate(dir, 'classic', out);
      assert.ok(r.coverage.ok, r.coverage.rules.filter((x) => !x.ok).map((x) => `${x.id}: ${x.details.join('; ')}`).join('\n'));
      assert.ok(r.dataFile.startsWith(out) && r.specFile.startsWith(out), 'written to the given folder');

      // Every TC exactly once; each automated one is covered by a test.
      const ids = r.data.traceability.map((t) => t.tcId).sort();
      assert.deepEqual(ids, ingest.testCases.map((t) => t.id).sort());
      for (const t of r.data.traceability) {
        if (t.status === 'automated') assert.ok(t.checks.some((c) => r.data.tests.some((x) => x.id === c)), `${t.tcId} covered`);
        else assert.ok(t.reason, `${t.tcId} has a reason`);
      }

      // Rule 1: the spec is logic only.
      const spec = await readFile(r.specFile, 'utf8');
      assert.match(spec, new RegExp(`${r.data.kind}Suite\\(`));
      assert.doesNotMatch(spec, /getBy|locator\(|\.fill\(|https?:/);
      assert.equal(JSON.parse(await readFile(path.join(out, 'package.json'), 'utf8')).type, 'module');
    });
  }

  it('form suites read the OTP from env (default 000000) and have OTP success + failure', async () => {
    const { contract } = await prepared('NHS-002_service-enquiry');
    const d = suiteData(contract);
    const kinds = new Set(d.tests.map((t) => t.kind));
    assert.ok(kinds.has('otp-success') && kinds.has('otp-wrong'), [...kinds].join(', '));
    const otp = d.tests.find((t) => t.kind === 'otp-success')!;
    const fills = JSON.stringify(d.form);
    assert.match(fills + JSON.stringify(otp), /"env":"OTP","fallback":"000000"/);
    assert.doesNotMatch(JSON.stringify(d), /"value":"000000"/, 'the OTP is never a literal value');
  });

  it('a conditional required field is not in the empty-submit matrix, but checked once shown', async () => {
    const { contract } = await prepared('NHS-002_service-enquiry');
    const d = suiteData(contract);
    const empty = d.tests.filter((t) => t.kind === 'required-empty');
    assert.ok(empty.length);
    for (const t of empty) assert.ok(!t.expected.some((e) => e.target === 'city'), `${t.id} does not expect a City error`);
    const city = d.tests.find((t) => t.kind === 'required-field' && t.field === 'city');
    assert.ok(city, 'City has its own required check');
    assert.equal(city.actions[0]?.target, 'state', 'the state is chosen first');
  });

  it('checks on a field shown by a checkbox tick it first', async () => {
    const { contract } = await prepared('NHS-002_service-enquiry');
    const d = suiteData(contract);
    const referral = d.tests.filter((t) => t.field === 'referralCode' && (t.kind === 'invalid-value' || t.kind === 'max-length'));
    assert.ok(referral.length);
    for (const t of referral) assert.equal(t.actions[0]?.action, 'check', `${t.id} reveals the field`);
  });

  it('is blocked until the contract is approved, and when it changed after approval', async () => {
    const { dir, out } = await prepared('NHS-001_contact-us', false);
    await assert.rejects(generate(dir, 'classic', out), CodegenBlockedError);
    await approveContract(dir, 'classic', 'unit test');
    const file = path.join(dir, 'contract.classic.json');
    const c = JSON.parse(await readFile(file, 'utf8')) as Contract;
    c.checks[0]!.title += ' (edited)';
    await writeFile(file, JSON.stringify(c));
    await assert.rejects(generate(dir, 'classic', out), /changed after it was approved/);
  });
});

describe('coverage gate', () => {
  const setup = async () => {
    const { contract, ingest } = await prepared('NHS-001_contact-us');
    const data = suiteData(contract);
    return { contract, ingest, data, spec: specSource(data) };
  };
  const failing = (cov: ReturnType<typeof checkCoverage>) => cov.rules.filter((r) => !r.ok).map((r) => r.id);

  it('fails when a test case is missing or listed twice', async () => {
    const s = await setup();
    const missing: SuiteData = { ...s.data, traceability: s.data.traceability.slice(1) };
    assert.deepEqual(failing(checkCoverage({ ...s, data: missing })), ['every-tc-once']);
    const twice: SuiteData = { ...s.data, traceability: [...s.data.traceability, s.data.traceability[0]!] };
    assert.ok(failing(checkCoverage({ ...s, data: twice })).includes('every-tc-once'));
  });

  it('fails when a manual / unverified test case has no reason', async () => {
    const s = await setup();
    const rows = s.data.traceability.map((t) => (t.status === 'automated' ? t : { ...t, reason: null }));
    assert.ok(failing(checkCoverage({ ...s, data: { ...s.data, traceability: rows } })).includes('reasons'));
  });

  it('fails when an automated test case has no test', async () => {
    const s = await setup();
    const auto = s.data.traceability.find((t) => t.status === 'automated')!;
    const tests = s.data.tests.filter((t) => !auto.checks.includes(t.id));
    assert.ok(failing(checkCoverage({ ...s, data: { ...s.data, tests } })).includes('automated-covered'));
  });

  it('lints hard waits, positional locators and colour asserts', async () => {
    const s = await setup();
    for (const bad of ['await page.waitForTimeout(500);', "await expect(x).toHaveCSS('color', 'red');", "page.locator('li:nth-child(2)')"]) {
      assert.ok(failing(checkCoverage({ ...s, spec: `${s.spec}\n${bad}\n` })).includes('lint'), bad);
    }
    assert.deepEqual(failing(checkCoverage({ ...s, spec: `${s.spec}\n// waitForTimeout is forbidden\n` })), [], 'comments are fine');
    const nth = structuredClone(s.data);
    nth.form!.fields[0]!.locator = { strategy: 'css', playwright: "locator('input:nth-child(2)')", selector: 'input:nth-child(2)', count: 1, unique: true };
    assert.ok(failing(checkCoverage({ ...s, data: nth })).includes('lint'));
  });

  it('fails when the data comes from another version of the contract', async () => {
    const s = await setup();
    const stale: SuiteData = { ...s.data, contract: { ...s.data.contract, hash: 'other' } };
    assert.deepEqual(failing(checkCoverage({ ...s, data: stale })), ['approved']);
  });
});

describe('per-TC results', () => {
  const data = {
    itemId: 'NHS-X',
    theme: 'classic',
    traceability: [
      { tcId: 'TC_1', title: 'one', status: 'automated', checks: ['CHK-001', 'CHK-002'], reason: null },
      { tcId: 'TC_2', title: 'two', status: 'automated', checks: ['CHK-002'], reason: null },
      { tcId: 'TC_3', title: 'three', status: 'automated', checks: ['CHK-003'], reason: null },
      { tcId: 'TC_4', title: 'four, "quoted"', status: 'manual', checks: [], reason: 'Needs a person.' },
      { tcId: 'TC_5', title: 'five', status: 'unverified', checks: ['CHK-009'], reason: 'No evidence.' },
    ],
  } as unknown as SuiteData;
  const row = (checkId: string, status: TestRow['status'], error: string | null = null): TestRow => ({
    itemId: 'NHS-X', theme: 'classic', browser: 'chromium', checkId, title: checkId, tcs: [], status, durationMs: 1, retry: 0, error, attachments: [],
  });

  it('maps checks to Pass / Fail / Not run and keeps manual / unverified reasons', () => {
    const rows = tcResults(data, 'chromium', [row('CHK-001', 'failed', '\u001b[31mError: Email is marked invalid\u001b[39m\nmore'), row('CHK-002', 'passed')]);
    assert.deepEqual(rows.map((r) => r.status), ['fail', 'pass', 'not-run', 'manual', 'unverified']);
    assert.equal(rows[0]!.reason, 'CHK-001 failed: Error: Email is marked invalid');
    assert.equal(rows[2]!.reason, 'Not run: CHK-003.');
    assert.equal(rows[3]!.reason, 'Needs a person.');
    assert.deepEqual(countTcs(rows), { pass: 1, fail: 1, 'not-run': 1, manual: 1, unverified: 1 });
  });

  it('ignores other browsers and treats skipped as not run', () => {
    const rows = tcResults(data, 'chromium', [row('CHK-001', 'passed'), { ...row('CHK-002', 'failed'), browser: 'firefox' }, row('CHK-003', 'skipped')]);
    assert.deepEqual(rows.slice(0, 3).map((r) => r.status), ['not-run', 'not-run', 'not-run']);
  });

  it('writes a CSV with quoting', () => {
    const csv = tcCsv(tcResults(data, 'chromium', []));
    const lines = csv.trimEnd().split('\r\n');
    assert.equal(lines[0], 'Item,Theme,Browser,Test case,Title,Status,Reason,Checks');
    assert.equal(lines.length, 6);
    assert.equal(lines[4], 'NHS-X,classic,chromium,TC_4,"four, ""quoted""",Manual,Needs a person.,');
    assert.equal(firstLine(null), null);
  });
});

describe('review fixes', () => {
  it('codegen says why it is blocked (only missing / unapproved are skipped by --samples)', async () => {
    const { dir, out } = await prepared('NHS-001_contact-us', false);
    await assert.rejects(generate(dir, 'classic', out), (e: unknown) => e instanceof CodegenBlockedError && e.reason === 'unapproved');
    const empty = await tmp('qa-codegen-empty-');
    await assert.rejects(generate(empty, 'classic', out), (e: unknown) => e instanceof CodegenBlockedError && e.reason === 'missing');
    await approveContract(dir, 'classic', 'unit test');
    const file = path.join(dir, 'contract.classic.json');
    const c = JSON.parse(await readFile(file, 'utf8')) as Contract;
    c.checks[0]!.title += ' (edited)';
    await writeFile(file, JSON.stringify(c));
    await assert.rejects(generate(dir, 'classic', out), (e: unknown) => e instanceof CodegenBlockedError && e.reason === 'changed');
  });

  it('the run gate fails when the contract no longer validates against the evidence', async () => {
    const { contract, ingest } = await prepared('NHS-001_contact-us');
    const data = suiteData(contract);
    const cov = checkCoverage({ contract, ingest, data, spec: specSource(data), contractErrors: ['CHK-004 expects "x", never seen'] });
    assert.equal(cov.ok, false);
    assert.match(cov.rules.find((r) => r.id === 'approved')!.details.join(' '), /no longer validates/);
  });

  it('keeps approver and ticket text on one comment line of the spec', async () => {
    const { contract } = await prepared('NHS-001_contact-us');
    const data = suiteData(contract);
    const evil: SuiteData = { ...data, ticket: 'NHS-1\r\nprocess.exit(3)', contract: { ...data.contract, approvedBy: "x\nimport('node:child_process')\u2028y" } };
    const spec = specSource(evil);
    for (const line of spec.split('\n')) assert.ok(line === '' || line.startsWith('//') || line.startsWith('import ') || /^(form|page)Suite\(/.test(line), `code line: ${line}`);
    assert.doesNotMatch(spec, /^import\('node:child_process'\)/m);
    assert.doesNotMatch(spec, /^process\.exit/m);
  });

  it('neutralises spreadsheet formulas in the CSV', () => {
    const rows = [{ itemId: 'NHS-X', theme: 'classic', browser: 'chromium', tcId: 'TC_1', title: '=HYPERLINK("http://x","Open")', status: 'fail' as const, reason: '-1 then @sum', checks: ['CHK-1'] }];
    const line = tcCsv(rows).split('\r\n')[1]!;
    assert.ok(line.includes(`"'=HYPERLINK(""http://x"",""Open"")"`), line);
    assert.ok(line.includes(",'-1 then @sum,"), line);
  });

  it('counts relative dates from the local day of discovery, not the UTC day', () => {
    const at = new Date(2026, 11, 21, 2, 0, 0); // 02:00 local on 21 Dec
    assert.equal(discoveryDay(at.toISOString()), '2026-12-21');
  });
});
