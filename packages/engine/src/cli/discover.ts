/**
 * Discover CLI (deterministic, no LLM).
 *   npm run discover -- <itemId> [<itemId> ...] [--theme classic|modern|both] [--base-url <url>]
 *                       [--headed] [--no-resend-wait] [--verbose]
 *   npm run discover:samples      (every item in workspace/items, both themes)
 * <itemId> is a folder in workspace/items (e.g. NHS-002_service-enquiry) or its ticket prefix (NHS-002).
 * Needs ingest.json (run `npm run ingest:samples` first). If the base URL is a localhost address that is
 * not answering, the demo site is started for the run and stopped afterwards.
 */
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { discoverItem } from '../discovery/discover.js';
import { THEMES } from '../discovery/types.js';
import type { Evidence, Theme } from '../discovery/types.js';
import type { IngestResult } from '../ingest/types.js';
import type { SessionEvent } from '../mcp/client.js';
import { ITEMS_DIR, REPO_ROOT } from '../paths.js';

const require = createRequire(import.meta.url);

function usage(): never {
  console.error(
    'Usage: npm run discover -- <itemId> [...] [--theme classic|modern|both] [--base-url <url>] [--headed] [--no-resend-wait] [--verbose]',
  );
  console.error('       npm run discover:samples [-- --theme classic] [--headed] [--no-resend-wait]');
  process.exit(2);
}

async function resolveItems(args: string[], all: boolean): Promise<string[]> {
  const dirs = existsSync(ITEMS_DIR)
    ? (await readdir(ITEMS_DIR, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort()
    : [];
  const withIngest = dirs.filter((d) => existsSync(path.join(ITEMS_DIR, d, 'ingest.json')));
  if (all) return withIngest;
  return args.map((a) => {
    const hit = withIngest.find((d) => d === a) ?? withIngest.find((d) => d.startsWith(`${a}_`));
    if (!hit) {
      throw new Error(
        `No ingested item "${a}" in ${path.relative(REPO_ROOT, ITEMS_DIR)}. Run \`npm run ingest:samples\` first. Known: ${withIngest.join(', ') || 'none'}`,
      );
    }
    return hit;
  });
}

async function reachable(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
    await res.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

/**
 * Stop the auto-started site. On Windows `child.kill()` ends only that one process, so the whole tree is
 * ended with taskkill in case anything below it outlives it.
 */
function stopDemoSite(child: ChildProcess): void {
  if (child.exitCode !== null || child.pid === undefined) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    child.kill();
  }
}

/**
 * Start the demo site (DEMO_MODE=1) on the base URL's port. It runs as ONE node process with tsx loaded
 * through --import (the tsx CLI would start a second, child node process that is orphaned on Windows).
 */
async function startDemoSite(baseUrl: string): Promise<ChildProcess> {
  const u = new URL(baseUrl);
  const tsxLoader = pathToFileURL(require.resolve('tsx')).href;
  const siteDir = path.join(REPO_ROOT, 'apps', 'demo-site');
  const child = spawn(process.execPath, ['--import', tsxLoader, 'src/server.ts'], {
    cwd: siteDir,
    env: { ...process.env, DEMO_MODE: '1', PORT: u.port || '80' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout?.on('data', (c: Buffer) => (log += c.toString()));
  child.stderr?.on('data', (c: Buffer) => (log += c.toString()));
  const health = new URL('/__health', baseUrl).toString();
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) throw new Error(`The demo site exited early:\n${log}`);
    if (await reachable(health)) return child;
    await new Promise((r) => setTimeout(r, 500));
  }
  stopDemoSite(child);
  throw new Error(`The demo site did not start on ${baseUrl}:\n${log}`);
}

function isLocal(url: string): boolean {
  try {
    return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

function printer(prefix: string, verbose: boolean): (e: SessionEvent) => void {
  return (e) => {
    if (e.type === 'phase') console.log(`  ${prefix} · ${e.name}${e.detail ? `  ${e.detail}` : ''}`);
    else if (e.type === 'warning') console.log(`  ${prefix} ⚠ ${e.message}`);
    else if (e.type === 'finding') console.log(`  ${prefix} ◦ ${e.message}`);
    else if (e.type === 'tool' && verbose) {
      console.log(`  ${prefix}   ${e.record.ok ? '✓' : '✗'} ${e.record.tool} ${e.record.ms}ms`);
    }
  };
}

function summary(e: Evidence): string {
  const parts: string[] = [];
  if (e.form) {
    const f = e.form;
    const req = f.fields.filter((x) => x.messages.required).length;
    const inv = f.fields.reduce((n, x) => n + x.messages.invalid.filter((p) => p.message).length, 0);
    parts.push(
      `${f.fields.length} fields`,
      `${req} required msgs`,
      `${inv} invalid msgs`,
      `${f.dependencies.length} deps`,
      `success: ${f.success?.kind ?? 'n/a'}`,
    );
    if (f.otp) {
      parts.push(
        `OTP: ${f.otp.probes.correctCode?.accepted ? 'ok' : 'not accepted'}${f.otp.resend.probed ? ' + resend' : ''}`,
      );
    }
  }
  parts.push(
    `${e.components.length} components`,
    `${e.page.links.length} links`,
    `${e.page.images.length} images`,
    `${e.screenshots.length} screenshots`,
    `${e.session.calls} MCP calls`,
    `${e.warnings.length} warning(s)`,
    `${(e.durationMs / 1000).toFixed(1)}s`,
  );
  return parts.join(' · ');
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const i = args.indexOf(name);
    if (i < 0) return false;
    args.splice(i, 1);
    return true;
  };
  const opt = (name: string) => {
    const i = args.indexOf(name);
    if (i < 0) return undefined;
    const v = args[i + 1];
    if (v === undefined) usage();
    args.splice(i, 2);
    return v;
  };
  const all = flag('--samples') || flag('--all');
  const headed = flag('--headed');
  const noResendWait = flag('--no-resend-wait');
  const verbose = flag('--verbose');
  const themeArg = opt('--theme') ?? 'both';
  const baseUrl = opt('--base-url') ?? process.env.BASE_URL ?? 'http://localhost:4000';
  if (args.some((a) => a.startsWith('--'))) usage();
  if (!all && !args.length) usage();
  const themes: Theme[] =
    themeArg === 'both' ? [...THEMES] : THEMES.includes(themeArg as Theme) ? [themeArg as Theme] : usage();

  const items = await resolveItems(args, all);
  if (!items.length) throw new Error('No ingested items found. Run `npm run ingest:samples` first.');

  let site: ChildProcess | null = null;
  if (!(await reachable(baseUrl))) {
    if (!isLocal(baseUrl)) throw new Error(`${baseUrl} is not reachable.`);
    console.log(`${baseUrl} is not answering: starting the demo site for this run…`);
    site = await startDemoSite(baseUrl);
  }

  let failed = 0;
  try {
    for (const id of items) {
      const itemDir = path.join(ITEMS_DIR, id);
      const ingest = JSON.parse(await readFile(path.join(itemDir, 'ingest.json'), 'utf8')) as IngestResult;
      for (const theme of themes) {
        const label = `${id} [${theme}]`;
        console.log(`▶ ${label}  ${ingest.kind}  ${ingest.page.path ?? '(no page path)'}`);
        try {
          const { evidence, file } = await discoverItem({
            itemDir,
            ingest,
            theme,
            baseUrl,
            headless: !headed,
            resendWait: !noResendWait,
            onEvent: printer(theme, verbose),
          });
          console.log(`✔ ${label}  ${summary(evidence)}\n    → ${path.relative(REPO_ROOT, file)}`);
        } catch (err) {
          failed += 1;
          console.error(`✘ ${label}: ${(err as Error).message}`);
        }
      }
    }
  } finally {
    if (site) stopDemoSite(site);
  }
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
