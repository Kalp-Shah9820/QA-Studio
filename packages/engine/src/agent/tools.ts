/**
 * Tool allowlist for the agent (spec §4 guardrails). The model gets only these Playwright MCP tools, each
 * with a pruned schema (only the arguments it needs), so tool definitions stay small in a small model's
 * context. Every call is checked before it reaches the browser:
 *  - the tool is on the list;
 *  - the arguments are JSON and match the pruned schema (ajv);
 *  - navigation stays on the demo site's origin;
 *  - waits are capped; file names are not the model's to choose.
 */
import { Ajv } from 'ajv';
import type { ValidateFunction } from 'ajv';
import type { McpToolInfo } from '../mcp/client.js';
import type { ToolDef } from '../llm/client.js';

interface ToolRule {
  /** Arguments the model may pass. Everything else is removed from the schema. */
  keep: string[];
  /** Short description for the model (the MCP's own is long). */
  description: string;
}

/** The allowlist: exactly the tools named in spec §4. */
export const AGENT_TOOLS: Record<string, ToolRule> = {
  browser_navigate: { keep: ['url'], description: 'Open a URL of the site under test.' },
  browser_snapshot: { keep: [], description: 'Get the accessibility snapshot of the page (elements with [ref=...]).' },
  browser_click: { keep: ['element', 'target'], description: 'Click an element. target = the ref from the snapshot, e.g. "e35".' },
  browser_type: {
    keep: ['element', 'target', 'text', 'submit'],
    description: 'Type text into a field (replaces its value). target = the ref from the snapshot.',
  },
  browser_fill_form: { keep: ['fields'], description: 'Fill several fields at once. Each target = a ref from the snapshot.' },
  browser_select_option: {
    keep: ['element', 'target', 'values'],
    description: 'Choose option(s) in a dropdown by their visible text. target = the ref from the snapshot.',
  },
  browser_press_key: { keep: ['key'], description: 'Press a key, e.g. "Tab", "Enter", "ArrowRight", "Space".' },
  browser_wait_for: { keep: ['text', 'textGone', 'time'], description: 'Wait for a text to appear or disappear (at most 5 s).' },
  browser_console_messages: { keep: ['level'], description: 'Read the browser console messages.' },
  browser_take_screenshot: { keep: [], description: 'Take a screenshot of the page as evidence.' },
};

/**
 * Tools added for one test case only when its steps need them, so the default list stays the spec's.
 * Without a Back tool a "press the browser Back button" step cannot be done, and a small model then
 * improvises (pressing ArrowLeft, reloading) and reports the steps as done.
 */
export const CONDITIONAL_TOOLS: Record<string, ToolRule & { when: RegExp }> = {
  browser_navigate_back: {
    keep: [],
    description: 'Go back to the previous page, like the browser Back button.',
    when: /\bbrowser\s+back\b|\bback\s+(button|arrow)\b|\bgo(es)?\s+back\b|\bnavigate[sd]?\s+back\b|\bpress(es)?\s+(the\s+)?back\b/i,
  },
};

/** The conditional tools a test case needs, from its title and steps. */
export function extraToolsFor(text: string): string[] {
  return Object.entries(CONDITIONAL_TOOLS)
    .filter(([, rule]) => rule.when.test(text))
    .map(([name]) => name);
}

/** Longest wait the model may ask for, in seconds. */
export const MAX_WAIT_SECONDS = 5;

export interface AgentToolSet {
  defs: ToolDef[];
  /** Tools of the allowlist that the MCP server does not offer. */
  missing: string[];
  validate: (name: string, rawArgs: string) => CheckedCall;
}

export type CheckedCall = { ok: true; args: Record<string, unknown> } | { ok: false; error: string };

function pruneSchema(schema: Record<string, unknown>, keep: string[]): Record<string, unknown> {
  const props = (schema.properties ?? {}) as Record<string, unknown>;
  const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
  const kept: Record<string, unknown> = {};
  for (const k of keep) if (props[k] !== undefined) kept[k] = props[k];
  return {
    type: 'object',
    properties: kept,
    required: required.filter((r) => keep.includes(r)),
    additionalProperties: false,
  };
}

/** Same origin as the site under test (scheme, host and port). */
export function sameOrigin(url: string, base: string): boolean {
  try {
    return new URL(url, base).origin === new URL(base).origin;
  } catch {
    return false;
  }
}

/** The tool set for a job: the allowlist, plus the `extras` (names from CONDITIONAL_TOOLS) it needs. */
export function buildToolSet(mcpTools: McpToolInfo[], siteUrl: string, extras: string[] = []): AgentToolSet {
  const ajv = new Ajv({ strict: false, allErrors: true });
  const validators = new Map<string, ValidateFunction>();
  const defs: ToolDef[] = [];
  const offered = new Map(mcpTools.map((t) => [t.name, t]));
  const missing: string[] = [];
  const rules: [string, ToolRule][] = [
    ...Object.entries(AGENT_TOOLS),
    ...extras.flatMap((n): [string, ToolRule][] => (CONDITIONAL_TOOLS[n] ? [[n, CONDITIONAL_TOOLS[n]]] : [])),
  ];
  for (const [name, rule] of rules) {
    const tool = offered.get(name);
    if (!tool) {
      missing.push(name);
      continue;
    }
    const parameters = pruneSchema(tool.inputSchema, rule.keep);
    validators.set(name, ajv.compile(parameters));
    defs.push({ type: 'function', function: { name, description: rule.description, parameters } });
  }

  const validate = (name: string, rawArgs: string): CheckedCall => {
    const check = validators.get(name);
    if (!check) {
      return { ok: false, error: `Tool "${name}" is not available. Use one of: ${[...validators.keys()].join(', ')}.` };
    }
    let args: unknown;
    try {
      args = rawArgs.trim() ? JSON.parse(rawArgs) : {};
    } catch {
      return { ok: false, error: `The arguments for ${name} are not valid JSON: ${rawArgs.slice(0, 200)}` };
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) return { ok: false, error: `The arguments for ${name} must be an object.` };
    if (!check(args)) {
      const msg = (check.errors ?? []).map((e) => `${e.instancePath || '(root)'} ${e.message}`).join('; ');
      return { ok: false, error: `Invalid arguments for ${name}: ${msg}` };
    }
    const a = { ...(args as Record<string, unknown>) };
    if (name === 'browser_navigate') {
      const url = String(a.url ?? '');
      if (!sameOrigin(url, siteUrl)) {
        return { ok: false, error: `Only pages of the site under test may be opened (${new URL(siteUrl).origin}).` };
      }
      a.url = new URL(url, siteUrl).toString();
    }
    if (name === 'browser_wait_for') {
      if (a.text === undefined && a.textGone === undefined && a.time === undefined) {
        return { ok: false, error: 'browser_wait_for needs text, textGone or time.' };
      }
      if (typeof a.time === 'number') a.time = Math.min(Math.max(a.time, 0), MAX_WAIT_SECONDS);
      else a.time = MAX_WAIT_SECONDS;
    }
    if (name === 'browser_console_messages' && a.level === undefined) a.level = 'warning';
    return { ok: true, args: a };
  };

  return { defs, missing, validate };
}
