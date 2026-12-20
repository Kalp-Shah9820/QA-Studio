/**
 * Text helpers for the contract: matching the names people use (BRD "Email ID", test data "Email",
 * "Bill") to the fields discovery found ("Email address", key `email`), parsing a test case's data,
 * and comparing a message the sheet quotes with the one the page shows. Deterministic; unit-tested.
 */

const STOP = new Set([
  'the', 'a', 'an', 'of', 'to', 'in', 'on', 'for', 'and', 'or', 'your', 'my', 'i', 'am', 'is', 'are', 'field', 'fields', 'box',
  'input', 'value', 'enter', 'id', 'type', 'test', 'data', 'into', 'with', 'this', 'that', 'be', 'we', 'me', 'it',
]);

/** Spellings that mean the same thing in field names. */
const SYNONYMS: Record<string, string> = {
  'e-mail': 'email',
  mail: 'email',
  phone: 'mobile',
  telephone: 'mobile',
  cell: 'mobile',
  notes: 'note',
  agree: 'consent',
  terms: 'consent',
  postcode: 'pin',
  zip: 'pin',
  surname: 'name',
};

/** Lower-case words without stop words; camelCase keys are split ("monthlyBill" → monthly, bill). */
export function nameWords(s: string): string[] {
  return s
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/e-mail/g, 'email')
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !STOP.has(w))
    .map((w) => SYNONYMS[w] ?? w)
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
}

export interface NamedField {
  key: string;
  label: string;
  brdName?: string | null;
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * The field a name refers to, or null. Exact label or BRD name first, then a key whose words are exactly
 * the name's words, then the best word overlap (at least half of the name's words, ties refused).
 */
export function findField<F extends NamedField>(name: string, fields: F[]): F | null {
  const q = norm(name);
  if (!q) return null;
  const exact = fields.filter((f) => norm(f.label).replace(/\s*\*$/, '') === q || (f.brdName && norm(f.brdName) === q) || norm(f.key) === q);
  if (exact.length === 1) return exact[0] ?? null;
  const qw = nameWords(name);
  if (!qw.length) return null;
  const set = (ws: string[]) => [...new Set(ws)].sort().join(' ');
  const byKey = fields.filter((f) => set(nameWords(f.key)) === set(qw));
  if (byKey.length === 1) return byKey[0] ?? null;
  let best: F | null = null;
  let bestScore = 0;
  let tie = false;
  for (const f of fields) {
    const fw = new Set([...nameWords(f.key), ...nameWords(f.label), ...(f.brdName ? nameWords(f.brdName) : [])]);
    const hits = qw.filter((w) => fw.has(w)).length;
    const score = hits / qw.length;
    if (score > bestScore) {
      best = f;
      bestScore = score;
      tie = false;
    } else if (score === bestScore && score > 0) tie = true;
  }
  return best && bestScore >= 0.5 && !tie ? best : null;
}

/** Fields a text mentions by label, BRD name or key words (whole phrase), in order of first mention. */
export function fieldsMentioned<F extends NamedField>(text: string, fields: F[]): F[] {
  const t = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
  const hits: { f: F; at: number; len: number }[] = [];
  for (const f of fields) {
    const phrases = [f.label.replace(/\s*\*$/, ''), f.brdName ?? '', f.key.replace(/([a-z])([A-Z])/g, '$1 $2')]
      .map((p) => p.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim())
      .filter((p) => p.length >= 3);
    let at = -1;
    let len = 0;
    for (const p of phrases) {
      const i = t.indexOf(` ${p} `);
      if (i >= 0 && (at < 0 || i < at || (i === at && p.length > len))) {
        at = i;
        len = p.length;
      }
    }
    if (at >= 0) hits.push({ f, at, len });
  }
  // A longer phrase at the same place wins ("Referral Code" over "Referral").
  hits.sort((a, b) => a.at - b.at || b.len - a.len);
  const out: F[] = [];
  const covered: [number, number][] = [];
  for (const h of hits) {
    if (covered.some(([s, e]) => h.at >= s && h.at < e)) continue;
    covered.push([h.at, h.at + h.len + 1]);
    out.push(h.f);
  }
  return out;
}

/** "Full Name: Asha Patel\nEmail: asha@example.com" → { "Full Name": "Asha Patel", Email: "asha@example.com" }. */
export function parseTestData(text: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!text) return out;
  for (const line of text.split(/\r?\n|;\s*/)) {
    const m = /^\s*([^:=]{1,40}?)\s*[:=]\s*(.*?)\s*$/.exec(line);
    if (m?.[1] && m[2] !== undefined && m[2] !== '') out[m[1].trim()] = m[2];
  }
  return out;
}

/** Quoted texts in a sentence (straight or curly quotes, at least 4 characters). */
export function quotedTexts(text: string | null): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const m of text.matchAll(/(?<![=\w])["“]([^"“”]{4,}?)["”]/g)) {
    const q = m[1]?.trim();
    if (q) out.push(q);
  }
  return out;
}

/** Same message? Whitespace, case and surrounding quotes ignored; words and numbers must match. */
export function sameMessage(a: string, b: string): boolean {
  const n = (s: string) => s.replace(/["“”]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  return n(a) === n(b);
}

/** A relative date in test data ("yesterday", "today + 61 days", "a date 5 days ahead") → "today+61d", or null. */
export function relativeDate(text: string): string | null {
  const t = text.toLowerCase();
  if (/\byesterday\b/.test(t)) return 'today-1d';
  if (/\btomorrow\b/.test(t)) return 'today+1d';
  const plus = /(?:today\s*\+\s*|\b)(\d{1,3})\s*days?\s*(?:ahead|from today|later)?/.exec(t);
  if (plus?.[1] && /today|ahead|from today|later/.test(t)) return `today+${plus[1]}d`;
  const minus = /today\s*-\s*(\d{1,3})\s*days?/.exec(t) ?? /(\d{1,3})\s*days?\s*ago/.exec(t);
  if (minus?.[1]) return `today-${minus[1]}d`;
  return null;
}
