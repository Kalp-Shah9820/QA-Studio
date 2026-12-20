/**
 * Contract CLI (M5):
 *   npm run contract -- build <itemId|--samples> [--theme classic|modern|both] [--no-llm] [--force] [--verbose]
 *   npm run contract -- show <itemId> [--theme classic]
 *   npm run contract -- check <itemId|--samples> [--theme both]
 *   npm run contract -- approve <itemId|--samples> [--theme classic] [--by "name"]
 * Build needs ingest.json and evidence.<theme>.json (run `discover` first); agent.<theme>.json is used
 * when present. With LM Studio off (or --no-llm) the mapping is done by rules only; nothing blocks.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { approveContract, buildContract, ContractApprovedError, loadSources } from '../contract/build.js';
import type { ContractEvent } from '../contract/build.js';
import type { Contract } from '../contract/types.js';
import { checkContract } from '../contract/validate.js';
import { THEMES } from '../discovery/types.js';
import type { Theme } from '../discovery/types.js';
import { LlmClient } from '../llm/client.js';
import type { LlmHealth } from '../llm/client.js';
import { llmConfig } from '../llm/config.js';
import { ITEMS_DIR, REPO_ROOT } from '../paths.js';

function usage(): never {
  console.error(
    'Usage: npm run contract -- build <itemId|--samples> [--theme classic|modern|both] [--no-llm] [--force] [--verbose]\n' +
      '       npm run contract -- show <itemId> [--theme classic|modern]\n' +
      '       npm run contract -- check <itemId|--samples> [--theme classic|modern|both]\n' +
      '       npm run contract -- approve <itemId|--samples> [--theme classic|modern|both] [--by "name"]',
  );
  process.exit(2);
}

async function itemDirs(): Promise<string[]> {
  if (!existsSync(ITEMS_DIR)) return [];
  return (await readdir(ITEMS_DIR, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && existsSync(path.join(ITEMS_DIR, d.name, 'ingest.json')))
    .map((d) => d.name)
    .sort();
}

async function resolveItem(arg: string): Promise<string> {
  const dirs = await itemDirs();
  const hit = dirs.find((d) => d === arg) ?? dirs.find((d) => d.startsWith(`${arg}_`));
  if (!hit) throw new Error(`No ingested item "${arg}". Run \`npm run ingest:samples\` first. Known: ${dirs.join(', ') || 'none'}`);
  return hit;
}

function healthLine(h: LlmHealth): string {
  if (!h.reachable) return `LM Studio: not reachable at ${h.baseUrl} (${h.error ?? 'no answer'}) → rules only`;
  if (!h.modelAvailable) return `LM Studio: reachable, but ${h.error ?? 'no model'} → rules only`;
  return `LM Studio: ${h.baseUrl} · model ${h.model} · ${h.ms} ms → rules + model proposals`;
}

const MARK: Record<string, string> = { automated: '✔', manual: '✋', unverified: '?' };

function printer(verbose: boolean): (e: ContractEvent) => void {
  return (e) => {
    if (e.type === 'tc' && verbose) {
      console.log(`    ${MARK[e.status] ?? ' '} ${e.tcId} ${e.status.padEnd(10)} ${e.source.padEnd(4)} ${e.checks.join(',')}${e.reason ? `  ${e.reason.slice(0, 140)}` : ''}`);
    } else if (e.type === 'llm' && verbose) {
      console.log(`      llm ${e.tcId} ${e.ms} ms${e.cached ? ' (cached)' : ''}${e.ok ? '' : `  ✗ ${e.error ?? ''}`}`);
    } else if (e.type === 'warning') console.log(`    ⚠ ${e.message}`);
  };
}

function summaryLine(c: Contract): string {
  const s = c.summary;
  return `${s.testCases} TCs: ${s.automated} automated · ${s.unverified} unverified · ${s.manual} manual · ${s.verifiedChecks}/${s.checks} checks verified · ${s.reviewItems} to review`;
}

function show(c: Contract): void {
  console.log(`${c.itemId} [${c.theme}]  ${c.title}  (${c.status}${c.approval ? ` by ${c.approval.by}, ${c.approval.at}` : ''})`);
  console.log(`  page ${c.page.url}  "${c.page.title}"`);
  console.log(`  mapping: ${c.mapping.mode}${c.mapping.model ? ` (${c.mapping.model})` : ''}${c.mapping.note ? `  ${c.mapping.note}` : ''}`);
  console.log(`  ${summaryLine(c)}\n\n  Checks`);
  for (const ch of c.checks) console.log(`    ${ch.verified ? '✔' : '·'} ${ch.id} ${ch.kind.padEnd(18)} ${ch.title}`);
  console.log('\n  Test cases');
  for (const t of c.testCases) {
    console.log(`    ${MARK[t.status] ?? ' '} ${t.tcId} ${t.status.padEnd(10)} ${t.checks.join(',')}  ${t.title ?? ''}`);
    if (t.reason) console.log(`        ${t.reason}`);
  }
  console.log('\n  Acceptance criteria');
  for (const a of c.acceptanceCriteria) console.log(`    ${MARK[a.status] ?? ' '} ${a.acId} ${a.status.padEnd(10)} ${a.tcs.join(',') || a.checks.join(',')}`);
  if (c.review.length) {
    console.log('\n  For review');
    for (const r of c.review) console.log(`    • [${r.kind}] ${r.ref}: ${r.text}`);
  }
}

async function readContract(itemDir: string, theme: Theme): Promise<Contract | null> {
  const file = path.join(itemDir, `contract.${theme}.json`);
  return existsSync(file) ? (JSON.parse(await readFile(file, 'utf8')) as Contract) : null;
}

/** Validate a contract on disk against the current sources. Returns false when it has errors. */
async function check(id: string, itemDir: string, theme: Theme): Promise<boolean> {
  const c = await readContract(itemDir, theme);
  if (!c) {
    console.log(`  · ${id} [${theme}] no contract yet`);
    return true;
  }
  const src = await loadSources(itemDir, theme);
  const { errors, warnings } = checkContract(c, { ingest: src.ingest, evidence: src.evidence, agent: src.agent?.results ?? null });
  const sha = createHash('sha256').update(src.evidenceRaw).digest('hex');
  if (c.sources?.evidence?.sha256 && c.sources.evidence.sha256 !== sha) warnings.push(`evidence.${theme}.json changed since this contract was built: rebuild it.`);
  if (c.sources?.ingest?.contentHash && c.sources.ingest.contentHash !== src.ingest.contentHash) warnings.push('ingest.json changed since this contract was built: rebuild it.');
  console.log(`  ${errors.length ? '✘' : '✔'} ${id} [${theme}] ${c.status}  ${errors.length ? `${errors.length} error(s)` : summaryLine(c)}`);
  for (const e of errors) console.log(`      ✘ ${e}`);
  for (const w of warnings) console.log(`      ⚠ ${w}`);
  return errors.length === 0;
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
  const samples = flag('--samples');
  const noLlm = flag('--no-llm');
  const force = flag('--force');
  const verbose = flag('--verbose');
  const by = opt('--by') ?? process.env.REVIEWER ?? 'local reviewer';
  const cmd = args.shift();
  const themeArg = opt('--theme') ?? (cmd === 'show' ? 'classic' : 'both');
  if (!cmd || !['build', 'show', 'check', 'approve'].includes(cmd)) usage();
  if (args.some((a) => a.startsWith('--'))) usage();
  if (samples ? args.length !== 0 || cmd === 'show' : args.length !== 1) usage();
  const themes: Theme[] = themeArg === 'both' ? [...THEMES] : THEMES.includes(themeArg as Theme) ? [themeArg as Theme] : usage();
  if (cmd === 'show' && themes.length > 1) usage();
  const ids = samples ? await itemDirs() : [await resolveItem(args[0] ?? '')];
  if (!ids.length) throw new Error('No ingested items. Run `npm run ingest:samples` first.');

  let failed = 0;
  if (cmd === 'show') {
    const c = await readContract(path.join(ITEMS_DIR, ids[0]!), themes[0]!);
    if (!c) throw new Error(`No contract.${themes[0]}.json for ${ids[0]}: run \`npm run contract -- build ${ids[0]}\` first.`);
    show(c);
    return;
  }
  if (cmd === 'check') {
    for (const id of ids) for (const theme of themes) if (!(await check(id, path.join(ITEMS_DIR, id), theme))) failed += 1;
    if (failed) process.exit(1);
    return;
  }
  if (cmd === 'approve') {
    for (const id of ids) {
      for (const theme of themes) {
        if (samples && !existsSync(path.join(ITEMS_DIR, id, `contract.${theme}.json`))) {
          console.log(`  · ${id} [${theme}] skipped: no contract.${theme}.json`);
          continue;
        }
        try {
          const { contract, file, warnings } = await approveContract(path.join(ITEMS_DIR, id), theme, by);
          console.log(`✔ ${id} [${theme}] approved by ${contract.approval?.by}  → ${path.relative(REPO_ROOT, file)}`);
          for (const w of warnings) console.log(`    ⚠ ${w}`);
        } catch (err) {
          failed += 1;
          console.error(`✘ ${id} [${theme}]: ${(err as Error).message}`);
        }
      }
    }
    if (failed) process.exit(1);
    return;
  }

  // build
  const config = llmConfig();
  const llm = new LlmClient(config);
  const health: LlmHealth = noLlm
    ? { reachable: false, baseUrl: config.baseUrl, model: config.model, configuredModel: config.model, models: [], modelAvailable: false, ms: 0, error: 'disabled with --no-llm', note: null }
    : await llm.health();
  console.log(healthLine(health));
  for (const id of ids) {
    for (const theme of themes) {
      const itemDir = path.join(ITEMS_DIR, id);
      if (samples && !existsSync(path.join(itemDir, `evidence.${theme}.json`))) {
        console.log(`  · ${id} [${theme}] skipped: no evidence.${theme}.json (run discover)`);
        continue;
      }
      try {
        const { contract, file, warnings } = await buildContract({ itemDir, theme, model: llm, health: noLlm ? null : health, force, onEvent: printer(verbose) });
        console.log(`✔ ${id} [${theme}] ${summaryLine(contract)}\n    → ${path.relative(REPO_ROOT, file)}`);
        if (verbose) for (const w of warnings) if (!contract.warnings.includes(w)) console.log(`    ⚠ ${w}`);
      } catch (err) {
        // An approved contract is kept as it is: that is protection, not a failure (exit 0).
        if (err instanceof ContractApprovedError) {
          console.log(`✋ ${id} [${theme}] kept: it is approved. To rebuild it (the approval is dropped): npm run contract -- build ${id.split('_')[0]} --theme ${theme} --force`);
          continue;
        }
        failed += 1;
        console.error(`✘ ${id} [${theme}]: ${(err as Error).message}`);
      }
    }
  }
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
