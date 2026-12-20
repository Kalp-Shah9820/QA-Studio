/**
 * Contract builder (M5): ingest.json + evidence.<theme>.json (+ agent.<theme>.json) → contract.<theme>.json.
 *
 *  1. The check catalogue from evidence (catalogue.ts): the suite's base checks.
 *  2. BRD fields matched to page fields; mismatches become review items.
 *  3. Each test case mapped by rules (rules.ts). With LM Studio up, the model proposes a mapping too
 *     (llm.ts): a confident rule mapping is kept and a disagreement is listed for review; where the rules
 *     found nothing, the model's proposal is used (still only through verified checks).
 *  4. Acceptance criteria mapped through the test cases that cite them (or by rules when none does).
 *  5. Validated (schema + checkContract) and written as a draft. Approval is a separate, explicit step.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AgentRunEvidence, TcAgentResult } from '../agent/types.js';
import type { Evidence, Theme } from '../discovery/types.js';
import type { IngestResult, TestCase } from '../ingest/types.js';
import type { ChatModel, LlmHealth } from '../llm/client.js';
import { buildCatalogue, CheckBook, contractComponents, contractForm } from './catalogue.js';
import { proposeMapping } from './llm.js';
import { findField, parseTestData } from './match.js';
import { mapByRules } from './rules.js';
import type { MapContext, RuleMapping } from './rules.js';
import type { AcMapping, Contract, ReviewItem, TcMapping } from './types.js';
import { checkContract, contractHash, validateContractSchema } from './validate.js';

export type ContractEvent =
  | { type: 'tc'; tcId: string; status: string; source: string; checks: string[]; reason: string | null }
  | { type: 'llm'; tcId: string; ms: number; ok: boolean; cached: boolean; error: string | null }
  | { type: 'warning'; message: string };

export interface BuildOptions {
  itemDir: string;
  theme: Theme;
  /** The model and its health; null (or unreachable) means rules only. */
  model: ChatModel | null;
  health: LlmHealth | null;
  /** Rebuild even when an approved contract exists (the approval is lost). */
  force?: boolean;
  onEvent?: (e: ContractEvent) => void;
}

export class ContractApprovedError extends Error {}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export async function loadSources(itemDir: string, theme: Theme): Promise<{ ingest: IngestResult; evidence: Evidence; evidenceRaw: string; agent: AgentRunEvidence | null; agentRaw: string | null }> {
  const ingestFile = path.join(itemDir, 'ingest.json');
  const evidenceFile = path.join(itemDir, `evidence.${theme}.json`);
  if (!existsSync(ingestFile)) throw new Error(`No ingest.json in ${itemDir}: run \`npm run ingest:samples\` first.`);
  if (!existsSync(evidenceFile)) throw new Error(`No evidence.${theme}.json in ${itemDir}: run \`npm run discover -- ${path.basename(itemDir)} --theme ${theme}\` first.`);
  const ingest = JSON.parse(await readFile(ingestFile, 'utf8')) as IngestResult;
  const evidenceRaw = await readFile(evidenceFile, 'utf8');
  const agentFile = path.join(itemDir, `agent.${theme}.json`);
  const agentRaw = existsSync(agentFile) ? await readFile(agentFile, 'utf8') : null;
  const agent = agentRaw ? (JSON.parse(agentRaw) as AgentRunEvidence) : null;
  return { ingest, evidence: JSON.parse(evidenceRaw) as Evidence, evidenceRaw, agent: agent?.mode === 'agent' ? agent : null, agentRaw: agent?.mode === 'agent' ? agentRaw : null };
}

const overlap = (a: string[], b: string[]) => a.some((x) => b.includes(x));

export async function buildContract(opts: BuildOptions): Promise<{ contract: Contract; file: string; warnings: string[] }> {
  const { theme } = opts;
  const file = path.join(opts.itemDir, `contract.${theme}.json`);
  const emit = (e: ContractEvent) => opts.onEvent?.(e);
  if (existsSync(file) && !opts.force) {
    const old = JSON.parse(await readFile(file, 'utf8')) as Partial<Contract>;
    if (old.status === 'approved') {
      throw new ContractApprovedError(`${path.basename(file)} is approved. Rebuilding would drop the approval and any review edits: use --force to rebuild anyway.`);
    }
  }
  const { ingest, evidence: e, evidenceRaw, agent, agentRaw } = await loadSources(opts.itemDir, theme);
  const warnings: string[] = [];
  const review: ReviewItem[] = [];
  const warn = (m: string) => {
    warnings.push(m);
    emit({ type: 'warning', message: m });
  };

  // BRD field names ↔ page fields.
  const evFields = e.form ? [...e.form.fields, ...(e.form.otp ? [e.form.otp.field] : [])] : [];
  const brdNames = new Map<string, string>();
  for (const bf of ingest.brd.fields) {
    const hit = findField(bf.name, evFields.map((f) => ({ key: f.key, label: f.label, f })));
    if (hit && !brdNames.has(hit.key)) brdNames.set(hit.key, bf.name);
    else if (!hit) review.push({ kind: 'brd-field-not-found', ref: bf.name, text: `The BRD lists the field "${bf.name}", but discovery found no field with that name on the page.` });
  }
  for (const f of evFields) {
    if (!brdNames.has(f.key) && f.special !== 'otp') review.push({ kind: 'page-field-not-in-brd', ref: f.key, text: `The page has the field "${f.label}" (${f.key}), which the BRD does not list.` });
  }
  if (e.site.bugsOn?.length) review.push({ kind: 'bugs-on', ref: 'evidence', text: `Discovery ran with bug switches on (${e.site.bugsOn.join(', ')}): re-run discover on a clean site before approving.` });

  // 1. Catalogue.
  const book = new CheckBook();
  buildCatalogue(e, ingest.page.path ?? e.path, book);

  const agentById = new Map<string, TcAgentResult>((agent?.results ?? []).map((r) => [r.tcId, r]));
  const ctx: MapContext = {
    e,
    book,
    fields: evFields.map((f) => ({ key: f.key, label: f.label, brdName: brdNames.get(f.key) ?? null, ev: f })),
    agent: agentById,
    review,
  };

  // 2. Test cases.
  const llmUp = !!(opts.model && opts.health?.reachable && opts.health.modelAvailable);
  let llmCalls = 0;
  let cachedCalls = 0;
  let llmFailures = 0;
  const testCases: TcMapping[] = [];
  for (const tc of ingest.testCases) {
    const rule = mapByRules(tc, ctx);
    let final: RuleMapping & { source: TcMapping['source'] } = { ...rule, source: 'rule' };
    let llm: TcMapping['llm'] = null;
    if (llmUp && rule.status !== 'manual') {
      const t0 = Date.now();
      const r = await proposeMapping(opts.model!, tc, book.checks);
      llmCalls += r.calls;
      cachedCalls += r.cached;
      emit({ type: 'llm', tcId: tc.id, ms: Date.now() - t0, ok: !!r.proposal, cached: r.cached > 0, error: r.error });
      if (!r.proposal) llmFailures += 1;
      if (r.proposal) {
        llm = r.proposal;
        final = decide(tc, rule, r.proposal, ctx);
      }
    }
    const a = agentById.get(tc.id);
    if (a && a.source === 'agent' && a.status === 'fail' && final.status === 'automated') {
      review.push({ kind: 'agent-disagrees', ref: tc.id, text: `The agent reported fail for ${tc.id}: ${a.reason}` });
    }
    if (final.status === 'unverified' && !final.checks.length && final.confidence === 'low') {
      review.push({ kind: 'needs-mapping', ref: tc.id, text: final.reason ?? 'No mapping.' });
    }
    const m: TcMapping = {
      tcId: tc.id,
      title: tc.scenario ?? tc.description,
      refs: tc.refs,
      status: final.status,
      checks: final.checks,
      reason: final.reason,
      source: final.source,
      confidence: final.confidence,
      testData: parseTestData(tc.testData),
      expectedText: final.expectedText,
      llm,
      agent: a ? { status: a.status, reason: a.reason } : null,
    };
    testCases.push(m);
    emit({ type: 'tc', tcId: tc.id, status: m.status, source: m.source, checks: m.checks, reason: m.reason });
  }
  if (llmUp && llmFailures) warn(`The model gave no valid mapping for ${llmFailures} test case(s); the rules' mapping was kept for those.`);

  // 3. Acceptance criteria.
  const acceptanceCriteria: AcMapping[] = ingest.brd.acceptanceCriteria.map((ac) => {
    const tcs = testCases.filter((t) => t.refs.includes(ac.id));
    if (tcs.length) {
      const auto = tcs.filter((t) => t.status === 'automated');
      const status = auto.length ? 'automated' : tcs.every((t) => t.status === 'manual') ? 'manual' : 'unverified';
      return {
        acId: ac.id,
        text: ac.text,
        status,
        tcs: tcs.map((t) => t.tcId),
        checks: [...new Set(auto.flatMap((t) => t.checks))],
        reason: status === 'automated' ? null : `Covered only by ${tcs.map((t) => `${t.tcId} (${t.status})`).join(', ')}.`,
        source: 'rule',
      };
    }
    const pseudo: TestCase = {
      id: ac.id,
      module: null,
      scenario: ac.text,
      description: null,
      preconditions: ac.given ? [ac.given] : [],
      steps: ac.when ? [ac.when] : [],
      testData: null,
      expected: ac.then ?? ac.text,
      priority: null,
      type: null,
      refs: [],
      row: 0,
    };
    const r = mapByRules(pseudo, ctx);
    return { acId: ac.id, text: ac.text, status: r.status, tcs: [], checks: r.checks, reason: r.reason ?? (r.status === 'automated' ? null : 'No test case cites this criterion.'), source: 'rule' };
  });

  const checks = book.checks;
  const h1 = e.page.headings.find((h) => h.level === 1)?.text ?? null;
  const contract: Contract = {
    schemaVersion: 1,
    itemId: ingest.itemId,
    ticket: ingest.ticket,
    title: ingest.title,
    kind: ingest.kind,
    theme,
    page: { path: ingest.page.path ?? e.path, url: e.url, title: e.page.title, h1 },
    generatedAt: new Date().toISOString(),
    sources: {
      ingest: { file: 'ingest.json', contentHash: ingest.contentHash },
      evidence: { file: `evidence.${theme}.json`, sha256: sha(evidenceRaw), generatedAt: e.generatedAt, bugsOn: e.site.bugsOn },
      agent: agent && agentRaw ? { file: `agent.${theme}.json`, sha256: sha(agentRaw), mode: agent.mode } : null,
    },
    mapping: {
      mode: llmUp ? 'llm' : 'rules',
      model: llmUp ? (opts.health?.model ?? null) : null,
      note: llmUp ? null : opts.health ? `LM Studio is not available (${opts.health.error ?? 'no chat model'}): mapped by rules only.` : 'Mapped by rules only (--no-llm).',
      llmCalls,
      cachedCalls,
    },
    status: 'draft',
    approval: null,
    form: contractForm(e, brdNames),
    components: contractComponents(e),
    checks,
    testCases,
    acceptanceCriteria,
    review: dedupeReview(review),
    summary: {
      testCases: testCases.length,
      automated: testCases.filter((t) => t.status === 'automated').length,
      manual: testCases.filter((t) => t.status === 'manual').length,
      unverified: testCases.filter((t) => t.status === 'unverified').length,
      checks: checks.length,
      verifiedChecks: checks.filter((c) => c.verified).length,
      reviewItems: 0,
    },
    warnings,
  };
  contract.summary.reviewItems = contract.review.length;
  validateContractSchema(contract);
  const problems = checkContract(contract, { ingest, evidence: e, agent: agent?.results ?? null });
  if (problems.errors.length) throw new Error(`The built contract is not valid (a builder bug):\n- ${problems.errors.join('\n- ')}`);
  await writeFile(file, `${JSON.stringify(contract, null, 2)}\n`);
  return { contract, file, warnings: [...warnings, ...problems.warnings] };
}

function dedupeReview(items: ReviewItem[]): ReviewItem[] {
  const seen = new Set<string>();
  return items.filter((r) => {
    const k = `${r.kind}|${r.ref}|${r.text}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * Rules vs the model: a confident rule mapping stays (a disagreement goes to review); where the rules
 * found nothing, the model's proposal is used, but "automated" only through verified checks.
 */
function decide(tc: TestCase, rule: RuleMapping, p: { status: RuleMapping['status']; checks: string[]; reason: string }, ctx: MapContext): RuleMapping & { source: TcMapping['source'] } {
  const agree = p.status === rule.status && (rule.status !== 'automated' || overlap(p.checks, rule.checks));
  if (rule.confidence !== 'low') {
    if (!agree) {
      ctx.review.push({
        kind: 'llm-disagrees',
        ref: tc.id,
        text: `The model proposed ${p.status}${p.checks.length ? ` (${p.checks.join(', ')})` : ''}: "${p.reason}". The rules' mapping (${rule.status}${rule.checks.length ? `: ${rule.checks.join(', ')}` : ''}) was kept.`,
      });
    }
    return { ...rule, source: 'rule' };
  }
  ctx.review.push({ kind: 'needs-mapping', ref: tc.id, text: `No rule matched; the model's proposal is used: ${p.status}${p.checks.length ? ` (${p.checks.join(', ')})` : ''}. Check it.` });
  if (p.status === 'automated') {
    const open = p.checks.filter((id) => !ctx.book.get(id)?.verified);
    if (!p.checks.length) return { ...rule, status: 'unverified', checks: [], reason: `The model said automated but named no check: ${p.reason}`, source: 'llm' };
    if (open.length) return { ...rule, status: 'unverified', checks: p.checks, reason: `The model mapped it to ${p.checks.join(', ')}, but ${open.join(', ')} ${open.length > 1 ? 'are' : 'is'} not verified on the page. (${p.reason})`, source: 'llm' };
    return { ...rule, status: 'automated', checks: p.checks, reason: null, confidence: 'low', source: 'llm' };
  }
  return { ...rule, status: p.status, checks: p.checks, reason: `Model: ${p.reason || p.status}`, confidence: 'low', source: 'llm' };
}

/** Approve a contract: it must be valid; the approval records who, when, and a hash of the content. */
export async function approveContract(itemDir: string, theme: Theme, by: string): Promise<{ contract: Contract; file: string; warnings: string[] }> {
  const file = path.join(itemDir, `contract.${theme}.json`);
  if (!existsSync(file)) throw new Error(`No contract.${theme}.json in ${itemDir}: run \`npm run contract -- build ${path.basename(itemDir)} --theme ${theme}\` first.`);
  const contract = JSON.parse(await readFile(file, 'utf8')) as Contract;
  const { ingest, evidence, agent } = await loadSources(itemDir, theme);
  const draft: Contract = { ...contract, status: 'draft', approval: null };
  const problems = checkContract(draft, { ingest, evidence, agent: agent?.results ?? null });
  if (problems.errors.length) throw new Error(`The contract cannot be approved:\n- ${problems.errors.join('\n- ')}`);
  const approved: Contract = { ...draft, status: 'approved', approval: { at: new Date().toISOString(), by, hash: contractHash(draft) } };
  validateContractSchema(approved);
  await writeFile(file, `${JSON.stringify(approved, null, 2)}\n`);
  return { contract: approved, file, warnings: problems.warnings };
}
