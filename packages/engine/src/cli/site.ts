/**
 * Demo site helpers for the CLIs: start it for a run when a localhost base URL is not answering, and
 * stop it cleanly afterwards (also on Windows).
 */
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT } from '../paths.js';

const require = createRequire(import.meta.url);

export async function reachable(url: string, timeoutMs = 2000): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    await res.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

export function isLocal(url: string): boolean {
  try {
    return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * Stop the auto-started site. On Windows `child.kill()` ends only that one process, so the whole tree is
 * ended with taskkill in case anything below it outlives it.
 */
export function stopDemoSite(child: ChildProcess): void {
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
export async function startDemoSite(baseUrl: string): Promise<ChildProcess> {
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

/** Make sure the site answers: start it for this run if it is a local URL that is down. Returns the child to stop, or null. */
export async function ensureSite(baseUrl: string, log: (msg: string) => void = console.log): Promise<ChildProcess | null> {
  if (await reachable(baseUrl)) return null;
  if (!isLocal(baseUrl)) throw new Error(`${baseUrl} is not reachable.`);
  log(`${baseUrl} is not answering: starting the demo site for this run…`);
  return startDemoSite(baseUrl);
}
