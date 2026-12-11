import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** packages/engine/src → repo root. */
export const REPO_ROOT = path.resolve(here, '..', '..', '..');
export const SAMPLES_DIR = path.join(REPO_ROOT, 'samples');
export const WORKSPACE_DIR = path.join(REPO_ROOT, 'workspace');
export const ITEMS_DIR = path.join(WORKSPACE_DIR, 'items');

/** Resolve a CLI path against the directory the user ran npm from (npm sets INIT_CWD). */
export function fromUserCwd(p: string): string {
  return path.resolve(process.env.INIT_CWD ?? process.cwd(), p);
}
