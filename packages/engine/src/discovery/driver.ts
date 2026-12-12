/**
 * Thin layer over an MCP session for discovery: runs the in-page helper (inpage.js) through
 * browser_evaluate, performs actions through MCP tools, takes screenshots, collects warnings.
 */
import { readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpToolError } from '../mcp/client.js';
import type { McpSession } from '../mcp/client.js';
import { rankLocators } from './locators.js';
import type { RawCandidate } from './locators.js';
import type { Located, Screenshot } from './types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const INPAGE = readFileSync(path.join(here, 'inpage.js'), 'utf8');
const NOT_INSTALLED = '__QA_NOT_INSTALLED__';

/** Errors that mean "the page navigated under us"; the call can be retried on the new page. */
const NAVIGATION_ERROR = /context was destroyed|navigat|frame was detached|Target (page, context or browser )?closed|Cannot find context|has been closed/i;

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function refSelector(ref: string): string {
  return `[data-qa-ref="${ref}"]`;
}

export function located(candidates: RawCandidate[] | undefined): Located {
  const r = rankLocators(candidates ?? []);
  return { locators: r.locators, best: r.best };
}

export class Driver {
  readonly screenshots: Screenshot[] = [];
  readonly warnings: string[] = [];
  readonly snapshots: string[] = [];
  private shotNames = new Set<string>();

  constructor(
    readonly session: McpSession,
    /** Folder that holds screenshots/ and snapshots/ (also the MCP's cwd). */
    readonly dir: string,
    /** Prefix for the paths this driver reports (e.g. "discovery/classic/"), so they are item-relative. */
    readonly prefix = '',
  ) {}

  phase(name: string, detail?: string): void {
    this.session.emit({ type: 'phase', name, ...(detail ? { detail } : {}) });
  }

  warn(message: string): void {
    this.warnings.push(message);
    this.session.emit({ type: 'warning', message });
  }

  /** Call a method of the in-page helper, installing it first if the page has none. */
  async qa<T>(method: string, ...args: unknown[]): Promise<T> {
    const call = `async () => window.__qa ? await window.__qa.run(${JSON.stringify(method)}, ${JSON.stringify(args)}) : ${JSON.stringify(NOT_INSTALLED)}`;
    for (let attempt = 0; ; attempt++) {
      try {
        let out = await this.session.evaluate<T | string>(call);
        if (out === NOT_INSTALLED) {
          await this.session.evaluate(`() => {\n${INPAGE}\nreturn true;\n}`);
          out = await this.session.evaluate<T | string>(call);
        }
        if (out === NOT_INSTALLED) throw new Error('The in-page helper could not be installed');
        return out as T;
      } catch (err) {
        if (attempt < 6 && err instanceof McpToolError && NAVIGATION_ERROR.test(err.text)) {
          await sleep(500);
          continue;
        }
        throw err;
      }
    }
  }

  async navigate(url: string): Promise<void> {
    await this.session.call('browser_navigate', { url });
  }

  async click(ref: string, element: string): Promise<void> {
    await this.session.call('browser_click', { element, target: refSelector(ref) });
  }

  async type(ref: string, text: string, element: string): Promise<void> {
    await this.session.call('browser_type', { element, target: refSelector(ref), text });
  }

  async select(ref: string, value: string, element: string): Promise<void> {
    await this.session.call('browser_select_option', { element, target: refSelector(ref), values: [value] });
  }

  async waitIdle(maxMs = 4000, quietMs = 300): Promise<void> {
    await this.qa('waitIdle', maxMs, quietMs);
  }

  private shotName(name: string): string {
    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'shot';
    let n = base;
    for (let i = 2; this.shotNames.has(n); i++) n = `${base}-${i}`;
    this.shotNames.add(n);
    return n;
  }

  /** Screenshot of the page, or of one element (by ref). Returns the path relative to the item folder. */
  async screenshot(name: string, label: string, phase: string, opts: { ref?: string; fullPage?: boolean } = {}): Promise<string | null> {
    const file = `screenshots/${this.shotName(name)}.png`;
    await mkdir(path.join(this.dir, 'screenshots'), { recursive: true });
    const args: Record<string, unknown> = { type: 'png', filename: file, scale: 'css' };
    if (opts.ref) {
      args.target = refSelector(opts.ref);
      args.element = label;
    } else if (opts.fullPage !== false) {
      args.fullPage = true;
    }
    try {
      await this.session.call('browser_take_screenshot', args);
    } catch (err) {
      this.warn(`Screenshot "${label}" failed: ${(err as Error).message}`);
      return null;
    }
    const shot: Screenshot = { file: this.prefix + file, label, phase, fullPage: !opts.ref && opts.fullPage !== false };
    this.screenshots.push(shot);
    this.session.emit({ type: 'screenshot', file: path.join(this.dir, file), label });
    return shot.file;
  }

  /** Accessibility snapshot saved as YAML (browser_snapshot with a filename). */
  async snapshot(name: string): Promise<string | null> {
    const file = `snapshots/${name}.yml`;
    await mkdir(path.join(this.dir, 'snapshots'), { recursive: true });
    try {
      await this.session.call('browser_snapshot', { filename: file });
      this.snapshots.push(this.prefix + file);
      return this.prefix + file;
    } catch (err) {
      this.warn(`Snapshot "${name}" failed: ${(err as Error).message}`);
      return null;
    }
  }
}
