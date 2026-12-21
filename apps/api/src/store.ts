import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, open } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';
import { PrismaClient } from '@prisma/client';
import type { Prisma } from '@prisma/client';
import {
  WORKSPACE_DIR, ITEMS_DIR, GENERATED_DIR, RUNS_DIR, REPO_ROOT, dataFileName, specFileName, contractHash,
} from '@qa-studio/engine';
import type { IngestResult, Contract, RunResults, Theme } from '@qa-studio/engine';

export const safeId = /^(?!(?:con|prn|aux|nul|com\d|lpt\d)$)[a-z0-9][a-z0-9_-]{0,99}$/i;
export const itemDir = (id: string) => path.join(ITEMS_DIR, id);
export const sessionDir = (id: string) => path.join(WORKSPACE_DIR, 'sessions', id);
export const readJson = async <T>(file: string): Promise<T> => JSON.parse(await readFile(file, 'utf8'));
export const json = (data: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(data));

export function files(id: string, theme: Theme) {
  const dir = itemDir(id);
  return {
    ingest: path.join(dir, 'ingest.json'),
    evidence: path.join(dir, `evidence.${theme}.json`),
    agent: path.join(dir, `agent.${theme}.json`),
    contract: path.join(dir, `contract.${theme}.json`),
    data: path.join(GENERATED_DIR, 'data', dataFileName(id, theme)),
    spec: path.join(GENERATED_DIR, 'tests', specFileName(id, theme)),
    coverage: path.join(dir, `coverage.${theme}.json`),
  };
}

// Artifacts remain engine-owned. SQLite indexes the current files, including pre-API CLI work.
export async function indexItem(db: PrismaClient, id: string) {
  const ingest = await readJson<IngestResult>(files(id, 'classic').ingest);
  if (ingest.itemId !== id) throw new Error('The ingest ID differs from its folder name.');
  const artifacts: Prisma.ArtifactCreateManyItemInput[] = [];
  let status = 'ingested';
  for (const theme of ['classic', 'modern'] as const) {
    const paths = files(id, theme);
    const contract = existsSync(paths.contract) ? await readJson<Contract>(paths.contract) : null;
    const approved = contract?.status === 'approved' && contract.approval?.hash === contractHash(contract);
    for (const [type, file] of Object.entries(paths)) {
      if (!existsSync(file) || (type === 'ingest' && theme !== 'classic')) continue;
      artifacts.push({
        type, theme: type === 'ingest' ? '' : theme, path: path.relative(WORKSPACE_DIR, file).split(path.sep).join('/'),
        approvedAt: type === 'contract' && approved ? contract?.approval?.at : null,
      });
    }
    if (status === 'ingested' && existsSync(paths.evidence)) status = 'discovered';
    if (contract && status === 'discovered') status = 'draft';
    if (approved && status !== 'generated') {
      status = 'approved';
      if (existsSync(paths.data) && existsSync(paths.spec)) {
        const data = await readJson<{ contract: { hash: string } }>(paths.data);
        if (data.contract.hash === contract.approval?.hash) status = 'generated';
      }
    }
  }
  const fields = { title: ingest.title, kind: ingest.kind, status };
  return db.item.upsert({
    where: { id },
    create: { id, projectId: 'nimbus', ...fields, artifacts: { createMany: { data: artifacts } } },
    update: { ...fields, artifacts: { deleteMany: {}, createMany: { data: artifacts } } },
    include: { artifacts: true },
  });
}

export async function saveResults(db: PrismaClient, r: RunResults) {
  const { runId, items, baseUrl, browsers, headed, startedAt, bugsOn } = r.manifest;
  const summary = json({ totals: r.totals, tcTotals: r.tcTotals, durationMs: r.durationMs, bugsOn });
  const fields = { status: r.status, startedAt, finishedAt: r.finishedAt, summary };
  const rows = {
    tests: { createMany: { data: r.tests.map(t => ({
      itemId: t.itemId, browser: t.browser, theme: t.theme, checkId: t.checkId, status: t.status, details: json(t),
    })) } },
    cases: { createMany: { data: r.tcs.map(t => ({
      itemId: t.itemId, browser: t.browser, theme: t.theme, tcId: t.tcId, status: t.status, reason: t.reason, details: json(t),
    })) } },
  };
  await db.run.upsert({
    where: { id: runId },
    create: {
      id: runId, env: baseUrl, browsers, headed, createdAt: startedAt, ...fields, ...rows,
      itemIds: [...new Set(items.map(t => t.itemId))], theme: [...new Set(items.map(t => t.theme))].join(','),
    },
    update: { ...fields, ...rows, error: null },
  });
}

export async function openStore() {
  for (const dir of [ITEMS_DIR, RUNS_DIR]) await mkdir(dir, { recursive: true });
  const file = path.join(WORKSPACE_DIR, 'studio.db');
  // The Windows schema engine may refuse to migrate a missing SQLite file.
  await (await open(file, 'a')).close();
  const url = 'file:' + file.replaceAll('\\', '/');
  const require = createRequire(import.meta.url);
  const cli = path.join(path.dirname(require.resolve('prisma/package.json')), 'build', 'index.js');
  await promisify(execFile)(process.execPath, [cli, 'migrate', 'deploy'], {
    cwd: path.join(REPO_ROOT, 'apps', 'api'), env: { ...process.env, QA_DATABASE_URL: url }, windowsHide: true,
  });
  const db = new PrismaClient({ datasourceUrl: url });
  await db.project.upsert({ where: { id: 'nimbus' }, update: {}, create: { id: 'nimbus', name: 'Nimbus Home Services' } });
  const interrupted = {
    where: { status: { in: ['queued', 'running'] } },
    data: { status: 'interrupted', finishedAt: new Date(), error: 'API restarted before completion' },
  };
  await db.agentSession.updateMany(interrupted);
  await db.run.updateMany(interrupted);
  for (const id of await readdir(ITEMS_DIR)) {
    if (!safeId.test(id) || !existsSync(files(id, 'classic').ingest)) continue;
    await indexItem(db, id).catch(err => console.warn('Cannot index item', id, err.message));
  }
  const existing = new Set((await db.run.findMany({ select: { id: true, summary: true } }))
    .filter(r => r.summary).map(r => r.id));
  for (const id of await readdir(RUNS_DIR)) {
    const file = path.join(RUNS_DIR, id, 'results.json');
    if (!safeId.test(id) || existing.has(id) || !existsSync(file)) continue;
    try {
      const results = await readJson<RunResults>(file);
      if (results.manifest.runId === id) await saveResults(db, results);
    } catch (err) { console.warn('Cannot index report', id, (err as Error).message); }
  }
  return db;
}
