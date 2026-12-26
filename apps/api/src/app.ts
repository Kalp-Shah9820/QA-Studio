import express from 'express';
import type { ErrorRequestHandler } from 'express';
import { z } from 'zod';
import { CodegenBlockedError, ContractApprovedError, RunBlockedError } from '@qa-studio/engine';
import type { PrismaClient } from '@prisma/client';
import { HttpError, Queue } from './queue.js';
import { ingest, llm, pipeline } from './pipeline.js';
import { jobs } from './jobs.js';

export function createApp(db: PrismaClient, site: string, queue = new Queue()) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    if (!['localhost', '127.0.0.1', '[::1]'].includes(req.hostname) ||
        (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host)) {
      throw new HttpError(403, 'Use the local API directly or a same-origin development proxy.');
    }
    next();
  });
  const api = express.Router();
  const ports = (process.env.QA_DEMO_PORTS || '').split(',').map(s=>s.trim()).filter(Boolean);
  const sites = [...new Set([site, ...ports.map(p=>'http://localhost:' + z.coerce.number().int().min(1024).max(65535).parse(p))])];
  app.use('/api', api);
  api.use(express.json({ limit: '5mb' }));
  api.get('/health', async (_req, res) => {
    await db.$queryRaw`SELECT 1`;
    res.json({ ok: true, site, jobs: queue.jobs.size });
  });
  api.get('/llm/health', async (_req, res) => { res.json(await llm({}).health()); });
  api.get('/settings', (_req, res) => {
    const { model, baseUrl, temperature } = llm({}).config;
    res.json({ model, baseUrl, temperature, site, sites, browsers: ['chromium','firefox','webkit','chrome','msedge'] });
  });
  api.post('/items', express.raw({ type: 'multipart/form-data', limit: '16mb' }), async (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw new HttpError(415, 'Expected multipart/form-data.');
    let data;
    try {
      data = await new Response(new Uint8Array(req.body), { headers: { 'Content-Type': req.get('content-type')! } }).formData();
    } catch { throw new HttpError(400, 'Invalid multipart body.'); }
    res.status(201).json(await ingest(db, queue, data));
  });
  pipeline(api, db, queue);
  jobs(api, db, queue, sites);
  app.use((_req, res) => { res.status(404).json({ error: 'Unknown endpoint.' }); });
  const errors: ErrorRequestHandler = (err, _req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof z.ZodError) return res.status(400).json({ error: 'Invalid request.', details: err.issues });
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, details: err.details });
    if (err instanceof RunBlockedError || err instanceof CodegenBlockedError || err instanceof ContractApprovedError) {
      return res.status(409).json({ error: err.message, coverage: err instanceof RunBlockedError ? err.coverage : undefined });
    }
    if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: 'Internal error. See the API log.' });
  };
  app.use(errors);
  return app;
}
