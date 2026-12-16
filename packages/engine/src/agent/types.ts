/** Agent output (M4): one browser-agent job per test case, written to `agent.<theme>.json`. */
import type { Theme } from '../discovery/types.js';

/** The structured final answer the model must give (spec §4: `{tcId, status, observed, selectorsUsed[], screenshot}`). */
export interface AgentAnswer {
  tcId: string;
  status: 'pass' | 'fail' | 'unverified';
  /** Exact texts copied from tool results that support the status. */
  observed: string[];
  /** Snapshot refs (e.g. "e35") or element texts the agent acted on. */
  selectorsUsed: string[];
  screenshot: string | null;
  reason: string;
}

export type TcStatus = 'pass' | 'fail' | 'unverified' | 'manual';

export interface AgentStep {
  n: number;
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  ms: number;
  /** First line(s) of what the model was told, for the timeline. */
  summary: string;
  /** Screenshot taken after this step (not shown to the model). */
  screenshot: string | null;
}

export interface TcAgentResult {
  tcId: string;
  title: string | null;
  status: TcStatus;
  reason: string;
  /** Who decided: the agent, a routing rule (manual / audit), or the no-LLM fallback. */
  source: 'agent' | 'rule' | 'no-llm';
  observed: string[];
  selectorsUsed: string[];
  screenshot: string | null;
  checks: {
    /** The final answer matched the answer schema (possibly after the one retry). */
    schemaValid: boolean;
    retried: boolean;
    /** Texts and selectors in the answer that never appeared in this job's MCP results. */
    unseen: string[];
  } | null;
  /** The model's answer when the checks rejected it. */
  rejectedAnswer: AgentAnswer | null;
  steps: AgentStep[];
  toolCalls: number;
  llm: { calls: number; promptTokens: number; completionTokens: number; ms: number; cachedCalls: number } | null;
  ms: number;
  /** Full conversation with the model, relative to the item folder. */
  transcript: string | null;
}

export interface AgentRunEvidence {
  schemaVersion: 1;
  itemId: string;
  theme: Theme;
  baseUrl: string;
  url: string;
  generatedAt: string;
  durationMs: number;
  /** `agent`: LM Studio answered; `no-llm`: it did not, so no TC was run by the agent. */
  mode: 'agent' | 'no-llm';
  llm: {
    baseUrl: string;
    model: string;
    configuredModel: string;
    reachable: boolean;
    error: string | null;
    note: string | null;
    temperature: number;
  };
  limits: { maxSteps: number; timeoutMs: number };
  tools: string[];
  session: { dir: string; calls: number; callLog: string; traces: string[] } | null;
  /** Deterministic evidence used as context, relative to the item folder. */
  evidenceFile: string | null;
  results: TcAgentResult[];
  summary: Record<TcStatus, number>;
  warnings: string[];
}
