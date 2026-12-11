/**
 * Ingest: BRD (.docx) + test-case sheet (.xlsx) → ingest.json. No LLM, no browser.
 * Deterministic: the same input files always produce byte-identical JSON (no timestamps, stable order).
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv } from 'ajv';
import { readFileSync } from 'node:fs';
import { pageUrlFrom, parseBrd, pathFromUrl } from './brd.js';
import { parseTestCaseSheet } from './testcases.js';
import type { BrdDoc, IngestResult, ItemKind, TestCase } from './types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const schema = JSON.parse(readFileSync(path.join(here, 'ingest.schema.json'), 'utf8')) as object;
const validateSchema = new Ajv({ allErrors: true }).compile<IngestResult>(schema);

export const BRD_SUFFIX = '.brd.docx';
export const SHEET_SUFFIX = '.testcases.xlsx';

function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/** "NHS-002_service-enquiry.brd.docx" → "NHS-002_service-enquiry". */
export function itemIdFromFile(file: string): string {
  const base = path.basename(file);
  return base.endsWith(BRD_SUFFIX) ? base.slice(0, -BRD_SUFFIX.length) : base.replace(/\.[^.]+$/, '');
}

function ticketOf(itemId: string, brd: BrdDoc): string | null {
  const fromId = /^[A-Z][A-Z0-9]+-\d+/.exec(itemId)?.[0];
  if (fromId) return fromId;
  for (const [k, v] of Object.entries(brd.documentControl)) {
    if (/ticket|reference|story|jira|item/i.test(k)) {
      const m = /[A-Z][A-Z0-9]+-\d+/.exec(v);
      if (m) return m[0];
    }
  }
  return null;
}

/**
 * A page-details key that names the page's type: "Type", "Page type", "PageType", "Page_Type",
 * "Form type", "Type of page", "Page types", "PAGETYPE"; never "Prototype" (or "Archetype", …).
 */
export function isTypeKey(k: string): boolean {
  const words = k.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/);
  if (words.some((w) => w === 'type' || w === 'types')) return true;
  const joined = words.join('');
  return /types?$/.test(joined) && !/(proto|arche|stereo|geno|pheno)types?$/.test(joined);
}

export function kindOf(brd: Pick<BrdDoc, 'pageDetails' | 'fields'>): ItemKind {
  for (const [k, v] of Object.entries(brd.pageDetails)) {
    if (isTypeKey(k) && !/:\/\//.test(v)) {
      if (/form/i.test(v)) return 'form';
      if (/page|component|landing|content/i.test(v)) return 'page';
    }
  }
  return brd.fields.length ? 'form' : 'page';
}

/** Traceability cross-checks (informational; the coverage gate in a later step enforces the hard rules). */
export function traceWarnings(
  brd: Pick<BrdDoc, 'requirements' | 'nonFunctional' | 'acceptanceCriteria' | 'emptyIds'>,
  testCases: Pick<TestCase, 'refs'>[],
): string[] {
  const out: string[] = [];
  const known = new Set([...brd.requirements, ...brd.nonFunctional, ...brd.acceptanceCriteria].map((r) => r.id));
  const referenced = new Set(testCases.flatMap((tc) => tc.refs));
  // Ids the BRD lists with no text are in the BRD: report them as empty, not as missing.
  const emptyRefs = [...referenced].filter((r) => !known.has(r) && brd.emptyIds.includes(r));
  const unknownRefs = [...referenced].filter((r) => !known.has(r) && !brd.emptyIds.includes(r));
  if (unknownRefs.length) out.push(`Trace: test cases reference ids not in the BRD: ${unknownRefs.join(', ')}.`);
  if (emptyRefs.length) out.push(`Trace: test cases reference BRD ids whose text is empty: ${emptyRefs.join(', ')}.`);
  const uncovered = [...brd.requirements, ...brd.acceptanceCriteria].map((r) => r.id).filter((id) => !referenced.has(id));
  if (uncovered.length) out.push(`Trace: BRD ids no test case references: ${uncovered.join(', ')}.`);
  return out;
}

export interface IngestInput {
  brd: Buffer;
  sheet: Buffer;
  brdFile: string;
  sheetFile: string;
  itemId?: string;
}

export class IngestValidationError extends Error {
  constructor(public readonly errors: unknown) {
    super(`Ingest result does not match ingest.schema.json: ${JSON.stringify(errors, null, 2)}`);
  }
}

export async function ingestBuffers(input: IngestInput): Promise<IngestResult> {
  const brd = await parseBrd(input.brd);
  const sheet = parseTestCaseSheet(input.sheet);
  const itemId = input.itemId ?? itemIdFromFile(input.brdFile);
  const ticket = ticketOf(itemId, brd);
  const pageUrl = pageUrlFrom(brd.pageDetails) ?? brd.links.find((l) => l.kind === 'page')?.href ?? null;

  const warnings = [...brd.warnings.map((w) => `BRD: ${w}`), ...sheet.warnings.map((w) => `Sheet: ${w}`)];

  warnings.push(...traceWarnings(brd, sheet.testCases));
  const kind = kindOf(brd);
  if (kind === 'form' && !brd.fields.length) warnings.push('BRD: page type is a form but no field table was found.');

  const { warnings: _bw, emptyIds: _empty, ...brdOut } = brd;
  const title = brd.title ? brd.title.replace(ticket ? new RegExp(`^${ticket}\\s*[-–:·|]?\\s*`) : /^$/, '').trim() || brd.title : null;

  const body: Omit<IngestResult, 'contentHash'> = {
    schemaVersion: 1,
    itemId,
    ticket,
    title,
    kind,
    page: { path: pathFromUrl(pageUrl), url: pageUrl },
    source: {
      brd: { file: path.basename(input.brdFile), sha256: sha256(input.brd) },
      sheet: { file: path.basename(input.sheetFile), sha256: sha256(input.sheet) },
    },
    brd: brdOut,
    testCases: sheet.testCases,
    dataEvents: sheet.dataEvents,
    regressionUrls: sheet.regressionUrls,
    sheets: sheet.sheets,
    stats: {
      requirements: brd.requirements.length,
      acceptanceCriteria: brd.acceptanceCriteria.length,
      fields: brd.fields.length,
      testCases: sheet.testCases.length,
      testCasesWithRefs: sheet.testCases.filter((tc) => tc.refs.length > 0).length,
    },
    warnings,
  };
  const result: IngestResult = { ...body, contentHash: sha256(JSON.stringify(body)) };
  if (!validateSchema(result)) throw new IngestValidationError(validateSchema.errors);
  return result;
}

export async function ingestFiles(brdPath: string, sheetPath: string, itemId?: string): Promise<IngestResult> {
  const [brd, sheet] = await Promise.all([readFile(brdPath), readFile(sheetPath)]);
  return ingestBuffers({ brd, sheet, brdFile: brdPath, sheetFile: sheetPath, itemId });
}

export function serialiseIngest(result: IngestResult): string {
  return `${JSON.stringify(result, null, 2)}\n`;
}

/** Writes <itemsDir>/<itemId>/ingest.json and returns its path. */
export async function writeIngest(result: IngestResult, itemsDir: string): Promise<string> {
  const dir = path.join(itemsDir, result.itemId);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'ingest.json');
  await writeFile(file, serialiseIngest(result), 'utf8');
  return file;
}
