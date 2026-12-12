/**
 * Check the discovery output in workspace/items: schema, screenshots on disk, and the M3 must-haves.
 *   npm run evidence:check
 * Exit code 1 when any check fails. Read-only.
 */
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { validateEvidence } from '../discovery/discover.js';
import { THEMES } from '../discovery/types.js';
import type { Evidence } from '../discovery/types.js';
import { ITEMS_DIR, REPO_ROOT } from '../paths.js';

function checks(e: Evidence, itemDir: string): string[] {
  const problems: string[] = [];
  for (const s of e.screenshots) if (!existsSync(path.join(itemDir, s.file))) problems.push(`missing screenshot ${s.file}`);
  for (const f of [e.session.callLog, e.session.mcpLog, ...e.session.traces]) {
    if (f && !existsSync(path.join(itemDir, f))) problems.push(`missing session file ${f}`);
  }
  if (e.page.headings.filter((h) => h.level === 1).length !== 1) problems.push('page should have exactly one h1');
  if (e.kind === 'page' && !e.components.length) problems.push('page item with no components');
  if (e.kind === 'form') {
    const f = e.form;
    if (!f) return [...problems, 'form item with no form evidence'];
    for (const x of f.fields) {
      if (x.required && !x.messages.required && x.special !== 'otp') problems.push(`${x.key}: required but no message seen`);
      if (!x.best) problems.push(`${x.key}: no unique locator`);
    }
    if (!f.success || f.success.kind === 'none' || f.success.kind === 'error') problems.push(`submit result: ${f.success?.kind ?? 'not probed'}`);
    if (f.success?.kind === 'otp') {
      const o = f.otp;
      if (!o) problems.push('OTP step seen but not probed');
      else {
        if (!o.probes.correctCode?.accepted) problems.push('OTP success not observed');
        if (!o.probes.wrongCode?.message) problems.push('OTP failure message not observed');
        if (!o.resend.probed) problems.push(`OTP resend not probed${o.resend.note ? ` (${o.resend.note})` : ''}`);
      }
    }
  }
  return problems;
}

async function main() {
  if (!existsSync(ITEMS_DIR)) throw new Error('No workspace/items folder. Run ingest and discover first.');
  const items = (await readdir(ITEMS_DIR, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  let bad = 0;
  let seen = 0;
  for (const id of items) {
    const itemDir = path.join(ITEMS_DIR, id);
    for (const theme of THEMES) {
      const file = path.join(itemDir, `evidence.${theme}.json`);
      if (!existsSync(file)) {
        console.log(`· ${id} [${theme}]  no evidence yet`);
        continue;
      }
      seen += 1;
      let problems: string[];
      let e: Evidence | null = null;
      try {
        const data: unknown = JSON.parse(await readFile(file, 'utf8'));
        validateEvidence(data);
        e = data;
        problems = checks(e, itemDir);
      } catch (err) {
        problems = [(err as Error).message.split('\n')[0] ?? 'invalid'];
      }
      if (problems.length) bad += 1;
      const what = e
        ? e.form
          ? `${e.form.fields.length} fields, success ${e.form.success?.kind ?? '-'}${e.form.otp ? `, OTP ${e.form.otp.probes.correctCode?.accepted ? 'ok' : 'failed'}` : ''}`
          : `${e.components.map((c) => c.kind).join(', ') || 'no components'}`
        : '';
      console.log(`${problems.length ? '✘' : '✔'} ${id} [${theme}]  ${what}  ${e ? `${e.screenshots.length} screenshots, ${e.warnings.length} warning(s)` : ''}`);
      for (const p of problems) console.log(`    - ${p}`);
      for (const w of e?.warnings ?? []) console.log(`    ⚠ ${w}`);
    }
  }
  if (!seen) throw new Error(`No evidence files in ${path.relative(REPO_ROOT, ITEMS_DIR)}. Run \`npm run discover:samples\`.`);
  if (bad) process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
