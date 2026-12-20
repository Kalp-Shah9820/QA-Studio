// Copy each sample's evidence.classic.json from workspace/ (git-ignored) to test/fixtures/evidence/, so the
// contract tests run on real discovery output in a clean checkout. Run after `npm run discover:samples`
// whenever discovery's output changes:  npm run fixtures:evidence
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const items = path.resolve(engine, '..', '..', 'workspace', 'items');
const out = path.join(engine, 'test', 'fixtures', 'evidence');
mkdirSync(out, { recursive: true });
let n = 0;
for (const dir of existsSync(items) ? readdirSync(items) : []) {
  const src = path.join(items, dir, 'evidence.classic.json');
  if (!existsSync(src)) continue;
  copyFileSync(src, path.join(out, `${dir}.classic.json`));
  console.log(`✔ ${dir}.classic.json`);
  n += 1;
}
if (!n) {
  console.error('No evidence found: run `npm run discover:samples` first.');
  process.exit(1);
}
