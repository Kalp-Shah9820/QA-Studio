import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
export const contact = 'NHS-001_contact-us';
export async function isolate(prefix = 'm7-') {
  const base = path.join(root, 'workspace', 'evaluations');
  await mkdir(base, { recursive: true });
  process.env.QA_WORKSPACE_DIR = await mkdtemp(path.join(base, prefix));
  process.env.LLM_BASE_URL = 'http://127.0.0.1:1/v1';
  process.env.LLM_API_KEY = 'test';
  process.env.LLM_CACHE = '0';
  return process.env.QA_WORKSPACE_DIR;
}

export async function listen(site = 'http://localhost:4000') {
  const { openStore } = await import('../src/store.js');
  const { createApp } = await import('../src/app.js');
  const db = await openStore();
  const server = createServer(createApp(db, site)).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const api = origin + '/api';
  async function request(route: string, body?: unknown, expected = 200, method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(api + route, {
      method, signal: AbortSignal.timeout(180000),
      ...(body instanceof FormData ? { body } : body === undefined ? {} :
        { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const raw = await response.text();
    assert.equal(response.status, expected, method + ' ' + route + ' ' + raw.slice(0, 800));
    return JSON.parse(raw);
  }
  async function upload(sample = contact, id?: string, expected = 201) {
    const data = new FormData();
    if (id) data.set('id', id);
    for (const [field, ext] of [['brd','brd.docx'],['sheet','testcases.xlsx']] as const) {
      const name = sample + '.' + ext;
      data.set(field, new Blob([new Uint8Array(await readFile(path.join(root, 'samples', name)))]), name);
    }
    return request('/items', data, expected);
  }
  async function events(route: string, status: string, after = 0) {
    const response = await fetch(api + route + '/stream', {
      headers: { 'Last-Event-ID': String(after) }, signal: AbortSignal.timeout(240000),
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
    const lines = (await response.text()).split('\n');
    const rows = lines.filter(l => l.startsWith('data: ')).map(l => JSON.parse(l.slice(6)));
    const ids = lines.filter(l => l.startsWith('id: ')).map(l => Number(l.slice(4)));
    assert.deepEqual(ids, rows.map((_, i) => i + after + 1));
    assert.equal(rows.at(-1)?.status, status, JSON.stringify(rows.slice(-3)).slice(-1600));
    assert.equal(rows.at(-1).type, 'done');
    return rows;
  }
  return { api, origin, db, request, upload, events, close: async () => {
    server.close();
    server.closeAllConnections();
    await once(server, 'close');
    await db.$disconnect();
  } };
}
