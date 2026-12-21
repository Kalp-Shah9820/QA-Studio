/**
 * Per-TC agent jobs for one item and theme (M4). Writes
 *   <itemDir>/agent.<theme>.json
 *   <itemDir>/agent/<theme>/ with screenshots/, transcripts/<tc>.json, calls.json, traces/ and the MCP log
 * Flow: LLM health check → (LM Studio off: no-LLM fallback, no browser) → one MCP session →
 * for each TC: open the page, snapshot, run the agent loop → validate the result file (ajv).
 */
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv } from 'ajv';
import { pageUrlFor } from '../discovery/discover.js';
import type { Evidence, Theme } from '../discovery/types.js';
import type { IngestResult, TestCase } from '../ingest/types.js';
import type { ChatModel, LlmHealth } from '../llm/client.js';
import { McpSession } from '../mcp/client.js';
import type { SessionEvent } from '../mcp/client.js';
import { runAgentJob } from './loop.js';
import type { AgentBrowser, AgentEvent } from './loop.js';
import { evidenceContext, routeTestCase, snapshotAnchors, SYSTEM_PROMPT, testCasePrompt } from './prompt.js';
import { actionStepCount, expectedQuotes, handsOffConflict, handsOffSteps, resolveHandsOff } from './guard.js';
import { buildToolSet, extraToolsFor } from './tools.js';
import { DEFAULT_TRIM, shapeResult } from './trim.js';
import type { TrimOptions } from './trim.js';
import type { AgentRunEvidence, TcAgentResult, TcStatus } from './types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const schema = JSON.parse(readFileSync(path.join(here, 'agent.schema.json'), 'utf8')) as object;
const validateSchema = new Ajv({ allErrors: true, strict: false }).compile<AgentRunEvidence>(schema);

export class AgentEvidenceError extends Error {
  constructor(readonly errors: unknown) {
    super(`Agent evidence does not match agent.schema.json: ${JSON.stringify(errors, null, 2).slice(0, 4000)}`);
  }
}

export function validateAgentEvidence(e: unknown): asserts e is AgentRunEvidence {
  if (!validateSchema(e)) throw new AgentEvidenceError(validateSchema.errors);
}

export type AgentRunEvent = AgentEvent | { type: 'job'; tcId: string; title: string | null; route: string } | { type: 'result'; result: TcAgentResult } | { type: 'session'; event: SessionEvent };

export interface AgentRunOptions {
  itemDir: string;
  ingest: Pick<IngestResult, 'itemId' | 'kind' | 'page' | 'testCases'>;
  theme: Theme;
  baseUrl: string;
  /** TC ids to run (always sent to the agent), or 'auto': every TC, routed by rule (manual / audit / agent). */
  tcs: string[] | 'auto';
  /** The model and its health. A health with `reachable: false` (or no model) means no-LLM mode. */
  model: ChatModel;
  health: LlmHealth;
  temperature: number;
  headless: boolean;
  maxSteps?: number;
  timeoutMs?: number;
  otp?: string;
  trim?: Partial<TrimOptions>;
  stepScreenshots?: boolean;
  signal?: AbortSignal;
  /** For a combined Discover job, keep the browser and trace opened by deterministic discovery. */
  discovery?: { session: McpSession; evidence: Evidence };
  onEvent?: (e: AgentRunEvent) => void;
}

export interface AgentRunResult {
  evidence: AgentRunEvidence;
  file: string;
}

function emptySummary(): Record<TcStatus, number> {
  return { pass: 0, fail: 0, unverified: 0, manual: 0 };
}

function ruleResult(tc: TestCase, status: TcStatus, reason: string, source: TcAgentResult['source']): TcAgentResult {
  return {
    tcId: tc.id,
    title: tc.scenario ?? tc.description,
    status,
    reason,
    source,
    observed: [],
    selectorsUsed: [],
    screenshot: null,
    checks: null,
    rejectedAnswer: null,
    steps: [],
    toolCalls: 0,
    llm: null,
    ms: 0,
    transcript: null,
  };
}

const safeName = (s: string) => s.replace(/[^\w.-]+/g, '_');

export async function runAgent(opts: AgentRunOptions): Promise<AgentRunResult> {
  const started = Date.now();
  const { ingest, theme } = opts;
  if (!ingest.page.path) throw new Error(`${ingest.itemId}: ingest.json has no page path.`);
  const maxSteps = opts.maxSteps ?? 15;
  const timeoutMs = opts.timeoutMs ?? 180_000;
  const otp = opts.otp ?? (process.env.OTP?.trim() || '000000');
  const pageUrl = pageUrlFor(opts.baseUrl, ingest.page.path, theme);
  const rel = `agent/${theme}/`;
  const dir = path.join(opts.itemDir, 'agent', theme);
  const file = path.join(opts.itemDir, `agent.${theme}.json`);
  await rm(file, { force: true });
  await rm(dir, { recursive: true, force: true });
  await mkdir(path.join(dir, 'transcripts'), { recursive: true });
  const warnings: string[] = [];
  const emit = (e: AgentRunEvent) => opts.onEvent?.(e);
  const warn = (message: string) => {
    warnings.push(message);
    emit({ type: 'warning', tcId: '', message });
  };

  // Deterministic evidence (optional): context for the prompt and the snapshot region.
  const evidencePath = path.join(opts.itemDir, `evidence.${theme}.json`);
  let evidence: Evidence | null = opts.discovery?.evidence ?? null;
  if (!evidence && existsSync(evidencePath)) evidence = JSON.parse(await readFile(evidencePath, 'utf8')) as Evidence;
  if (!evidence) warn(`No evidence.${theme}.json: run \`npm run discover\` first; the agent gets less context.`);

  // Which TCs, and where each goes.
  const byId = new Map(ingest.testCases.map((t) => [t.id, t]));
  const jobs: { tc: TestCase; route: ReturnType<typeof routeTestCase> }[] = [];
  if (opts.tcs === 'auto') {
    for (const tc of ingest.testCases) jobs.push({ tc, route: routeTestCase(tc) });
  } else {
    for (const id of opts.tcs) {
      const tc = byId.get(id) ?? ingest.testCases.find((t) => t.id.toLowerCase() === id.toLowerCase());
      if (!tc) throw new Error(`${ingest.itemId} has no test case "${id}". Known: ${ingest.testCases.map((t) => t.id).join(', ')}`);
      jobs.push({ tc, route: { route: 'agent' } });
    }
  }

  const llmUp = opts.health.reachable && opts.health.modelAvailable;
  const results: TcAgentResult[] = [];
  const order = (id: string) => ingest.testCases.findIndex((t) => t.id === id);
  const base: Omit<AgentRunEvidence, 'results' | 'summary' | 'durationMs' | 'session' | 'mode' | 'tools'> = {
    schemaVersion: 1,
    itemId: ingest.itemId,
    theme,
    baseUrl: opts.baseUrl,
    url: pageUrl,
    generatedAt: new Date().toISOString(),
    llm: {
      baseUrl: opts.health.baseUrl,
      model: opts.health.model,
      configuredModel: opts.health.configuredModel,
      reachable: opts.health.reachable,
      error: opts.health.error,
      note: opts.health.note,
      temperature: opts.temperature,
    },
    limits: { maxSteps, timeoutMs },
    evidenceFile: evidence ? `evidence.${theme}.json` : null,
    warnings,
  };

  const finish = async (mode: AgentRunEvidence['mode'], session: AgentRunEvidence['session'], tools: string[]) => {
    const summary = emptySummary();
    for (const r of results) summary[r.status] += 1;
    const out: AgentRunEvidence = { ...base, mode, session, tools, results, summary, durationMs: Date.now() - started };
    validateAgentEvidence(out);
    await writeFile(file, `${JSON.stringify(out, null, 2)}\n`);
    return { evidence: out, file };
  };

  // Routed by rule: no model needed.
  for (const j of jobs) {
    if (j.route.route === 'agent') continue;
    const r = ruleResult(j.tc, j.route.route === 'manual' ? 'manual' : 'unverified', j.route.reason, 'rule');
    results.push(r);
    emit({ type: 'result', result: r });
  }
  const agentJobs = jobs.filter((j) => j.route.route === 'agent');

  // No-LLM mode (spec §4): never block on the model. Deterministic evidence stays the source of truth.
  if (!llmUp) {
    const why = opts.health.error ?? 'no chat model available';
    warn(
      `LM Studio is not available at ${opts.health.baseUrl} (${why}): no-LLM mode, the agent did not run. ` +
        'Start LM Studio, load a model and start its server, then run `npm run agent` again.',
    );
    for (const j of agentJobs) {
      const r = ruleResult(j.tc, 'unverified', `Not run by the agent: LM Studio is not available (${why}).`, 'no-llm');
      results.push(r);
      emit({ type: 'result', result: r });
    }
    results.sort((a, b) => order(a.tcId) - order(b.tcId));
    return finish('no-llm', null, []);
  }
  if (opts.health.note) warn(opts.health.note);

  const session = opts.discovery?.session ?? await McpSession.open({
    outputDir: dir,
    headless: opts.headless,
    allowedOrigins: [new URL(opts.baseUrl).origin],
    onEvent: (event) => emit({ type: 'session', event }),
    clientName: 'qa-studio-agent',
    signal: opts.signal,
  });
  const firstRecord = opts.discovery ? session.records.length : 0;
  const shotDir = opts.discovery?.evidence.session.dir ?? rel;
  let traces: string[] = [];
  let toolNames: string[] = [];
  try {
    const mcpTools = await session.listTools();
    const baseTools = buildToolSet(mcpTools, pageUrl);
    const offered = new Set(baseTools.defs.map((t) => t.function.name));
    if (baseTools.missing.length) warn(`The MCP server does not offer: ${baseTools.missing.join(', ')}.`);
    const trim: TrimOptions = { ...DEFAULT_TRIM, anchors: snapshotAnchors(evidence), ...opts.trim };
    const browser: AgentBrowser = {
      call: (tool, args) => session.call(tool, args),
      readSnapshot: async (p) => {
        try {
          return await readFile(path.resolve(session.options.outputDir, p), 'utf8');
        } catch {
          return null;
        }
      },
    };
    const context = evidenceContext(evidence, otp);

    for (const { tc } of agentJobs) {
      if (opts.signal?.aborted) {
        results.push(ruleResult(tc, 'unverified', 'Not run: stopped by the user.', 'agent'));
        continue;
      }
      emit({ type: 'job', tcId: tc.id, title: tc.scenario ?? tc.description, route: 'agent' });
      const t0 = Date.now();
      // Each job starts on a freshly loaded page; the model gets its snapshot in the first message.
      let initial: string;
      try {
        await session.call('browser_navigate', { url: pageUrl });
        const snap = await session.call('browser_snapshot', {});
        initial = await shapeResult({ tool: 'browser_snapshot', text: snap.text, readSnapshot: browser.readSnapshot }, trim);
      } catch (err) {
        results.push({ ...ruleResult(tc, 'unverified', `Could not open the page: ${(err as Error).message}`, 'agent'), ms: Date.now() - t0 });
        continue;
      }
      const prefix = safeName(tc.id);
      // Per TC: extra tools its steps need (browser Back), and the fields its steps say to leave alone.
      const extras = extraToolsFor([tc.scenario, tc.description, ...tc.steps].filter(Boolean).join('\n'));
      const tools = extras.length ? buildToolSet(mcpTools, pageUrl, extras) : baseTools;
      for (const d of tools.defs) offered.add(d.function.name);
      const missingExtras = extras.filter((x) => tools.missing.includes(x));
      if (missingExtras.length) warn(`${tc.id}: the MCP server does not offer ${missingExtras.join(', ')}, which its steps need.`);
      const handsOff = resolveHandsOff(handsOffSteps(tc.steps), initial);
      const job = await runAgentJob({
        tcId: tc.id,
        system: SYSTEM_PROMPT,
        prompt: testCasePrompt(tc, pageUrl, context, initial, tools.defs.map((d) => d.function.name)),
        initialCorpus: [initial],
        model: opts.model,
        browser,
        tools,
        trim,
        maxSteps,
        timeoutMs,
        guard: handsOff.length ? (tool, args, corpus) => handsOffConflict(tool, args, corpus, handsOff) : undefined,
        testCase: { expected: tc.expected, expectedQuotes: expectedQuotes(tc.expected), minActions: actionStepCount(tc.steps) },
        stepScreenshots: opts.stepScreenshots ?? true,
        screenshotName: (label) => ({ arg: `screenshots/${prefix}-${label}.png`, evidence: `${shotDir}screenshots/${prefix}-${label}.png` }),
        signal: opts.signal,
        onEvent: emit,
      });
      // A final screenshot of where the job ended, as evidence when the model gave none.
      let finalShot: string | null = null;
      try {
        await session.call('browser_take_screenshot', { scale: 'css', type: 'png', filename: `screenshots/${prefix}-final.png` });
        finalShot = `${shotDir}screenshots/${prefix}-final.png`;
      } catch {
        /* the page may be gone */
      }
      const transcript = `${rel}transcripts/${prefix}.json`;
      await writeFile(
        path.join(dir, 'transcripts', `${prefix}.json`),
        `${JSON.stringify({ tcId: tc.id, model: opts.model.model, messages: job.messages, answer: job.answer, status: job.status, reason: job.reason }, null, 2)}\n`,
      );
      const result: TcAgentResult = {
        tcId: tc.id,
        title: tc.scenario ?? tc.description,
        status: job.status,
        reason: job.reason,
        source: 'agent',
        observed: job.answer?.observed ?? [],
        selectorsUsed: job.answer?.selectorsUsed ?? [],
        screenshot: job.answer?.screenshot ?? finalShot,
        checks: job.checks,
        rejectedAnswer: job.rejectedAnswer,
        steps: job.steps,
        toolCalls: job.toolCalls,
        llm: job.usage,
        ms: Date.now() - t0,
        transcript,
      };
      results.push(result);
      emit({ type: 'result', result });
    }
    toolNames = [...offered];
  } finally {
    if (!opts.discovery) traces = (await session.close()).traces;
    await writeFile(path.join(dir, 'calls.json'), `${JSON.stringify(session.records.slice(firstRecord), null, 2)}\n`);
  }

  results.sort((a, b) => order(a.tcId) - order(b.tcId));
  return finish(
    'agent',
    {
      dir: rel,
      calls: session.records.length - firstRecord,
      callLog: `${rel}calls.json`,
      traces: traces.map((t) => `${rel}${t.replace(/\\/g, '/').replace(/^.*?(traces\/)/, '$1')}`),
    },
    toolNames,
  );
}
