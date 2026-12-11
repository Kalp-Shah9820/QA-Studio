/**
 * npm run samples → writes 5 BRDs + test-case sheets for the Nimbus demo site into samples/.
 * Output is byte-for-byte reproducible (fixed document dates and zip timestamps).
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BRD_SUFFIX, SHEET_SUFFIX } from '../src/ingest/ingest.js';
import { SAMPLES_DIR, REPO_ROOT } from '../src/paths.js';
import { buildBrd, buildSheet, SAMPLES } from './index.js';
import type { SampleSpec } from './types.js';

function check(spec: SampleSpec) {
  const n = spec.sheet.testCases.length;
  if (n < 15 || n > 30) throw new Error(`${spec.id}: ${n} test cases (must be 15 to 30)`);
  const ids = new Set<string>();
  for (const tc of spec.sheet.testCases) {
    if (ids.has(tc.id)) throw new Error(`${spec.id}: duplicate ${tc.id}`);
    ids.add(tc.id);
  }
}

async function main() {
  await mkdir(SAMPLES_DIR, { recursive: true });
  for (const spec of SAMPLES) {
    check(spec);
    const brd = path.join(SAMPLES_DIR, `${spec.id}${BRD_SUFFIX}`);
    const sheet = path.join(SAMPLES_DIR, `${spec.id}${SHEET_SUFFIX}`);
    await writeFile(brd, await buildBrd(spec));
    await writeFile(sheet, await buildSheet(spec));
    console.log(
      `✔ ${spec.id.padEnd(28)} ${String(spec.brd.requirements.length).padStart(2)} FR  ${String(
        spec.brd.acceptanceCriteria.length,
      ).padStart(2)} AC  ${String(spec.sheet.testCases.length).padStart(2)} TCs  → ${path.relative(REPO_ROOT, brd)}, ${path.basename(sheet)}`,
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
