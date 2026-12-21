/**
 * One Playwright MCP session over stdio (spec §7): spawn the server, call tools, log every call,
 * record a Playwright trace, close. One session per discovery job.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { parseEvaluateResult, parseToolText, truncate } from './result.js';

const require = createRequire(fileURLToPath(import.meta.url));

/** Path of the Playwright MCP CLI. The package only exports ".", so resolve next to its main file. */
export function playwrightMcpCli(): string {
  return path.join(path.dirname(require.resolve('@playwright/mcp')), 'cli.js');
}

export function playwrightMcpVersion(): string {
  const pkg = require('@playwright/mcp/package.json') as { version: string };
  return pkg.version;
}

export interface McpCallRecord {
  seq: number;
  tool: string;
  args: Record<string, unknown>;
  startedAt: string;
  ms: number;
  ok: boolean;
  /** Page URL after the call, when the tool reports it. */
  pageUrl: string | null;
  /** Tool text, shortened for the log. Full text is in the MCP's own session log. */
  text: string;
}

export type SessionEvent =
  | { type: 'phase'; name: string; detail?: string }
  | { type: 'tool'; record: McpCallRecord }
  | { type: 'screenshot'; file: string; label: string }
  | { type: 'warning'; message: string }
  | { type: 'finding'; message: string };

export interface McpSessionOptions {
  /** Folder for the MCP's output (session log, traces, snapshots); also the server's cwd. */
  outputDir: string;
  headless: boolean;
  viewport?: { width: number; height: number };
  /** Action / navigation timeouts for the MCP's Playwright calls. */
  timeouts?: { action?: number; navigation?: number };
  /** Record a Playwright trace (browser_start_tracing / browser_stop_tracing). Default true. */
  trace?: boolean;
  /** Origins the browser may request (e.g. the demo site only). Default: all. */
  allowedOrigins?: string[];
  onEvent?: (e: SessionEvent) => void;
  clientName?: string;
  signal?: AbortSignal;
}

export class McpToolError extends Error {
  constructor(
    readonly tool: string,
    readonly text: string,
  ) {
    super(`${tool} failed: ${truncate(parseToolText(text).error ?? text, 600)}`);
    this.name = 'McpToolError';
  }
}

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolText {
  text: string;
  pageUrl: string | null;
  pageTitle: string | null;
}

const LOG_TEXT_MAX = 1500;
const LOG_ARG_MAX = 300;

function shortArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) out[k] = typeof v === 'string' ? truncate(v, LOG_ARG_MAX) : v;
  return out;
}

/** process.env without unset entries (the transport wants string values only). */
function definedEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => typeof e[1] === 'string'));
}

export class McpSession {
  readonly records: McpCallRecord[] = [];
  readonly serverVersion: string;
  private seq = 0;
  private tracing = false;
  /** Full text of every tool result in this session, to check that reported texts were really seen. */
  private readonly corpus: string[] = [];

  private constructor(
    private readonly client: Client,
    readonly options: McpSessionOptions,
    readonly configFile: string,
  ) {
    this.serverVersion = client.getServerVersion()?.version ?? playwrightMcpVersion();
  }

  static async open(options: McpSessionOptions): Promise<McpSession> {
    await mkdir(options.outputDir, { recursive: true });
    const config = {
      browser: {
        browserName: 'chromium',
        isolated: true,
        launchOptions: { headless: options.headless },
        contextOptions: { viewport: options.viewport ?? { width: 1280, height: 900 } },
      },
      outputDir: options.outputDir,
      saveSession: true,
      capabilities: ['devtools'],
      timeouts: {
        action: options.timeouts?.action ?? 5000,
        navigation: options.timeouts?.navigation ?? 30000,
      },
      ...(options.allowedOrigins?.length ? { network: { allowedOrigins: options.allowedOrigins } } : {}),
    };
    const configFile = path.join(options.outputDir, 'mcp.config.json');
    await writeFile(configFile, `${JSON.stringify(config, null, 2)}\n`);
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [playwrightMcpCli(), '--config', configFile, '--caps', 'devtools'],
      cwd: options.outputDir,
      // The SDK passes only a short allow-list of variables by default. Forward everything, so the server
      // finds the browser `npm run mcp:browser` installed (PLAYWRIGHT_BROWSERS_PATH) and uses any proxy.
      env: { ...getDefaultEnvironment(), ...definedEnv(process.env) },
      stderr: 'pipe',
    });
    // Drain the server's stderr so it never blocks; keep the tail for error messages.
    let stderrTail = '';
    transport.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-4000);
    });
    const client = new Client({ name: options.clientName ?? 'qa-studio-discovery', version: '0.1.0' });
    try {
      await client.connect(transport);
    } catch (err) {
      throw new Error(`Could not start Playwright MCP: ${(err as Error).message}\n${stderrTail}`.trim());
    }
    const session = new McpSession(client, options, configFile);
    if (options.trace !== false) {
      try {
        await session.call('browser_start_tracing', {});
        session.tracing = true;
      } catch (err) {
        options.onEvent?.({ type: 'warning', message: `Could not start tracing: ${(err as Error).message}` });
      }
    }
    return session;
  }

  emit(e: SessionEvent): void {
    this.options.onEvent?.(e);
  }

  /** Call a tool. Throws McpToolError when the tool reports an error. */
  async call(tool: string, args: Record<string, unknown> = {}): Promise<ToolText> {
    const started = Date.now();
    const seq = ++this.seq;
    let text = '';
    let ok = false;
    try {
      const signal = ['browser_close', 'browser_stop_tracing'].includes(tool) ? undefined : this.options.signal;
      signal?.throwIfAborted();
      const res = await this.client.callTool({ name: tool, arguments: args }, undefined, { signal });
      const content = (res.content ?? []) as { type: string; text?: string }[];
      text = content.map((c) => (c.type === 'text' ? (c.text ?? '') : `[${c.type}]`)).join('\n');
      ok = !res.isError;
    } catch (err) {
      this.options.signal?.throwIfAborted();
      text = `### Error\n${(err as Error).message}`;
    }
    this.corpus.push(text);
    const parsed = parseToolText(text);
    const record: McpCallRecord = {
      seq,
      tool,
      args: shortArgs(args),
      startedAt: new Date(started).toISOString(),
      ms: Date.now() - started,
      ok,
      pageUrl: parsed.pageUrl,
      text: truncate(text, LOG_TEXT_MAX),
    };
    this.records.push(record);
    this.emit({ type: 'tool', record });
    if (!ok) throw new McpToolError(tool, text);
    return { text, pageUrl: parsed.pageUrl, pageTitle: parsed.pageTitle };
  }

  /** Whether `text` appears in any tool result of this session (as plain text or JSON-escaped). */
  saw(text: string): boolean {
    const escaped = JSON.stringify(text).slice(1, -1);
    return this.corpus.some((c) => c.includes(text) || c.includes(escaped));
  }

  /** The server's tool definitions (name, description, JSON Schema of the arguments). */
  async listTools(): Promise<McpToolInfo[]> {
    const out: McpToolInfo[] = [];
    let cursor: string | undefined;
    do {
      const res = await this.client.listTools(cursor ? { cursor } : {});
      for (const t of res.tools) {
        out.push({ name: t.name, description: t.description ?? '', inputSchema: t.inputSchema as Record<string, unknown> });
      }
      cursor = res.nextCursor;
    } while (cursor);
    return out;
  }

  /** Run a function in the page (browser_evaluate) and return its JSON result. */
  async evaluate<T>(fn: string): Promise<T> {
    const { text } = await this.call('browser_evaluate', { function: fn });
    return parseEvaluateResult(text) as T;
  }

  /** Stop tracing (if started) and close the browser and the server. Safe to call twice. */
  async close(): Promise<{ traces: string[] }> {
    const traces: string[] = [];
    if (this.tracing) {
      this.tracing = false;
      try {
        const { text } = await this.call('browser_stop_tracing', {});
        for (const m of text.matchAll(/[\w.:\\/-]+\.(?:trace|network|zip)\b/g)) traces.push(m[0]);
      } catch (err) {
        this.emit({ type: 'warning', message: `Could not stop tracing: ${(err as Error).message}` });
      }
    }
    try {
      await this.call('browser_close', {});
    } catch {
      /* the browser may already be gone */
    }
    await this.client.close().catch(() => undefined);
    return { traces: [...new Set(traces)] };
  }
}
