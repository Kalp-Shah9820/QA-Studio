/**
 * The agent loop for ONE test case (spec §3 "LLM agent gets small, focused jobs", §4 guardrails):
 *   model → tool calls (allowlisted, validated) → MCP → trimmed results → model ... → final JSON answer.
 * Guardrails enforced here: step limit, overall timeout, structured final answer (json_schema, ajv,
 * one retry on invalid JSON), and the "no invented facts" check. Hitting a limit gives `unverified`
 * with the reason, never "pass".
 */
import { McpToolError } from '../mcp/client.js';
import type { ToolText } from '../mcp/client.js';
import { parseToolText, truncate } from '../mcp/result.js';
import type { ChatMessage, ChatModel, ChatRequest, ChatResult, ToolCall } from '../llm/client.js';
import { ANSWER_SCHEMA, checkAgainstTestCase, checkAnswer, parseAnswer } from './answer.js';
import { finalPrompt } from './prompt.js';
import type { AgentToolSet } from './tools.js';
import { shapeResult } from './trim.js';
import type { TrimOptions } from './trim.js';
import type { AgentAnswer, AgentStep, TcStatus } from './types.js';

/** What the loop needs from the browser: the MCP session, or a fake in tests. */
export interface AgentBrowser {
  call(tool: string, args: Record<string, unknown>): Promise<ToolText>;
  /** Read a snapshot file the MCP linked in a result (path relative to the server's folder). */
  readSnapshot(relPath: string): Promise<string | null>;
}

export type AgentEvent =
  | { type: 'thought'; tcId: string; text: string }
  | { type: 'tool'; tcId: string; step: AgentStep }
  | { type: 'llm'; tcId: string; ms: number; promptTokens: number; completionTokens: number; cached: boolean }
  | { type: 'warning'; tcId: string; message: string };

export interface JobInput {
  tcId: string;
  system: string;
  /** First user message: the test case, context and the current page. */
  prompt: string;
  /** Texts the model was given before any tool call (the initial snapshot): part of the evidence corpus. */
  initialCorpus: string[];
  model: ChatModel;
  browser: AgentBrowser;
  tools: AgentToolSet;
  trim: TrimOptions;
  maxSteps: number;
  timeoutMs: number;
  /** Screenshot file for step `n` (or "final"), for the MCP (relative to its folder) and for the evidence. */
  screenshotName: (label: string) => { arg: string; evidence: string };
  /** Take a screenshot after each page action, for the timeline (not shown to the model). */
  stepScreenshots: boolean;
  /**
   * A last check of a valid call against the test case (e.g. a field a step says to leave alone): the
   * reason to block it, or null. `corpus` is what the job's results showed so far.
   */
  guard?: (tool: string, args: Record<string, unknown>, corpus: string[]) => string | null;
  /** Facts from the test case to hold the verdict against (expected texts, how many actions the steps need). */
  testCase?: { expected: string | null; expectedQuotes: string[]; minActions: number };
  signal?: AbortSignal;
  onEvent?: (e: AgentEvent) => void;
}

export interface JobOutcome {
  status: Exclude<TcStatus, 'manual'>;
  reason: string;
  answer: AgentAnswer | null;
  rejectedAnswer: AgentAnswer | null;
  checks: { schemaValid: boolean; retried: boolean; unseen: string[] } | null;
  steps: AgentStep[];
  toolCalls: number;
  screenshots: string[];
  usage: { calls: number; promptTokens: number; completionTokens: number; ms: number; cachedCalls: number };
  messages: ChatMessage[];
}

const ACTIONS = new Set(['browser_navigate', 'browser_navigate_back', 'browser_click', 'browser_type', 'browser_fill_form', 'browser_select_option', 'browser_press_key']);
/** Actions whose result may not show the field's new value: the loop adds the field's snapshot line. */
const FIELD_ACTIONS = new Set(['browser_type', 'browser_fill_form', 'browser_select_option']);

function targetsOf(args: Record<string, unknown>): string[] {
  const out: string[] = [];
  if (typeof args.target === 'string') out.push(args.target);
  if (Array.isArray(args.fields)) for (const f of args.fields) if (f && typeof (f as { target?: unknown }).target === 'string') out.push((f as { target: string }).target);
  return out;
}

class JobStop extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

/** Keep the context small: results older than the last `keep` tool messages are replaced by a stub. */
export function compactHistory(messages: ChatMessage[], keep = 2): ChatMessage[] {
  const toolIdx = messages.flatMap((m, i) => (m.role === 'tool' ? [i] : []));
  const old = new Set(toolIdx.slice(0, Math.max(0, toolIdx.length - keep)));
  return messages.map((m, i) =>
    old.has(i) && m.role === 'tool' && m.content.length > 300
      ? { ...m, content: `${m.content.slice(0, 200)}\n... [older result shortened; call browser_snapshot to see the page now]` }
      : m,
  );
}

export async function runAgentJob(input: JobInput): Promise<JobOutcome> {
  const started = Date.now();
  const deadline = started + input.timeoutMs;
  const corpus = [...input.initialCorpus];
  const steps: AgentStep[] = [];
  const screenshots: string[] = [];
  const usage = { calls: 0, promptTokens: 0, completionTokens: 0, ms: 0, cachedCalls: 0 };
  const messages: ChatMessage[] = [
    { role: 'system', content: input.system },
    { role: 'user', content: input.prompt },
  ];
  let toolCalls = 0;
  const emit = (e: AgentEvent) => input.onEvent?.(e);

  const outcome = (o: Pick<JobOutcome, 'status' | 'reason'> & Partial<JobOutcome>): JobOutcome => ({
    answer: null,
    rejectedAnswer: null,
    checks: null,
    ...o,
    steps,
    toolCalls,
    screenshots,
    usage,
    messages,
  });

  /** One model call, bounded by what is left of the job's time. */
  const ask = async (req: Omit<ChatRequest, 'signal'>): Promise<ChatResult> => {
    if (input.signal?.aborted) throw new JobStop('Stopped by the user.');
    const left = deadline - Date.now();
    if (left <= 0) throw new JobStop(`Timed out after ${Math.round(input.timeoutMs / 1000)} s.`);
    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    input.signal?.addEventListener('abort', onAbort, { once: true });
    let timer: NodeJS.Timeout | undefined;
    let timedOut = false;
    const timeoutStop = () => new JobStop(`Timed out after ${Math.round(input.timeoutMs / 1000)} s.`);
    try {
      const res = await Promise.race([
        input.model.chat({ ...req, signal: ctl.signal }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            reject(timeoutStop());
            ctl.abort();
          }, left);
        }),
      ]);
      usage.calls += 1;
      usage.promptTokens += res.usage.prompt;
      usage.completionTokens += res.usage.completion;
      usage.ms += res.ms;
      if (res.cached) usage.cachedCalls += 1;
      emit({ type: 'llm', tcId: input.tcId, ms: res.ms, promptTokens: res.usage.prompt, completionTokens: res.usage.completion, cached: res.cached });
      return res;
    } catch (err) {
      if (err instanceof JobStop) throw err;
      if (timedOut) throw timeoutStop();
      if (input.signal?.aborted) throw new JobStop('Stopped by the user.');
      throw new JobStop(`The model call failed: ${(err as Error).message}`);
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', onAbort);
    }
  };

  const screenshot = async (label: string): Promise<string | null> => {
    const name = input.screenshotName(label);
    try {
      await input.browser.call('browser_take_screenshot', { scale: 'css', type: 'png', filename: name.arg });
      screenshots.push(name.evidence);
      return name.evidence;
    } catch {
      return null;
    }
  };

  /**
   * "Done." plus the current snapshot line of each field just changed (its value as the page holds it,
   * e.g. after maxlength cut it), so the model can see and quote it. Not a step; failures are ignored.
   */
  const withFieldLines = async (targets: string[]): Promise<string> => {
    if (!targets.length) return 'Done.';
    try {
      const snap = await input.browser.call('browser_snapshot', {});
      const yaml = (await input.browser.readSnapshot(/\]\((\.\/[^)]+\.ya?ml)\)/.exec(snap.text)?.[1] ?? '')) ?? snap.text;
      const all = yaml.split('\n');
      const lines: string[] = [];
      all.forEach((l, i) => {
        if (!targets.some((t) => l.includes(`[ref=${t}]`))) return;
        lines.push(l.trim());
        // A dropdown's chosen option is a child line without a ref.
        const indent = l.length - l.trimStart().length;
        for (let j = i + 1; j < all.length; j++) {
          const c = all[j] ?? '';
          if (c.length - c.trimStart().length <= indent) break;
          if (c.includes('[selected]')) lines.push(`  ${c.trim()}`);
        }
      });
      return lines.length ? `Done. The field(s) now:\n${lines.join('\n')}` : 'Done.';
    } catch {
      return 'Done.';
    }
  };

  /** Run one tool call; returns the text the model gets. */
  const runTool = async (call: ToolCall): Promise<string> => {
    const name = call.function.name;
    const t0 = Date.now();
    const checked = input.tools.validate(name, call.function.arguments);
    let text: string;
    let ok = false;
    let args: Record<string, unknown> = {};
    let shot: string | null = null;
    const blocked = checked.ok ? (input.guard?.(name, checked.args, corpus) ?? null) : null;
    if (!checked.ok) {
      text = `Error: ${checked.error}`;
    } else if (blocked) {
      args = checked.args;
      text = `Error: ${blocked}`;
    } else {
      args = checked.args;
      if (name === 'browser_take_screenshot') {
        const file = input.screenshotName(`step-${toolCalls}`);
        args = { scale: 'css', type: 'png', filename: file.arg };
      }
      try {
        const res = await input.browser.call(name, args);
        text = await shapeResult({ tool: name, text: res.text, readSnapshot: input.browser.readSnapshot }, input.trim);
        ok = true;
        if (FIELD_ACTIONS.has(name) && text === 'Done.') text = await withFieldLines(targetsOf(args));
        if (name === 'browser_take_screenshot') {
          const file = input.screenshotName(`step-${toolCalls}`).evidence;
          screenshots.push(file);
          shot = file;
          text = `Screenshot saved: ${file}`;
        } else if (input.stepScreenshots && ACTIONS.has(name)) {
          shot = await screenshot(`step-${toolCalls}`);
        }
      } catch (err) {
        const msg = err instanceof McpToolError ? (parseToolText(err.text).error ?? err.message) : (err as Error).message;
        text = `Error: ${truncate(msg, 800)}`;
      }
    }
    corpus.push(text);
    const step: AgentStep = {
      n: toolCalls,
      tool: name,
      args: checked.ok ? args : { raw: truncate(call.function.arguments, 300) },
      ok,
      ms: Date.now() - t0,
      summary: truncate(text.split('\n').slice(0, 3).join(' | '), 240),
      screenshot: shot,
    };
    steps.push(step);
    emit({ type: 'tool', tcId: input.tcId, step });
    return text;
  };

  let lastContent: string | null = null;
  try {
    // 1. Tool-use phase.
    for (;;) {
      const res = await ask({ messages: compactHistory(messages), tools: input.tools.defs });
      if (res.content?.trim()) emit({ type: 'thought', tcId: input.tcId, text: res.content.trim() });
      if (!res.toolCalls.length) {
        lastContent = res.content;
        messages.push({ role: 'assistant', content: res.content ?? '' });
        break;
      }
      messages.push({ role: 'assistant', content: res.content, tool_calls: res.toolCalls });
      let limitHit = false;
      for (const call of res.toolCalls) {
        if (toolCalls >= input.maxSteps) {
          limitHit = true;
          messages.push({ role: 'tool', tool_call_id: call.id, content: 'Not run: the step limit was reached.' });
          continue;
        }
        if (input.signal?.aborted) throw new JobStop('Stopped by the user.');
        if (Date.now() > deadline) throw new JobStop(`Timed out after ${Math.round(input.timeoutMs / 1000)} s.`);
        toolCalls += 1;
        messages.push({ role: 'tool', tool_call_id: call.id, content: await runTool(call) });
      }
      if (limitHit || toolCalls >= input.maxSteps) {
        // A last chance to finish without tools would invite a guess: the job ends here.
        return outcome({ status: 'unverified', reason: `Step limit reached (${input.maxSteps} tool calls) before the agent finished.` });
      }
    }

    // 2. Final answer: the reply itself if it is already the JSON, else ask for it with json_schema.
    let parsed = parseAnswer(lastContent);
    let retried = false;
    if (!parsed.ok) {
      messages.push({ role: 'user', content: finalPrompt(input.tcId, input.testCase?.expected ?? null) });
      const res = await ask({ messages: compactHistory(messages), responseFormat: { name: 'tc_result', schema: ANSWER_SCHEMA } });
      messages.push({ role: 'assistant', content: res.content ?? '' });
      parsed = parseAnswer(res.content);
      if (!parsed.ok) {
        retried = true;
        messages.push({ role: 'user', content: `That reply was not accepted: ${parsed.error}\nReply with only the JSON object.` });
        const res2 = await ask({ messages: compactHistory(messages), responseFormat: { name: 'tc_result', schema: ANSWER_SCHEMA } });
        messages.push({ role: 'assistant', content: res2.content ?? '' });
        parsed = parseAnswer(res2.content);
      }
    }
    if (!parsed.ok) {
      return outcome({
        status: 'unverified',
        reason: `The final answer was not valid JSON for the answer schema (after one retry): ${parsed.error}`,
        checks: { schemaValid: false, retried, unseen: [] },
      });
    }

    // 3. Guardrails on the answer.
    const answer: AgentAnswer = { ...parsed.answer, tcId: input.tcId };
    if (answer.screenshot && !screenshots.includes(answer.screenshot)) answer.screenshot = null;
    const checked = checkAnswer(answer, corpus);
    const actionsDone = steps.filter((s) => s.ok && ACTIONS.has(s.tool)).length;
    const held =
      !checked.rejected && input.testCase
        ? checkAgainstTestCase(checked.status, corpus, { expectedQuotes: input.testCase.expectedQuotes, minActions: input.testCase.minActions, actionsDone })
        : null;
    return outcome({
      status: held ? 'unverified' : checked.status,
      reason: held ?? checked.reason,
      answer,
      rejectedAnswer: checked.rejected || held ? answer : null,
      checks: { schemaValid: true, retried, unseen: checked.unseen },
    });
  } catch (err) {
    if (err instanceof JobStop) return outcome({ status: 'unverified', reason: err.reason });
    throw err;
  }
}
