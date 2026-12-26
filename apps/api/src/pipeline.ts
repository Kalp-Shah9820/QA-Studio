import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { z } from 'zod';
import {
  approveContract, buildContract, checkContract, gate, generate, ingestBuffers, itemIdFromFile,
  llmConfig, LlmClient, loadSources, schemaErrors, writeIngest, ITEMS_DIR,
} from '@qa-studio/engine';
import type { Contract, IngestResult, Theme } from '@qa-studio/engine';
import type { PrismaClient } from '@prisma/client';
import type { Router } from 'express';
import { HttpError } from './queue.js';
import type { Queue } from './queue.js';
import { files, indexItem, itemDir, readJson, safeId } from './store.js';

export const idSchema = z.string().regex(safeId);
export const themeSchema = z.enum(['classic', 'modern']);
const options = { theme: themeSchema.default('classic') };
export const ai = {
  useLlm: z.boolean().default(true),
  model: z.string().trim().min(1).max(200).optional(),
  temperature: z.number().min(0).max(2).optional(),
};
export function llm(opts: { model?: string; temperature?: number }) {
  return new LlmClient(llmConfig({
    ...(opts.model ? { model: opts.model } : {}),
    ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
  }));
}

export async function ingest(db: PrismaClient, queue: Queue, data: FormData) {
  const brd = data.get('brd');
  const sheet = data.get('sheet') ?? data.get('xlsx');
  if (!(brd instanceof File) || !(sheet instanceof File) || !/\.docx$/i.test(brd.name) || !/\.xlsx$/i.test(sheet.name)) {
    throw new HttpError(400, 'Upload brd (.docx) and sheet (.xlsx).');
  }
  const id = idSchema.parse(data.get('id') ?? itemIdFromFile(brd.name));
  return queue.write(id, async () => {
    let parsed: IngestResult;
    try {
      parsed = await ingestBuffers({
        brd: Buffer.from(await brd.arrayBuffer()), sheet: Buffer.from(await sheet.arrayBuffer()),
        brdFile: brd.name, sheetFile: sheet.name, itemId: id,
      });
    } catch (err) { throw new HttpError(422, 'Could not parse the uploaded documents.', (err as Error).message); }
    const file = files(id, 'classic').ingest;
    if (existsSync(file)) {
      const previous = await readJson<IngestResult>(file);
      if (previous.contentHash !== parsed.contentHash) throw new HttpError(409, 'Item already exists. Supply a new id for changed inputs.');
    } else {
      await writeIngest(parsed, ITEMS_DIR);
    }
    return { item: await indexItem(db, id), ingest: parsed };
  });
}

export function need(file: string, message: string) {
  if (!existsSync(file)) throw new HttpError(409, message);
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
export async function current(id: string, theme: Theme) {
  const paths = files(id, theme);
  need(paths.contract, 'Build a contract first.');
  need(paths.evidence, 'Discover this theme first.');
  const c = await readJson<Contract>(paths.contract);
  const src = await loadSources(itemDir(id), theme);
  if (c.itemId !== id || c.theme !== theme || c.sources.ingest.contentHash !== src.ingest.contentHash ||
      c.sources.evidence.sha256 !== digest(src.evidenceRaw) ||
      (c.sources.agent?.sha256 ?? null) !== (src.agentRaw ? digest(src.agentRaw) : null)) {
    throw new HttpError(409, 'Inputs changed. Rebuild and review the contract.');
  }
  return { c, src };
}

export async function preflight(itemId: string, theme: Theme) {
  await current(itemId, theme);
  return (await gate({ itemId, theme })).coverage;
}

async function edit(id: string, theme: Theme, body: unknown) {
  const { c, src } = await current(id, theme);
  const errors = schemaErrors(body);
  if (errors.length) throw new HttpError(422, 'Invalid contract schema.', errors);
  const draft = body as Contract;
  for (const key of ['itemId', 'theme', 'kind', 'page', 'sources', 'generatedAt'] as const) {
    if (!isDeepStrictEqual(c[key], draft[key])) throw new HttpError(422, `Cannot edit ${key}. Rebuild the contract instead.`);
  }
  draft.status = 'draft';
  draft.approval = null;
  const result = checkContract(draft, { ingest: src.ingest, evidence: src.evidence, agent: src.agent?.results ?? null });
  if (result.errors.length) throw new HttpError(422, 'Invalid contract.', result.errors);
  draft.summary = {
    testCases: draft.testCases.length, automated: draft.testCases.filter(t => t.status === 'automated').length,
    manual: draft.testCases.filter(t => t.status === 'manual').length,
    unverified: draft.testCases.filter(t => t.status === 'unverified').length,
    checks: draft.checks.length, verifiedChecks: draft.checks.filter(t => t.verified).length,
    reviewItems: draft.review.length,
  };
  const file = files(id, theme).contract;
  await writeFile(file + '.tmp', JSON.stringify(draft, null, 2) + '\n');
  await rename(file + '.tmp', file);
  return { contract: draft, warnings: result.warnings };
}

export function pipeline(router: Router, db: PrismaClient, queue: Queue) {
  router.get('/items', async (_req, res) => {
    res.json(await db.item.findMany({ include: { artifacts: true }, orderBy: { id: 'asc' } }));
  });
  router.param('itemId', async (_req, _res, next, value) => {
    const id = idSchema.parse(value);
    if (!await db.item.findUnique({ where: { id } })) throw new HttpError(404, 'Unknown item.');
    next();
  });
  router.get('/items/:itemId', async ({ params: { itemId } }, res) => {
    const item = await db.item.findUnique({ where: { id: itemId }, include: { artifacts: true } });
    res.json({ item, ingest: await readJson(files(itemId, 'classic').ingest) });
  });
  router.get('/items/:itemId/artifacts/:type', async (req, res) => {
    const paths = files(req.params.itemId, themeSchema.parse(req.query.theme ?? 'classic'));
    const type = z.enum(['ingest','agent','evidence','contract','data','spec','coverage']).parse(req.params.type);
    if (!existsSync(paths[type])) throw new HttpError(404, 'No such artifact.');
    res.type(type === 'spec' ? 'text/plain' : 'json').send(await readFile(paths[type]));
  });
  router.get('/items/:itemId/contract/:theme', async (req, res) => {
    const file = files(req.params.itemId, themeSchema.parse(req.params.theme)).contract;
    need(file, 'Build a contract first.');
    res.json(await readJson(file));
  });
  // CLI discoveries predate API session IDs. Serve only their per-theme PNGs.
  router.get('/items/:itemId/discovery/:theme/screenshots/:name', (req, res) => {
    const theme = themeSchema.parse(req.params.theme);
    const name = z.string().regex(/^[\w.-]+\.png$/i).parse(req.params.name);
    res.sendFile(name, { root: path.join(itemDir(req.params.itemId), 'discovery', theme, 'screenshots') });
  });

  async function change<T>(id: string, fn: () => Promise<T>) {
    return queue.write(id, async () => {
      const result = await fn();
      await indexItem(db, id);
      return result;
    });
  }
  router.post('/items/:itemId/contract', async ({ params: { itemId }, body }, res) => {
    const opts = z.strictObject({ ...options, ...ai, force: z.boolean().default(false) }).parse(body ?? {});
    res.json(await change(itemId, async () => {
      need(files(itemId, opts.theme).evidence, 'Discover this theme first.');
      const model = opts.useLlm ? llm(opts) : null;
      const { contract, warnings } = await buildContract({
        itemDir: itemDir(itemId), theme: opts.theme, force: opts.force, model, health: model ? await model.health() : null,
      });
      return { contract, warnings };
    }));
  });
  router.put('/items/:itemId/contract/:theme', async ({ params, body }, res) => {
    res.json(await change(params.itemId, () => edit(params.itemId, themeSchema.parse(params.theme), body)));
  });
  router.post('/items/:itemId/contract/:theme/approve', async ({ params, body }, res) => {
    const theme = themeSchema.parse(params.theme);
    const { by } = z.strictObject({ by: z.string().trim().min(1).max(100).default('QA reviewer') }).parse(body ?? {});
    res.json(await change(params.itemId, async () => {
      const { c, src } = await current(params.itemId, theme);
      const { errors } = checkContract(c, { ingest: src.ingest, evidence: src.evidence, agent: src.agent?.results ?? null });
      if (errors.length) throw new HttpError(422, 'Cannot approve contract.', errors);
      const { contract, warnings } = await approveContract(itemDir(params.itemId), theme, by);
      return { contract, warnings };
    }));
  });
  router.post('/items/:itemId/codegen', async ({ params: { itemId }, body }, res) => {
    const { theme } = z.strictObject(options).parse(body ?? {});
    res.json(await change(itemId, async () => {
      await current(itemId, theme);
      const { coverage, data, specFile } = await generate(itemDir(itemId), theme);
      return { coverage, data, spec: await readFile(specFile, 'utf8') };
    }));
  });
  router.get('/items/:itemId/coverage', async (req, res) => {
    res.json(await preflight(req.params.itemId, themeSchema.parse(req.query.theme ?? 'classic')));
  });
}
