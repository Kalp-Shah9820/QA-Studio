/**
 * Discover step, deterministic part (M3): one MCP session per item and theme. Writes
 *   <itemDir>/evidence.<theme>.json
 *   <itemDir>/discovery/<theme>/ with screenshots/, snapshots/, calls.json, traces/ and the MCP's
 *   own session log (session-<n>/session.md)
 * No LLM is involved.
 */
import { readFileSync } from 'node:fs';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv } from 'ajv';
import type { IngestResult } from '../ingest/types.js';
import { McpSession, playwrightMcpVersion } from '../mcp/client.js';
import type { SessionEvent } from '../mcp/client.js';
import { Driver } from './driver.js';
import { discoverForm } from './form.js';
import { discoverPage } from './page.js';
import type { Evidence, Theme } from './types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const schema = JSON.parse(readFileSync(path.join(here, 'evidence.schema.json'), 'utf8')) as object;
const validateSchema = new Ajv({ allErrors: true }).compile<Evidence>(schema);

export class EvidenceValidationError extends Error {
  constructor(readonly errors: unknown) {
    super(`Evidence does not match evidence.schema.json: ${JSON.stringify(errors, null, 2).slice(0, 4000)}`);
  }
}

export function validateEvidence(e: unknown): asserts e is Evidence {
  if (!validateSchema(e)) throw new EvidenceValidationError(validateSchema.errors);
}

export interface DiscoverOptions {
  itemDir: string;
  ingest: Pick<IngestResult, 'itemId' | 'kind' | 'page'>;
  theme: Theme;
  baseUrl: string;
  headless: boolean;
  /** Wait for the OTP resend cooldown and press Resend (about 30 s on the demo site). */
  resendWait: boolean;
  /** OTP to enter for the success path. Default: env OTP, else 000000. */
  otp?: string;
  viewport?: { width: number; height: number };
  /** Extra viewports for the responsive check. Default: 390×844 (phone). */
  responsive?: { width: number; height: number }[];
  onEvent?: (e: SessionEvent) => void;
  signal?: AbortSignal;
  allowedOrigins?: string[];
  /** Optional agent phase. Discovery owns the MCP session and closes it after the callback. */
  continueSession?: (discovery: { session: McpSession; evidence: Evidence }) => Promise<void>;
}

export interface DiscoverResult {
  evidence: Evidence;
  file: string;
}

/** URL of the item's page for a theme. The demo site selects its theme with ?theme=. */
export function pageUrlFor(baseUrl: string, pagePath: string, theme: Theme): string {
  const u = new URL(pagePath, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
  u.searchParams.set('theme', theme);
  return u.toString();
}

async function bugsOn(baseUrl: string): Promise<string[] | null> {
  try {
    const res = await fetch(new URL('/__bugs/api', baseUrl), { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    const body = (await res.json()) as { bugs?: { id: string; enabled: boolean }[] };
    return (body.bugs ?? []).filter((b) => b.enabled).map((b) => b.id);
  } catch {
    return null;
  }
}

/**
 * Texts reported as observed (messages, locator names) that never appeared in an MCP result.
 * In deterministic discovery this is a CONSISTENCY check only: every text comes from the in-page helper's
 * browser_evaluate output, which is itself in the corpus, so it catches text the engine changed or made up
 * after reading it (trimming, joining, defaults), not a hint read as an error. The real "no invented facts"
 * guard is for LLM answers (M4): the agent has no browser_evaluate, so its corpus is snapshots and page text.
 */
export function unseenTexts(value: unknown, saw: (t: string) => boolean): string[] {
  const out = new Set<string>();
  const walk = (v: unknown, keyName: string | null) => {
    if (Array.isArray(v)) {
      for (const x of v) walk(x, keyName);
      return;
    }
    if (!v || typeof v !== 'object') return;
    const o = v as Record<string, unknown>;
    const isObserved = typeof o.text === 'string' && typeof o.phase === 'string' && 'screenshot' in o;
    if (isObserved && o.text !== '(accepted)' && !saw(o.text as string)) out.add(o.text as string);
    const isLocator = typeof o.playwright === 'string' && typeof o.strategy === 'string';
    if (isLocator && typeof o.name === 'string' && !saw(o.name)) out.add(o.name);
    for (const [k, x] of Object.entries(o)) walk(x, k);
    void keyName;
  };
  walk(value, null);
  return [...out];
}

export async function discoverItem(opts: DiscoverOptions): Promise<DiscoverResult> {
  const started = Date.now();
  const { theme, ingest } = opts;
  if (!ingest.page.path) throw new Error(`${ingest.itemId}: ingest.json has no page path; cannot discover.`);
  const viewport = opts.viewport ?? { width: 1280, height: 900 };
  const rel = `discovery/${theme}/`;
  const dir = path.join(opts.itemDir, 'discovery', theme);
  const file = path.join(opts.itemDir, `evidence.${theme}.json`);
  // The old evidence goes with the old screenshots: a failed re-run must not leave stale evidence behind.
  await rm(file, { force: true });
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });

  const pageUrl = pageUrlFor(opts.baseUrl, ingest.page.path, theme);
  const otpEnv = process.env.OTP?.trim();
  const otp = opts.otp ?? (otpEnv || '000000');
  const otpSource = opts.otp || otpEnv ? 'env OTP' : 'default 000000';
  const bugs = await bugsOn(opts.baseUrl);

  opts.signal?.throwIfAborted();
  const session = await McpSession.open({
    outputDir: dir, headless: opts.headless, viewport, onEvent: opts.onEvent,
    signal: opts.signal, allowedOrigins: opts.allowedOrigins,
  });
  const d = new Driver(session, dir, rel);
  if (bugs && bugs.length) d.warn(`Bug switches are on (${bugs.join(', ')}): evidence may describe defects.`);

  let evidence: Evidence | null = null;
  let traces: string[] = [];
  try {
    d.phase('navigate', pageUrl);
    await d.navigate(pageUrl);
    const { page, components } = await discoverPage(d, {
      pageUrl,
      viewports: opts.responsive ?? [{ width: 390, height: 844 }],
      defaultViewport: viewport,
      componentShots: ingest.kind === 'page',
    });
    const form =
      ingest.kind === 'form'
        ? await discoverForm(d, {
            pageUrl,
            otp,
            otpSource,
            resendWait: opts.resendWait,
            today: new Date(),
          })
        : null;
    if (ingest.kind === 'form' && !form) d.warn('Form item, but no form was discovered.');
    evidence = {
      schemaVersion: 1,
      itemId: ingest.itemId,
      kind: ingest.kind,
      theme,
      baseUrl: opts.baseUrl,
      path: ingest.page.path,
      url: pageUrl,
      generatedAt: new Date().toISOString(),
      durationMs: 0,
      mode: 'deterministic',
      tool: {
        mcp: { package: '@playwright/mcp', version: playwrightMcpVersion() },
        browser: 'chromium',
        headless: opts.headless,
        viewport,
      },
      site: { bugsOn: bugs },
      page,
      form,
      components,
      screenshots: d.screenshots,
      session: { dir: rel, calls: 0, failedCalls: 0, callLog: `${rel}calls.json`, mcpLog: null, traces: [], snapshots: d.snapshots },
      warnings: d.warnings,
    };
    for (const t of unseenTexts({ form, components }, (x) => session.saw(x))) {
      d.warn(`Consistency: not found verbatim in any MCP result, check the evidence: "${t}"`);
    }
    opts.signal?.throwIfAborted();
    await opts.continueSession?.({ session, evidence });
  } finally {
    traces = (await session.close()).traces;
    await writeFile(path.join(dir, 'calls.json'), `${JSON.stringify(session.records, null, 2)}\n`);
  }

  opts.signal?.throwIfAborted();
  if (!evidence) throw new Error('Discovery produced no evidence.');
  const sessionDirs = (await readdir(dir)).filter((n) => n.startsWith('session-'));
  evidence.session.calls = session.records.length;
  evidence.session.failedCalls = session.records.filter((r) => !r.ok).length;
  evidence.session.mcpLog = sessionDirs[0] ? `${rel}${sessionDirs[0]}/session.md` : null;
  evidence.session.traces = traces.map((t) => `${rel}${t.replace(/\\/g, '/').replace(/^.*?(traces\/)/, '$1')}`);
  evidence.durationMs = Date.now() - started;
  validateEvidence(evidence);
  await writeFile(file, `${JSON.stringify(evidence, null, 2)}\n`);
  return { evidence, file };
}
