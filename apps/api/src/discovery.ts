import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { discoverItem, runAgent } from '@qa-studio/engine';
import type { AgentRunOptions, IngestResult, Theme } from '@qa-studio/engine';
import { ai, llm, themeSchema } from './pipeline.js';
import { HttpError, Job, Queue } from './queue.js';
import { files, indexItem, itemDir, json, readJson, sessionDir } from './store.js';

export const discovery = z.strictObject({
  ...ai, theme: themeSchema.default('classic'), env: z.string().optional(), headed: z.boolean().default(false),
  tcId: z.string().min(1).optional(),
});

// Work in a private session folder. A stop or browser failure must not destroy the last good discovery.
// Move old versions into the session archive, including any approvals and code based on the old inputs.
async function publish(db: PrismaClient, id: string, theme: Theme, dir: string) {
  const f = files(id, theme);
  const previous = path.join(dir, 'previous');
  await mkdir(previous, { recursive: true });
  const restore: [string, string][] = [];
  const added: string[] = [];
  try {
    const targets = [
      path.join(itemDir(id), 'discovery', theme), path.join(itemDir(id), 'agent', theme),
      f.evidence, f.agent, f.contract, f.coverage, f.data, f.spec,
    ];
    for (const target of targets) {
      const name = path.relative(itemDir(id), target);
      if (existsSync(target)) {
        const backup = path.join(previous, target === f.data || target === f.spec ? path.basename(target) : name);
        await mkdir(path.dirname(backup), { recursive: true });
        await rename(target, backup);
        restore.push([backup, target]);
      }
      if ([f.contract, f.coverage, f.data, f.spec].includes(target)) continue;
      added.push(target);
      await cp(path.join(dir, name), target, { recursive: true });
    }
    await indexItem(db, id);
  } catch (err) {
    for (const target of added) await rm(target, { force: true, recursive: true });
    for (const [backup, target] of restore) await rename(backup, target);
    throw err;
  }
}

export async function discover(db: PrismaClient, queue: Queue, site: string, itemId: string, opts: z.infer<typeof discovery>) {
  const { theme, tcId, headed } = opts;
  const id = randomUUID();
  const job = new Job(id, [itemId], 'session');
  const ingest = await readJson<IngestResult>(files(itemId, theme).ingest);
  if (!ingest.page.path || new URL(ingest.page.path, site).origin !== site) throw new HttpError(422, 'A local demo page path is required.');
  if (tcId && !ingest.testCases.some(tc => tc.id === tcId)) throw new HttpError(400, 'Unknown test case.');
  const dir = sessionDir(id);
  const where = { id };
  let tokens = 0;
  let modelName: string | null = null;
  const shot = (file: string, label: string) => {
    const rel = path.relative(dir, path.resolve(dir, file)).split(path.sep).join('/');
    job.emit({ type: 'screenshot', label, url: `/api/agent-sessions/${id}/screenshots/${rel}` });
  };
  await queue.add({
    job,
    execute: async () => {
      await db.agentSession.update({ where, data: { startedAt: new Date(), status: 'running' } });
      const common = { itemDir: dir, ingest, theme, baseUrl: site, headless: !headed, signal: job.signal };
      await mkdir(dir, { recursive: true });
      job.signal.throwIfAborted();
      const model = llm(opts);
      const health = opts.useLlm ? await model.health() : {
        reachable: false, modelAvailable: false, model: model.model, configuredModel: model.model,
        baseUrl: model.config.baseUrl, models: [], error: 'Disabled for this session', ms: 0, note: null,
      };
      modelName = health.modelAvailable ? health.model : null;
      job.emit({ type: 'mode', model: modelName, reason: health.error });
      job.signal.throwIfAborted();
      const agent = async (discovery?: AgentRunOptions['discovery']) => {
        await runAgent({
          ...common, discovery, model, health, temperature: model.config.temperature, tcs: tcId ? [tcId] : 'auto',
          onEvent: e => {
            if (e.type === 'llm') tokens += e.promptTokens + e.completionTokens;
            if (e.type === 'tool' && e.step.screenshot) shot(e.step.screenshot, e.tcId);
            if (e.type === 'result' && e.result.screenshot) shot(e.result.screenshot, e.result.tcId);
            if (e.type !== 'session') job.emit(e);
          },
        });
      };
      if (!tcId) {
        await discoverItem({
          ...common, resendWait: true, allowedOrigins: [site], continueSession: agent,
          onEvent: e => {
            if (e.type === 'screenshot') shot(e.file, e.label);
            else job.emit(e);
          },
        });
      } else {
        // A one-off live trial reads the current evidence but never replaces the item's agent results.
        const file = files(itemId, theme).evidence;
        if (existsSync(file)) await cp(file, path.join(dir, path.basename(file)));
        await agent();
      }
      job.signal.throwIfAborted();
      job.committing = true;
      if (!tcId) await publish(db, itemId, theme, dir);
      return 'completed';
    },
    finish: async (status, error) => {
      await db.agentSession.update({ where, data: {
        status, error, finishedAt: new Date(), steps: json(job.events), tokens, model: modelName,
      } });
    },
  }, async () => {
    await db.agentSession.create({ data: { id, itemId, theme, env: site, status: 'queued', steps: [] } });
  });
  return { id, sessionId: id };
}
