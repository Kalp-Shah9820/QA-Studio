import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { contact, isolate, listen } from './harness.js';

test('fresh migration, upload, offline contract edits, approval, codegen, stale gate and restart', async () => {
  const dir = await isolate();
  let h = await listen();
  try {
    const { request, upload, api } = h;
    assert.equal((await request('/health')).ok, true);
    const settings = await request('/settings');
    assert.equal(settings.sites[0], settings.site);
    assert.equal((await request('/llm/health')).reachable, false);
    assert.equal((await fetch(api + '/health', { headers: { Origin: 'https://example.invalid' } })).status, 403);
    assert.equal((await upload()).ingest.testCases.length, 20);
    await upload();
    await upload(contact, '../escape', 400);
    await upload('NHS-004_events-page', contact, 409);
    await request('/items', new FormData(), 400);
    const base = '/items/' + contact;
    await request(base + '/discovery/classic/screenshots/ingest.json', undefined, 400);
    await request(base + '/discover', { env: 'https://example.invalid' }, 400);
    await request(base + '/discover', { theme: 'bad' }, 400);
    await request(base + '/contract', {}, 409);
    await request('/runs', { itemIds: [contact] }, 409);
    await request('/runs', { itemIds: [contact], browsers: ['bad'] }, 400);
    const { REPO_ROOT } = await import('@qa-studio/engine');
    await copyFile(path.join(REPO_ROOT, 'packages/engine/test/fixtures/evidence', contact + '.classic.json'),
      path.join(dir, 'items', contact, 'evidence.classic.json'));
    const { contract } = await request(base + '/contract', {});
    assert.equal(contract.mapping.mode, 'rules');
    await request(base + '/codegen', {}, 409);
    const edit = base + '/contract/classic';
    await request(edit, {}, 422, 'PUT');
    await request(edit, { ...contract, itemId: 'another' }, 422, 'PUT');
    await request(edit, { ...contract, testCases: [] }, 422, 'PUT');
    const approved = (await request(edit + '/approve', { by: 'Tester' })).contract;
    assert.equal(approved.approval.by, 'Tester');
    await request(base + '/contract', { useLlm: false }, 409);
    assert.equal((await request(base + '/codegen', {})).coverage.ok, true);
    assert.equal((await request(base + '/coverage')).ok, true);
    assert.equal((await request(base + '/artifacts/data')).traceability.length, 20);
    const updated = await request(edit, { ...approved, title: 'Updated contact' }, 200, 'PUT');
    assert.equal(updated.contract.approval, null);
    await request(base + '/coverage', undefined, 409);
    await request('/runs', { itemIds: [contact] }, 409);
    await h.db.agentSession.create({ data: { id: 'abandoned', itemId: contact, status: 'running', theme: 'classic', env: 'local', steps: [] } });
    await h.close();
    h = await listen();
    assert.equal((await h.request('/items')).length, 1);
    assert.equal((await h.request(base)).item.status, 'draft');
    assert.equal((await h.request('/agent-sessions/abandoned')).status, 'interrupted');
  } finally {
    await h.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});
