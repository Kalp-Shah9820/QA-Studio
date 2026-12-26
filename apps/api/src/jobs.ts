import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import type { Router } from 'express';
import { z } from 'zod';
import { runSuite, RUNS_DIR } from '@qa-studio/engine';
import { discover, discovery } from './discovery.js';
import { idSchema, preflight, themeSchema } from './pipeline.js';
import { HttpError, Job, Queue, stream } from './queue.js';
import type { Event } from './queue.js';
import { readJson, saveResults, sessionDir } from './store.js';

const unique = (a: string[]) => new Set(a).size === a.length;
const runOptions = z.strictObject({
  itemIds: z.array(idSchema).min(1).max(50).refine(unique),
  env: z.string().optional(), theme: themeSchema.default('classic'), headed: z.boolean().default(false),
  browsers: z.array(z.enum(['chromium','firefox','webkit','chrome','msedge'])).min(1).refine(unique).default(['chromium']),
});

function checkSite(env: string | undefined, sites: string[]) {
  if (!env || env === 'local') return sites[0]!;
  const target = sites.find(s => env === s || env === s + '/');
  if (!target) throw new HttpError(400, 'Select a configured local Nimbus environment.');
  return target;
}

async function run(db: PrismaClient, queue: Queue, site: string, opts: z.infer<typeof runOptions>) {
  const { itemIds, theme, browsers, headed } = opts;
  const id = randomUUID();
  const job = new Job(id, itemIds, 'run');
  const targets = itemIds.map(itemId => ({ itemId, theme }));
  const where = { id };
  await queue.add({
    job,
    execute: async () => {
      await db.run.update({ where, data: { status: 'running', startedAt: new Date() } });
      for (const item of itemIds) await preflight(item, theme);
      const result = await runSuite({
        id, targets, browsers, headed, baseUrl: site,
        onLine: line => job.emit({ type: 'log', line }),
        onEvent: event => {
          if ('type' in event && typeof event.type === 'string') job.emit(event as Event);
        },
      });
      if (!result.results) throw new Error('Playwright exited without results. See the run log.');
      if (result.exitCode !== 0 && result.results.status === 'passed') result.results.status = 'failed';
      await saveResults(db, result.results);
      return result.results.status;
    },
    finish: async (status, error) => {
      const folder = path.join(RUNS_DIR, id);
      if (error) await db.run.update({ where, data: { status, error, finishedAt: new Date() } });
      if (existsSync(folder)) await writeFile(path.join(folder, 'stream.json'), JSON.stringify(job.events));
    },
  }, async () => {
    for (const item of itemIds) {
      if (!await db.item.findUnique({ where: { id: item } })) throw new HttpError(404, 'Unknown item ' + item);
      await preflight(item, theme);
    }
    await db.run.create({ data: { id, itemIds, env: site, theme, browsers, headed, status: 'queued' } });
  });
  return { id, runId: id };
}

async function savedEvents(id: string) {
  const folder = path.join(RUNS_DIR, id);
  const log = path.join(folder, 'stream.json');
  if (existsSync(log)) return readJson<Event[]>(log);
  const legacy = path.join(folder, 'events.jsonl');
  if (!existsSync(legacy)) return [];
  return (await readFile(legacy, 'utf8')).split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line) as Event);
}

export function jobs(api: Router, db: PrismaClient, queue: Queue, sites: string[]) {
  api.post('/items/:itemId/discover', async (req, res) => {
    const opts = discovery.parse(req.body ?? {});
    const site = checkSite(opts.env, sites);
    res.status(202).json(await discover(db, queue, site, req.params.itemId, opts));
  });
  api.post('/runs', async (req, res) => {
    const opts = runOptions.parse(req.body);
    const site = checkSite(opts.env, sites);
    res.status(202).json(await run(db, queue, site, opts));
  });
  api.get('/agent-sessions', async (req, res) => {
    const itemId = idSchema.optional().parse(req.query.itemId);
    res.json(await db.agentSession.findMany({ where: { itemId }, omit: { steps: true }, orderBy: { createdAt: 'desc' } }));
  });
  api.get('/runs', async (req, res) => {
    const itemId = idSchema.optional().parse(req.query.itemId);
    const rows = await db.run.findMany({ orderBy: { createdAt: 'desc' } });
    res.json(itemId ? rows.filter(r => Array.isArray(r.itemIds) && r.itemIds.includes(itemId)) : rows);
  });
  api.param('id', (_req, _res, next, id) => { idSchema.parse(id); next(); });
  api.post('/agent-sessions/:id/stop', async (req, res) => {
    const id = req.params.id;
    if (!await db.agentSession.findUnique({ where: { id } })) throw new HttpError(404, 'Unknown session.');
    await queue.stop(id);
    res.status(202).json({ id, stopRequested: true });
  });
  api.get('/agent-sessions/:id', async (req, res) => {
    const id = req.params.id;
    const session = await db.agentSession.findUnique({ where: { id } });
    if (!session) throw new HttpError(404, 'Unknown session.');
    res.json({ ...session, steps: queue.jobs.get(id)?.events ?? session.steps });
  });
  api.get('/agent-sessions/:id/screenshots/:stage/:theme/screenshots/:name', (req, res) => {
    const { id, stage, theme, name } = req.params;
    z.enum(['discovery','agent']).parse(stage);
    themeSchema.parse(theme);
    z.string().regex(/^[\w.-]+\.png$/i).parse(name);
    res.sendFile(name, { root: path.join(sessionDir(id), stage, theme, 'screenshots') });
  });
  for (const route of ['runs', 'agent-sessions']) {
    api.get('/' + route + '/:id/stream', async (req, res) => {
      const id = idSchema.parse(req.params.id);
      const last = z.coerce.number().int().min(0).parse(req.get('last-event-id') ?? 0);
      const job = queue.jobs.get(id);
      if (job && job.kind === (route === 'runs' ? 'run' : 'session')) return stream(res, last, job, []);
      const row = route === 'runs' ? await db.run.findUnique({ where: { id } }) : await db.agentSession.findUnique({ where: { id } });
      if (!row) throw new HttpError(404, 'Unknown job.');
      const events = 'steps' in row ? row.steps as unknown as Event[] : await savedEvents(id);
      stream(res, last, undefined, [...events, { type: 'done', status: row.status, error: row.error }]);
    });
  }
  api.get('/runs/:id', async (req, res) => {
    const row = await db.run.findUnique({ where: { id: req.params.id }, include: { tests: true, cases: true } });
    if (!row) throw new HttpError(404, 'Unknown run.');
    const { tests, cases, ...run } = row;
    res.json({ ...run, tests: tests.map(t => t.details), tcs: cases.map(t => t.details) });
  });
  for (const format of ['csv', 'json']) {
    api.get('/runs/:id/export.' + format, (req, res) => {
      const id = idSchema.parse(req.params.id);
      res.download(path.join(RUNS_DIR, id, 'results.' + format), id + '.' + format);
    });
  }
  api.get('/runs/:id/report', (req, res) => { res.redirect('/api/runs/' + req.params.id + '/report/index.html'); });
  api.get('/runs/:id/report/*asset', (req, res) => {
    res.sendFile(req.params.asset.join('/'), { root: path.join(RUNS_DIR, req.params.id, 'playwright-report') });
  });
  api.get('/runs/:id/test-results/*asset', (req, res) => {
    const file = req.params.asset.join('/');
    if (!/\.(png|zip)$/i.test(file)) throw new HttpError(404, 'Unknown attachment.');
    res.sendFile(file, { root: path.join(RUNS_DIR, req.params.id, 'test-results') });
  });
}
