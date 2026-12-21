/**
 * Run the generated suite (spec §5.6): check the coverage gate for each item / theme, write the run
 * manifest, and spawn `playwright test` with the streaming reporter. Used by `npm run suite` and, in M7,
 * by the API (which tails events.jsonl for the live run console).
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { loadSources } from '../contract/build.js';
import type { Contract } from '../contract/types.js';
import { checkContract } from '../contract/validate.js';
import { checkCoverage } from '../codegen/coverage.js';
import type { Coverage } from '../codegen/coverage.js';
import { dataFileName, specFileName } from '../codegen/generate.js';
import type { SuiteData } from '../codegen/types.js';
import type { Theme } from '../discovery/types.js';
import { GENERATED_DIR, ITEMS_DIR, REPO_ROOT, RUNS_DIR } from '../paths.js';
import type { RunManifest, RunResults } from '../reporter/results.js';

const require = createRequire(import.meta.url);
const ENGINE_DIR = path.join(REPO_ROOT, 'packages', 'engine');

export class RunBlockedError extends Error {
  constructor(
    message: string,
    readonly coverage: Coverage | null = null,
  ) {
    super(message);
  }
}

export interface RunTarget {
  itemId: string;
  theme: Theme;
}

/** The coverage gate, checked now against the current contract, data and spec. Throws when it fails. */
export async function gate(t: RunTarget): Promise<{ data: SuiteData; dataFile: string; specFile: string; coverage: Coverage }> {
  const itemDir = path.join(ITEMS_DIR, t.itemId);
  const dataFile = path.join(GENERATED_DIR, 'data', dataFileName(t.itemId, t.theme));
  const specFile = path.join(GENERATED_DIR, 'tests', specFileName(t.itemId, t.theme));
  const contractFile = path.join(itemDir, `contract.${t.theme}.json`);
  if (!existsSync(dataFile) || !existsSync(specFile)) throw new RunBlockedError(`No generated tests for ${t.itemId} [${t.theme}]: run \`npm run codegen -- ${t.itemId.split('_')[0]}\` first.`);
  if (!existsSync(contractFile)) throw new RunBlockedError(`No contract.${t.theme}.json for ${t.itemId}.`);
  const contract = JSON.parse(await readFile(contractFile, 'utf8')) as Contract;
  const data = JSON.parse(await readFile(dataFile, 'utf8')) as SuiteData;
  const src = await loadSources(itemDir, t.theme);
  // The contract must still hold against today's ingest and evidence (rediscovery can change them).
  const { errors } = checkContract(contract, { ingest: src.ingest, evidence: src.evidence, agent: src.agent?.results ?? null });
  const coverage = checkCoverage({ contract, ingest: src.ingest, data, spec: await readFile(specFile, 'utf8'), contractErrors: errors });
  if (!coverage.ok) throw new RunBlockedError(`The coverage gate fails for ${t.itemId} [${t.theme}]: fix it and run codegen again.`, coverage);
  return { data, dataFile, specFile, coverage };
}

export interface RunOptions {
  targets: RunTarget[];
  baseUrl: string;
  browsers: string[];
  headed: boolean;
  workers?: number;
  /** Only tests whose title matches (Playwright --grep). */
  grep?: string;
  onLine?: (line: string) => void;
  /** API jobs allocate their ID before entering the queue. */
  id?: string;
  onEvent?: (event: object) => void;
}

async function bugsOn(baseUrl: string): Promise<string[]> {
  try {
    const res = await fetch(new URL('/__bugs/api', baseUrl), { signal: AbortSignal.timeout(3000) });
    const body = (await res.json()) as { bugs?: { id: string; enabled: boolean }[] } | { id: string; enabled: boolean }[];
    const list = Array.isArray(body) ? body : (body.bugs ?? []);
    return list.filter((b) => b.enabled).map((b) => b.id);
  } catch {
    return [];
  }
}

const runId = () => new Date().toISOString().replace(/[:.]/g, '-').replace(/-\d{3}Z$/, 'Z');

/** Run the suite. Resolves with the results (also written to <runDir>/results.json) and the exit code. */
export async function runSuite(opts: RunOptions): Promise<{ runDir: string; results: RunResults | null; exitCode: number }> {
  const gated = [];
  for (const t of opts.targets) gated.push({ t, ...(await gate(t)) });
  const id = opts.id ?? runId();
  if (!/^[\w-]+$/.test(id)) throw new Error('Invalid run ID.');
  const runDir = path.join(RUNS_DIR, id);
  await mkdir(runDir, { recursive: true });
  const manifest: RunManifest = {
    runId: id,
    startedAt: new Date().toISOString(),
    baseUrl: opts.baseUrl,
    browsers: opts.browsers,
    headed: opts.headed,
    bugsOn: await bugsOn(opts.baseUrl),
    items: gated.map((g) => ({ itemId: g.t.itemId, ticket: g.data.ticket, theme: g.t.theme, dataFile: g.dataFile, specFile: g.specFile })),
  };
  await writeFile(path.join(runDir, 'run.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const cli = path.join(path.dirname(require.resolve('@playwright/test/package.json')), 'cli.js');
  // File filters are regular expressions on the spec path.
  const files = gated.map((g) => path.basename(g.specFile).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const args = [cli, 'test', '-c', path.join(ENGINE_DIR, 'playwright.config.ts'), ...files, ...(opts.grep ? ['--grep', opts.grep] : [])];
  const env = {
    ...process.env,
    QA_RUN_DIR: runDir,
    BASE_URL: opts.baseUrl,
    QA_BROWSERS: opts.browsers.join(','),
    QA_HEADED: opts.headed ? '1' : '0',
    QA_WORKERS: String(opts.workers ?? 2),
    FORCE_COLOR: '0',
  };
  const exitCode = await new Promise<number>((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: ENGINE_DIR, env, stdio: opts.onEvent ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'],
    });
    if (opts.onEvent) child.on('message', opts.onEvent);
    const out = (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\r?\n/)) if (line.trim()) (opts.onLine ?? console.log)(line);
    };
    child.stdout?.on('data', out);
    child.stderr?.on('data', out);
    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? 1));
  });
  const resultsFile = path.join(runDir, 'results.json');
  const results = existsSync(resultsFile) ? (JSON.parse(await readFile(resultsFile, 'utf8')) as RunResults) : null;
  return { runDir, results, exitCode };
}
