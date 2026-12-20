/**
 * Test values for discovery: one valid value per field and the invalid values that probe each rule.
 * Pure functions (unit-tested). Values are generic placeholders, never real personal data.
 */

export interface FieldFacts {
  key: string;
  label: string;
  /** input type ("text", "email", "number", "date", "checkbox", "radio") or tag ("select", "textarea"). */
  type: string;
  pattern: string | null;
  minLength: number | null;
  maxLength: number | null;
  min: string | null;
  max: string | null;
  autocomplete: string | null;
  inputMode: string | null;
  options?: { value: string; label: string; disabled?: boolean }[] | null;
  /** Visible help texts linked to the field (aria-describedby). */
  hints?: string[];
}

export interface ValueChoice {
  value: string;
  /** Where the value came from: a heuristic name, "pattern", "options", "hint", "range". */
  source: string;
  /** Whether the value meets every constraint the page declares. */
  fits: boolean;
}

export type InvalidRule = 'pattern' | 'type' | 'minLength' | 'maxLength' | 'min' | 'max';

export interface InvalidProbe {
  rule: InvalidRule;
  value: string;
}

/** HTML `pattern` semantics: the whole value must match; browsers compile with the `v` flag. */
export function patternMatches(pattern: string, value: string): boolean {
  for (const flags of ['v', 'u']) {
    try {
      return new RegExp(`^(?:${pattern})$`, flags).test(value);
    } catch {
      /* try the next flag set */
    }
  }
  return true; // an invalid pattern is ignored by browsers
}

// ---------------- pattern → example value ----------------

const DIGITS = '0123456789';
const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const UPPER = LOWER.toUpperCase();
const WORD = `${UPPER}${LOWER}${DIGITS}_`;

class PatternGen {
  private i = 0;
  constructor(private readonly src: string) {}

  run(): string {
    const out = this.alt();
    if (this.i < this.src.length) throw new Error(`Unexpected "${this.src[this.i]}" at ${this.i}`);
    return out;
  }

  private peek(): string | undefined {
    return this.src[this.i];
  }

  private alt(): string {
    const first = this.seq();
    // Pick the first alternative; skip the rest.
    while (this.peek() === '|') {
      this.i += 1;
      this.seq();
    }
    return first;
  }

  private seq(): string {
    let out = '';
    while (this.i < this.src.length && this.peek() !== '|' && this.peek() !== ')') {
      const atom = this.atom();
      out += this.quantified(atom);
    }
    return out;
  }

  /** Returns a generator for one occurrence of the atom. */
  private atom(): () => string {
    const c = this.src[this.i++];
    if (c === '(') {
      if (this.peek() === '?') {
        this.i += 1;
        if (this.peek() === ':') this.i += 1;
        else if (this.peek() === '<') {
          while (this.i < this.src.length && this.src[this.i] !== '>') this.i += 1;
          this.i += 1;
        } else throw new Error('Lookarounds are not supported');
      }
      const inner = this.alt();
      if (this.src[this.i++] !== ')') throw new Error('Unclosed group');
      return () => inner;
    }
    if (c === '[') {
      const set = this.charClass();
      return () => set;
    }
    if (c === '\\') {
      const set = this.escape(false);
      return () => set.charAt(0);
    }
    if (c === '.') return () => 'a';
    if (c === '^' || c === '$') return () => '';
    return () => c ?? '';
  }

  private escape(inClass: boolean): string {
    const e = this.src[this.i++] ?? '';
    switch (e) {
      case 'd':
        return DIGITS;
      case 'w':
        return WORD;
      case 's':
        return ' ';
      case 'D':
        return 'a';
      case 'W':
        return '-';
      case 'S':
        return 'a';
      case 'b':
        return inClass ? '\b' : '';
      default:
        return e;
    }
  }

  /** A character class; returns the first allowed character (as a 1-char string). */
  private charClass(): string {
    let negate = false;
    if (this.peek() === '^') {
      negate = true;
      this.i += 1;
    }
    const allowed: string[] = [];
    let first = true;
    while (this.i < this.src.length && (this.peek() !== ']' || first)) {
      first = false;
      let ch = this.src[this.i++] ?? '';
      let set = ch;
      if (ch === '\\') {
        set = this.escape(true);
        ch = set.length === 1 ? set : '';
      }
      if (ch && this.peek() === '-' && this.src[this.i + 1] !== ']' && this.src[this.i + 1] !== undefined) {
        this.i += 1;
        let to = this.src[this.i++] ?? '';
        if (to === '\\') to = this.escape(true).charAt(0);
        const a = ch.codePointAt(0) ?? 0;
        const b = to.codePointAt(0) ?? a;
        for (let cp = a; cp <= b && cp - a < 200; cp++) allowed.push(String.fromCodePoint(cp));
      } else {
        for (const x of set) allowed.push(x);
      }
    }
    if (this.src[this.i++] !== ']') throw new Error('Unclosed character class');
    if (!negate) return allowed[0] ?? '';
    const pool = `${LOWER}${UPPER}${DIGITS} -_.`;
    for (const x of pool) if (!allowed.includes(x)) return x;
    return '';
  }

  private quantified(atom: () => string): string {
    const q = this.peek();
    let min = 1;
    let max = 1;
    if (q === '*') {
      min = 0;
      max = Infinity;
      this.i += 1;
    } else if (q === '+') {
      min = 1;
      max = Infinity;
      this.i += 1;
    } else if (q === '?') {
      min = 0;
      max = 1;
      this.i += 1;
    } else if (q === '{') {
      const m = /^\{(\d+)(,(\d*))?\}/.exec(this.src.slice(this.i));
      if (m) {
        min = Number(m[1]);
        max = m[2] === undefined ? min : m[3] ? Number(m[3]) : Infinity;
        this.i += m[0].length;
      }
    }
    // Lazy marker after any quantifier ("*?", "+?", "??", "{2,4}?"). `q` is the quantifier's first character.
    if (this.peek() === '?' && q !== undefined && '*+?{'.includes(q)) this.i += 1;
    // Optional parts are left out; repeated parts appear once (or the minimum).
    const count = q === '?' ? 0 : Math.max(min, max === Infinity ? Math.max(min, 1) : min);
    let out = '';
    for (let k = 0; k < count; k++) out += atom();
    return out;
  }
}

/** A short value that matches `pattern`, or null when the pattern is too complex. */
export function generateFromPattern(pattern: string): string | null {
  try {
    const v = new PatternGen(pattern).run();
    return patternMatches(pattern, v) ? v : null;
  } catch {
    return null;
  }
}

// ---------------- constraints ----------------

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** The local calendar day of `d` (what a date input shows as "today"), not the UTC day. */
export function localIsoDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * The day discovery ran, as the page saw it: the local calendar day of the evidence timestamp (which is UTC).
 * Discovery fills dates with the local day, so relative dates must be counted from it, not from the UTC day.
 */
export function discoveryDay(generatedAt: string): string {
  return localIsoDate(new Date(generatedAt));
}

export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
  t.setUTCDate(t.getUTCDate() + days);
  return isoDate(t);
}

const TEXT_TYPES = new Set(['text', 'email', 'tel', 'url', 'search', 'password', 'textarea', '']);

export function isTextLike(type: string): boolean {
  return TEXT_TYPES.has(type);
}

/** Whether `value` meets the field's declared constraints (what the browser would accept). */
export function satisfies(f: FieldFacts, value: string): boolean {
  if (f.type === 'number') {
    const n = Number(value);
    if (value.trim() === '' || !Number.isFinite(n)) return false;
    if (f.min !== null && f.min !== '' && n < Number(f.min)) return false;
    if (f.max !== null && f.max !== '' && n > Number(f.max)) return false;
    return true;
  }
  if (f.type === 'date') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    if (f.min && value < f.min) return false;
    if (f.max && value > f.max) return false;
    return true;
  }
  if (f.pattern && !patternMatches(f.pattern, value)) return false;
  if (f.minLength !== null && value.length < f.minLength) return false;
  if (f.maxLength !== null && value.length > f.maxLength) return false;
  if (f.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return false;
  return true;
}

// ---------------- valid values ----------------

interface Rule {
  test: RegExp;
  value: string;
  source: string;
}

/** Order matters: the first rule whose test matches "key label autocomplete type" wins. */
const RULES: Rule[] = [
  { test: /\bemail\b|e-mail|e_mail|\bmail\b/, value: 'qa.discovery@example.com', source: 'email' },
  { test: /\btel\b|mobile|phone|contact number|cell/, value: '9876543210', source: 'phone' },
  { test: /first.?name|given.?name|fname/, value: 'Asha', source: 'first-name' },
  { test: /last.?name|surname|family.?name|lname/, value: 'Patel', source: 'last-name' },
  { test: /pin.?code|zip|postal|post.?code|\bpin\b/, value: '560001', source: 'postal-code' },
  { test: /address.?line.?2|address2|line.?2|apartment|landmark/, value: 'Near City Park', source: 'address-line-2' },
  { test: /address|street|line.?1/, value: '12 Lake View Road', source: 'address' },
  { test: /\bcity\b|\btown\b/, value: 'Bengaluru', source: 'city' },
  { test: /full.?name|\bname\b|your name/, value: 'Asha Patel', source: 'name' },
  {
    test: /message|comment|details|description|enquiry|query|feedback|textarea/,
    value: 'This is a QA Studio discovery test. Please ignore this message.',
    source: 'message',
  },
  { test: /subject|title|topic/, value: 'Discovery test', source: 'subject' },
];

function haystack(f: FieldFacts): string {
  return `${f.key.replace(/^\.\//, '').replace(/([a-z])([A-Z])/g, '$1 $2')} ${f.label} ${f.autocomplete ?? ''} ${
    f.type
  }`.toLowerCase();
}

export function isCaptcha(f: FieldFacts): boolean {
  return /captcha|security code|verification code|characters (shown|you see)|code shown/.test(haystack(f));
}

export function isOtp(f: FieldFacts): boolean {
  return f.autocomplete === 'one-time-code' || /\botp\b|one.?time|6-digit code|verification code/.test(haystack(f));
}

/** A captcha answer printed in the field's help text ("Code: 7K3QX"). */
export function captchaFromHints(f: FieldFacts): string | null {
  for (const hint of f.hints ?? []) {
    const tokens = hint.match(/\b[A-Z0-9]{4,8}\b/g) ?? [];
    for (const t of tokens.reverse()) {
      if (!/[A-Z]/.test(t) && !/\d/.test(t)) continue;
      if (f.pattern && !patternMatches(f.pattern, t)) continue;
      if (f.maxLength !== null && t.length > f.maxLength) continue;
      return t;
    }
  }
  return null;
}

function fit(f: FieldFacts, value: string, source: string): ValueChoice {
  let v = value;
  if (f.pattern && !patternMatches(f.pattern, v)) {
    const g = generateFromPattern(f.pattern);
    if (g !== null) {
      v = g;
      source = 'pattern';
    }
  }
  if (f.minLength !== null && v.length < f.minLength && !f.pattern) {
    while (v.length < f.minLength) v += ' test';
  }
  if (f.maxLength !== null && v.length > f.maxLength) v = v.slice(0, f.maxLength).trimEnd();
  return { value: v, source, fits: satisfies(f, v) };
}

/** One valid value for a field, or null for fields that take no typed value (checkbox, radio). */
export function validValue(f: FieldFacts, today: Date = new Date()): ValueChoice | null {
  if (f.type === 'checkbox') return { value: 'checked', source: 'checkbox', fits: true };
  if (f.type === 'select' || f.type === 'radio' || f.type === 'select-one') {
    const opt = (f.options ?? []).find((o) => o.value !== '' && !o.disabled);
    return opt ? { value: opt.value, source: 'options', fits: true } : null;
  }
  if (f.type === 'number') {
    const min = f.min !== null && f.min !== '' ? Number(f.min) : null;
    const max = f.max !== null && f.max !== '' ? Number(f.max) : null;
    let n = 2500;
    if (min !== null && n < min) n = min;
    if (max !== null && n > max) n = max;
    return { value: String(n), source: 'range', fits: satisfies(f, String(n)) };
  }
  if (f.type === 'date') {
    const v = f.min || addDays(localIsoDate(today), 7);
    return { value: v, source: 'range', fits: satisfies(f, v) };
  }
  if (isCaptcha(f)) {
    const c = captchaFromHints(f);
    if (c) return { value: c, source: 'hint', fits: satisfies(f, c) };
  }
  const hay = haystack(f);
  for (const r of RULES) if (r.test.test(hay)) return fit(f, r.value, r.source);
  if (f.type === 'textarea') return fit(f, RULES.find((r) => r.source === 'message')?.value ?? 'Test', 'message');
  if (f.pattern) {
    const g = generateFromPattern(f.pattern);
    if (g !== null) return fit(f, g, 'pattern');
  }
  return fit(f, 'Discovery test', 'default');
}

/** A value with the right format that is not `avoid` (e.g. a wrong captcha or OTP). */
export function wrongButWellFormed(f: FieldFacts, avoid: string): string | null {
  const pool = ['123456', '111111', '999999', 'AAAAA', 'ZZZZZ', 'ABCDE', 'A1B2C', '12345', 'QQQQQ'];
  const gen = f.pattern ? generateFromPattern(f.pattern) : null;
  if (gen) pool.push(gen);
  for (const v of pool) {
    if (v === avoid) continue;
    if (f.maxLength !== null && v.length > f.maxLength) continue;
    if (f.minLength !== null && v.length < f.minLength) continue;
    if (f.pattern && !patternMatches(f.pattern, v)) continue;
    return v;
  }
  return null;
}

// ---------------- invalid probes ----------------

const PATTERN_BREAKERS: Record<string, string[]> = {
  email: ['qa.discovery@', 'qa.discovery', 'a@b'],
  phone: ['12345', '0123456789', 'abcdefghij'],
  default: ['123', '!!!', 'abc', '12', 'ab-12', '#####', 'a', '0'],
};

function breakPattern(f: FieldFacts, kind: string): string | null {
  const list = [...(PATTERN_BREAKERS[kind] ?? []), ...(PATTERN_BREAKERS.default ?? [])];
  const pattern = f.pattern ?? '';
  const ok = (v: string) =>
    !patternMatches(pattern, v) && (f.maxLength === null || v.length <= f.maxLength);
  const inRange = list.find((v) => ok(v) && (f.minLength === null || v.length >= f.minLength));
  return inRange ?? list.find(ok) ?? null;
}

/** Invalid values to type, one per declared rule. `valid` is the field's valid value, if any. */
export function invalidProbes(f: FieldFacts, valid: string | null): InvalidProbe[] {
  const out: InvalidProbe[] = [];
  if (f.type === 'number') {
    if (f.min !== null && f.min !== '' && Number.isFinite(Number(f.min))) out.push({ rule: 'min', value: String(Number(f.min) - 1) });
    if (f.max !== null && f.max !== '' && Number.isFinite(Number(f.max))) out.push({ rule: 'max', value: String(Number(f.max) + 1) });
    return out;
  }
  if (f.type === 'date') {
    if (f.min) out.push({ rule: 'min', value: addDays(f.min, -1) });
    if (f.max) out.push({ rule: 'max', value: addDays(f.max, 1) });
    return out;
  }
  if (!isTextLike(f.type)) return out;
  const hay = haystack(f);
  const kind = /email/.test(hay) || f.type === 'email' ? 'email' : /\btel\b|mobile|phone/.test(hay) || f.type === 'tel' ? 'phone' : 'default';
  if (f.pattern) {
    const v = breakPattern(f, kind);
    if (v) out.push({ rule: 'pattern', value: v });
  } else if (f.type === 'email') {
    out.push({ rule: 'type', value: 'qa.discovery@' });
  }
  if (f.minLength !== null && f.minLength > 1 && valid) {
    const v = valid.slice(0, f.minLength - 1);
    if (v.trim() && !out.some((p) => p.value === v)) out.push({ rule: 'minLength', value: v });
  }
  if (f.maxLength !== null && f.maxLength > 0) {
    const base = valid && valid.length ? valid : 'x';
    let v = base;
    while (v.length < f.maxLength + 5) v += base;
    out.push({ rule: 'maxLength', value: v.slice(0, f.maxLength + 5) });
  }
  return out;
}
