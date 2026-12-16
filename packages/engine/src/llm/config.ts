/**
 * LLM settings (spec §4). LM Studio exposes an OpenAI-compatible API; the same settings work for any
 * OpenAI-compatible server. Read from the environment, with the repo's `.env` loaded first if present.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, WORKSPACE_DIR } from '../paths.js';

export interface LlmConfig {
  baseUrl: string;
  model: string;
  apiKey: string;
  /** Sampling temperature. Default 0: the same prompt gives the same answer as far as the model allows. */
  temperature: number;
  /** Time limit for one chat completion. */
  requestTimeoutMs: number;
  /** Folder for cached responses (keyed by a hash of model + prompt + inputs), or null to disable. */
  cacheDir: string | null;
}

let envLoaded = false;

/** Load `<repo>/.env` once. Variables already set in the environment win. */
export function loadDotEnv(): void {
  if (envLoaded) return;
  envLoaded = true;
  const file = path.join(REPO_ROOT, '.env');
  if (existsSync(file)) process.loadEnvFile(file);
}

function num(v: string | undefined, fallback: number): number {
  const n = v === undefined || v.trim() === '' ? NaN : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function llmConfig(overrides: Partial<LlmConfig> = {}): LlmConfig {
  loadDotEnv();
  const env = process.env;
  const cache = env.LLM_CACHE?.trim().toLowerCase();
  return {
    baseUrl: (env.LLM_BASE_URL?.trim() || 'http://localhost:1234/v1').replace(/\/+$/, ''),
    model: env.LLM_MODEL?.trim() || 'qwen2.5-7b-instruct',
    apiKey: env.LLM_API_KEY?.trim() || 'lm-studio',
    temperature: num(env.LLM_TEMPERATURE, 0),
    requestTimeoutMs: num(env.LLM_TIMEOUT_MS, 120_000),
    cacheDir: cache === '0' || cache === 'off' || cache === 'false' ? null : path.join(WORKSPACE_DIR, 'llm-cache'),
    ...overrides,
  };
}
