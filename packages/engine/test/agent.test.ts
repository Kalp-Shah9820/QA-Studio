import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { checkAgainstTestCase, checkAnswer, parseAnswer, seenIn, unseenFacts } from '../src/agent/answer.js';
import { compactHistory, runAgentJob } from '../src/agent/loop.js';
import type { AgentBrowser, JobInput } from '../src/agent/loop.js';
import { actionStepCount, expectedQuotes, handsOffConflict, handsOffSteps, resolveHandsOff } from '../src/agent/guard.js';
import { routeTestCase, snapshotAnchors, stepNotes, testCasePrompt } from '../src/agent/prompt.js';
import { runAgent, validateAgentEvidence } from '../src/agent/run.js';
import { buildToolSet, extraToolsFor } from '../src/agent/tools.js';
import { capLines, DEFAULT_TRIM, shapeResult, trimSnapshot } from '../src/agent/trim.js';
import type { Evidence } from '../src/discovery/types.js';
import type { TestCase } from '../src/ingest/types.js';
import type { ChatModel, ChatRequest, ChatResult, ToolCall } from '../src/llm/client.js';
import { LlmClient, toolCallsFromText } from '../src/llm/client.js';
import { llmConfig } from '../src/llm/config.js';
import type { McpToolInfo } from '../src/mcp/client.js';
import { McpToolError } from '../src/mcp/client.js';
import { startFakeOpenAI } from './helpers/fake-openai.js';
import type { FakeServer } from './helpers/fake-openai.js';

const SITE = 'http://localhost:4000/contact?theme=classic';

/** Tool schemas as the MCP server gives them (trimmed copies of the real ones). */
const MCP_TOOLS: McpToolInfo[] = [
  { name: 'browser_navigate', description: 'Navigate', inputSchema: { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', properties: { url: { type: 'string' } }, required: ['url'], additionalProperties: false } },
  { name: 'browser_snapshot', description: 'Snapshot', inputSchema: { type: 'object', properties: { filename: { type: 'string' }, depth: { type: 'number' } }, additionalProperties: false } },
  { name: 'browser_click', description: 'Click', inputSchema: { type: 'object', properties: { element: { type: 'string' }, target: { type: 'string' }, doubleClick: { type: 'boolean' } }, required: ['target'], additionalProperties: false } },
  { name: 'browser_type', description: 'Type', inputSchema: { type: 'object', properties: { element: { type: 'string' }, target: { type: 'string' }, text: { type: 'string' }, submit: { type: 'boolean' }, slowly: { type: 'boolean' } }, required: ['target', 'text'], additionalProperties: false } },
  { name: 'browser_wait_for', description: 'Wait', inputSchema: { type: 'object', properties: { time: { type: 'number' }, text: { type: 'string' }, textGone: { type: 'string' } }, additionalProperties: false } },
  { name: 'browser_take_screenshot', description: 'Shot', inputSchema: { type: 'object', properties: { filename: { type: 'string' }, scale: { type: 'string' } }, required: ['scale'], additionalProperties: false } },
  { name: 'browser_evaluate', description: 'Run JS', inputSchema: { type: 'object', properties: { function: { type: 'string' } }, required: ['function'] } },
];

const SNAPSHOT = `- generic [ref=e1]:
  - banner [ref=e2]:
    - link "Nimbus Home Services" [ref=e3]
  - main [ref=e24]:
    - heading "Contact us" [level=1] [ref=e25]
    - form "Contact us" [ref=e32]:
      - generic [ref=e33]:
        - textbox "Full name" [required] [ref=e35]
      - button "Send message" [ref=e60]
  - contentinfo [ref=e70]:
    - link "Privacy policy" [ref=e71]`;

const tc = (over: Partial<TestCase> = {}): TestCase => ({
  id: 'TC_004',
  module: null,
  scenario: 'Verify Full Name rejects digits',
  description: null,
  preconditions: [],
  steps: ['Enter the test data in Full Name', 'Click "Send message"'],
  testData: 'Full Name: R2D2',
  expected: '"Please enter a name using letters only." is displayed below Full Name',
  priority: null,
  type: 'Negative',
  refs: [],
  row: 5,
  ...over,
});

describe('tool allowlist', () => {
  const set = buildToolSet(MCP_TOOLS, SITE);

  it('offers only allowlisted tools, with pruned schemas', () => {
    const names = set.defs.map((d) => d.function.name);
    assert.ok(!names.includes('browser_evaluate'));
    assert.ok(names.includes('browser_click'));
    const click = set.defs.find((d) => d.function.name === 'browser_click');
    assert.deepEqual(Object.keys((click?.function.parameters.properties ?? {}) as object), ['element', 'target']);
    const snap = set.defs.find((d) => d.function.name === 'browser_snapshot');
    assert.deepEqual(snap?.function.parameters.properties, {});
    assert.ok(set.missing.includes('browser_fill_form'));
  });

  it('checks every call before it reaches the browser', () => {
    assert.equal(set.validate('browser_evaluate', '{"function":"() => 1"}').ok, false);
    assert.equal(set.validate('browser_click', 'not json').ok, false);
    assert.equal(set.validate('browser_click', '{"element":"Send"}').ok, false); // target missing
    assert.equal(set.validate('browser_click', '{"target":"e60","doubleClick":true}').ok, false); // pruned argument
    assert.equal(set.validate('browser_snapshot', '{"filename":"../x.yml"}').ok, false);
    assert.deepEqual(set.validate('browser_click', '{"target":"e60","element":"Send"}'), { ok: true, args: { target: 'e60', element: 'Send' } });
  });

  it('keeps navigation on the site under test and caps waits', () => {
    assert.equal(set.validate('browser_navigate', '{"url":"https://example.org/"}').ok, false);
    const rel = set.validate('browser_navigate', '{"url":"/thank-you"}');
    assert.ok(rel.ok && rel.args.url === 'http://localhost:4000/thank-you');
    const wait = set.validate('browser_wait_for', '{"time":60}');
    assert.ok(wait.ok && wait.args.time === 5);
    assert.equal(set.validate('browser_wait_for', '{}').ok, false);
  });
});

describe('snapshot trimming', () => {
  it('cuts the snapshot to the anchored region, else main', () => {
    const form = trimSnapshot(SNAPSHOT, { anchors: ['form "Contact us"'], maxSnapshotChars: 5000 });
    assert.match(form, /^- form "Contact us" \[ref=e32\]:/);
    assert.ok(form.includes('button "Send message" [ref=e60]'));
    assert.ok(!form.includes('Privacy policy') && !form.includes('heading "Contact us"'));
    const main = trimSnapshot(SNAPSHOT, { anchors: [], maxSnapshotChars: 5000 });
    assert.match(main, /^- main \[ref=e24\]:/);
    assert.ok(main.includes('heading "Contact us"') && !main.includes('banner'));
  });

  it('caps long text at a line boundary and says so', () => {
    const long = Array.from({ length: 100 }, (_, i) => `- line ${i}`).join('\n');
    const out = capLines(long, 200);
    assert.ok(out.length < 300);
    assert.match(out, /more lines cut/);
  });

  it('shapes tool results: page, changes, snapshot from the linked file, no code', async () => {
    const text = `### Ran Playwright code\n\`\`\`js\nawait page.click()\n\`\`\`\n### Page\n- Page URL: ${SITE}\n- Page Title: Contact us\n### Snapshot r2\n- [Snapshot](./page-1.yml)\n### Snapshot changes since r1\n\`\`\`diff\n+ - paragraph [ref=e86]: Please enter a name using letters only.\n\`\`\``;
    const opts = { ...DEFAULT_TRIM, anchors: ['form "Contact us"'] };
    const click = await shapeResult({ tool: 'browser_click', text, readSnapshot: async () => SNAPSHOT }, opts);
    assert.ok(click.includes('Page URL') && click.includes('Please enter a name using letters only.'));
    assert.ok(!click.includes('page.click') && !click.includes('Snapshot:'));
    const snap = await shapeResult({ tool: 'browser_snapshot', text, readSnapshot: async () => SNAPSHOT }, opts);
    assert.ok(snap.includes('Snapshot:\n- form "Contact us"'));
    const typed = await shapeResult({ tool: 'browser_type', text: "### Ran Playwright code\n```js\nawait page.fill('R2D2');\n```", readSnapshot: async () => null }, opts);
    assert.equal(typed, 'Done.');
  });

  it('anchors on the form unless the result shows outside it', () => {
    const ev = (success: string) => ({ form: { name: 'Contact us', success: { kind: success }, otp: null } }) as unknown as Evidence;
    assert.deepEqual(snapshotAnchors(ev('redirect')), ['form "Contact us"', 'form']);
    assert.deepEqual(snapshotAnchors(ev('inline')), []);
    assert.deepEqual(snapshotAnchors(null), []);
  });
});

describe('final answer', () => {
  const good = { tcId: 'TC_004', status: 'pass', observed: ['Please enter a name using letters only.'], selectorsUsed: ['e35', 'e60'], screenshot: null, reason: 'Shown.' };

  it('parses JSON, fenced JSON or JSON inside text, and rejects the rest', () => {
    assert.ok(parseAnswer(JSON.stringify(good)).ok);
    assert.ok(parseAnswer(`Here:\n\`\`\`json\n${JSON.stringify(good)}\n\`\`\``).ok);
    assert.ok(parseAnswer(`Result ${JSON.stringify(good)} done`).ok);
    assert.equal(parseAnswer('{"tcId":"TC_004","status":"passed"}').ok, false);
    assert.equal(parseAnswer('').ok, false);
  });

  it('rejects texts and selectors not seen in the session (no invented facts)', () => {
    const corpus = ['- textbox "Full name" [invalid] [ref=e35]\n+ - paragraph [ref=e86]: Please enter a name using letters only.', 'button "Send message" [ref=e60]'];
    assert.deepEqual(unseenFacts(good as never, corpus), []);
    assert.deepEqual(unseenFacts({ observed: ['  "Please enter a name using letters only."  '], selectorsUsed: ['ref=e35'] }, corpus), []);
    const invented = { ...good, observed: ['Name must contain letters.'], selectorsUsed: ['e99', '#full-name'] } as never;
    assert.deepEqual(unseenFacts(invented, corpus), ['Name must contain letters.', 'e99', '#full-name']);
    const c = checkAnswer(invented, corpus);
    assert.equal(c.status, 'unverified');
    assert.ok(c.rejected && /not seen/.test(c.reason));
  });

  it('never accepts a pass without observed evidence', () => {
    const c = checkAnswer({ ...good, observed: [] } as never, ['x']);
    assert.equal(c.status, 'unverified');
  });
});

// The contact form as the real MCP shows it after a reload (frame-prefixed refs), from a live run.
const CONTACT = `- form "Contact us" [ref=f10e32]:
  - generic [ref=f10e33]:
    - generic [ref=f10e34]: Full name *
    - textbox "Full name" [required] [ref=f10e35]
  - generic [ref=f10e36]:
    - generic [ref=f10e37]: Email address *
    - textbox "Email address" [required] [ref=f10e38]
  - generic [ref=f10e43]:
    - generic [ref=f10e44]: Subject *
    - combobox "Subject" [required] [ref=f10e45]:
      - option "Select a subject" [selected]
      - option "General question"
  - generic [ref=f10e46]:
    - textbox "Message" [required] [ref=f10e48]
  - generic [ref=f10e51] [cursor=pointer]:
    - checkbox "I agree that Nimbus Home Services may contact me about this request." [required] [ref=f10e52]
    - generic [ref=f10e53]: I agree that Nimbus Home Services may contact me about this request.
  - button "Send message" [ref=f10e56] [cursor=pointer]`;

describe('step guard: fields a step says to leave alone', () => {
  it('reads "leave X unticked/empty" and "do not tick X" steps', () => {
    const rules = handsOffSteps(['Fill all fields with valid data', 'Leave the consent checkbox unticked', 'Click "Send message"']);
    assert.deepEqual(rules.map((r) => [r.step, r.phrase, r.roles]), [[2, 'consent checkbox', ['checkbox', 'switch']]]);
    assert.deepEqual(handsOffSteps(['Leave Full Name empty'])[0]?.roles, ['textbox', 'searchbox', 'spinbutton', 'combobox']);
    const without = handsOffSteps(['Submit without ticking the consent box'])[0];
    assert.deepEqual([without?.phrase, without?.roles], ['consent box', ['checkbox', 'switch']]);
    assert.equal(resolveHandsOff([without!], CONTACT)[0]?.role, 'checkbox');
    assert.deepEqual(handsOffSteps(['Click "Send message" on the empty form', 'Enter R2D2 in Full Name']), []);
  });

  it('resolves the rule to the page field: by name, or the only field of its kind', () => {
    const consent = resolveHandsOff(handsOffSteps(['Leave the consent checkbox unticked']), CONTACT);
    assert.deepEqual(consent.map((p) => [p.role, p.name]), [['checkbox', 'I agree that Nimbus Home Services may contact me about this request.']]);
    const name = resolveHandsOff(handsOffSteps(['Leave Full Name empty']), CONTACT);
    assert.deepEqual(name.map((p) => p.name), ['Full name']);
    const all = resolveHandsOff(handsOffSteps(['Leave all fields empty']), CONTACT);
    assert.deepEqual(all.map((p) => p.name), ['Full name', 'Email address', 'Subject', 'Message']);
    // Words that match no field protect nothing.
    assert.deepEqual(resolveHandsOff(handsOffSteps(['Leave the promo code empty']), CONTACT), []);
  });

  it('blocks calls that would change a protected field, the label included', () => {
    const fields = resolveHandsOff(handsOffSteps(['Leave the consent checkbox unticked']), CONTACT);
    const corpus = [CONTACT];
    assert.match(handsOffConflict('browser_click', { target: 'f10e52' }, corpus, fields) ?? '', /step 1 says "Leave the consent checkbox unticked"/);
    assert.ok(handsOffConflict('browser_click', { target: 'f10e53' }, corpus, fields)); // the label ticks it too
    assert.ok(handsOffConflict('browser_fill_form', { fields: [{ target: 'f10e35', value: 'Asha' }, { target: 'f10e52', value: 'true' }] }, corpus, fields));
    assert.equal(handsOffConflict('browser_click', { target: 'f10e56' }, corpus, fields), null);
    assert.equal(handsOffConflict('browser_fill_form', { fields: [{ target: 'f10e35', value: 'Asha' }] }, corpus, fields), null);
    assert.equal(handsOffConflict('browser_snapshot', {}, corpus, fields), null);
    // After a reload the refs change; the field is found by its line in the latest result.
    const reloaded = CONTACT.replace(/f10e/g, 'f11e');
    assert.ok(handsOffConflict('browser_click', { target: 'f11e52' }, [CONTACT, reloaded], fields));
  });

  it('adds the Back tool and step notes only when the steps need them', () => {
    const back = tc({ scenario: 'Verify form state after browser Back and refresh', steps: ['Submit the form successfully', 'Press the browser Back button', 'Refresh the page'] });
    assert.deepEqual(extraToolsFor(back.steps.join('\n')), ['browser_navigate_back']);
    assert.deepEqual(extraToolsFor(tc().steps.join('\n')), []);
    const set = buildToolSet([...MCP_TOOLS, { name: 'browser_navigate_back', description: 'Back', inputSchema: { type: 'object', properties: {} } }], SITE, ['browser_navigate_back']);
    assert.ok(set.defs.some((d) => d.function.name === 'browser_navigate_back'));
    assert.equal(buildToolSet(MCP_TOOLS, SITE).validate('browser_navigate_back', '{}').ok, false);
    const notes = stepNotes(back, ['browser_navigate_back']);
    assert.ok(notes.some((n) => /browser_navigate_back/.test(n)) && notes.some((n) => /refresh the page/i.test(n)));
    const leave = stepNotes(tc({ steps: ['Leave the consent checkbox unticked'] }), []);
    assert.match(leave[0] ?? '', /^Important: step 1 says "Leave the consent checkbox unticked"\. Do not click/);
    assert.match(testCasePrompt(back, SITE, '', '', ['browser_navigate_back']), /call browser_navigate_back/);
  });

  it('accepts frame-prefixed refs only as whole refs', () => {
    assert.deepEqual(unseenFacts({ observed: [], selectorsUsed: ['f10e52', 'f10e5'] }, [CONTACT]), ['f10e5']);
  });
});

describe('verdict held against the test case (cases from a live Qwen2.5-7B run)', () => {
  it('counts the page actions the steps ask for', () => {
    assert.equal(actionStepCount(['Open the Contact Us page (/contact)']), 0);
    assert.equal(actionStepCount(['Open the Subject dropdown']), 0);
    assert.equal(actionStepCount(['Open the Contact Us page', 'Click "Send message" without entering any data']), 1);
    assert.equal(actionStepCount(['Fill all fields with valid data', 'Leave the consent checkbox unticked', 'Click "Send message"']), 2);
    assert.equal(actionStepCount(['Submit the form successfully', 'Press the browser Back button', 'Refresh the page']), 3);
    assert.equal(actionStepCount(['Click "Send message" on the empty form', 'Inspect each invalid field']), 1);
  });

  it('takes the quoted texts the expected result must show, unless it is negated', () => {
    assert.deepEqual(expectedQuotes('"Please enter a valid email ID." is displayed below the Email field'), ['Please enter a valid email ID.']);
    assert.deepEqual(expectedQuotes('User is redirected to /thank-you and sees "Thank you for contacting us"'), ['Thank you for contacting us']);
    assert.deepEqual(expectedQuotes('Invalid fields have aria-invalid="true" and aria-describedby pointing to their error message'), []);
    assert.deepEqual(expectedQuotes('The form is empty and no error messages are shown'), []);
    assert.deepEqual(expectedQuotes(null), []);
  });

  it('matches cited snapshot lines apart from syntax, never extra words', () => {
    const corpus = [
      '+ - paragraph [ref=f4e87]: Please enter a valid email address.',
      '- combobox "Subject" [required] [ref=f8e45]:\n  - option "General question"',
      '- textbox "Full name" [active] [invalid] [required] [ref=f14e35]',
    ];
    assert.ok(seenIn('paragraph "Please enter a valid email address."', corpus));
    assert.ok(seenIn('option General question', corpus));
    assert.ok(seenIn('Full name [active] [invalid]', corpus));
    assert.ok(!seenIn('textbox "Full name" is empty and [required]', corpus));
    assert.ok(!seenIn('Subject combobox [active]', corpus));
    assert.ok(!seenIn('Please enter a valid email ID.', corpus));
  });

  it('turns a pass with skipped steps, a pass without the expected text, or a contradictory fail into unverified', () => {
    const shown = ['+ - paragraph [ref=e90]: Please confirm that we may contact you.'];
    const consent = { expectedQuotes: ['Please confirm that we may contact you.'], minActions: 2, actionsDone: 7 };
    // TC_011: the right error was shown but the model said fail.
    assert.match(checkAgainstTestCase('fail', shown, consent) ?? '', /said fail, but the expected text/);
    assert.equal(checkAgainstTestCase('pass', shown, consent), null);
    // TC_015: Back and refresh, but the form was never submitted.
    assert.match(checkAgainstTestCase('pass', [], { expectedQuotes: [], minActions: 3, actionsDone: 2 }) ?? '', /ask for 3 page action\(s\) but the agent made 2/);
    // TC_005: the sheet expects "email ID", the page says "email address".
    const email = { expectedQuotes: ['Please enter a valid email ID.'], minActions: 2, actionsDone: 2 };
    assert.match(checkAgainstTestCase('pass', ['paragraph [ref=e87]: Please enter a valid email address.'], email) ?? '', /never showed/);
    assert.equal(checkAgainstTestCase('unverified', [], { expectedQuotes: ['x y z w'], minActions: 5, actionsDone: 0 }), null);
  });
});

describe('test case routing (no LLM)', () => {
  it('sends browser-checkable TCs to the agent and routes the rest by rule', () => {
    assert.deepEqual(routeTestCase(tc()), { route: 'agent' });
    assert.equal(routeTestCase(tc({ scenario: 'Verify the page matches the approved Figma design' })).route, 'manual');
    assert.equal(routeTestCase(tc({ steps: ['Submit the form with a real test mailbox', 'Open the mailbox'] })).route, 'manual');
    assert.equal(routeTestCase(tc({ steps: ['Log in to the CRM'] })).route, 'manual');
    assert.equal(routeTestCase(tc({ scenario: 'Verify there are no serious accessibility violations', steps: ['Run an automated accessibility scan on the page'] })).route, 'audit');
    assert.equal(routeTestCase(tc({ scenario: 'Verify page title and meta description' })).route, 'audit');
    // A field called "Email" is not a mailbox.
    assert.equal(routeTestCase(tc({ scenario: 'Verify invalid email format is rejected', testData: 'Email: asha@' })).route, 'agent');
  });
});

describe('LLM client (OpenAI-compatible server)', () => {
  let fake: FakeServer;
  let cacheDir: string;
  before(async () => {
    cacheDir = await mkdtemp(path.join(os.tmpdir(), 'qa-llm-cache-'));
    fake = await startFakeOpenAI({
      models: ['text-embedding-nomic', 'qwen2.5-7b-instruct-q4'],
      reply: (body) =>
        body.response_format ? { content: '{"ok":true}' } : { content: null, toolCalls: [{ name: 'browser_snapshot', arguments: {} }] },
    });
  });
  after(async () => {
    await fake.close();
    await rm(cacheDir, { recursive: true, force: true });
  });

  it('reports health and picks a stand-in when the configured model is not loaded', async () => {
    const llm = new LlmClient(llmConfig({ baseUrl: fake.baseUrl, model: 'missing-model', cacheDir: null }));
    const h = await llm.health();
    assert.equal(h.reachable, true);
    assert.equal(h.modelAvailable, true);
    assert.equal(h.model, 'qwen2.5-7b-instruct-q4');
    assert.match(h.note ?? '', /not loaded/);
    assert.equal(llm.model, 'qwen2.5-7b-instruct-q4');
  });

  it('says when the server is off, quickly', async () => {
    const llm = new LlmClient(llmConfig({ baseUrl: 'http://127.0.0.1:9/v1', cacheDir: null }));
    const t0 = Date.now();
    const h = await llm.health(1500);
    assert.equal(h.reachable, false);
    assert.ok(h.error);
    assert.ok(Date.now() - t0 < 4000);
  });

  it('sends tools and json_schema, reads tool calls, and caches by request hash', async () => {
    const llm = new LlmClient(llmConfig({ baseUrl: fake.baseUrl, model: 'qwen2.5-7b-instruct-q4', cacheDir }));
    const tools = buildToolSet(MCP_TOOLS, SITE).defs;
    const r1 = await llm.chat({ messages: [{ role: 'user', content: 'go' }], tools });
    assert.equal(r1.toolCalls[0]?.function.name, 'browser_snapshot');
    assert.equal(fake.requests.at(-1)?.tools?.length, tools.length);
    const before2 = fake.requests.length;
    const r2 = await llm.chat({ messages: [{ role: 'user', content: 'go' }], tools });
    assert.equal(r2.cached, true);
    assert.equal(fake.requests.length, before2);
    const r3 = await llm.chat({ messages: [{ role: 'user', content: 'json' }], responseFormat: { name: 'x', schema: { type: 'object' } } });
    assert.equal(r3.content, '{"ok":true}');
    assert.equal(fake.requests.at(-1)?.response_format?.type, 'json_schema');
    assert.ok((await readdir(cacheDir)).length >= 2);
  });

  it('recovers tool calls printed as text', () => {
    const calls = toolCallsFromText('<tool_call>\n{"name": "browser_click", "arguments": {"target": "e60"}}\n</tool_call>');
    assert.deepEqual(calls.map((c) => [c.function.name, c.function.arguments]), [['browser_click', '{"target":"e60"}']]);
  });
});

// ---------- the loop, with a scripted model and a fake browser ----------

type Turn = { content?: string | null; calls?: [string, Record<string, unknown> | string][] };

function scriptedModel(turns: Turn[], log: ChatRequest[] = []): ChatModel {
  let i = 0;
  return {
    model: 'scripted',
    async chat(req): Promise<ChatResult> {
      log.push(req);
      const t = turns[Math.min(i++, turns.length - 1)] ?? {};
      const toolCalls: ToolCall[] = (t.calls ?? []).map(([name, args], k) => ({
        id: `c${i}-${k}`,
        type: 'function',
        function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) },
      }));
      return { content: t.content ?? null, toolCalls, finishReason: null, usage: { prompt: 10, completion: 5 }, ms: 1, cached: false, model: 'scripted' };
    },
  };
}

function fakeBrowser(log: { tool: string; args: Record<string, unknown> }[] = []): AgentBrowser {
  return {
    async call(tool, args) {
      log.push({ tool, args });
      if (tool === 'browser_click' && args.target === 'e99') throw new McpToolError(tool, '### Error\nRef e99 not found in the current page snapshot.');
      const diff =
        tool === 'browser_click'
          ? '### Snapshot changes since r1\n```diff\n+ - paragraph [ref=e86]: Please enter a name using letters only.\n```'
          : '### Snapshot changes since r1\n```diff\n- None\n```';
      return { text: `### Page\n- Page URL: ${SITE}\n- Page Title: Contact us\n${diff}`, pageUrl: SITE, pageTitle: 'Contact us' };
    },
    readSnapshot: async () => SNAPSHOT,
  };
}

function job(model: ChatModel, browser: AgentBrowser, over: Partial<JobInput> = {}): JobInput {
  return {
    tcId: 'TC_004',
    system: 'system',
    prompt: `Test case TC_004\n\nCurrent page:\n${SNAPSHOT}`,
    initialCorpus: [SNAPSHOT],
    model,
    browser,
    tools: buildToolSet(MCP_TOOLS, SITE),
    trim: DEFAULT_TRIM,
    maxSteps: 15,
    timeoutMs: 10_000,
    screenshotName: (l) => ({ arg: `screenshots/TC_004-${l}.png`, evidence: `agent/classic/screenshots/TC_004-${l}.png` }),
    stepScreenshots: false,
    ...over,
  };
}

const ANSWER = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ tcId: 'TC_004', status: 'pass', observed: ['Please enter a name using letters only.'], selectorsUsed: ['e35', 'e60'], screenshot: null, reason: 'The error is shown.', ...over });

describe('no-LLM fallback', () => {
  it('writes schema-valid results without a browser when LM Studio is off', async () => {
    const itemDir = await mkdtemp(path.join(os.tmpdir(), 'qa-agent-item-'));
    try {
      const events: string[] = [];
      const { evidence } = await runAgent({
        itemDir,
        ingest: {
          itemId: 'NHS-001_contact-us',
          kind: 'form',
          page: { path: '/contact', url: null },
          testCases: [tc(), tc({ id: 'TC_018', scenario: 'Verify the page matches the approved Figma design' })],
        },
        theme: 'classic',
        baseUrl: 'http://localhost:4000',
        tcs: 'auto',
        model: scriptedModel([]),
        health: { reachable: false, baseUrl: 'http://localhost:1234/v1', model: 'm', configuredModel: 'm', models: [], modelAvailable: false, ms: 1, error: 'connection refused: the server is not running', note: null },
        temperature: 0,
        headless: true,
        onEvent: (e) => events.push(e.type),
      });
      assert.equal(evidence.mode, 'no-llm');
      assert.equal(evidence.session, null);
      assert.deepEqual(evidence.results.map((r) => [r.tcId, r.status, r.source]), [
        ['TC_004', 'unverified', 'no-llm'],
        ['TC_018', 'manual', 'rule'],
      ]);
      assert.match(evidence.results[0]?.reason ?? '', /LM Studio is not available/);
      assert.deepEqual(evidence.summary, { pass: 0, fail: 0, unverified: 1, manual: 1 });
      assert.ok(evidence.warnings.some((w) => /no-LLM mode/.test(w)));
      assert.ok(events.includes('result'));
      validateAgentEvidence(evidence);
      // A forged "pass" without the agent is refused by the schema.
      const forged = structuredClone(evidence);
      (forged.results[0] as { status: string }).status = 'pass';
      assert.throws(() => validateAgentEvidence(forged));
    } finally {
      await rm(itemDir, { recursive: true, force: true });
    }
  });
});

describe('agent loop', () => {
  it('runs a TC end to end: tools, then a structured, checked answer', async () => {
    const reqs: ChatRequest[] = [];
    const calls: { tool: string; args: Record<string, unknown> }[] = [];
    const model = scriptedModel(
      [
        { content: 'I will type the test data.', calls: [['browser_type', { target: 'e35', element: 'Full name', text: 'R2D2' }]] },
        { calls: [['browser_click', { target: 'e60', element: 'Send message' }]] },
        { content: 'The error message is shown.' },
        { content: ANSWER() },
      ],
      reqs,
    );
    const out = await runAgentJob(job(model, fakeBrowser(calls), { stepScreenshots: true }));
    assert.equal(out.status, 'pass');
    assert.equal(out.toolCalls, 2);
    assert.deepEqual(out.answer?.observed, ['Please enter a name using letters only.']);
    assert.deepEqual(out.checks, { schemaValid: true, retried: false, unseen: [] });
    // The final request asks for json_schema and sends no tools.
    assert.ok(reqs.at(-1)?.responseFormat && !reqs.at(-1)?.tools);
    // A screenshot after each action, outside the step count.
    assert.deepEqual(calls.map((c) => c.tool), ['browser_type', 'browser_take_screenshot', 'browser_click', 'browser_take_screenshot']);
    assert.equal(out.screenshots.length, 2);
  });

  it('retries once on an invalid final answer, then gives up as unverified', async () => {
    const ok = await runAgentJob(job(scriptedModel([{ content: 'Done.' }, { content: 'status: pass' }, { content: ANSWER({ status: 'fail', observed: [], reason: 'No error.' }) }]), fakeBrowser()));
    assert.equal(ok.status, 'fail');
    assert.equal(ok.checks?.retried, true);
    const bad = await runAgentJob(job(scriptedModel([{ content: 'Done.' }, { content: 'nope' }, { content: '{"status":"pass"}' }]), fakeBrowser()));
    assert.equal(bad.status, 'unverified');
    assert.match(bad.reason, /not valid JSON/);
    assert.equal(bad.checks?.schemaValid, false);
  });

  it('turns an answer with invented text into unverified', async () => {
    const out = await runAgentJob(
      job(scriptedModel([{ content: ANSWER({ observed: ['Name is invalid.'] }) }]), fakeBrowser()),
    );
    assert.equal(out.status, 'unverified');
    assert.match(out.reason, /not seen/);
    assert.equal(out.rejectedAnswer?.status, 'pass');
  });

  it('feeds tool errors and blocked calls back to the model', async () => {
    const reqs: ChatRequest[] = [];
    const out = await runAgentJob(
      job(
        scriptedModel(
          [
            { calls: [['browser_evaluate', { function: '() => 1' }], ['browser_click', { target: 'e99' }], ['browser_navigate', { url: 'https://example.org' }]] },
            { content: ANSWER({ status: 'unverified', observed: [], selectorsUsed: [], reason: 'Could not act.' }) },
          ],
          reqs,
        ),
        fakeBrowser(),
      ),
    );
    assert.equal(out.status, 'unverified');
    assert.deepEqual(out.steps.map((s) => s.ok), [false, false, false]);
    const toolMsgs = reqs[1]?.messages.filter((m) => m.role === 'tool').map((m) => m.content) ?? [];
    assert.match(toolMsgs[0] ?? '', /not available/);
    assert.match(toolMsgs[1] ?? '', /Ref e99 not found/);
    assert.match(toolMsgs[2] ?? '', /Only pages of the site under test/);
  });

  it('blocks a call the step guard refuses; it never reaches the browser', async () => {
    const reqs: ChatRequest[] = [];
    const calls: { tool: string; args: Record<string, unknown> }[] = [];
    const fields = resolveHandsOff(handsOffSteps(['Leave the consent checkbox unticked']), CONTACT);
    const out = await runAgentJob(
      job(
        scriptedModel(
          [
            { calls: [['browser_click', { target: 'f10e52' }], ['browser_click', { target: 'e60' }]] },
            { content: ANSWER() },
          ],
          reqs,
        ),
        fakeBrowser(calls),
        { initialCorpus: [SNAPSHOT, CONTACT], guard: (tool, args, corpus) => handsOffConflict(tool, args, corpus, fields) },
      ),
    );
    assert.deepEqual(calls.map((c) => c.args.target), ['e60']);
    assert.deepEqual(out.steps.map((s) => s.ok), [false, true]);
    const toolMsgs = reqs[1]?.messages.filter((m) => m.role === 'tool').map((m) => m.content) ?? [];
    assert.match(toolMsgs[0] ?? '', /^Error: Not run: step 1 says/);
    assert.equal(out.status, 'pass');
  });

  it('shows the field value after typing, and holds the verdict against the test case', async () => {
    const reqs: ChatRequest[] = [];
    const browser: AgentBrowser = {
      async call(tool) {
        const text =
          tool === 'browser_snapshot'
            ? '### Snapshot\n```yaml\n- textbox "Mobile number" [required] [ref=e41]: "9876543210"\n- button "Send message" [ref=e60]\n```'
            : "### Ran Playwright code\n```js\nawait page.fill('98765432109');\n```";
        return { text, pageUrl: SITE, pageTitle: 'Contact us' };
      },
      readSnapshot: async () => null,
    };
    const answer = ANSWER({ observed: ['textbox "Mobile number" [required]: "9876543210"'], selectorsUsed: ['e41'], reason: 'Ten digits kept.' });
    const run = (minActions: number) =>
      runAgentJob(
        job(scriptedModel([{ calls: [['browser_type', { target: 'e41', text: '98765432109' }]] }, { content: answer }], reqs), browser, {
          testCase: { expected: 'The field holds at most 10 digits', expectedQuotes: [], minActions },
        }),
      );
    const ok = await run(1);
    const toolMsg = reqs[1]?.messages.find((m) => m.role === 'tool')?.content ?? '';
    assert.match(toolMsg, /^Done\. The field\(s\) now:\n- textbox "Mobile number" \[required\] \[ref=e41\]: "9876543210"$/);
    assert.equal(ok.status, 'pass', ok.reason);
    const skipped = await run(2);
    assert.equal(skipped.status, 'unverified');
    assert.match(skipped.reason, /ask for 2 page action\(s\) but the agent made 1/);
    assert.equal(skipped.rejectedAnswer?.status, 'pass');
  });

  it('stops at the step limit with unverified, never pass', async () => {
    const loop = scriptedModel([{ calls: [['browser_snapshot', {}]] }]);
    const out = await runAgentJob(job(loop, fakeBrowser(), { maxSteps: 3 }));
    assert.equal(out.status, 'unverified');
    assert.match(out.reason, /Step limit reached \(3 tool calls\)/);
    assert.equal(out.toolCalls, 3);
  });

  it('stops at the timeout with unverified', async () => {
    const slow: ChatModel = {
      model: 'slow',
      chat: (req) =>
        new Promise((_, reject) => {
          req.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    };
    const t0 = Date.now();
    const out = await runAgentJob(job(slow, fakeBrowser(), { timeoutMs: 300 }));
    assert.equal(out.status, 'unverified');
    assert.match(out.reason, /Timed out/);
    assert.ok(Date.now() - t0 < 3000);
  });

  it('stops when asked to (Stop button)', async () => {
    const ctl = new AbortController();
    ctl.abort();
    const out = await runAgentJob(job(scriptedModel([{ content: ANSWER() }]), fakeBrowser(), { signal: ctl.signal }));
    assert.equal(out.status, 'unverified');
    assert.match(out.reason, /Stopped/);
  });

  it('keeps the history small: old tool results are shortened', () => {
    const big = 'x'.repeat(1000);
    const msgs = [
      { role: 'system' as const, content: 's' },
      { role: 'tool' as const, tool_call_id: '1', content: big },
      { role: 'tool' as const, tool_call_id: '2', content: big },
      { role: 'tool' as const, tool_call_id: '3', content: big },
    ];
    const out = compactHistory(msgs, 2);
    assert.ok((out[1] as { content: string }).content.length < 400);
    assert.equal((out[3] as { content: string }).content.length, 1000);
  });
});
