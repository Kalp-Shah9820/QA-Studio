/**
 * Locator ranking (spec §9 rule 4): getByRole > getByLabel > [name] > stable data-* > CSS.
 * No nth-child, no hashed classes, no #id starting with a digit. Pure functions, unit-tested.
 */

export type LocatorStrategy = 'role' | 'label' | 'name' | 'data' | 'css';

/** A candidate as measured in the page by the in-page helper. */
export interface RawCandidate {
  strategy: LocatorStrategy;
  role?: string;
  name?: string;
  selector?: string;
  attribute?: string;
  value?: string;
  id?: string;
  className?: string;
  /** Elements matching in the page when measured (-1: invalid selector). */
  count: number;
}

export interface Locator {
  strategy: LocatorStrategy;
  /** Playwright expression on `page`, e.g. getByRole('textbox', { name: 'Email', exact: true }). */
  playwright: string;
  role?: string;
  name?: string;
  selector?: string;
  count: number;
  unique: boolean;
}

export interface RankedLocators {
  /** Accepted locators, best first. */
  locators: Locator[];
  /** First unique locator, or null. */
  best: Locator | null;
  rejected: { locator: string; reason: string }[];
}

/**
 * Generated-looking tokens: 5+ digits in a row, a 6+ char hex run mixing letters and digits,
 * CSS-in-JS prefixes, or a final segment of 5+ alphanumerics with digits mixed into letters.
 */
export function looksHashed(token: string): boolean {
  if (/\d{5,}/.test(token)) return true;
  if (/(?:^|[^0-9a-z])(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{6,}(?:$|[^0-9a-z])/i.test(token)) return true;
  if (/^(?:css|sc|jsx|emotion|svelte|tw)-[a-z0-9]{4,}$/i.test(token)) return true;
  // CSS-module style suffix after a separator, digits mixed into letters: "Button_root__a1B2c".
  if (/[_-](?=[a-z0-9]*\d[a-z])[a-z0-9]{5,}$/i.test(token)) return true;
  return false;
}

/** Classes that describe state, not identity. */
export function isStateClass(c: string): boolean {
  return /--|^(is|has)-|^(active|current|selected|open|opened|closed|hidden|visible|invalid|valid|error|disabled|done|complete|appear|focus|focused|loading|playing|paused)$/i.test(
    c,
  );
}

const q = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

function expression(c: RawCandidate): string {
  switch (c.strategy) {
    case 'role':
      return `getByRole(${q(c.role ?? '')}, { name: ${q(c.name ?? '')}, exact: true })`;
    case 'label':
      return `getByLabel(${q(c.name ?? '')}, { exact: true })`;
    default:
      return `locator(${q(c.selector ?? '')})`;
  }
}

const ORDER: Record<LocatorStrategy, number> = { role: 0, label: 1, name: 2, data: 3, css: 4 };

function rejectReason(c: RawCandidate): string | null {
  if (c.count < 0) return 'invalid selector';
  if (c.count === 0) return 'matches nothing';
  if ((c.selector ?? '').includes('nth-')) return 'positional selector';
  if (c.strategy === 'data') {
    if (c.attribute === 'data-qa-ref') return 'discovery-only attribute';
    if (c.value !== undefined && looksHashed(c.value)) return 'hashed data value';
  }
  if (c.strategy === 'name' && c.selector && looksHashed(c.selector.replace(/^[a-z]+\[name="|"\].*$/g, ''))) {
    return 'hashed name';
  }
  if (c.strategy === 'css') {
    if (c.id !== undefined) {
      if (/^\d/.test(c.id)) return '#id starts with a digit';
      if (looksHashed(c.id)) return 'hashed id';
    }
    if (c.className !== undefined) {
      if (looksHashed(c.className)) return 'hashed class';
      if (isStateClass(c.className)) return 'state class';
    }
  }
  return null;
}

/** Filter and order raw candidates. Within a strategy, unique ones first; js-* hooks before other classes. */
export function rankLocators(raw: RawCandidate[]): RankedLocators {
  const rejected: RankedLocators['rejected'] = [];
  const accepted: (Locator & { tie: number; idx: number })[] = [];
  const seen = new Set<string>();
  raw.forEach((c, idx) => {
    const playwright = expression(c);
    if (seen.has(playwright)) return;
    seen.add(playwright);
    const reason = rejectReason(c);
    if (reason) {
      rejected.push({ locator: playwright, reason });
      return;
    }
    const tie = c.strategy === 'css' ? (c.className?.startsWith('js-') ? 0 : c.id !== undefined ? 1 : 2) : 0;
    accepted.push({
      strategy: c.strategy,
      playwright,
      ...(c.role !== undefined ? { role: c.role } : {}),
      ...(c.name !== undefined ? { name: c.name } : {}),
      ...(c.selector !== undefined ? { selector: c.selector } : {}),
      count: c.count,
      unique: c.count === 1,
      tie,
      idx,
    });
  });
  accepted.sort(
    (a, b) =>
      ORDER[a.strategy] - ORDER[b.strategy] ||
      Number(b.unique) - Number(a.unique) ||
      a.tie - b.tie ||
      a.idx - b.idx,
  );
  const locators: Locator[] = accepted.map(({ tie: _t, idx: _i, ...l }) => l);
  return { locators, best: locators.find((l) => l.unique) ?? null, rejected };
}
