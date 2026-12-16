/**
 * Check the discovery output in workspace/items: schema, screenshots on disk, and the M3 must-haves;
 * and the agent output (agent.<theme>.json, M4) where present: schema and files on disk.
 *   npm run evidence:check
 * Exit code 1 when any check fails. Read-only.
 */
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { validateAgentEvidence } from '../agent/run.js';
import type { AgentRunEvidence } from '../agent/types.js';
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

  // Agent output (M4), where present.
  for (const id of items) {
    const itemDir = path.join(ITEMS_DIR, id);
    for (const theme of THEMES) {
      const file = path.join(itemDir, `agent.${theme}.json`);
      if (!existsSync(file)) continue;
      let problems: string[] = [];
      let a: AgentRunEvidence | null = null;
      try {
        const data: unknown = JSON.parse(await readFile(file, 'utf8'));
        validateAgentEvidence(data);
        a = data;
        problems = agentChecks(a, itemDir);
      } catch (err) {
        problems = [(err as Error).message.split('\n')[0] ?? 'invalid'];
      }
      if (problems.length) bad += 1;
      const s = a?.summary;
      console.log(
        `${problems.length ? '✘' : '✔'} ${id} [${theme}] agent ${a?.mode ?? ''}  ${s ? `${s.pass} pass, ${s.fail} fail, ${s.unverified} unverified, ${s.manual} manual` : ''}`,
      );
      for (const p of problems) console.log(`    - ${p}`);
    }
  }
  if (bad) process.exit(1);
}

function agentChecks(a: AgentRunEvidence, itemDir: string): string[] {
  const problems: string[] = [];
  for (const r of a.results) {
    for (const f of [r.screenshot, r.transcript, ...r.steps.map((s) => s.screenshot)]) {
      if (f && !existsSync(path.join(itemDir, f))) problems.push(`${r.tcId}: missing file ${f}`);
    }
    if (r.status === 'pass' && (r.checks?.unseen.length ?? 0) > 0) problems.push(`${r.tcId}: pass with unseen facts`);
  }
  if (a.session && !existsSync(path.join(itemDir, a.session.callLog))) problems.push(`missing ${a.session.callLog}`);
  return problems;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
