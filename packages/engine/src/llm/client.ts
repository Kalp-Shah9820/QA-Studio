/**
 * Chat client for LM Studio (or any OpenAI-compatible server), spec §4:
 *  - health check (`GET /models`): reachable, which models, is the configured one there;
 *  - chat completions with tool calling or a JSON-schema response format;
 *  - a response cache keyed by a hash of (model, temperature, messages, tools, response format),
 *    so a demo replays instantly and offline.
 * The rest of the engine talks to the `ChatModel` interface, so tests can use a fake model.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import OpenAI from 'openai';
import type { LlmConfig } from './config.js';

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ToolDef {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ChatRequest {
  messages: ChatMessage[];
  tools?: ToolDef[];
  /** Ask for JSON matching this schema (OpenAI `response_format: json_schema`). Not combined with tools. */
  responseFormat?: { name: string; schema: Record<string, unknown> };
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface ChatUsage {
  prompt: number;
  completion: number;
}

export interface ChatResult {
  content: string | null;
  toolCalls: ToolCall[];
  finishReason: string | null;
  usage: ChatUsage;
  ms: number;
  cached: boolean;
  model: string;
}

export interface ChatModel {
  readonly model: string;
  chat(req: ChatRequest): Promise<ChatResult>;
}

export interface LlmHealth {
  reachable: boolean;
  baseUrl: string;
  /** Model the runs will use (the configured one, or a stand-in when it is not listed). */
  model: string;
  configuredModel: string;
  models: string[];
  modelAvailable: boolean;
  ms: number;
  error: string | null;
  note: string | null;
}

export class LlmError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmError';
  }
}

/**
 * Qwen-style models sometimes print tool calls as text instead of using the tool-call channel:
 * `<tool_call>{"name": "...", "arguments": {...}}</tool_call>`. Recover them.
 */
export function toolCallsFromText(content: string | null): ToolCall[] {
  if (!content) return [];
  const out: ToolCall[] = [];
  let n = 0;
  for (const m of content.matchAll(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g)) {
    try {
      const v = JSON.parse(m[1] ?? '') as { name?: unknown; arguments?: unknown };
      if (typeof v.name !== 'string') continue;
      const args = typeof v.arguments === 'string' ? v.arguments : JSON.stringify(v.arguments ?? {});
      out.push({ id: `text-call-${++n}`, type: 'function', function: { name: v.name, arguments: args } });
    } catch {
      /* not JSON: ignore */
    }
  }
  return out;
}

export function cacheKey(parts: unknown): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export class LlmClient implements ChatModel {
  private readonly openai: OpenAI;
  private activeModel: string;

  constructor(
    readonly config: LlmConfig,
    openai?: OpenAI,
  ) {
    this.openai =
      openai ?? new OpenAI({ baseURL: config.baseUrl, apiKey: config.apiKey, timeout: config.requestTimeoutMs, maxRetries: 0 });
    this.activeModel = config.model;
  }

  get model(): string {
    return this.activeModel;
  }

  /**
   * Is the server up and the model there? When the configured model is not listed but others are, the
   * first instruct model (else the first model) is used and `note` says so.
   */
  async health(timeoutMs = 3000): Promise<LlmHealth> {
    const started = Date.now();
    const base: LlmHealth = {
      reachable: false,
      baseUrl: this.config.baseUrl,
      model: this.config.model,
      configuredModel: this.config.model,
      models: [],
      modelAvailable: false,
      ms: 0,
      error: null,
      note: null,
    };
    try {
      const res = await fetch(`${this.config.baseUrl}/models`, {
        headers: { authorization: `Bearer ${this.config.apiKey}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
      base.ms = Date.now() - started;
      if (!res.ok) {
        base.error = `GET /models answered ${res.status}`;
        return base;
      }
      const body = (await res.json()) as { data?: { id?: string }[] };
      base.reachable = true;
      base.models = (body.data ?? []).map((m) => m.id ?? '').filter(Boolean);
      // Embedding models cannot chat.
      const chatModels = base.models.filter((m) => !/embed/i.test(m));
      if (base.models.includes(this.config.model)) {
        base.modelAvailable = true;
      } else if (chatModels.length) {
        const stand = chatModels.find((m) => /instruct|chat/i.test(m)) ?? chatModels[0] ?? '';
        base.model = stand;
        base.modelAvailable = true;
        base.note = `LLM_MODEL "${this.config.model}" is not loaded; using "${stand}". Set LLM_MODEL to choose.`;
      } else {
        base.error = 'The server lists no chat model. Load a model in LM Studio (Developer tab).';
      }
      this.activeModel = base.model;
      return base;
    } catch (err) {
      base.ms = Date.now() - started;
      const code = (err as { cause?: { code?: string } }).cause?.code;
      base.error =
        (err as Error).name === 'TimeoutError'
          ? `no answer within ${timeoutMs} ms`
          : code === 'ECONNREFUSED'
            ? 'connection refused: the server is not running'
            : code === 'ENOTFOUND'
              ? 'host not found'
              : (err as Error).message;
      return base;
    }
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const body: Record<string, unknown> = {
      model: this.activeModel,
      temperature: this.config.temperature,
      messages: req.messages,
    };
    if (req.tools?.length) {
      body.tools = req.tools;
      body.tool_choice = 'auto';
    }
    if (req.responseFormat) {
      body.response_format = {
        type: 'json_schema',
        json_schema: { name: req.responseFormat.name, strict: true, schema: req.responseFormat.schema },
      };
    }
    if (req.maxTokens) body.max_tokens = req.maxTokens;

    const key = cacheKey(body);
    const file = this.config.cacheDir ? path.join(this.config.cacheDir, `${key}.json`) : null;
    if (file && existsSync(file)) {
      try {
        const hit = JSON.parse(await readFile(file, 'utf8')) as ChatResult;
        return { ...hit, ms: 0, cached: true };
      } catch {
        /* a broken cache file is ignored and overwritten */
      }
    }

    const started = Date.now();
    let res: OpenAI.Chat.Completions.ChatCompletion;
    try {
      res = (await this.openai.chat.completions.create(
        body as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
        { signal: req.signal },
      )) as OpenAI.Chat.Completions.ChatCompletion;
    } catch (err) {
      throw new LlmError(`LLM request failed: ${(err as Error).message}`);
    }
    const choice = res.choices[0];
    const msg = choice?.message;
    const native: ToolCall[] = (msg?.tool_calls ?? [])
      .filter((t) => t.type === 'function')
      .map((t) => {
        const fn = (t as { id: string; function: { name: string; arguments: string } }).function;
        return { id: t.id, type: 'function' as const, function: { name: fn.name, arguments: fn.arguments ?? '{}' } };
      });
    const content = msg?.content ?? null;
    const toolCalls = native.length ? native : req.tools?.length ? toolCallsFromText(content) : [];
    const result: ChatResult = {
      content: toolCalls.length && !native.length ? (content ?? '').replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '').trim() || null : content,
      toolCalls,
      finishReason: choice?.finish_reason ?? null,
      usage: { prompt: res.usage?.prompt_tokens ?? 0, completion: res.usage?.completion_tokens ?? 0 },
      ms: Date.now() - started,
      cached: false,
      model: res.model || this.activeModel,
    };
    if (file) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, `${JSON.stringify(result, null, 2)}\n`);
    }
    return result;
  }
}
