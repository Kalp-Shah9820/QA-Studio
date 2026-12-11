/**
 * Ingest CLI.
 *   npm run ingest -- <file.brd.docx> <file.testcases.xlsx> [--id <itemId>] [--out <itemsDir>]
 *   npm run ingest:samples            (every pair in samples/)
 * Writes workspace/items/<itemId>/ingest.json by default.
 */
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { BRD_SUFFIX, ingestFiles, itemIdFromFile, SHEET_SUFFIX, writeIngest } from '../ingest/ingest.js';
import { fromUserCwd, ITEMS_DIR, REPO_ROOT, SAMPLES_DIR } from '../paths.js';

interface Job {
  brd: string;
  sheet: string;
  id?: string;
}

function usage(): never {
  console.error('Usage: npm run ingest -- <file.brd.docx> <file.testcases.xlsx> [--id <itemId>] [--out <dir>]');
  console.error('       npm run ingest:samples');
  process.exit(2);
}

async function sampleJobs(): Promise<Job[]> {
  const files = await readdir(SAMPLES_DIR);
  return files
    .filter((f) => f.endsWith(BRD_SUFFIX))
    .sort()
    .map((f) => {
      const id = itemIdFromFile(f);
      const sheet = `${id}${SHEET_SUFFIX}`;
      if (!files.includes(sheet)) throw new Error(`samples/${f} has no matching ${sheet}`);
      return { brd: path.join(SAMPLES_DIR, f), sheet: path.join(SAMPLES_DIR, sheet), id };
    });
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name: string) => {
    const i = args.indexOf(name);
    if (i < 0) return undefined;
    const v = args[i + 1];
    args.splice(i, 2);
    return v;
  };
  const out = opt('--out');
  const id = opt('--id');
  const all = args.includes('--samples');
  const outDir = out ? fromUserCwd(out) : ITEMS_DIR;

  let jobs: Job[];
  if (all) {
    jobs = await sampleJobs();
    if (!jobs.length) throw new Error('No samples found. Run `npm run samples` first.');
  } else {
    const [brd, sheet] = args;
    if (!brd || !sheet) usage();
    jobs = [{ brd: fromUserCwd(brd), sheet: fromUserCwd(sheet), id }];
  }

  let failed = 0;
  for (const job of jobs) {
    try {
      const result = await ingestFiles(job.brd, job.sheet, job.id);
      const file = await writeIngest(result, outDir);
      const s = result.stats;
      console.log(
        `✔ ${result.itemId.padEnd(28)} ${result.kind.padEnd(5)} ${String(s.requirements).padStart(2)} FR  ${String(
          s.acceptanceCriteria,
        ).padStart(2)} AC  ${String(s.fields).padStart(2)} fields  ${String(s.testCases).padStart(2)} TCs  ${
          result.warnings.length
        } warning(s)  → ${path.relative(REPO_ROOT, file)}`,
      );
      for (const w of result.warnings) console.log(`    ⚠ ${w}`);
    } catch (err) {
      failed += 1;
      console.error(`✘ ${path.basename(job.brd)}: ${(err as Error).message}`);
    }
  }
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
