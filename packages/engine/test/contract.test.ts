/**
 * Contract builder (M5) on real discovery output: test/fixtures/evidence/*.classic.json (copied from
 * workspace/ with `npm run fixtures:evidence`) and the golden ingest files. No browser, no LM Studio:
 * the LLM mapper is exercised with a scripted model.
 */
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AgentRunEvidence, TcAgentResult } from '../src/agent/types.js';
import { approveContract, buildContract, ContractApprovedError } from '../src/contract/build.js';
import { fieldsMentioned, findField, parseTestData, quotedTexts, relativeDate, sameMessage } from '../src/contract/match.js';
import type { Contract } from '../src/contract/types.js';
import { checkContract, contractHash } from '../src/contract/validate.js';
import type { Evidence } from '../src/discovery/types.js';
import type { IngestResult } from '../src/ingest/types.js';
import type { ChatModel, ChatRequest, ChatResult, LlmHealth } from '../src/llm/client.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ITEMS = ['NHS-001_contact-us', 'NHS-002_service-enquiry', 'NHS-003_booking-multistep', 'NHS-004_events-page', 'NHS-005_video-banner'] as const;
type Item = (typeof ITEMS)[number];

const tmpDirs: string[] = [];
after(async () => {
  for (const d of tmpDirs) await rm(d, { recursive: true, force: true });
});

/** A throwaway item folder with the golden ingest and the fixture evidence (and optional agent results). */
async function itemDir(item: Item, agent?: TcAgentResult[]): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), `qa-contract-${item.slice(0, 7)}-`));
  tmpDirs.push(dir);
  await copyFile(path.join(here, 'golden', `${item}.ingest.json`), path.join(dir, 'ingest.json'));
  await copyFile(path.join(here, 'fixtures', 'evidence', `${item}.classic.json`), path.join(dir, 'evidence.classic.json'));
  if (agent) {
    const run = { schemaVersion: 1, itemId: item, theme: 'classic', mode: 'agent', results: agent } as unknown as AgentRunEvidence;
    await writeFile(path.join(dir, 'agent.classic.json'), JSON.stringify(run));
  }
  return dir;
}

const build = async (item: Item, extra: Partial<Parameters<typeof buildContract>[0]> = {}) => {
  const dir = extra.itemDir ?? (await itemDir(item));
  return { dir, ...(await buildContract({ itemDir: dir, theme: 'classic', model: null, health: null, ...extra })) };
};

const tc = (c: Contract, id: string) => {
  const t = c.testCases.find((x) => x.tcId === id);
  assert.ok(t, `${id} in contract`);
  return t;
};
const checksOf = (c: Contract, id: string) => tc(c, id).checks.map((k) => c.checks.find((x) => x.id === k)!);

async function sources(dir: string) {
  return {
    ingest: JSON.parse(await readFile(path.join(dir, 'ingest.json'), 'utf8')) as IngestResult,
    evidence: JSON.parse(await readFile(path.join(dir, 'evidence.classic.json'), 'utf8')) as Evidence,
    agent: null,
  };
}

describe('match helpers', () => {
  const fields = [
    { key: 'fullName', label: 'Full name', brdName: 'Full Name' },
    { key: 'email', label: 'Email address', brdName: 'Email ID' },
    { key: 'mobile', label: 'Mobile number', brdName: null },
  ];
  it('finds a field by label, BRD name or key words', () => {
    assert.equal(findField('Full Name', fields)?.key, 'fullName');
    assert.equal(findField('Email ID', fields)?.key, 'email');
    assert.equal(findField('Mobile Number', fields)?.key, 'mobile');
    assert.equal(findField('Postcode', fields), null);
  });
  it('lists the fields a sentence mentions', () => {
    assert.deepEqual(fieldsMentioned('Leave Mobile Number empty and fill Full Name', fields).map((f) => f.key).sort(), ['fullName', 'mobile']);
  });
  it('parses test data, quotes, dates and message equality', () => {
    assert.deepEqual(parseTestData('Full Name: R2D2\nEmail ID: asha@'), { 'Full Name': 'R2D2', 'Email ID': 'asha@' });
    assert.deepEqual(quotedTexts('"Please enter a valid email ID." is displayed'), ['Please enter a valid email ID.']);
    assert.equal(relativeDate('Enter yesterday\'s date'), 'today-1d');
    assert.ok(sameMessage('Please enter  your name.', '"please enter your name."'));
  });
});

describe('buildContract (rules only, real evidence)', () => {
  for (const item of ITEMS) {
    it(`${item}: valid, every TC once, automated only through verified checks`, async () => {
      const { contract: c, dir } = await build(item);
      const src = await sources(dir);
      assert.equal(c.status, 'draft');
      assert.equal(c.mapping.mode, 'rules');
      assert.deepEqual(c.testCases.map((t) => t.tcId), src.ingest.testCases.map((t) => t.id));
      for (const t of c.testCases) {
        if (t.status === 'automated') assert.ok(t.checks.length && checksOf(c, t.tcId).every((k) => k.verified), `${t.tcId} automated through verified checks`);
        else assert.ok(t.reason, `${t.tcId} ${t.status} has a reason`);
      }
      assert.deepEqual(checkContract(c, src).errors, []);
      // Verified message texts all come from the evidence (rule 3).
      const ev = JSON.stringify(src.evidence);
      for (const k of c.checks) for (const e of k.expected) if (e.verified && e.kind === 'message') assert.ok(ev.includes(JSON.stringify(e.value)), `${k.id} "${e.value}" is in the evidence`);
    });
  }

  it('NHS-001: empty submit → required matrix; sheet/page text mismatch goes to review', async () => {
    const { contract: c } = await build('NHS-001_contact-us');
    assert.equal(checksOf(c, 'TC_003')[0]?.kind, 'required-empty');
    const t5 = tc(c, 'TC_005');
    assert.equal(t5.status, 'automated');
    assert.equal(t5.expectedText?.match, 'differs');
    assert.equal(t5.expectedText?.page, 'Please enter a valid email address.');
    assert.ok(c.review.some((r) => r.kind === 'message-mismatch' && r.ref === 'TC_005'));
    for (const id of ['TC_016', 'TC_017', 'TC_018']) assert.equal(tc(c, id).status, 'manual');
    const t13 = tc(c, 'TC_013');
    assert.equal(t13.status, 'unverified');
    assert.match(t13.reason ?? '', /focus/);
  });

  it('NHS-002: a conditional field gets the action that shows it; unseen options stay unverified', async () => {
    const { contract: c } = await build('NHS-002_service-enquiry');
    const [ref] = checksOf(c, 'TC_015');
    assert.equal(ref?.kind, 'invalid-value');
    assert.equal(ref?.actions[0]?.action, 'check');
    assert.equal(ref?.expected[0]?.value, 'Please enter a valid referral code, for example SUN-1234.');
    assert.equal(tc(c, 'TC_015').status, 'automated');
    assert.equal(checksOf(c, 'TC_004')[0]?.kind, 'required-empty');
    const t6 = tc(c, 'TC_006');
    assert.equal(t6.status, 'unverified');
    assert.match(t6.reason ?? '', /Bengaluru/);
  });

  it('NHS-003: required errors per step; Back is a step-back check with what was not observed', async () => {
    const { contract: c } = await build('NHS-003_booking-multistep');
    assert.deepEqual(['TC_002', 'TC_008', 'TC_013'].map((id) => checksOf(c, id)[0]?.step), [0, 1, 2]);
    for (const id of ['TC_002', 'TC_008', 'TC_013']) assert.equal(tc(c, id).status, 'automated');
    const [back] = checksOf(c, 'TC_007');
    assert.equal(back?.kind, 'step-back');
    assert.equal(back?.actions[0]?.target, 'Back');
    assert.equal(tc(c, 'TC_007').status, 'unverified');
  });

  it('NHS-004/005: actions on components, keys and judgement-only cases', async () => {
    const e4 = (await build('NHS-004_events-page')).contract;
    const [filter] = checksOf(e4, 'TC_011');
    assert.equal(filter?.kind, 'component-action');
    assert.equal(filter?.actions[0]?.target, 'Workshops');
    assert.equal(checksOf(e4, 'TC_005')[0]?.actions[0]?.target, 'Show slide 3 of 4: Community Solar Clean-up Day');
    assert.equal(checksOf(e4, 'TC_009')[0]?.actions.length, 2, '"twice" clicks twice');
    assert.equal(tc(e4, 'TC_018').status, 'manual');
    const e5 = (await build('NHS-005_video-banner')).contract;
    assert.deepEqual(checksOf(e5, 'TC_007')[0]?.actions.map((a) => [a.action, a.value]), [['press', 'K']]);
    assert.equal(tc(e5, 'TC_007').status, 'unverified');
    for (const id of ['TC_013', 'TC_015']) assert.equal(tc(e5, id).status, 'manual');
    assert.equal(checksOf(e5, 'TC_011')[0]?.kind, 'link-target');
  });

  it("uses what a checked agent answer observed, and nothing from a rejected one", async () => {
    const base: TcAgentResult = {
      tcId: 'TC_006', title: null, status: 'pass', reason: 'Captions shown', source: 'agent',
      observed: ['button "Captions" [pressed]'], selectorsUsed: [], screenshot: null,
      checks: { schemaValid: true, retried: false, unseen: [] }, rejectedAnswer: null, steps: [], toolCalls: 2, llm: null, ms: 1, transcript: null,
    };
    const rejected: TcAgentResult = { ...base, tcId: 'TC_005', status: 'unverified', observed: ['button "Mute"'], rejectedAnswer: { status: 'pass', reason: 'x', observed: ['button "Mute"'] } as never };
    const { contract: c, dir } = await build('NHS-005_video-banner', { itemDir: await itemDir('NHS-005_video-banner', [base, rejected]) });
    const t6 = tc(c, 'TC_006');
    assert.equal(t6.status, 'automated');
    assert.equal(t6.agent?.status, 'pass');
    assert.equal(checksOf(c, 'TC_006')[0]?.expected[0]?.source, 'agent');
    assert.ok(c.review.some((r) => r.kind === 'agent-steps' && r.ref === 'TC_006'));
    assert.equal(tc(c, 'TC_005').status, 'unverified');
    assert.ok(c.sources.agent);
    assert.deepEqual(checkContract(c, { ...(await sources(dir)), agent: [base, rejected] }).errors, []);
  });
});

describe('checkContract rejects what codegen must not trust', () => {
  it('flags automated-through-unverified, sheet text marked verified, invented text, bad locators and missing TCs', async () => {
    const { contract, dir } = await build('NHS-001_contact-us');
    const src = await sources(dir);
    const c = structuredClone(contract);
    const open = c.checks.find((k) => !k.verified)!;
    const t13 = c.testCases.find((t) => t.tcId === 'TC_013')!;
    Object.assign(t13, { status: 'automated', reason: null, checks: [open.id] });
    const msg = c.checks.find((k) => k.kind === 'invalid-value')!;
    msg.expected[0] = { ...msg.expected[0]!, value: 'An invented message.' };
    c.form!.fields[0]!.locator = { strategy: 'css', playwright: "locator('form > div:nth-child(2) input')", count: 1, unique: true } as never;
    c.testCases = c.testCases.filter((t) => t.tcId !== 'TC_001');
    const { errors } = checkContract(c, src);
    const has = (re: RegExp) => assert.ok(errors.some((e) => re.test(e)), `expected an error like ${re}: ${errors.join(' | ')}`);
    has(/TC_013 is automated but CHK-\d+ is not verified/);
    has(/"An invented message\." is marked verified but does not appear in the evidence/);
    has(/nth-child/);
    has(/TC_001 is missing/);
    // Sheet text marked verified is stopped by the schema itself (rule 3).
    const s = structuredClone(contract);
    const req = s.checks.find((k) => k.kind === 'required-empty')!;
    req.expected[0] = { ...req.expected[0]!, source: 'sheet' };
    assert.ok(checkContract(s, src).errors.some((e) => /expected\/0\/verified must be equal to constant/.test(e)));
  });
});

describe('approval', () => {
  it('records a hash; any edit voids it; rebuild needs --force', async () => {
    const { dir } = await build('NHS-001_contact-us');
    const { contract: a } = await approveContract(dir, 'classic', 'QA lead');
    assert.equal(a.status, 'approved');
    assert.equal(a.approval?.by, 'QA lead');
    assert.equal(a.approval?.hash, contractHash(a));
    const src = await sources(dir);
    assert.deepEqual(checkContract(a, src).errors, []);
    const edited = structuredClone(a);
    edited.testCases[0]!.title = 'Edited after approval';
    assert.ok(checkContract(edited, src).errors.some((e) => /changed after it was approved/.test(e)));
    await assert.rejects(buildContract({ itemDir: dir, theme: 'classic', model: null, health: null }), ContractApprovedError);
    const again = await buildContract({ itemDir: dir, theme: 'classic', model: null, health: null, force: true });
    assert.equal(again.contract.status, 'draft');
  });
});

/** A scripted stand-in for LM Studio: answers by test case id, sees the json_schema enum of check ids. */
function scriptedModel(answer: (tcId: string, ids: string[], attempt: number) => string): ChatModel & { calls: { tcId: string; attempt: number }[] } {
  const calls: { tcId: string; attempt: number }[] = [];
  return {
    model: 'scripted',
    calls,
    async chat(req: ChatRequest): Promise<ChatResult> {
      const user = String(req.messages.find((m) => m.role === 'user')?.content ?? '');
      const tcId = /Test case (\S+?):/.exec(user)?.[1] ?? '?';
      const schema = req.responseFormat?.schema as { properties: { checks: { items: { enum: string[] } } } };
      const attempt = (req.messages.length - 2) / 2;
      calls.push({ tcId, attempt });
      const content = answer(tcId, schema.properties.checks.items.enum, attempt);
      return { content, toolCalls: [], finishReason: 'stop', usage: { prompt: 10, completion: 10 }, ms: 1, cached: false, model: 'scripted' };
    },
  };
}

const HEALTH: LlmHealth = { reachable: true, baseUrl: 'http://scripted', model: 'scripted', configuredModel: 'scripted', models: ['scripted'], modelAvailable: true, ms: 1, error: null, note: null };

describe('LLM mapping (scripted model)', () => {
  it('keeps confident rule mappings, uses the model where no rule matched, retries invalid answers', async () => {
    const dir = await itemDir('NHS-004_events-page');
    const ref = (await buildContract({ itemDir: dir, theme: 'classic', model: null, health: null, force: true })).contract;
    const pageLoad = ref.checks.find((k) => k.kind === 'page-load')!.id;
    const consoleAudit = ref.checks.find((k) => k.kind === 'audit-console')!.id;
    const model = scriptedModel((tcId, ids, attempt) => {
      assert.ok(ids.includes(pageLoad), 'the enum lists the real check ids');
      if (tcId === 'TC_013') return JSON.stringify({ status: 'automated', checks: [pageLoad], reason: 'The cards are on the page.' });
      if (tcId === 'TC_007') return JSON.stringify({ status: 'manual', checks: [], reason: 'Timing needs a person.' });
      if (tcId === 'TC_010') return attempt === 0 ? 'Sure! Here is the mapping.' : JSON.stringify({ status: 'unverified', checks: [], reason: 'Scroll position not observed.' });
      if (tcId === 'TC_012') return JSON.stringify({ status: 'automated', checks: ['CHK-999'], reason: 'invented id' });
      if (tcId === 'TC_014') return JSON.stringify({ status: 'unverified', checks: [], reason: 'Disagrees.' });
      return JSON.stringify({ status: tcId === 'TC_001' ? 'automated' : 'unverified', checks: tcId === 'TC_001' ? [pageLoad] : [], reason: 'ok' });
    });
    const { contract: c, warnings } = await buildContract({ itemDir: dir, theme: 'classic', model, health: HEALTH, force: true });
    assert.equal(c.mapping.mode, 'llm');
    assert.equal(c.mapping.model, 'scripted');
    // No rule matched: the model's proposal is used, through verified checks only.
    const t13 = tc(c, 'TC_013');
    assert.deepEqual([t13.status, t13.source, t13.checks], ['automated', 'llm', [pageLoad]]);
    assert.ok(c.review.some((r) => r.kind === 'needs-mapping' && r.ref === 'TC_013'));
    assert.deepEqual([tc(c, 'TC_007').status, tc(c, 'TC_007').source], ['manual', 'llm']);
    // Not JSON first: one retry.
    assert.deepEqual(model.calls.filter((x) => x.tcId === 'TC_010').map((x) => x.attempt), [0, 1]);
    assert.equal(tc(c, 'TC_010').source, 'llm');
    // An id outside the enum fails validation twice: the rules' mapping stays, with a warning.
    assert.equal(tc(c, 'TC_012').source, 'rule');
    assert.equal(tc(c, 'TC_012').llm, null);
    assert.ok(warnings.some((w) => /no valid mapping for 1/.test(w)));
    // Confident rule (console audit): kept, the disagreement goes to review.
    const t14 = tc(c, 'TC_014');
    assert.deepEqual([t14.status, t14.source, t14.checks], ['automated', 'rule', [consoleAudit]]);
    assert.ok(c.review.some((r) => r.kind === 'llm-disagrees' && r.ref === 'TC_014'));
    // Manual-by-rule TCs never reach the model.
    assert.ok(!model.calls.some((x) => x.tcId === 'TC_017' || x.tcId === 'TC_018'));
  });

  it('a model that names an unverified check cannot make a TC automated', async () => {
    const dir = await itemDir('NHS-004_events-page');
    const ref = (await buildContract({ itemDir: dir, theme: 'classic', model: null, health: null, force: true })).contract;
    const open = ref.checks.find((k) => !k.verified && k.origin === 'catalogue') ?? ref.checks.find((k) => !k.verified)!;
    const model = scriptedModel((tcId) => JSON.stringify(tcId === 'TC_013' ? { status: 'automated', checks: [open.id], reason: 'Looks right.' } : { status: 'unverified', checks: [], reason: 'n/a' }));
    const { contract: c } = await buildContract({ itemDir: dir, theme: 'classic', model, health: HEALTH, force: true });
    const t13 = tc(c, 'TC_013');
    assert.equal(t13.status, 'unverified');
    assert.match(t13.reason ?? '', /not verified/);
  });
});
