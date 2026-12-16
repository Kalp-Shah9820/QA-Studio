/**
 * Agent CLI (M4): run test cases through the LM Studio agent, one job per TC.
 *   npm run agent -- <itemId> --tc TC_004[,TC_005] [--theme classic|modern|both] [--headed]
 *   npm run agent -- <itemId> --auto        every TC; manual / audit ones are routed by rule
 * Options: --base-url <url>, --max-steps 15, --timeout 180 (seconds per TC), --no-llm (force the
 * fallback), --verbose. LM Studio settings come from .env (LLM_BASE_URL, LLM_MODEL, LLM_API_KEY).
 * When LM Studio is not running the run still succeeds in no-LLM mode: every agent TC is `unverified`
 * with the reason, and nothing blocks.
 */
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { runAgent } from '../agent/run.js';
import type { AgentRunEvent } from '../agent/run.js';
import type { AgentRunEvidence } from '../agent/types.js';
import { THEMES } from '../discovery/types.js';
import type { Theme } from '../discovery/types.js';
import type { IngestResult } from '../ingest/types.js';
import { LlmClient } from '../llm/client.js';
import type { LlmHealth } from '../llm/client.js';
import { llmConfig } from '../llm/config.js';
import { ITEMS_DIR, REPO_ROOT } from '../paths.js';
import { ensureSite, stopDemoSite } from './site.js';

function usage(): never {
  console.error(
    'Usage: npm run agent -- <itemId> (--tc TC_001[,TC_002] | --auto) [--theme classic|modern|both] [--headed]\n' +
      '                        [--base-url <url>] [--max-steps 15] [--timeout 180] [--no-llm] [--verbose]',
  );
  process.exit(2);
}

async function resolveItem(arg: string): Promise<string> {
  const dirs = existsSync(ITEMS_DIR)
    ? (await readdir(ITEMS_DIR, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name)
    : [];
  const hit = dirs.find((d) => d === arg) ?? dirs.find((d) => d.startsWith(`${arg}_`));
  if (!hit || !existsSync(path.join(ITEMS_DIR, hit, 'ingest.json'))) {
    throw new Error(`No ingested item "${arg}". Run \`npm run ingest:samples\` first. Known: ${dirs.join(', ') || 'none'}`);
  }
  return hit;
}

function printer(theme: string, verbose: boolean): (e: AgentRunEvent) => void {
  return (e) => {
    if (e.type === 'job') console.log(`  ${theme} ▸ ${e.tcId}  ${e.title ?? ''}`);
    else if (e.type === 'thought') console.log(`  ${theme}   💭 ${e.text.replace(/\s+/g, ' ').slice(0, 200)}`);
    else if (e.type === 'tool') {
      const s = e.step;
      console.log(`  ${theme}   ${s.ok ? '✓' : '✗'} ${s.n}. ${s.tool} ${JSON.stringify(s.args).slice(0, 120)}  (${s.ms} ms)`);
      if (verbose || !s.ok) console.log(`  ${theme}       ${s.summary}`);
    } else if (e.type === 'llm' && verbose) {
      console.log(`  ${theme}   llm ${e.ms} ms  ${e.promptTokens}+${e.completionTokens} tokens${e.cached ? ' (cached)' : ''}`);
    } else if (e.type === 'warning' && e.message) console.log(`  ${theme} ⚠ ${e.message}`);
    else if (e.type === 'result') {
      const r = e.result;
      const mark = r.status === 'pass' ? '✔' : r.status === 'fail' ? '✘' : r.status === 'manual' ? '✋' : '?';
      console.log(`  ${theme} ${mark} ${r.tcId} ${r.status.toUpperCase()}  ${r.reason}`);
      for (const o of r.observed.slice(0, 4)) console.log(`  ${theme}     seen: "${o}"`);
    } else if (e.type === 'session' && verbose && e.event.type === 'warning') console.log(`  ${theme} ⚠ ${e.event.message}`);
  };
}

function healthLine(h: LlmHealth): string {
  if (!h.reachable) return `LM Studio: not reachable at ${h.baseUrl} (${h.error ?? 'no answer'}) → no-LLM mode`;
  if (!h.modelAvailable) return `LM Studio: reachable, but ${h.error ?? 'no model'} → no-LLM mode`;
  return `LM Studio: ${h.baseUrl} · model ${h.model}${h.note ? ` (${h.note})` : ''} · ${h.ms} ms`;
}

function summary(e: AgentRunEvidence): string {
  const s = e.summary;
  const tokens = e.results.reduce((n, r) => n + (r.llm ? r.llm.promptTokens + r.llm.completionTokens : 0), 0);
  return `${s.pass} pass · ${s.fail} fail · ${s.unverified} unverified · ${s.manual} manual · ${tokens} tokens · ${(e.durationMs / 1000).toFixed(1)}s`;
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const i = args.indexOf(name);
    if (i < 0) return false;
    args.splice(i, 1);
    return true;
  };
  const opt = (name: string) => {
    const i = args.indexOf(name);
    if (i < 0) return undefined;
    const v = args[i + 1];
    if (v === undefined) usage();
    args.splice(i, 2);
    return v;
  };
  const auto = flag('--auto');
  const headed = flag('--headed');
  const noLlm = flag('--no-llm');
  const verbose = flag('--verbose');
  const tcArg = opt('--tc');
  const themeArg = opt('--theme') ?? 'classic';
  const baseUrl = opt('--base-url') ?? process.env.BASE_URL ?? 'http://localhost:4000';
  const maxSteps = Number(opt('--max-steps') ?? 15);
  const timeoutS = Number(opt('--timeout') ?? 180);
  if (args.some((a) => a.startsWith('--')) || args.length !== 1) usage();
  if (!auto && !tcArg) usage();
  if (!Number.isInteger(maxSteps) || maxSteps < 1 || !Number.isFinite(timeoutS) || timeoutS <= 0) usage();
  const themes: Theme[] =
    themeArg === 'both' ? [...THEMES] : THEMES.includes(themeArg as Theme) ? [themeArg as Theme] : usage();
  const tcs = auto ? 'auto' : (tcArg ?? '').split(',').map((s) => s.trim()).filter(Boolean);

  const id = await resolveItem(args[0] ?? '');
  const itemDir = path.join(ITEMS_DIR, id);
  const ingest = JSON.parse(await readFile(path.join(itemDir, 'ingest.json'), 'utf8')) as IngestResult;

  const config = llmConfig();
  const llm = new LlmClient(config);
  const health: LlmHealth = noLlm
    ? { reachable: false, baseUrl: config.baseUrl, model: config.model, configuredModel: config.model, models: [], modelAvailable: false, ms: 0, error: 'disabled with --no-llm', note: null }
    : await llm.health();
  console.log(healthLine(health));

  // The browser is needed only when the agent can run.
  const site = health.reachable && health.modelAvailable ? await ensureSite(baseUrl) : null;
  let failed = 0;
  try {
    for (const theme of themes) {
      console.log(`▶ ${id} [${theme}]  ${tcs === 'auto' ? 'all TCs (auto routing)' : tcs.join(', ')}`);
      try {
        const { evidence, file } = await runAgent({
          itemDir,
          ingest,
          theme,
          baseUrl,
          tcs,
          model: llm,
          health,
          temperature: config.temperature,
          headless: !headed,
          maxSteps,
          timeoutMs: timeoutS * 1000,
          onEvent: printer(theme, verbose),
        });
        console.log(`✔ ${id} [${theme}] ${evidence.mode}  ${summary(evidence)}\n    → ${path.relative(REPO_ROOT, file)}`);
      } catch (err) {
        failed += 1;
        console.error(`✘ ${id} [${theme}]: ${(err as Error).message}`);
      }
    }
  } finally {
    if (site) stopDemoSite(site);
  }
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
