/** Item lookup and argument parsing shared by the CLIs. */
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { THEMES } from '../discovery/types.js';
import type { Theme } from '../discovery/types.js';
import { ITEMS_DIR } from '../paths.js';

/** Ingested item folders, sorted. */
export async function itemDirs(): Promise<string[]> {
  if (!existsSync(ITEMS_DIR)) return [];
  return (await readdir(ITEMS_DIR, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && existsSync(path.join(ITEMS_DIR, d.name, 'ingest.json')))
    .map((d) => d.name)
    .sort();
}

/** "NHS-001" or the full folder name → the folder name. */
export async function resolveItem(arg: string): Promise<string> {
  const dirs = await itemDirs();
  const hit = dirs.find((d) => d === arg) ?? dirs.find((d) => d.startsWith(`${arg}_`));
  if (!hit) throw new Error(`No ingested item "${arg}". Run \`npm run ingest:samples\` first. Known: ${dirs.join(', ') || 'none'}`);
  return hit;
}

/** Comma-separated ids, or every item with --samples. */
export async function resolveItems(arg: string | undefined, samples: boolean): Promise<string[]> {
  if (samples) return itemDirs();
  return Promise.all((arg ?? '').split(',').map((s) => s.trim()).filter(Boolean).map(resolveItem));
}

export function parseThemes(arg: string): Theme[] | null {
  if (arg === 'both') return [...THEMES];
  return THEMES.includes(arg as Theme) ? [arg as Theme] : null;
}

/** Minimal flag parsing: flag('--x') and opt('--x') remove what they read from args. */
export function argParser(argv: string[], usage: () => never) {
  const args = [...argv];
  return {
    args,
    flag(name: string): boolean {
      const i = args.indexOf(name);
      if (i < 0) return false;
      args.splice(i, 1);
      return true;
    },
    opt(name: string): string | undefined {
      const i = args.indexOf(name);
      if (i < 0) return undefined;
      const v = args[i + 1];
      if (v === undefined) usage();
      args.splice(i, 2);
      return v;
    },
  };
}
