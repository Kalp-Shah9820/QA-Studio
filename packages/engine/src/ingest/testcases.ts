/**
 * Test-case sheet (.xlsx) parser.
 *  - "Testcase Execution" → test cases (required)
 *  - "Data Events"        → analytics plan (optional)
 *  - "Mandatory Validation" → regression URLs (optional)
 * Sheets are matched by name, headers by keyword, and the header row is searched for (title blocks are common).
 */
import * as XLSX from 'xlsx';
import { pathFromUrl } from './brd.js';
import { clean, extractRefs, key, normalisePriority, orNull, splitLines } from './text.js';
import type { DataEvent, RegressionUrl, SheetDoc, TestCase } from './types.js';

type Role = 'testCases' | 'dataEvents' | 'regressionUrls';

function roleByName(name: string): Role | null {
  const k = key(name);
  if (/dataevent|analytics|tracking|datalayer/.test(k)) return 'dataEvents';
  if (/mandatoryvalidation|regression|urls?$|urllist/.test(k)) return 'regressionUrls';
  if (/testcase|tcexecution|testscript|testexecution|^tcs?$/.test(k)) return 'testCases';
  return null;
}

interface Grid {
  rows: string[][];
  /** Excel row number (1-based) of rows[0]. */
  firstRow: number;
  /** "row,col" (grid indexes) of cells whose value was copied down from a vertical merge. */
  mergedDown: Set<string>;
}

/**
 * Read a sheet as a grid of strings. Merged cells are filled DOWN their first column only:
 * a Module merged over several rows applies to each row, while a label merged ACROSS a row
 * ("Module: Validation" over A7:M7) stays in one cell and is still recognised as a label.
 */
function grid(source: XLSX.WorkSheet): Grid {
  // Work on a shallow copy: filling must not change the workbook, or a second read of the
  // same sheet would no longer see which cells came from merges.
  const ws: XLSX.WorkSheet = { ...source };
  const range = XLSX.utils.decode_range(ws['!ref'] ?? 'A1:A1');
  const mergedDown = new Set<string>();
  for (const m of ws['!merges'] ?? []) {
    const src = ws[XLSX.utils.encode_cell(m.s)] as XLSX.CellObject | undefined;
    if (!src) continue;
    for (let r = m.s.r + 1; r <= m.e.r; r++) {
      const addr = XLSX.utils.encode_cell({ r, c: m.s.c });
      const existing = ws[addr] as XLSX.CellObject | undefined;
      if (!existing || existing.v === undefined || existing.v === null || existing.v === '') {
        ws[addr] = { ...src };
        mergedDown.add(`${r - range.s.r},${m.s.c - range.s.c}`);
      }
    }
  }
  const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '', raw: false, blankrows: true });
  return { rows: rows.map((r) => r.map((c) => clean(c))), firstRow: range.s.r + 1, mergedDown };
}

type ColumnSpec = Record<string, (k: string) => boolean>;

/** Find the first row (within the first 30) that has all `required` columns; return column indexes. */
function findHeader<T extends ColumnSpec>(
  g: Grid,
  spec: T,
  required: (keyof T)[],
): { index: number; cols: Record<keyof T, number> } | null {
  const limit = Math.min(g.rows.length, 30);
  for (let i = 0; i < limit; i++) {
    const keys = (g.rows[i] ?? []).map(key);
    const used = new Set<number>();
    const cols = {} as Record<keyof T, number>;
    for (const name of Object.keys(spec) as (keyof T)[]) {
      const idx = keys.findIndex((k, j) => k !== '' && !used.has(j) && spec[name]!(k));
      cols[name] = idx;
      if (idx >= 0) used.add(idx);
    }
    if (required.every((r) => cols[r] >= 0)) return { index: i, cols };
  }
  return null;
}

const TC_COLUMNS = {
  id: (k: string) => ['tcid', 'testcaseid', 'tcno', 'testcaseno', 'testid', 'tcnumber', 'testcasenumber', 'tc', 'id'].includes(k) || /^tc(id|no|ref)/.test(k),
  expected: (k: string) => k.startsWith('expected'),
  steps: (k: string) => ['teststeps', 'steps', 'stepstoreproduce', 'procedure', 'actions', 'stepdescription', 'testprocedure'].includes(k) || k.endsWith('steps'),
  preconditions: (k: string) => k.startsWith('precondition') || k.startsWith('prerequisite') || k.startsWith('precond'),
  description: (k: string) => ['testcasedescription', 'description', 'objective', 'testdescription', 'tcdescription'].includes(k),
  scenario: (k: string) => ['testscenario', 'scenario', 'title', 'testcasetitle', 'testcasename', 'summary', 'testcase', 'tcname', 'testname'].includes(k),
  module: (k: string) => ['module', 'feature', 'component', 'area', 'section', 'functionality', 'modulename', 'screen'].includes(k),
  testData: (k: string) => ['testdata', 'data', 'inputdata', 'inputs', 'input'].includes(k),
  priority: (k: string) => k.startsWith('priority') || k.startsWith('severity'),
  type: (k: string) => ['type', 'testtype', 'category', 'testcategory', 'tctype', 'testcasetype'].includes(k),
  refs: (k: string) => /req|traceab|acref|brdref|^refs?$|reference|linked/.test(k),
};

function parseTestCases(g: Grid, sheetName: string, warnings: string[]): TestCase[] {
  const header = findHeader(g, TC_COLUMNS, ['id']);
  if (!header) {
    warnings.push(`Sheet "${sheetName}": no header row with a TC ID column found.`);
    return [];
  }
  const { index, cols } = header;
  if (cols.steps < 0) warnings.push(`Sheet "${sheetName}": no Test Steps column.`);
  if (cols.expected < 0) warnings.push(`Sheet "${sheetName}": no Expected Result column.`);
  const cell = (r: string[], c: number) => (c >= 0 ? r[c] ?? '' : '');
  const out: TestCase[] = [];
  const ids = new Map<string, number>();
  let sectionModule: string | null = null;
  const joinText = (a: string | null, b: string | null) => (a && b && a !== b ? `${a}\n${b}` : a ?? b);

  g.rows.slice(index + 1).forEach((r, i) => {
    const gridRow = index + 1 + i;
    const rowNum = g.firstRow + gridRow;
    const nonEmpty = r.filter((c) => c !== '');
    if (!nonEmpty.length) return;
    let id = cell(r, cols.id);
    const content = [cols.steps, cols.expected, cols.scenario, cols.description].some((c) => cell(r, c) !== '');
    // A label row ("Module: Validation") groups the rows below it. It often sits in the TC ID
    // column, so a cell with spaces or without digits is a label, not an id.
    const oneValue = new Set(nonEmpty).size === 1;
    if (!content && oneValue && (!id || /\s/.test(id) || !/\d/.test(id))) {
      sectionModule = (nonEmpty[0] ?? '').replace(/^(module|section|feature)\s*[:\-–]\s*/i, '') || null;
      return;
    }
    // A TC ID merged down over several rows (one step per row) continues the same test case.
    const prev = out.at(-1);
    if (prev && cols.id >= 0 && g.mergedDown.has(`${gridRow},${cols.id}`) && prev.id === id) {
      // Only values written on this row: a cell merged down alongside the id is already in prev.
      const own = (c: number) => (g.mergedDown.has(`${gridRow},${c}`) ? '' : cell(r, c));
      prev.preconditions.push(...splitLines(own(cols.preconditions)));
      prev.steps.push(...splitLines(own(cols.steps)));
      prev.expected = joinText(prev.expected, orNull(own(cols.expected)));
      prev.testData = joinText(prev.testData, orNull(own(cols.testData)));
      prev.description = joinText(prev.description, orNull(own(cols.description)));
      prev.scenario ??= orNull(own(cols.scenario));
      for (const ref of extractRefs(own(cols.refs))) if (!prev.refs.includes(ref)) prev.refs.push(ref);
      return;
    }
    if (!id) {
      id = `ROW_${rowNum}`;
      warnings.push(`Sheet "${sheetName}" row ${rowNum}: test case has no TC ID; named it ${id}.`);
    }
    // Nothing is skipped silently: a row without steps or expected result is kept, so it can be
    // reported as manual or unverified later.
    if (!content) {
      warnings.push(`Sheet "${sheetName}" row ${rowNum}: test case ${id} has no scenario, steps or expected result; kept as is.`);
    }
    const count = (ids.get(id) ?? 0) + 1;
    ids.set(id, count);
    if (count > 1) {
      const renamed = `${id}-dup${count}`;
      warnings.push(`Sheet "${sheetName}" row ${rowNum}: duplicate TC ID ${id}; renamed to ${renamed}.`);
      id = renamed;
    }
    const refsText = cols.refs >= 0 ? cell(r, cols.refs) : '';
    out.push({
      id,
      module: orNull(cell(r, cols.module)) ?? sectionModule,
      scenario: orNull(cell(r, cols.scenario)),
      description: orNull(cell(r, cols.description)),
      preconditions: splitLines(cell(r, cols.preconditions)),
      steps: splitLines(cell(r, cols.steps)),
      testData: orNull(cell(r, cols.testData)),
      expected: orNull(cell(r, cols.expected)),
      priority: normalisePriority(cell(r, cols.priority)),
      type: orNull(cell(r, cols.type)),
      refs: extractRefs(refsText),
      row: rowNum,
    });
  });
  if (!out.length) warnings.push(`Sheet "${sheetName}": header found but no test cases below it.`);
  return out;
}

const EVENT_COLUMNS = {
  event: (k: string) => k.includes('event'),
  trigger: (k: string) => /trigger|when|action|interaction/.test(k),
  parameters: (k: string) => /param|variable|attribute|propert|payload|datalayer|values/.test(k),
  notes: (k: string) => /note|comment|remark|description/.test(k),
};

function parseParameters(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\n|;/)) {
    const m = /^\s*([^:=]+?)\s*[:=]\s*(.*)$/.exec(line);
    if (m) out[clean(m[1])] = clean(m[2]);
    else if (clean(line)) out[clean(line)] = '';
  }
  return out;
}

function parseDataEvents(g: Grid, sheetName: string, warnings: string[]): DataEvent[] {
  const header = findHeader(g, EVENT_COLUMNS, ['event']);
  if (!header) {
    warnings.push(`Sheet "${sheetName}": no "Event" column found.`);
    return [];
  }
  const { index, cols } = header;
  const out: DataEvent[] = [];
  g.rows.slice(index + 1).forEach((r, i) => {
    const event = cols.event >= 0 ? r[cols.event] ?? '' : '';
    if (!event) return;
    out.push({
      event,
      trigger: cols.trigger >= 0 ? orNull(r[cols.trigger]) : null,
      parameters: cols.parameters >= 0 ? parseParameters(r[cols.parameters] ?? '') : {},
      notes: cols.notes >= 0 ? orNull(r[cols.notes]) : null,
      row: g.firstRow + index + 1 + i,
    });
  });
  return out;
}

const URL_COLUMNS = {
  url: (k: string) => k === 'url' || k.endsWith('url') || k === 'link' || k === 'path',
  page: (k: string) => /page|name|title|template/.test(k),
  notes: (k: string) => /note|comment|remark|check|purpose|validation/.test(k),
};

function parseRegressionUrls(g: Grid, sheetName: string, warnings: string[]): RegressionUrl[] {
  const header = findHeader(g, URL_COLUMNS, ['url']);
  if (!header) {
    warnings.push(`Sheet "${sheetName}": no "URL" column found.`);
    return [];
  }
  const { index, cols } = header;
  const out: RegressionUrl[] = [];
  g.rows.slice(index + 1).forEach((r, i) => {
    const url = r[cols.url] ?? '';
    if (!url) return;
    const rowNum = g.firstRow + index + 1 + i;
    const path = pathFromUrl(url);
    if (!path) {
      warnings.push(`Sheet "${sheetName}" row ${rowNum}: "${url}" is not a URL or path; skipped.`);
      return;
    }
    out.push({
      page: cols.page >= 0 ? orNull(r[cols.page]) : null,
      url,
      path,
      notes: cols.notes >= 0 ? orNull(r[cols.notes]) : null,
      row: rowNum,
    });
  });
  return out;
}

export function parseTestCaseSheet(buffer: Buffer): SheetDoc {
  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: false, cellStyles: false });
  const warnings: string[] = [];
  const doc: SheetDoc = { testCases: [], dataEvents: [], regressionUrls: [], sheets: [], warnings };
  const roles = new Map<string, Role>();
  for (const name of wb.SheetNames) {
    const role = roleByName(name);
    if (role && ![...roles.values()].includes(role)) roles.set(name, role);
  }
  if (![...roles.values()].includes('testCases')) {
    // Fall back to the first sheet that has a TC ID header.
    const fallback = wb.SheetNames.find((n) => !roles.has(n) && findHeader(grid(wb.Sheets[n]!), TC_COLUMNS, ['id']));
    if (fallback) {
      roles.set(fallback, 'testCases');
      warnings.push(`No "Testcase Execution" sheet; used "${fallback}" for test cases.`);
    } else {
      warnings.push('No test-case sheet found in the workbook.');
    }
  }
  for (const name of wb.SheetNames) {
    const role = roles.get(name);
    doc.sheets.push({ name, usedAs: role ?? 'ignored' });
    if (!role) continue;
    const g = grid(wb.Sheets[name]!);
    if (role === 'testCases') doc.testCases = parseTestCases(g, name, warnings);
    if (role === 'dataEvents') doc.dataEvents = parseDataEvents(g, name, warnings);
    if (role === 'regressionUrls') doc.regressionUrls = parseRegressionUrls(g, name, warnings);
  }
  return doc;
}
