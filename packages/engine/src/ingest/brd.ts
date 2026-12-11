/**
 * BRD (.docx) parser. mammoth turns the document into simple HTML; we walk headings, paragraphs, lists and
 * tables in order and classify them by the section they are in. Tolerant of layout differences: ids can lead
 * paragraphs, list items or table rows; tables are recognised by their header keywords.
 */
import mammoth from 'mammoth';
import { HTMLElement, NodeType, parse } from 'node-html-parser';
import { clean, extractRefs, key, leadingId, normalisePriority, normaliseRefId, orNull, splitGherkin, unquote, yesNo } from './text.js';
import type { AcceptanceCriterion, BrdDoc, BrdField, BrdLink, LinkKind, Requirement } from './types.js';

const STYLE_MAP = [
  "p[style-name='Title'] => h1:fresh",
  "p[style-name='Subtitle'] => p.subtitle:fresh",
];

type Section =
  | 'preamble'
  | 'docControl'
  | 'pageDetails'
  | 'overview'
  | 'scope'
  | 'requirements'
  | 'nonFunctional'
  | 'acceptance'
  | 'fields'
  | 'components'
  | 'analytics'
  | 'links'
  | 'assumptions'
  | 'other';

function classifyHeading(text: string): Section | null {
  const t = text.toLowerCase().replace(/^[\d.\s]+/, '');
  if (/document (control|information|history)|revision history|version history/.test(t)) return 'docControl';
  if (/page (details|information)|page url|item details/.test(t)) return 'pageDetails';
  if (/non[- ]?functional/.test(t)) return 'nonFunctional';
  if (/acceptance/.test(t)) return 'acceptance';
  if (/functional requirement|business requirement|^requirements?$/.test(t)) return 'requirements';
  if (/field/.test(t)) return 'fields';
  if (/analytics|tracking|data ?layer|data events?/.test(t)) return 'analytics';
  if (/component|behaviou?r/.test(t)) return 'components';
  if (/scope/.test(t)) return 'scope';
  if (/overview|purpose|background|introduction|summary|objective/.test(t)) return 'overview';
  if (/link|reference|attachment|related/.test(t)) return 'links';
  if (/assumption|open question|dependenc|constraint|risk/.test(t)) return 'assumptions';
  return null;
}

function elementChildren(el: HTMLElement): HTMLElement[] {
  return el.childNodes.filter((n): n is HTMLElement => n.nodeType === NodeType.ELEMENT_NODE);
}

/** Text of a block; paragraphs inside table cells / list items are joined with newlines. */
function blockText(el: HTMLElement): string {
  const paras = el.querySelectorAll('p');
  if (paras.length > 1) return clean(paras.map((p) => clean(p.text)).filter(Boolean).join('\n'));
  return clean(el.text);
}

function span(cell: HTMLElement, attr: 'colspan' | 'rowspan'): number {
  const n = Number.parseInt(cell.getAttribute(attr) ?? '1', 10);
  return Number.isFinite(n) && n > 1 ? Math.min(n, 100) : 1;
}

/**
 * Rows of a table as a grid. Merged Word cells arrive as one <td colspan/rowspan>; expand them so every
 * column keeps its index (the merged value is repeated in each covered cell, as the xlsx reader does).
 * Rows of nested tables are not included.
 */
function tableRows(table: HTMLElement): string[][] {
  const trs = table.querySelectorAll('tr').filter((tr) => tr.closest('table') === table);
  const pending = new Map<number, { text: string; left: number }>(); // column → value still spanning down
  const rows: string[][] = [];
  for (const tr of trs) {
    const row: string[] = [];
    const takePending = () => {
      for (let p = pending.get(row.length); p && p.left > 0; p = pending.get(row.length)) {
        row.push(p.text);
        p.left -= 1;
        if (p.left === 0) pending.delete(row.length - 1);
      }
    };
    for (const cell of elementChildren(tr).filter((c) => c.tagName === 'TD' || c.tagName === 'TH')) {
      takePending();
      const text = blockText(cell);
      const rowspan = span(cell, 'rowspan');
      for (let i = 0; i < span(cell, 'colspan'); i++) {
        if (rowspan > 1) pending.set(row.length, { text, left: rowspan - 1 });
        row.push(text);
      }
    }
    takePending();
    rows.push(row);
  }
  return rows.filter((row) => row.some((c) => c !== ''));
}

function listItems(list: HTMLElement): string[] {
  return elementChildren(list)
    .filter((c) => c.tagName === 'LI')
    .map((li) => {
      // Ignore text of nested lists when reading the item itself; nested items are read separately.
      const copy = li.clone() as HTMLElement;
      copy.querySelectorAll('ul, ol').forEach((n) => n.remove());
      return clean(copy.text);
    })
    .filter(Boolean)
    .concat(
      elementChildren(list)
        .flatMap((li) => elementChildren(li).filter((c) => c.tagName === 'UL' || c.tagName === 'OL'))
        .flatMap((nested) => listItems(nested)),
    );
}

function isEmptyValue(v: string): boolean {
  return ['', '-', '–', 'na', 'n/a', 'none', 'nil'].includes(v.trim().toLowerCase());
}

function messageOrNull(v: string | undefined): string | null {
  if (v === undefined || isEmptyValue(v)) return null;
  return unquote(clean(v));
}

/** Map header cells to column indexes using predicates over the normalised header text. */
function columns(header: string[]) {
  const keys = header.map(key);
  const used = new Set<number>();
  const find = (pred: (k: string) => boolean): number => {
    const i = keys.findIndex((k, idx) => !used.has(idx) && pred(k));
    if (i >= 0) used.add(i);
    return i;
  };
  return { keys, find, used };
}

function parseFieldTable(rows: string[][], warnings: string[]): BrdField[] {
  const [header, ...body] = rows;
  if (!header) return [];
  const { find, used } = columns(header);
  const isMsg = (k: string) => k.includes('message') || k.includes('error') || k.includes('msg');
  const reqMsg = find((k) => isMsg(k) && /required|mandatory|empty|blank|missing/.test(k));
  const invMsg = find((k) => isMsg(k) && /invalid|format|validation|incorrect/.test(k));
  const anyMsg = reqMsg < 0 && invMsg < 0 ? find(isMsg) : -1;
  const name = find((k) => k === 'field' || k.startsWith('fieldname') || k.startsWith('field') || k === 'label' || k === 'name');
  const type = find((k) => k.includes('type'));
  const mandatory = find((k) => k.includes('mandatory') || k === 'required' || k.startsWith('required'));
  const validation = find((k) => k.includes('validation') || k.includes('rule') || k.includes('format') || k.includes('constraint'));
  if (name < 0) {
    warnings.push('Field table has no "Field" column; skipped.');
    return [];
  }
  if (anyMsg >= 0) warnings.push('Field table has a single error-message column; messages kept under "extra".');
  return body
    .filter((r) => !isEmptyValue(r[name] ?? ''))
    .map((r) => {
      const extra: Record<string, string> = {};
      header.forEach((h, i) => {
        if (!used.has(i) || i === anyMsg) {
          const v = clean(r[i]);
          if (v && !isEmptyValue(v)) extra[clean(h)] = v;
        }
      });
      return {
        name: clean(r[name]),
        type: type >= 0 ? orNull(r[type]) : null,
        mandatory: mandatory >= 0 ? yesNo(r[mandatory]) : null,
        validation: validation >= 0 && !isEmptyValue(r[validation] ?? '') ? orNull(r[validation]) : null,
        messages: {
          required: reqMsg >= 0 ? messageOrNull(r[reqMsg]) : null,
          invalid: invMsg >= 0 ? messageOrNull(r[invMsg]) : null,
        },
        extra,
      };
    });
}

function isFieldTable(header: string[]): boolean {
  const keys = header.map(key);
  return keys.some((k) => k.startsWith('field')) && keys.some((k) => k.includes('mandatory') || k.includes('type') || k.includes('validation'));
}

/** One Given/When/Then table cell: drop a leading keyword the author already wrote, and end punctuation. */
function gherkinPart(value: string | undefined, keyword: 'given' | 'when' | 'then'): string | null {
  const v = clean(value)
    .replace(new RegExp(`^${keyword}\\b[\\s,:]*`, 'i'), '')
    .replace(keyword === 'then' ? /[\s.;,]+$/ : /[\s;,]+$/, '');
  return isEmptyValue(v) ? null : v;
}

function records(rows: string[][]): Record<string, string>[] {
  const [header, ...body] = rows;
  if (!header) return [];
  return body.map((r) => {
    const rec: Record<string, string> = {};
    header.forEach((h, i) => {
      const v = clean(r[i]);
      if (clean(h) && v) rec[clean(h)] = v;
    });
    return rec;
  });
}

function keyValues(rows: string[][]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of rows) {
    if (r.length >= 2 && clean(r[0])) out[clean(r[0]).replace(/:$/, '')] = clean(r.slice(1).join(' '));
  }
  return out;
}

function linkKind(text: string, href: string, pagePath: string | null): LinkKind {
  const t = `${text} ${href}`.toLowerCase();
  if (/figma|design|mock-?up|prototype|wireframe/.test(t)) return 'design';
  try {
    const url = new URL(href);
    if (pagePath && url.pathname.replace(/\/$/, '') === pagePath.replace(/\/$/, '') && pagePath !== '/') return 'page';
  } catch {
    /* not an absolute URL */
  }
  if (/live page|page url/.test(t)) return 'page';
  if (/docs?\.|\.pdf|\.docx?|confluence|sharepoint|wiki|spec|document|deck|guide/.test(t)) return 'document';
  return 'other';
}

/**
 * Path of a URL or site-relative path. Accepts "https://host/x", "//host/x", "/x" and scheme-less
 * "localhost:4000/x" or "www.host.example/x". Returns null for anything that is not one URL.
 */
export function pathFromUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.trim();
  if (!v || /\s/.test(v)) return null;
  if (v.startsWith('/') && !v.startsWith('//')) return v.split(/[?#]/)[0] || '/';
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `http://${v.replace(/^\/\//, '')}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null; // "name@host" is an e-mail address, not a page
    const host = url.hostname;
    if (host !== 'localhost' && !host.includes('.') && !host.startsWith('[')) return null;
    return url.pathname || '/';
  } catch {
    return null;
  }
}

/** Page-details keys that hold some other link (design file, spec, ticket), never the page under test. */
const NOT_PAGE_KEY = /design|figma|mock|wireframe|prototype|doc|spec|confluence|jira|ticket|breadcrumb|image|asset|video|parent/;
const PAGE_KEY = /^(page|live|prod|production|target|site|uat|staging)?(url|path|link)$/;

/** The page under test from the page-details table: prefer "Page URL"-like keys, skip design/doc links. */
export function pageUrlFrom(pageDetails: Record<string, string>): string | null {
  const candidates: { k: string; url: string }[] = [];
  for (const [rawKey, value] of Object.entries(pageDetails)) {
    const k = key(rawKey);
    if (!/url|path|link/.test(k) || NOT_PAGE_KEY.test(k)) continue;
    const url = (value ?? '').split(/\s+/).find((token) => pathFromUrl(token.replace(/[.,;)]+$/, '')));
    if (url) candidates.push({ k, url: url.replace(/[.,;)]+$/, '') });
  }
  return (candidates.find((c) => PAGE_KEY.test(c.k)) ?? candidates.find((c) => c.k.includes('url')) ?? candidates[0])?.url ?? null;
}

/** Parse BRD HTML (as produced by mammoth). Exposed for tests. */
export function parseBrdHtml(html: string): BrdDoc {
  const root = parse(html);
  const doc: BrdDoc = {
    title: null,
    documentControl: {},
    pageDetails: {},
    overview: [],
    scope: { in: [], out: [] },
    requirements: [],
    nonFunctional: [],
    acceptanceCriteria: [],
    fields: [],
    components: [],
    analytics: [],
    links: [],
    assumptions: [],
    outline: [],
    warnings: [],
  };
  const warnings = doc.warnings;
  let section: Section = 'preamble';
  let sectionTitle = '';
  let sectionLevel = 0;
  let scopePart: 'in' | 'out' = 'in';
  const seen = new Set<string>();
  // Every id written anywhere in the document. Ids we assign to unnumbered items must avoid these,
  // or a real "FR-02" further down would be dropped as a duplicate of an assigned one.
  const reserved = new Set(extractRefs(html.replace(/<[^>]+>/g, ' ')));
  const nextFreeId = (prefix: 'FR' | 'NFR' | 'AC', start: number): string => {
    for (let n = Math.max(1, start); ; n++) {
      const id = normaliseRefId(prefix, String(n));
      if (!seen.has(id) && !reserved.has(id)) return id;
    }
  };

  const addRequirement = (id: string, text: string, priority: string | null, target: 'requirements' | 'nonFunctional') => {
    const list = id.startsWith('NFR') ? doc.nonFunctional : target === 'nonFunctional' ? doc.nonFunctional : doc.requirements;
    if (seen.has(id)) {
      warnings.push(`Duplicate id ${id} in the BRD; kept the first.`);
      return;
    }
    seen.add(id);
    // "… (Priority: High)" at the end of a list item.
    const suffix = /\s*\(\s*priority\s*[:\-]\s*([a-z0-9 ]+)\)\s*$/i.exec(text);
    if (suffix && !priority) {
      priority = suffix[1] ?? null;
      text = text.slice(0, suffix.index).trim();
    }
    const req: Requirement = { id, text, priority: normalisePriority(priority), section: sectionTitle || 'Unsectioned' };
    list.push(req);
  };

  const addCriterion = (id: string, text: string, parts?: Pick<AcceptanceCriterion, 'given' | 'when' | 'then'>) => {
    if (seen.has(id)) {
      warnings.push(`Duplicate id ${id} in the BRD; kept the first.`);
      return;
    }
    seen.add(id);
    const ac: AcceptanceCriterion = { id, text, ...(parts ?? splitGherkin(text)) };
    doc.acceptanceCriteria.push(ac);
  };

  /** A line of text with or without a leading id, read in the context of the current section. */
  const handleLine = (text: string, fromList: boolean) => {
    const lead = leadingId(text);
    if (lead) {
      if (lead.id.startsWith('AC')) addCriterion(lead.id, lead.rest);
      else addRequirement(lead.id, lead.rest, null, section === 'nonFunctional' ? 'nonFunctional' : 'requirements');
      return;
    }
    switch (section) {
      case 'overview':
        doc.overview.push(text);
        break;
      case 'scope':
        if (/^out of scope:?$/i.test(text)) scopePart = 'out';
        else if (/^in scope:?$/i.test(text)) scopePart = 'in';
        else doc.scope[scopePart].push(text);
        break;
      case 'assumptions':
        doc.assumptions.push(text);
        break;
      case 'acceptance':
        if (fromList) {
          const id = nextFreeId('AC', doc.acceptanceCriteria.length + 1);
          warnings.push(`Acceptance criterion without an id; assigned ${id}: "${text.slice(0, 60)}"`);
          addCriterion(id, text);
        }
        break;
      case 'requirements':
      case 'nonFunctional':
        if (fromList) {
          const prefix = section === 'requirements' ? 'FR' : 'NFR';
          const list = section === 'requirements' ? doc.requirements : doc.nonFunctional;
          const id = nextFreeId(prefix, list.length + 1);
          warnings.push(`Requirement without an id; assigned ${id}: "${text.slice(0, 60)}"`);
          addRequirement(id, text, null, section);
        }
        break;
      default:
        break;
    }
  };

  const handleTable = (rows: string[][]) => {
    const header = rows[0] ?? [];
    const keys = header.map(key);
    if (isFieldTable(header)) {
      doc.fields.push(...parseFieldTable(rows, warnings));
      return;
    }
    const twoCol = rows.every((r) => r.length === 2);
    if (section === 'preamble' || section === 'docControl') {
      if (twoCol) Object.assign(doc.documentControl, keyValues(rows));
      else doc.documentControl = { ...doc.documentControl, ...Object.fromEntries(records(rows).flatMap((r) => Object.entries(r))) };
      return;
    }
    if (section === 'pageDetails') {
      Object.assign(doc.pageDetails, twoCol ? keyValues(rows) : records(rows)[0] ?? {});
      return;
    }
    const idCol = keys.findIndex((k) => k === 'id' || k.endsWith('id') || k === 'no' || k === 'ref' || k === '');
    const pickText = (pred: (k: string, i: number) => boolean) => keys.findIndex(pred);
    if (section === 'acceptance') {
      const g = pickText((k) => k === 'given');
      const w = pickText((k) => k === 'when');
      const t = pickText((k) => k === 'then');
      const gwt = g >= 0 && w >= 0 && t >= 0;
      // An id-like header ("Criteria ID", "AC No") is never the text column.
      const textCol = pickText((k, i) => i !== idCol && /criteri|description|scenario|text|detail/.test(k) && !/(id|no|ref)$/.test(k));
      rows.slice(1).forEach((r, i) => {
        const idRaw = idCol >= 0 ? r[idCol] ?? '' : '';
        const lead = leadingId(idRaw) ?? leadingId(r.join(' '));
        const id = lead && lead.id.startsWith('AC') ? lead.id : nextFreeId('AC', doc.acceptanceCriteria.length + 1);
        if (!lead || !lead.id.startsWith('AC')) warnings.push(`Acceptance criterion without an id in row ${i + 2}; assigned ${id}.`);
        if (gwt) {
          // Read the parts straight from their cells: no re-splitting, no doubled keywords.
          const given = gherkinPart(r[g], 'given');
          const when = gherkinPart(r[w], 'when');
          const then = gherkinPart(r[t], 'then');
          if (given || when || then) {
            addCriterion(id, `Given ${given ?? ''}, when ${when ?? ''}, then ${then ?? ''}`, { given, when, then });
          }
          return;
        }
        const text = textCol >= 0 ? clean(r[textCol]) : clean(r.filter((_, j) => j !== idCol).join(' '));
        if (text) addCriterion(id, text);
      });
      return;
    }
    if (section === 'requirements' || section === 'nonFunctional') {
      const textCol = pickText((k) => /requirement|description|text|detail|statement/.test(k) && !k.endsWith('id'));
      const prCol = pickText((k) => k.includes('priority') || k.includes('moscow'));
      const target = section;
      rows.slice(1).forEach((r) => {
        const idRaw = idCol >= 0 ? r[idCol] ?? '' : r[0] ?? '';
        const lead = leadingId(idRaw);
        const text = textCol >= 0 ? clean(r[textCol]) : clean(r.slice(1).join(' '));
        if (lead && text) addRequirement(lead.id, text, prCol >= 0 ? r[prCol] ?? null : null, target);
        else if (text) handleLine(text, true);
      });
      return;
    }
    if (section === 'analytics') {
      doc.analytics.push(...records(rows));
      return;
    }
    if (section === 'components' || section === 'other' || section === 'overview') {
      doc.components.push(...records(rows));
      return;
    }
    // Tables elsewhere: any row that starts with an id is still a requirement / criterion.
    rows.forEach((r) => {
      const lead = leadingId(r[0] ?? '');
      if (lead) handleLine(`${lead.id}: ${clean(r.slice(1).join(' '))}`, false);
    });
  };

  for (const el of elementChildren(root)) {
    const tag = el.tagName.toLowerCase();
    const heading = /^h([1-6])$/.exec(tag);
    if (heading) {
      const level = Number(heading[1]);
      const text = clean(el.text);
      if (!text) continue;
      doc.outline.push({ level, text });
      const kind = classifyHeading(text);
      // The first preamble heading is the title, even when it contains a section word
      // ("NHS-005 Video Banner Component") as long as it starts with a ticket id.
      const ticketLike = /^[A-Z][A-Z0-9]+-\d+\b/.test(text);
      if (!doc.title && section === 'preamble' && (!kind || ticketLike)) {
        doc.title = text;
        continue;
      }
      if (kind === 'scope' && section === 'scope' && level > sectionLevel) {
        scopePart = /out of scope|not in scope|exclu/i.test(text) ? 'out' : 'in';
      } else if (kind) {
        section = kind;
        sectionTitle = text.replace(/^[\d.\s]+/, '');
        sectionLevel = level;
        scopePart = /out of scope|not in scope|exclu/i.test(text) ? 'out' : 'in';
      } else if (section === 'scope' && /out of scope/i.test(text)) {
        scopePart = 'out';
      } else if (section === 'scope' && /in scope/i.test(text)) {
        scopePart = 'in';
      } else if (level <= sectionLevel) {
        section = 'other';
        sectionTitle = text;
        sectionLevel = level;
      }
      continue;
    }
    if (tag === 'table') {
      handleTable(tableRows(el));
    } else if (tag === 'ul' || tag === 'ol') {
      listItems(el).forEach((item) => handleLine(item, true));
    } else if (tag === 'p') {
      const text = clean(el.text);
      if (text) handleLine(text, false);
    }
  }

  // Links: every hyperlink in the document, plus bare URLs, de-duplicated by href.
  const pagePath = pathFromUrl(pageUrlFrom(doc.pageDetails));
  const links = new Map<string, BrdLink>();
  for (const a of root.querySelectorAll('a')) {
    const href = (a.getAttribute('href') ?? '').trim();
    if (!href || href.startsWith('#') || links.has(href)) continue;
    const text = clean(a.text) || href;
    links.set(href, { text, href, kind: linkKind(text, href, pagePath) });
  }
  // Scan text with every tag replaced by a space, so adjacent table cells never run together.
  const plain = html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&');
  for (const m of plain.matchAll(/https?:\/\/[^\s<>"')]+/g)) {
    const href = m[0].replace(/[.,;:]$/, '');
    if (!links.has(href)) links.set(href, { text: href, href, kind: linkKind('', href, pagePath) });
  }
  doc.links = [...links.values()];

  if (!doc.requirements.length) warnings.push('No functional requirements found in the BRD.');
  if (!doc.acceptanceCriteria.length) warnings.push('No acceptance criteria found in the BRD.');
  if (!pagePath) warnings.push('No page URL found in the BRD page details.');
  return doc;
}

export async function parseBrd(buffer: Buffer): Promise<BrdDoc> {
  const { value } = await mammoth.convertToHtml({ buffer }, { styleMap: STYLE_MAP });
  return parseBrdHtml(value);
}
