/**
 * A tiny OpenAI-compatible server for tests (stands in for LM Studio): GET /v1/models and
 * POST /v1/chat/completions. Each completion is produced by `reply(body)`, so a test can script the
 * model turn by turn (or write a small rule-based "policy").
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeReply {
  content?: string | null;
  toolCalls?: { name: string; arguments: Record<string, unknown> | string }[];
}

export interface ChatBody {
  model: string;
  messages: { role: string; content: string | null; tool_calls?: unknown[]; tool_call_id?: string }[];
  tools?: { function: { name: string } }[];
  response_format?: { type: string; json_schema?: { name: string; schema: unknown } };
}

export interface FakeServer {
  baseUrl: string;
  requests: ChatBody[];
  close: () => Promise<void>;
}

export async function startFakeOpenAI(opts: {
  models?: string[];
  reply: (body: ChatBody, n: number) => FakeReply | Promise<FakeReply>;
}): Promise<FakeServer> {
  const requests: ChatBody[] = [];
  let calls = 0;
  let ids = 0;
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', async () => {
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.method === 'GET' && req.url === '/v1/models') {
        return send(200, { object: 'list', data: (opts.models ?? ['fake-model']).map((id) => ({ id, object: 'model' })) });
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        const body = JSON.parse(raw) as ChatBody;
        requests.push(body);
        const r = await opts.reply(body, calls++);
        const toolCalls = (r.toolCalls ?? []).map((t) => ({
          id: `call_${++ids}`,
          type: 'function',
          function: { name: t.name, arguments: typeof t.arguments === 'string' ? t.arguments : JSON.stringify(t.arguments) },
        }));
        return send(200, {
          id: `chatcmpl-${calls}`,
          object: 'chat.completion',
          created: 0,
          model: body.model,
          choices: [
            {
              index: 0,
              finish_reason: toolCalls.length ? 'tool_calls' : 'stop',
              message: { role: 'assistant', content: r.content ?? null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
        });
      }
      send(404, { error: 'not found' });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
