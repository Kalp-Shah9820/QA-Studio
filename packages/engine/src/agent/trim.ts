/**
 * Snapshot trimming (spec §4 guardrails): before a tool result goes to the model, the accessibility
 * snapshot is cut to the region that matters (the form or component root found by deterministic
 * discovery) and every part is capped in length. The text the model sees is also what the
 * "no invented facts" check compares the final answer against.
 */
import { splitSections } from '../mcp/result.js';

export interface TrimOptions {
  /** Snapshot lines that start the relevant region, e.g. `form "Contact us"`. First match wins. */
  anchors: string[];
  /** Cap for a snapshot, in characters. */
  maxSnapshotChars: number;
  /** Cap for a "Snapshot changes" diff and for result text, in characters. */
  maxPartChars: number;
}

export const DEFAULT_TRIM: TrimOptions = { anchors: [], maxSnapshotChars: 6000, maxPartChars: 2500 };

function indentOf(line: string): number {
  return /^\s*/.exec(line)?.[0].length ?? 0;
}

/** Cut text at a line boundary to at most `max` characters, saying how much was left out. */
export function capLines(text: string, max: number): string {
  if (text.length <= max) return text;
  const lines = text.split('\n');
  const out: string[] = [];
  let size = 0;
  for (const line of lines) {
    if (size + line.length + 1 > max) break;
    out.push(line);
    size += line.length + 1;
  }
  return `${out.join('\n')}\n... [${lines.length - out.length} more lines cut; take a snapshot of a smaller part if needed]`;
}

/**
 * The subtree of a YAML accessibility snapshot that starts at the first line matching an anchor
 * (e.g. `- form "Contact us" [ref=e32]:`), else the `main` landmark, else the whole snapshot; capped.
 */
export function trimSnapshot(yaml: string, opts: Pick<TrimOptions, 'anchors' | 'maxSnapshotChars'>): string {
  const lines = yaml.replace(/\r\n?/g, '\n').split('\n');
  const find = (test: (body: string) => boolean) => lines.findIndex((l) => test(l.trim().replace(/^- /, '')));
  let start = -1;
  for (const a of opts.anchors) {
    start = find((b) => b.startsWith(a));
    if (start >= 0) break;
  }
  if (start < 0) start = find((b) => /^main\b/.test(b));
  let region = lines;
  if (start >= 0) {
    const base = indentOf(lines[start] ?? '');
    let end = start + 1;
    while (end < lines.length && (lines[end]?.trim() === '' || indentOf(lines[end] ?? '') > base)) end++;
    region = lines.slice(start, end);
    const base2 = indentOf(region[0] ?? '');
    region = region.map((l) => l.slice(Math.min(base2, indentOf(l))));
  }
  return capLines(region.join('\n').trim(), opts.maxSnapshotChars);
}

export interface ShapeInput {
  tool: string;
  text: string;
  /** Reads a snapshot file the MCP linked as `[Snapshot](path)`; null when it cannot be read. */
  readSnapshot: (relPath: string) => Promise<string | null>;
  /** Whether this result should carry the (trimmed) full snapshot. Default: snapshot and navigate calls,
   *  or any result without a "Snapshot changes" diff. */
  fullSnapshot?: boolean;
}

/**
 * The text a tool result is turned into for the model: page URL and title, the result or error, the
 * snapshot changes, and the trimmed snapshot where it helps. Code and file links are dropped.
 */
export async function shapeResult(input: ShapeInput, opts: TrimOptions): Promise<string> {
  const sections = splitSections(input.text);
  const out: string[] = [];
  const get = (prefix: string) => Object.entries(sections).find(([k]) => k === prefix || k.startsWith(`${prefix} `));
  const page = get('Page')?.[1];
  if (page) out.push(page.split('\n').filter((l) => /Page (URL|Title)/.test(l)).join('\n'));
  const error = get('Error')?.[1];
  if (error) out.push(`Error: ${capLines(error, opts.maxPartChars)}`);
  const result = get('Result')?.[1];
  if (result) out.push(`Result:\n${capLines(result, opts.maxPartChars)}`);
  const modal = get('Modal state')?.[1];
  if (modal) out.push(`Modal state:\n${capLines(modal, 600)}`);
  const changes = get('Snapshot changes since')?.[1];
  if (changes) {
    const body = changes.replace(/^```diff\n?/, '').replace(/\n?```$/, '');
    out.push(`Page changes (+ added, - removed):\n${capLines(body, opts.maxPartChars)}`);
  }
  const wantFull = input.fullSnapshot ?? (input.tool === 'browser_snapshot' || input.tool === 'browser_navigate' || !changes);
  const snap = Object.entries(sections).find(([k]) => /^Snapshot( r\d+)?$/.test(k))?.[1];
  if (snap && wantFull) {
    const link = /\[Snapshot\]\(([^)]+)\)/.exec(snap)?.[1];
    const yaml = link ? await input.readSnapshot(link) : snap.replace(/^```yaml\n?/, '').replace(/\n?```$/, '');
    if (yaml) out.push(`Snapshot:\n${trimSnapshot(yaml, opts)}`);
  }
  if (!out.length) {
    // Nothing the model needs (e.g. only "Ran Playwright code"); unknown sections are passed on, capped.
    const other = Object.entries(sections)
      .filter(([k]) => k !== 'Ran Playwright code' && k !== 'Open tabs')
      .map(([k, v]) => (k ? `${k}:\n${v}` : v))
      .join('\n')
      .trim();
    out.push(other ? capLines(other, opts.maxPartChars) : 'Done.');
  }
  return out.join('\n\n');
}
