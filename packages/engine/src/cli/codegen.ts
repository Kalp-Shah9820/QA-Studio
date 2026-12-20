/**
 * Codegen CLI (M6): approved contract → generated data + spec, then the coverage gate.
 *   npm run codegen -- <itemId>[,<itemId>] [--theme classic|modern|both]
 *   npm run codegen:samples
 * Blocked until the contract is approved (and unchanged since). With --samples, items that are not
 * approved yet are listed and skipped.
 */
import path from 'node:path';
import { CodegenBlockedError, generate } from '../codegen/generate.js';
import { ITEMS_DIR, REPO_ROOT } from '../paths.js';
import { argParser, parseThemes, resolveItems } from './items.js';
import { printCoverage } from './print.js';

function usage(): never {
  console.error('Usage: npm run codegen -- <itemId>[,<itemId>] | --samples [--theme classic|modern|both]');
  process.exit(2);
}

async function main() {
  const p = argParser(process.argv.slice(2), usage);
  const samples = p.flag('--samples');
  const themes = parseThemes(p.opt('--theme') ?? 'both') ?? usage();
  if (p.args.some((a) => a.startsWith('--')) || (samples ? p.args.length !== 0 : p.args.length !== 1)) usage();
  const ids = await resolveItems(p.args[0], samples);
  let failed = 0;
  for (const id of ids) {
    for (const theme of themes) {
      try {
        const r = await generate(path.join(ITEMS_DIR, id), theme);
        const s = r.coverage.counts;
        console.log(`${r.coverage.ok ? '✔' : '✘'} ${id} [${theme}] ${s.tests} tests · ${s.notRun} checks not run · TCs ${s.automated} automated / ${s.manual} manual / ${s.unverified} unverified`);
        console.log(`    → ${path.relative(REPO_ROOT, r.specFile)}\n    → ${path.relative(REPO_ROOT, r.dataFile)}\n    coverage gate (${path.relative(REPO_ROOT, r.coverageFile)}):`);
        printCoverage(r.coverage, '      ');
        if (!r.coverage.ok) failed += 1;
      } catch (err) {
        // With --samples, items not built or not approved yet are skipped; a contract edited after approval or
        // no longer valid against the current evidence is a failure (its old generated suite would be stale).
        if (err instanceof CodegenBlockedError && samples && (err.reason === 'missing' || err.reason === 'unapproved')) {
          console.log(`✋ ${id} [${theme}] skipped: ${err.message}`);
          continue;
        }
        failed += 1;
        console.error(`${err instanceof CodegenBlockedError ? '✋' : '✘'} ${id} [${theme}]: ${(err as Error).message}`);
      }
    }
  }
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
