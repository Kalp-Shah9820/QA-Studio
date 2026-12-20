/**
 * Codegen (spec §5.4): templates, not an LLM. An approved contract becomes
 *   workspace/generated/data/<id>.<theme>.data.json   every selector, value and message (rule 1)
 *   workspace/generated/tests/<id>.<theme>.spec.ts    one line: formSuite(data) or pageSuite(data)
 * and the coverage gate (§5.5) is checked and written next to the contract. Codegen is blocked until the
 * contract is approved and unchanged since (the approval hash).
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { relativeTo } from '../contract/catalogue.js';
import { loadSources } from '../contract/build.js';
import type { Check, Contract, ContractField } from '../contract/types.js';
import { checkContract, contractHash } from '../contract/validate.js';
import type { Theme } from '../discovery/types.js';
import { discoveryDay } from '../discovery/values.js';
import { GENERATED_DIR } from '../paths.js';
import { checkCoverage } from './coverage.js';
import type { Coverage } from './coverage.js';
import type { FillValue, SuiteData, SuiteExpectation, SuiteField, SuiteTest } from './types.js';

/** Why codegen refused: no contract yet, not approved yet, edited after approval, or no longer valid. */
export type BlockedReason = 'missing' | 'unapproved' | 'changed' | 'invalid';

export class CodegenBlockedError extends Error {
  constructor(
    message: string,
    readonly reason: BlockedReason,
  ) {
    super(message);
  }
}

export const PERFORMANCE_BUDGET_MS = 3000;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const dataFileName = (itemId: string, theme: string) => `${itemId}.${theme}.data.json`;
export const specFileName = (itemId: string, theme: string) => `${itemId}.${theme}.spec.ts`;

const pathAndQuery = (url: string) => {
  const u = new URL(url);
  return `${u.pathname}${u.search}`;
};

/** A value the contract recorded → how the suite enters it (dates stay relative to the day the test runs). */
function fillOf(value: string | null, kind: string, day: string): FillValue | null {
  if (value === null) return null;
  if (value === 'env:OTP') return { env: 'OTP', fallback: '000000' };
  const rel = kind === 'date' ? relativeTo(day, value) : null;
  return rel ? { relative: rel } : { value };
}

function suiteField(f: ContractField, day: string): SuiteField {
  return {
    key: f.key,
    label: f.label,
    kind: f.kind,
    required: f.required,
    step: f.step,
    locator: f.locator,
    options: f.options,
    conditional: f.conditional,
    fill: fillOf(f.validValue, f.kind, day),
    special: f.special,
  };
}

/** Verified expectations only; a month name seen on the discovery day becomes "the current month". */
function expectations(c: Check, day: string): SuiteExpectation[] {
  const month = `${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;
  return c.expected
    .filter((e) => e.verified)
    .map((e) => (e.kind === 'text' && e.value === month ? { ...e, relative: 'current-month' as const } : e));
}

function inputOf(c: Check): FillValue | null {
  if (!c.input) return null;
  if (c.input.value === 'env:OTP') return { env: 'OTP', fallback: '000000' };
  if (c.input.relative) return { relative: c.input.relative };
  return { value: c.input.value };
}

export function suiteData(c: Contract): SuiteData {
  const day = discoveryDay(c.sources.evidence.generatedAt);
  const f = c.form;
  const auto = c.testCases.filter((t) => t.status === 'automated');
  const acs = c.acceptanceCriteria.filter((a) => a.status === 'automated');
  const tcsOf = (id: string) => [...auto.filter((t) => t.checks.includes(id)).map((t) => t.tcId), ...acs.filter((a) => a.checks.includes(id)).map((a) => a.acId)];
  const widths = (() => {
    const r = c.checks.find((k) => k.kind === 'audit-responsive')?.expected[0]?.value;
    const n = typeof r === 'string' ? [...r.matchAll(/\b(\d{3,4})\b/g)].map((m) => Number(m[1])) : [];
    return n.length ? n : [375, 768, 1440];
  })();
  const otpCooldown = f?.otp?.cooldownSeconds ?? 30;

  const tests: SuiteTest[] = c.checks
    .filter((k) => k.verified)
    .map((k) => ({
      id: k.id,
      kind: k.kind,
      title: k.title,
      tcs: tcsOf(k.id),
      field: k.field,
      step: k.step,
      input: inputOf(k),
      actions: k.actions,
      expected: expectations(k, day),
      timeoutMs: k.kind === 'otp-resend' ? (otpCooldown + 45) * 1000 : null,
    }));
  const notRun = c.checks
    .filter((k) => !k.verified)
    .map((k) => ({
      id: k.id,
      title: k.title,
      tcs: c.testCases.filter((t) => t.checks.includes(k.id)).map((t) => t.tcId),
      reason: `Not verified on the page: ${k.expected
        .filter((e) => !e.verified)
        .map((e) => `"${Array.isArray(e.value) ? e.value.join(', ') : String(e.value)}"`)
        .join(', ')} (from the ${[...new Set(k.expected.filter((e) => !e.verified).map((e) => e.source))].join('/')}).`,
    }));

  return {
    schemaVersion: 1,
    itemId: c.itemId,
    ticket: c.ticket,
    title: c.title,
    kind: c.kind === 'form' ? 'form' : 'page',
    theme: c.theme,
    page: { path: pathAndQuery(c.page.url), title: c.page.title, h1: c.page.h1 },
    contract: { file: `contract.${c.theme}.json`, hash: c.approval!.hash, approvedBy: c.approval!.by, approvedAt: c.approval!.at },
    generatedAt: new Date().toISOString(),
    form: f
      ? {
          locator: f.locator,
          multiStep: f.multiStep,
          steps: f.steps,
          submit: f.submit,
          errorDisplay: { ariaInvalid: f.errorDisplay.ariaInvalid, describedBy: f.errorDisplay.describedBy, alert: f.errorDisplay.alert },
          fields: f.fields.map((x) => suiteField(x, day)),
          success: f.success ? { kind: f.success.kind, path: f.success.path, heading: f.success.heading, region: f.success.region } : null,
          otp: f.otp
            ? {
                field: { key: f.otp.field.key, label: 'OTP', kind: 'text', required: true, step: null, locator: f.otp.field.locator, options: null, conditional: null, fill: { env: 'OTP', fallback: '000000' }, special: 'otp' },
                verify: f.otp.verify,
                resend: f.otp.resend,
                cooldownSeconds: f.otp.cooldownSeconds,
              }
            : null,
        }
      : null,
    components: c.components.map((x) => ({ kind: x.kind, name: x.name, locator: x.locator, controls: x.controls.map((k) => ({ name: k.name, role: k.role, locator: k.locator })) })),
    audits: { performanceBudgetMs: PERFORMANCE_BUDGET_MS, widths },
    tests,
    notRun,
    traceability: c.testCases.map((t) => ({ tcId: t.tcId, title: t.title, status: t.status, checks: t.checks, reason: t.reason })),
  };
}

/** Text that goes into a `//` comment of the spec: one line, no control characters (a newline would end the comment). */
const commentSafe = (v: unknown) => String(v ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').slice(0, 200);

export function specSource(d: SuiteData): string {
  const suite = d.kind === 'form' ? 'formSuite' : 'pageSuite';
  return [
    `// Generated by QA Studio from workspace/items/${commentSafe(d.itemId)}/${commentSafe(d.contract.file)}`,
    `// approved by ${commentSafe(d.contract.approvedBy)} on ${commentSafe(d.contract.approvedAt)} (hash ${commentSafe(d.contract.hash.slice(0, 12))}).`,
    `// Do not edit: change the contract, approve it, and run \`npm run codegen -- ${commentSafe(d.ticket ?? d.itemId)}\` again.`,
    `// Logic lives in the generic suite; every selector, value and message lives in the data file.`,
    `import { fileURLToPath } from 'node:url';`,
    `import { ${suite} } from '@qa-studio/engine/suites';`,
    ``,
    `${suite}(fileURLToPath(new URL(${JSON.stringify(`../data/${dataFileName(d.itemId, d.theme)}`)}, import.meta.url)));`,
    ``,
  ].join('\n');
}

export interface CodegenResult {
  data: SuiteData;
  dataFile: string;
  specFile: string;
  coverage: Coverage;
  coverageFile: string;
}

/** Generate one item / theme. Throws CodegenBlockedError when the contract is not approved (or changed since). */
export async function generate(itemDir: string, theme: Theme, outDir: string = GENERATED_DIR): Promise<CodegenResult> {
  const contractFile = path.join(itemDir, `contract.${theme}.json`);
  if (!existsSync(contractFile)) throw new CodegenBlockedError(`No contract.${theme}.json: build and approve the contract first.`, 'missing');
  const c = JSON.parse(await readFile(contractFile, 'utf8')) as Contract;
  if (c.status !== 'approved' || !c.approval) throw new CodegenBlockedError(`contract.${theme}.json is not approved: review it, then \`npm run contract -- approve ${c.ticket ?? c.itemId} --theme ${theme}\`.`, 'unapproved');
  if (c.approval.hash !== contractHash(c)) throw new CodegenBlockedError(`contract.${theme}.json changed after it was approved: review it and approve it again.`, 'changed');
  const src = await loadSources(itemDir, theme);
  const problems = checkContract(c, { ingest: src.ingest, evidence: src.evidence, agent: src.agent?.results ?? null });
  if (problems.errors.length) throw new CodegenBlockedError(`contract.${theme}.json is not valid:\n- ${problems.errors.join('\n- ')}`, 'invalid');

  const data = suiteData(c);
  const spec = specSource(data);
  const dataFile = path.join(outDir, 'data', dataFileName(c.itemId, theme));
  const specFile = path.join(outDir, 'tests', specFileName(c.itemId, theme));
  await mkdir(path.dirname(dataFile), { recursive: true });
  await mkdir(path.dirname(specFile), { recursive: true });
  // ESM like the engine, so the spec can import the suites directly.
  await writeFile(path.join(outDir, 'package.json'), `${JSON.stringify({ name: 'qa-studio-generated', private: true, type: 'module', description: 'Generated by QA Studio. Do not edit.' }, null, 2)}\n`);
  await writeFile(dataFile, `${JSON.stringify(data, null, 2)}\n`);
  await writeFile(specFile, spec);

  const coverage = checkCoverage({ contract: c, ingest: src.ingest, data, spec });
  const coverageFile = path.join(itemDir, `coverage.${theme}.json`);
  await writeFile(coverageFile, `${JSON.stringify(coverage, null, 2)}\n`);
  return { data, dataFile, specFile, coverage, coverageFile };
}
