/**
 * Contract validation: the JSON Schema (ajv) plus the rules a schema cannot express. Used after a build,
 * before approval, and by `contract check`, so a hand edit in review cannot slip anything past codegen:
 *  - every ingested test case appears exactly once (no TC silently disappears);
 *  - "automated" only through existing, verified checks; "manual" / "unverified" always with a reason;
 *  - every verified text was really seen: in the evidence, or in what the agent was shown (rule 3);
 *  - checks name fields the form has; locators follow the ranking rules (no nth-child, no #digit ids);
 *  - an approval holds only while the content is unchanged (hash).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv } from 'ajv';
import type { TcAgentResult } from '../agent/types.js';
import type { Evidence } from '../discovery/types.js';
import type { IngestResult } from '../ingest/types.js';
import type { Contract } from './types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const schema = JSON.parse(readFileSync(path.join(here, 'contract.schema.json'), 'utf8')) as object;
const validateSchema = new Ajv({ allErrors: true, strict: false }).compile<Contract>(schema);

export class ContractSchemaError extends Error {
  constructor(readonly errors: unknown) {
    super(`Contract does not match contract.schema.json: ${JSON.stringify(errors, null, 2).slice(0, 4000)}`);
  }
}

export function validateContractSchema(c: unknown): asserts c is Contract {
  if (!validateSchema(c)) throw new ContractSchemaError(validateSchema.errors);
}

/** Schema errors as short lines ("/testCases/3/status must be equal to one of the allowed values"). */
export function schemaErrors(c: unknown): string[] {
  if (validateSchema(c)) return [];
  return (validateSchema.errors ?? []).map((e) => `${e.instancePath || '(root)'} ${e.message}${e.params && 'allowedValues' in e.params ? `: ${(e.params.allowedValues as string[]).join(', ')}` : ''}`);
}

/** Hash of the reviewed content: everything except status and approval. */
export function contractHash(c: Contract): string {
  const { status: _s, approval: _a, ...body } = c;
  return createHash('sha256').update(JSON.stringify(body)).digest('hex');
}

function strings(v: unknown, out: Set<string>): Set<string> {
  if (typeof v === 'string') out.add(v);
  else if (Array.isArray(v)) for (const x of v) strings(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) strings(x, out);
  return out;
}

function locators(v: unknown, where: string, out: { where: string; playwright: string }[]): void {
  if (Array.isArray(v)) v.forEach((x, i) => locators(x, `${where}/${i}`, out));
  else if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o.playwright === 'string' && typeof o.strategy === 'string') out.push({ where, playwright: o.playwright });
    else for (const [k, x] of Object.entries(o)) locators(x, `${where}/${k}`, out);
  }
}

export const BAD_LOCATOR = /nth-child|nth-of-type|:nth\(|\.nth\(|\.first\(\)|\.last\(\)|#\d|\bxpath=|\/\/[a-z]/i;

export interface ContractSources {
  ingest: Pick<IngestResult, 'testCases' | 'brd'>;
  evidence: Evidence;
  agent: TcAgentResult[] | null;
}

export function checkContract(c: unknown, src: ContractSources): { errors: string[]; warnings: string[] } {
  const errors = schemaErrors(c);
  const warnings: string[] = [];
  if (errors.length) return { errors, warnings };
  const k = c as Contract;
  const checks = new Map(k.checks.map((x) => [x.id, x]));

  // Every TC exactly once.
  const seenTc = new Map<string, number>();
  for (const t of k.testCases) seenTc.set(t.tcId, (seenTc.get(t.tcId) ?? 0) + 1);
  for (const t of src.ingest.testCases) {
    const n = seenTc.get(t.id) ?? 0;
    if (n === 0) errors.push(`${t.id} is missing from the contract (every test case must appear once).`);
    if (n > 1) errors.push(`${t.id} appears ${n} times in the contract.`);
  }
  for (const id of seenTc.keys()) if (!src.ingest.testCases.some((t) => t.id === id)) errors.push(`${id} is not a test case of this item.`);

  // Statuses, reasons, checks.
  for (const t of [...k.testCases.map((x) => ({ id: x.tcId, ...x })), ...k.acceptanceCriteria.map((x) => ({ id: x.acId, ...x }))]) {
    for (const id of t.checks) if (!checks.has(id)) errors.push(`${t.id} refers to ${id}, which is not a check of this contract.`);
    if (t.status === 'automated') {
      if (!t.checks.length) errors.push(`${t.id} is automated but has no checks.`);
      const open = t.checks.filter((id) => checks.get(id) && !checks.get(id)!.verified);
      if (open.length) errors.push(`${t.id} is automated but ${open.join(', ')} ${open.length > 1 ? 'are' : 'is'} not verified: make it "unverified" with a reason.`);
    } else if (!t.reason?.trim()) errors.push(`${t.id} is ${t.status} without a reason.`);
  }

  // Checks: verified flag consistent; texts really seen; fields exist.
  const evStrings = strings(src.evidence, new Set());
  const agentSeen = new Set((src.agent ?? []).flatMap((r) => (r.source === 'agent' && !r.rejectedAnswer && r.checks && !r.checks.unseen.length ? r.observed : [])));
  const fieldKeys = new Set([...(k.form?.fields.map((f) => f.key) ?? []), ...(k.form?.otp ? [k.form.otp.field.key] : [])]);
  for (const ch of k.checks) {
    const all = ch.expected.length > 0 && ch.expected.every((e) => e.verified);
    if (ch.verified !== all) errors.push(`${ch.id}: "verified" is ${ch.verified} but its expectations say ${all}.`);
    if (ch.field && !fieldKeys.has(ch.field)) errors.push(`${ch.id} names field "${ch.field}", which the form does not have.`);
    for (const e of ch.expected) {
      if (!e.verified) continue;
      if (e.source === 'sheet' || e.source === 'brd') {
        errors.push(`${ch.id}: an expectation from the ${e.source} cannot be verified (rule 3: expected text comes from discovery).`);
        continue;
      }
      const texts = ['message', 'text', 'title', 'options'].includes(e.kind) ? (Array.isArray(e.value) ? e.value : [e.value]).map(String) : [];
      for (const s of texts) {
        if (e.source === 'evidence' && !evStrings.has(s)) errors.push(`${ch.id}: "${s}" is marked verified but does not appear in the evidence.`);
        if (e.source === 'agent' && !agentSeen.has(s)) errors.push(`${ch.id}: "${s}" is marked verified (agent) but no checked agent answer observed it.`);
      }
    }
  }

  // Locators.
  const locs: { where: string; playwright: string }[] = [];
  locators(k, '', locs);
  for (const l of locs) if (BAD_LOCATOR.test(l.playwright)) errors.push(`${l.where}: locator ${l.playwright} breaks the locator rules (no nth-child, positions, #digit ids or XPath).`);

  // Approval.
  if (k.status === 'approved') {
    if (!k.approval) errors.push('The contract is "approved" but has no approval record.');
    else if (k.approval.hash !== contractHash(k)) errors.push('The contract changed after it was approved: review it and approve again.');
  } else if (k.approval) warnings.push('The contract has an approval record but its status is "draft".');

  const unverified = k.testCases.filter((t) => t.status === 'unverified').length;
  if (unverified) warnings.push(`${unverified} test case(s) are unverified: they will be reported as Unverified with their reason.`);
  return { errors, warnings };
}
