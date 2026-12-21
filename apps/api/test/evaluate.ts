/** Real HTTP, SQLite, Nimbus, Playwright MCP and generated Chromium tests, with isolated files and ports. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { startFakeOpenAI } from '../../../packages/engine/test/helpers/fake-openai.js';
import { contact, isolate, listen } from './harness.js';

const dir = await isolate();
console.log('Isolated evaluation artifacts:', dir);
const { startDemoSite, stopDemoSite } = await import('@qa-studio/engine');
const probe = createServer().listen(0);
await once(probe, 'listening');
const site = 'http://localhost:' + (probe.address() as AddressInfo).port;
probe.close();
await once(probe, 'close');
const demo = await startDemoSite(site);
try {
  let h = await listen(site);
  try {
    const { request, events, upload, api, origin } = h;
    const base = '/items/' + contact;
    const session = async (options: object) => '/agent-sessions/' + (await request(base + '/discover', options, 202)).sessionId;
    const launch = async () => '/runs/' + (await request('/runs', { itemIds: [contact], env: site, theme: 'classic', browsers: ['chromium'] }, 202)).runId;
    const file = async (url: string, mime: RegExp) => {
      const response = await fetch(url);
      assert.equal(response.status, 200, url);
      assert.match(response.headers.get('content-type') ?? '', mime);
      assert.ok((await response.arrayBuffer()).byteLength > 0);
    };
    assert.equal((await upload()).ingest.testCases.length, 20);
    console.log('M1/M2: demo started, parsed 20 Contact Us cases.');
    const first = await session({ useLlm: false });
    const queued = await session({ theme: 'modern', useLlm: false });
    assert.equal((await request(queued)).status, 'queued');
    await request(queued + '/stop', {}, 202);
    await events(queued, 'stopped');
    const discovery = await events(first, 'completed');
    const shot = discovery.find(e => e.type === 'screenshot');
    assert.ok(shot, 'missing discovery screenshot');
    await file(origin + shot.url, /image\/png/);
    assert.equal(discovery.find(e => e.type === 'mode')?.model, null);
    assert.equal((await request(base + '/artifacts/evidence')).form.success.kind, 'redirect');
    assert.deepEqual(await events(first, 'completed', 2), discovery.slice(2));
    const cancel = await session({ useLlm: false });
    const live = await fetch(api + cancel + '/stream', { signal: AbortSignal.timeout(30000) });
    const reader = live.body!.getReader();
    let buffer = '';
    while (!buffer.includes('"type":"phase"')) {
      const { done, value } = await reader.read();
      assert.ok(!done, 'discovery finished without a phase event');
      buffer += new TextDecoder().decode(value);
    }
    await request(cancel + '/stop', {}, 202);
    await reader.cancel();
    await events(cancel, 'stopped');
    assert.equal((await request(base + '/artifacts/evidence')).form.success.kind, 'redirect');
    console.log('M3/M7: real discovery, screenshot, live SSE, replay, queued and active stop verified.');

    const fake = await startFakeOpenAI({
      models: ['fake-model'],
      reply: (body, n) => {
        if (!n) return { toolCalls: [{ name: 'browser_snapshot', arguments: {} }] };
        return { content: body.response_format ? JSON.stringify({
          tcId: 'TC_009', status: 'pass', observed: ['An invented option'], selectorsUsed: [], screenshot: null, reason: 'Test guardrail',
        }) : 'Ready for validation.' };
      },
    });
    process.env.LLM_BASE_URL = fake.baseUrl;
    try {
      assert.equal((await request('/llm/health')).modelAvailable, true);
      const trial = await session({ tcId: 'TC_009' });
      const timeline = await events(trial, 'completed');
      const result = timeline.find(e => e.type === 'result')?.result;
      assert.equal(result?.status, 'unverified');
      assert.match(result.reason, /not seen/);
      assert.ok(result.steps.some((s: { ok: boolean }) => s.ok));
      assert.ok((await request(trial)).tokens > 0);
      assert.equal((await request(base + '/artifacts/agent')).mode, 'no-llm');
      const video = 'NHS-005_video-banner';
      await upload(video);
      const full = await request('/items/' + video + '/discover', { theme: 'modern' }, 202);
      const modern = await events('/agent-sessions/' + full.id, 'completed');
      assert.equal(modern.filter(e => e.record?.tool === 'browser_start_tracing').length, 1);
      assert.equal(modern.filter(e => e.type === 'result').length, 16);
      const agent = await request('/items/' + video + '/artifacts/agent?theme=modern');
      assert.equal(agent.mode, 'agent');
      const image = modern.find(e => e.type === 'screenshot' && e.label.startsWith('TC_'));
      assert.ok(image, 'expected a live agent screenshot from combined discovery');
      await file(origin + image.url, /image\/png/);
    } finally {
      await fake.close();
    }
    console.log('M4: scripted model with real MCP, rejected fabricated evidence, original item preserved.');
    const { contract } = await request(base + '/contract', {});
    assert.equal(contract.mapping.mode, 'rules');
    await request(base + '/codegen', {}, 409);
    const edit = base + '/contract/classic';
    await request(edit, contract, 200, 'PUT');
    await request(edit + '/approve', { by: 'Evaluation' });
    assert.equal((await request(base + '/codegen', {})).coverage.ok, true);
    const coverage = await request(base + '/coverage');
    assert.equal(coverage.counts.testCases, 20);
    console.log('M5/M6: draft blocked, edit, approval, generation and live coverage verified.');
    const clean = await launch();
    const log = await events(clean, 'passed');
    const report = await request(clean);
    assert.equal(report.tests.length, coverage.counts.tests);
    assert.equal(report.tcs.length, 20);
    assert.equal(report.summary.totals.passed, report.tests.length);
    assert.equal(log.filter(e => e.type === 'test-end').length, report.tests.length);
    assert.ok(log.some(e => e.type === 'log'));
    await file(api + clean + '/export.csv', /csv/);
    await file(api + clean + '/export.json', /json/);
    await file(api + clean + '/report', /html/);
    console.log('Clean run:', report.summary);
    assert.ok((await fetch(site + '/__bugs/api', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ 'wrong-error-text': true }),
    })).ok);
    const broken = await launch();
    await events(broken, 'failed');
    const red = await request(broken);
    assert.equal(red.tcs.find((t: { tcId: string }) => t.tcId === 'TC_005').status, 'fail');
    const attachments = red.tests.flatMap((t: { attachments: { path: string }[] }) => t.attachments);
    for (const ext of ['png', 'zip']) {
      const attachment = attachments.find((a: { path: string }) => a.path.endsWith('.' + ext));
      assert.ok(attachment, 'missing failure ' + ext);
      await file(api + broken + '/' + attachment.path.replaceAll('\\', '/'), ext === 'png' ? /image\/png/ : /zip/);
    }
    console.log('Intentional bug caught:', red.summary);
    await h.close();
    h = await listen(site);
    assert.equal((await h.request('/runs?itemId=' + contact)).length, 2);
    assert.equal((await h.request(broken)).tcs.length, 20);
    assert.deepEqual(await h.events(clean, 'passed', 1), log.slice(1));
    console.log('M7 evaluation passed, including failure evidence, exports and history after restart.');
  } finally { await h.close(); }
} finally { stopDemoSite(demo); }
