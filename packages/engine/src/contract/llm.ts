/**
 * LLM mapping (spec §5.3): the local model proposes how a test case maps to the checks of the catalogue,
 * or that it is manual / unverified, with a reason. Its answer is constrained by `response_format:
 * json_schema` (check ids are an enum of the real ids, so it cannot name a check that does not exist),
 * validated with ajv, and retried once. Untrusted: the builder decides what to keep (see build.ts).
 */
import { Ajv } from 'ajv';
import type { ChatMessage, ChatModel } from '../llm/client.js';
import type { TestCase } from '../ingest/types.js';
import type { Check, TcContractStatus } from './types.js';

export interface LlmProposal {
  status: TcContractStatus;
  checks: string[];
  reason: string;
}

export const MAPPING_SYSTEM = `You map ONE manual QA test case to checks of an automated test suite for a web page.
You get the test case and the list of available checks (id, kind, title). Answer with JSON only.
- "automated": the listed checks together verify the test case's expected result. List those check ids.
- "manual": it needs something outside the browser (a mailbox, a CMS, a CRM, a design file, a real device, a person's judgement).
- "unverified": it can run in a browser, but no listed check covers it.
Choose checks only from the list. Prefer the fewest checks that cover the expected result. Give a short reason.`;

function schemaFor(ids: string[]): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      status: { type: 'string', enum: ['automated', 'manual', 'unverified'] },
      checks: { type: 'array', items: { type: 'string', enum: ids.length ? ids : ['none'] }, maxItems: 8 },
      reason: { type: 'string' },
    },
    required: ['status', 'checks', 'reason'],
    additionalProperties: false,
  };
}

export function mappingPrompt(tc: TestCase, checks: Check[]): string {
  const lines = checks.map((c) => `${c.id} [${c.kind}] ${c.title}${c.verified ? '' : ' (not observed yet)'}`);
  return [
    `Test case ${tc.id}: ${tc.scenario ?? tc.description ?? ''}`.trim(),
    tc.steps.length ? `Steps:\n${tc.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}` : '',
    tc.testData ? `Test data: ${tc.testData}` : '',
    `Expected result: ${tc.expected ?? '(not given)'}`,
    `Available checks:\n${lines.join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** Ask the model for one test case. Returns null (with the error) when it gives no valid answer after one retry. */
export async function proposeMapping(model: ChatModel, tc: TestCase, checks: Check[]): Promise<{ proposal: LlmProposal | null; error: string | null; calls: number; cached: number }> {
  const ids = checks.map((c) => c.id);
  const schema = schemaFor(ids);
  const validate = new Ajv({ strict: false, allErrors: true }).compile<LlmProposal>(schema);
  const messages: ChatMessage[] = [
    { role: 'system', content: MAPPING_SYSTEM },
    { role: 'user', content: mappingPrompt(tc, checks) },
  ];
  let calls = 0;
  let cached = 0;
  let error: string | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await model.chat({ messages, responseFormat: { name: 'tc_mapping', schema }, maxTokens: 300 });
      calls += 1;
      if (res.cached) cached += 1;
      const text = res.content ?? '';
      const json = /\{[\s\S]*\}/.exec(text)?.[0] ?? text;
      let v: unknown;
      try {
        v = JSON.parse(json);
      } catch {
        error = `not JSON: ${text.slice(0, 120)}`;
        messages.push({ role: 'assistant', content: text }, { role: 'user', content: 'That was not valid JSON. Reply with the JSON object only.' });
        continue;
      }
      if (!validate(v)) {
        error = (validate.errors ?? []).map((e) => `${e.instancePath || '(root)'} ${e.message}`).join('; ');
        messages.push({ role: 'assistant', content: text }, { role: 'user', content: `That answer was not accepted: ${error}. Reply with the JSON object only.` });
        continue;
      }
      const checksOk = v.checks.filter((c) => ids.includes(c));
      return { proposal: { status: v.status, checks: [...new Set(checksOk)], reason: v.reason.trim() }, error: null, calls, cached };
    } catch (err) {
      return { proposal: null, error: (err as Error).message, calls, cached };
    }
  }
  return { proposal: null, error, calls, cached };
}
