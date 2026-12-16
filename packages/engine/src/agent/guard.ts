/**
 * Step guard: a test case step that says to leave a field alone ("Leave the consent checkbox unticked",
 * "Leave Full name empty", "Do not tick the newsletter box") protects that field for the whole job.
 * A tool call that would change it is blocked before it reaches the browser, and the model is told why.
 * A small model tends to "help" by filling everything; without this, it can turn a correct page into a
 * false "fail" (or a false "pass").
 *
 * Everything here is deterministic: the step text names the field, the page snapshot resolves it.
 */

export interface HandsOffRule {
  /** 1-based step number. */
  step: number;
  /** The step as written. */
  text: string;
  /** The part that names the field, e.g. "consent checkbox". */
  phrase: string;
  /** Roles the field may have (from the phrase or the state it must keep). */
  roles: string[];
}

/** An element of an accessibility snapshot line: `- checkbox "I agree" [required] [ref=e52]`. */
export interface SnapshotElement {
  ref: string;
  role: string;
  name: string;
  /** Text after the element (`- generic [ref=e53]: I agree ...`), e.g. a label. */
  text: string;
}

export interface ProtectedField {
  rule: HandsOffRule;
  role: string;
  name: string;
}

const FIELD_ROLES = ['textbox', 'searchbox', 'spinbutton', 'combobox', 'listbox', 'checkbox', 'radio', 'switch', 'slider'];
const TEXT_ROLES = ['textbox', 'searchbox', 'spinbutton', 'combobox'];
const TICK_ROLES = ['checkbox', 'switch'];
const CHOICE_ROLES = ['combobox', 'listbox', 'radio', 'checkbox'];

/** What the field must stay as → the roles it can have. */
const STATE_ROLES: [RegExp, string[]][] = [
  [/^un(ticked|checked)$/i, TICK_ROLES],
  [/^(unselected|deselected)$/i, CHOICE_ROLES],
  [/^(empty|blank|cleared)$/i, TEXT_ROLES],
  [/^(tick|check)/i, TICK_ROLES],
  [/^select/i, CHOICE_ROLES],
  [/^(fill|enter|type)/i, TEXT_ROLES],
];

const LEAVE: RegExp[] = [
  /\b(?:leave|keep)\s+(?:the\s+)?(.+?)\s+(unticked|unchecked|untouched|empty|blank|unselected|deselected|unchanged|cleared|as it is)\b/i,
  /\b(?:do\s+not|don't|without)\s+(tick(?:ing)?|check(?:ing)?|select(?:ing)?|fill(?:ing)?(?:\s+in)?|enter(?:ing)?|typ(?:e|ing)\s+in(?:to)?|touch(?:ing)?)\s+(?:the\s+|any\s+)?(.+?)(?=[.,;:]|$)/i,
];

/** Words that say which kind of field, mapped to roles. */
const ROLE_WORDS: Record<string, string[]> = {
  checkbox: TICK_ROLES,
  dropdown: ['combobox', 'listbox'],
  combobox: ['combobox'],
  select: ['combobox', 'listbox'],
  radio: ['radio'],
  textbox: TEXT_ROLES,
  textarea: ['textbox'],
};

const STOP = new Set(['the', 'a', 'an', 'field', 'fields', 'box', 'input', 'value', 'values', 'any', 'all', 'every', 'of', 'this', 'that', 'it', 'its', 'option', 'options', 'button', 'in', 'on', 'for', 'with', 'and', 'or', 'to', 'form']);

function normPhrase(s: string): string {
  return s
    .replace(/\b(check|tick)[\s-]?box(es)?\b/gi, 'checkbox')
    .replace(/\bdrop[\s-]?down\b/gi, 'dropdown')
    .replace(/\btext[\s-]?(box|area)\b/gi, 'textbox')
    .replace(/["“”'‘’`]/g, '');
}

function words(s: string): string[] {
  return s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w));
}

/** Steps that say to leave a field alone. */
export function handsOffSteps(steps: string[]): HandsOffRule[] {
  const out: HandsOffRule[] = [];
  steps.forEach((text, i) => {
    let phrase: string | null = null;
    let state = '';
    const a = LEAVE[0]?.exec(text);
    if (a?.[1] && a[2]) {
      phrase = a[1];
      state = a[2];
    } else {
      const b = LEAVE[1]?.exec(text);
      if (b?.[1] && b[2]) {
        phrase = b[2];
        state = b[1];
      }
    }
    if (!phrase) return;
    phrase = normPhrase(phrase).trim();
    const named = words(phrase).flatMap((w) => ROLE_WORDS[w] ?? []);
    const implied = STATE_ROLES.find(([re]) => re.test(state.replace(/\s+/g, '')))?.[1];
    const roles = [...new Set(named.length ? named : (implied ?? FIELD_ROLES))];
    out.push({ step: i + 1, text, phrase, roles });
  });
  return out;
}

const LINE = /^\s*[-+]?\s*-\s+([a-z]+)(?:\s+"((?:[^"\\]|\\.)*)")?[^\n]*?\[ref=([A-Za-z0-9]+)\]([^\n]*)$/;
/** After the ref: more `[...]` markers, then optionally `: text`. */
const TAIL = /^(?:\s*\[[^\]]*\])*\s*:\s*(.*)$/;

/** The elements of a snapshot (or snapshot diff) text. */
export function snapshotElements(text: string): SnapshotElement[] {
  const out: SnapshotElement[] = [];
  for (const line of text.split('\n')) {
    const m = LINE.exec(line);
    if (!m?.[1] || !m[3]) continue;
    const tail = TAIL.exec(m[4] ?? '')?.[1] ?? '';
    out.push({ role: m[1], name: (m[2] ?? '').replace(/\\"/g, '"'), ref: m[3], text: tail.replace(/^"|"$/g, '').trim() });
  }
  return out;
}

/**
 * The fields of the page the rules protect. A rule that names its field by words protects the fields
 * whose name has all those words; a rule that names only a kind ("the checkbox", "all fields")
 * protects every field of that kind; a known kind plus words that match no name ("the consent
 * checkbox", "without ticking the consent box") protects the only field of that kind, if there is
 * just one. A rule that resolves to nothing protects
 * nothing (the prompt still states it).
 */
export function resolveHandsOff(rules: HandsOffRule[], snapshot: string): ProtectedField[] {
  const fields = snapshotElements(snapshot).filter((e) => FIELD_ROLES.includes(e.role));
  const out: ProtectedField[] = [];
  for (const rule of rules) {
    const candidates = fields.filter((f) => rule.roles.includes(f.role));
    const sig = words(rule.phrase).filter((w) => !STOP.has(w) && !ROLE_WORDS[w]);
    let hit: SnapshotElement[];
    if (!sig.length) hit = candidates;
    else {
      hit = candidates.filter((f) => {
        const name = new Set(words(f.name));
        return sig.every((w) => name.has(w));
      });
      // The kind is known (named, or implied by "unticked", "ticking", ...) and only one field has it.
      const kindKnown = rule.roles.length < FIELD_ROLES.length;
      if (!hit.length && kindKnown && candidates.length === 1) hit = candidates;
    }
    for (const f of hit) out.push({ rule, role: f.role, name: f.name });
  }
  return out;
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** The latest snapshot line for a ref in the job's results. */
function findElement(ref: string, corpus: string[]): SnapshotElement | null {
  for (let i = corpus.length - 1; i >= 0; i--) {
    const text = corpus[i] ?? '';
    if (!text.includes(`[ref=${ref}]`)) continue;
    const el = snapshotElements(text).find((e) => e.ref === ref);
    if (el) return el;
  }
  return null;
}

/**
 * How many page actions the steps ask for: steps that start with an action verb (click, enter, type,
 * fill, select, tick, submit, press, refresh, ...). Not counted: opening the page (already open when
 * the job starts), opening a dropdown (its options are in the snapshot), looking/checking steps, and
 * steps that say to leave a field alone (they start with "leave", "keep" or "do not"). An agent that
 * made fewer actions skipped steps.
 */
export function actionStepCount(steps: string[]): number {
  const ACTION = /^\s*(?:\d+[.)]\s*)?(click|tap|press|enter|type|fill|select|choose|tick|untick|uncheck|submit|refresh|reload|clear|change|toggle|upload|hover|go\s+back|navigate\s+back)\b/i;
  return steps.filter((s) => ACTION.test(s)).length;
}

/**
 * Texts the expected result quotes as what must be seen ("Please enter ..." is displayed). Skipped when
 * the expected result is negated ("no error ... is shown", "... is not displayed"), and for short
 * quoted values such as attribute values (aria-invalid="true").
 */
export function expectedQuotes(expected: string | null): string[] {
  if (!expected) return [];
  if (/\b(not|no|never|without|disappears?|hidden|gone|isn't|aren't|doesn't|don't)\b/i.test(expected)) return [];
  const out: string[] = [];
  for (const m of expected.matchAll(/(?<![=\w])["“]([^"“”]{6,}?)["”]/g)) {
    const q = m[1]?.trim();
    if (q && /[a-z]/i.test(q)) out.push(q);
  }
  return out;
}

const CHANGING = new Set(['browser_click', 'browser_type', 'browser_select_option', 'browser_fill_form']);

/**
 * The reason to block a tool call that would change a protected field, or null. A click on the field's
 * label (an element whose text is the field's name) counts too: it ticks the box just the same.
 */
export function handsOffConflict(tool: string, args: Record<string, unknown>, corpus: string[], fields: ProtectedField[]): string | null {
  if (!fields.length || !CHANGING.has(tool)) return null;
  const targets: string[] = [];
  if (typeof args.target === 'string') targets.push(args.target);
  if (Array.isArray(args.fields)) for (const f of args.fields) if (f && typeof (f as { target?: unknown }).target === 'string') targets.push((f as { target: string }).target);
  for (const t of targets) {
    const el = findElement(t, corpus);
    if (!el) continue;
    const hit = fields.find(
      (p) => (el.role === p.role && norm(el.name) === norm(p.name)) || (p.name && (norm(el.name) === norm(p.name) || norm(el.text) === norm(p.name))),
    );
    if (hit) {
      return (
        `Not run: step ${hit.rule.step} says "${hit.rule.text}", so ${hit.role} "${hit.name}" must not be changed. ` +
        'Leave it as it is and continue with the other steps.'
      );
    }
  }
  return null;
}
