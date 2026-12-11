import type { Priority } from './types.js';

/** Collapse whitespace (incl. non-breaking spaces) and trim. */
export function clean(value: unknown): string {
  return String(value ?? '')
    .replace(/ /g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
}

/** Lower-case, letters and digits only: used to compare headers and sheet names. */
export function key(value: unknown): string {
  return clean(value).toLowerCase().replace(/[^a-z0-9]+/g, '');
}

export function orNull(value: unknown): string | null {
  const v = clean(value);
  return v ? v : null;
}

/** Id number, optionally sub-numbered: "3", "1.2", "4.1.3". A dot must be followed by a digit. */
const ID_NUM = String.raw`\d{1,4}(?:\.\d{1,3})*`;
const ID_RE = new RegExp(String.raw`\b(FR|NFR|AC|REQ|BR)\s*[-_ ]?\s*(${ID_NUM})\b`, 'gi');
const LEADING_ID_RE = new RegExp(String.raw`^\s*(FR|NFR|AC|REQ|BR)\s*[-_ ]?\s*(${ID_NUM})(?!\.?\d)\s*[:.)\-–—]?\s*(.*)$`, 'is');

/**
 * "fr_3", "FR 03", "FR-003" → "FR-03": one spelling per id, so BRD and sheet ids always match.
 * "FR-1.2" → "FR-01.2" (only the first part is padded; sub-numbers lose leading zeros too).
 */
export function normaliseRefId(prefix: string, num: string): string {
  const parts = num.split('.').map((p) => String(Number.parseInt(p, 10) || 0));
  const [head = '0', ...rest] = parts;
  return `${prefix.toUpperCase()}-${[head.padStart(2, '0'), ...rest].join('.')}`;
}

/** All requirement / acceptance-criterion ids mentioned in a text, normalised and de-duplicated, in order. */
export function extractRefs(text: string | null | undefined): string[] {
  const out: string[] = [];
  for (const m of (text ?? '').matchAll(ID_RE)) {
    const id = normaliseRefId(m[1] ?? '', m[2] ?? '');
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/** Text that starts with an id ("FR-01: The page ...") → { id, rest }. */
export function leadingId(text: string): { id: string; rest: string } | null {
  const m = LEADING_ID_RE.exec(text);
  if (!m) return null;
  return { id: normaliseRefId(m[1] ?? '', m[2] ?? ''), rest: clean(m[3]) };
}

export function normalisePriority(value: unknown): Priority | null {
  const v = key(value);
  if (!v) return null;
  if (['high', 'h', 'p1', 'p0', 'critical', 'blocker', 'must', 'musthave', '1'].includes(v)) return 'high';
  if (['medium', 'med', 'm', 'p2', 'major', 'should', 'shouldhave', 'normal', '2'].includes(v)) return 'medium';
  if (['low', 'l', 'p3', 'p4', 'minor', 'trivial', 'could', 'couldhave', '3', '4'].includes(v)) return 'low';
  return null;
}

/** Split a multi-line cell into items, removing "1.", "Step 2:", "-" and "•" prefixes. */
export function splitLines(value: unknown): string[] {
  let text = clean(value);
  if (!text) return [];
  // "1. Open page 2. Click submit" on a single line → split before each number.
  if (!text.includes('\n') && /(^|\s)\d+[.)]\s/.test(text)) {
    text = text.replace(/\s+(?=\d+[.)]\s)/g, '\n');
  }
  // Strip list numbering only: "1. ", "1.Open", "2)Click", "3: ", "4 - Open", "5- Open", "Step 6:Check",
  // and a bare "1." on its own line. Never "3-digit", "10:00", "1.5 kg", "2024-12-01", "Step 2 is shown"
  // (a step about the form's step 2) or a range such as "8 - 20 characters": after ".", ")" or ":" a
  // space, a letter or the end of the line must follow; after a dash, a space and then a letter.
  const numbering = /^\s*(?:step\s*\d+\s*[:.)\-–]\s*|\d{1,3}\s*[.):](?=\s|\p{L}|$)\s*|\d{1,3}\s*[-–]\s+(?=\p{L}))/iu;
  return text
    .split('\n')
    .map((line) => line.replace(numbering, '').replace(/^\s*[-•*]\s+/, '').trim())
    .filter(Boolean);
}

/** Remove one pair of surrounding quotes: "‘Please …’" → "Please …". */
export function unquote(value: string): string {
  const v = value.trim();
  const m = /^["'“”‘’](.*)["'“”‘’]$/s.exec(v);
  return m ? (m[1] ?? '').trim() : v;
}

/** Parse "Given …, when …, then …" (any case, commas optional). */
export function splitGherkin(text: string): { given: string | null; when: string | null; then: string | null } {
  const m = /^\s*given\s+(.+?)[,;]?\s+when\s+(.+?)[,;]?\s+then\s+(.+?)\s*\.?$/is.exec(text);
  if (!m) return { given: null, when: null, then: null };
  return { given: clean(m[1]), when: clean(m[2]), then: clean(m[3]) };
}

export function yesNo(value: unknown): boolean | 'conditional' | null {
  const v = key(value);
  if (!v) return null;
  if (v.startsWith('cond') || v.startsWith('dependent') || v === 'ifapplicable') return 'conditional';
  if (['y', 'yes', 'true', 'mandatory', 'required', 'm'].includes(v)) return true;
  if (['n', 'no', 'false', 'optional', 'o', 'na'].includes(v)) return false;
  return null;
}
