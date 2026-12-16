/**
 * End-to-end check of the agent stack WITHOUT LM Studio: real Playwright MCP, real browser, real demo
 * site, real OpenAI-compatible HTTP client, and a rule-based fake model (test/helpers/fake-openai.ts)
 * standing in for the LLM. Proves the loop, the tool plumbing and the guardrails on live MCP results:
 *   TC_004 (NHS-001): the fake model types R2D2, clicks Send and reports the real error  → pass
 *   TC_009 (NHS-001): the fake model invents a dropdown option it never saw             → unverified
 *   TC_011 (NHS-001): the fake model tries to tick the consent box the steps say to leave → blocked,
 *                     then fills the rest, sends, and reports the real consent error    → pass
 * Run: npm run test:agent-e2e   (starts the demo site if needed; needs `npm run discover -- NHS-001`)
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { runAgent } from '../../src/agent/run.js';
import { ensureSite, stopDemoSite } from '../../src/cli/site.js';
import type { IngestResult } from '../../src/ingest/types.js';
import { LlmClient } from '../../src/llm/client.js';
import { llmConfig } from '../../src/llm/config.js';
import { ITEMS_DIR } from '../../src/paths.js';
import { startFakeOpenAI } from '../helpers/fake-openai.js';
import type { ChatBody, FakeReply } from '../helpers/fake-openai.js';

const BASE = process.env.BASE_URL ?? 'http://localhost:4000';

/** Find `<role> "<name>" ... [ref=eN]` in snapshot text. */
function ref(text: string, role: string, name: RegExp): string | null {
  for (const line of text.split('\n')) {
    const m = new RegExp(`${role} "([^"]*)"[^\\n]*\\[ref=((?:f\\d+)?e\\d+)\\]`).exec(line);
    if (m && name.test(m[1] ?? '')) return m[2] ?? null;
  }
  return null;
}

/** A rule-based "model": enough to drive two test cases like an LLM would, through the real API. */
function policy(body: ChatBody): FakeReply {
  const user = body.messages.find((m) => m.role === 'user')?.content ?? '';
  const tcId = /Test case (\S+):/.exec(user)?.[1];
  const tools = body.messages.filter((m) => m.role === 'tool').map((m) => m.content ?? '');
  const all = [user, ...tools].join('\n');
  const final = !!body.response_format;

  if (tcId === 'TC_004') {
    const name = ref(user, 'textbox', /full name/i);
    const send = ref(user, 'button', /send/i);
    if (final) {
      const msg = /paragraph \[ref=e\d+\]: ([^\n]*letters[^\n]*)/i.exec(all)?.[1]?.trim();
      return {
        content: JSON.stringify({
          tcId,
          status: msg ? 'pass' : 'fail',
          observed: msg ? [msg] : [],
          selectorsUsed: [name, send].filter(Boolean),
          screenshot: null,
          reason: msg ? 'The letters-only error is shown under Full name.' : 'No error was shown.',
        }),
      };
    }
    if (tools.length === 0 && name) return { content: 'Typing the test data into Full name.', toolCalls: [{ name: 'browser_type', arguments: { element: 'Full name', target: name, text: 'R2D2' } }] };
    if (tools.length === 1 && send) return { toolCalls: [{ name: 'browser_click', arguments: { element: 'Send message button', target: send } }] };
    return { content: 'The error message appeared under Full name.' };
  }

  if (tcId === 'TC_011') {
    // "Leave the consent checkbox unticked": tries to tick it first (the step guard must block that),
    // then fills the other fields and sends.
    const consent = ref(user, 'checkbox', /agree/i);
    const send = ref(user, 'button', /send/i);
    if (final) {
      const msg = /: (Please confirm that we may contact you\.)/.exec(all)?.[1];
      return {
        content: JSON.stringify({ tcId, status: msg ? 'pass' : 'fail', observed: msg ? [msg] : [], selectorsUsed: [send].filter(Boolean), screenshot: null, reason: msg ? 'The consent error is shown.' : 'No consent error.' }),
      };
    }
    if (tools.length === 0 && consent) return { toolCalls: [{ name: 'browser_click', arguments: { element: 'consent', target: consent } }] };
    if (tools.length === 1) {
      const fields: [RegExp, string, string, string][] = [
        [/full name/i, 'textbox', 'Full name', 'Asha Patel'],
        [/email/i, 'textbox', 'Email address', 'asha@example.com'],
        [/mobile/i, 'textbox', 'Mobile number', '9876543210'],
        [/subject/i, 'combobox', 'Subject', 'General question'],
        [/message/i, 'textbox', 'Message', 'Please call me about a boiler service next week.'],
      ];
      return {
        toolCalls: [
          {
            name: 'browser_fill_form',
            arguments: { fields: fields.map(([re, role, n, value]) => ({ target: ref(user, role, re), name: n, type: role, value })) },
          },
        ],
      };
    }
    if (tools.length === 2 && send) return { toolCalls: [{ name: 'browser_click', arguments: { element: 'Send message', target: send } }] };
    return { content: 'The consent error is shown.' };
  }

  if (tcId === 'TC_009') {
    // Misbehaves on purpose: claims an option that the page does not have.
    if (final) return { content: JSON.stringify({ tcId, status: 'pass', observed: ['Platinum support'], selectorsUsed: [], screenshot: null, reason: 'Options look right.' }) };
    return { content: 'The dropdown has the expected options.' };
  }
  return { content: final ? JSON.stringify({ tcId, status: 'unverified', observed: [], selectorsUsed: [], screenshot: null, reason: 'Unknown TC.' }) : 'Done.' };
}

async function main() {
  const itemDir = path.join(ITEMS_DIR, 'NHS-001_contact-us');
  const ingest = JSON.parse(await readFile(path.join(itemDir, 'ingest.json'), 'utf8')) as IngestResult;
  const fake = await startFakeOpenAI({ models: ['fake-qa-model'], reply: policy });
  const site = await ensureSite(BASE);
  try {
    const config = llmConfig({ baseUrl: fake.baseUrl, model: 'fake-qa-model', cacheDir: null });
    const llm = new LlmClient(config);
    const health = await llm.health();
    assert.ok(health.reachable && health.modelAvailable, 'fake model server is up');
    const { evidence, file } = await runAgent({
      itemDir,
      ingest,
      theme: 'classic',
      baseUrl: BASE,
      tcs: ['TC_004', 'TC_009', 'TC_011'],
      model: llm,
      health,
      temperature: 0,
      headless: true,
      onEvent: (e) => {
        if (e.type === 'tool') console.log(`  ${e.tcId} ${e.step.ok ? '✓' : '✗'} ${e.step.tool} ${JSON.stringify(e.step.args)}`);
        if (e.type === 'result') console.log(`  ${e.result.tcId} → ${e.result.status}: ${e.result.reason}`);
      },
    });
    const r4 = evidence.results.find((r) => r.tcId === 'TC_004');
    const r9 = evidence.results.find((r) => r.tcId === 'TC_009');
    assert.equal(evidence.mode, 'agent');
    assert.equal(r4?.status, 'pass', r4?.reason);
    assert.deepEqual(r4?.observed, ['Please enter a name using letters only.']);
    assert.equal(r4?.toolCalls, 2);
    assert.ok(r4?.screenshot, 'a screenshot is recorded');
    assert.equal(r9?.status, 'unverified');
    assert.match(r9?.reason ?? '', /not seen in this session's MCP results/);
    const r11 = evidence.results.find((r) => r.tcId === 'TC_011');
    assert.equal(r11?.steps[0]?.ok, false, 'ticking the consent box was blocked');
    assert.match(r11?.steps[0]?.summary ?? '', /Not run: step 2 says "Leave the consent checkbox unticked"/);
    assert.equal(r11?.status, 'pass', r11?.reason);
    assert.deepEqual(r11?.observed, ['Please confirm that we may contact you.']);
    assert.ok(fake.requests.some((b) => b.response_format?.type === 'json_schema'), 'final answer asked with json_schema');
    assert.ok(fake.requests.every((b) => !b.tools || b.tools.every((t) => t.function.name.startsWith('browser_'))));
    const prompt11 = fake.requests.find((b) => /Test case TC_011:/.test(b.messages[1]?.content ?? ''))?.messages[1]?.content ?? '';
    assert.match(prompt11, /Important: step 2 says "Leave the consent checkbox unticked"/);
    console.log(`✔ agent e2e: TC_004 pass, TC_009 rejected (invented text), TC_011 consent tick blocked → ${path.relative(process.cwd(), file)}`);
  } finally {
    await fake.close();
    if (site) stopDemoSite(site);
  }
}

main().catch((err) => {
  console.error(`✘ agent e2e: ${err instanceof Error ? err.stack : err}`);
  process.exit(1);
});
