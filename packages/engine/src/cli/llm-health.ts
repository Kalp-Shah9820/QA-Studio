/**
 * `npm run llm:health`: is LM Studio reachable, which models are listed, which one runs will use.
 * "Off" is a valid answer (the app then works in no-LLM mode), so the exit code is 0 either way;
 * with `--strict` it is 1 when no chat model is available (for scripts).
 */
import { LlmClient } from '../llm/client.js';
import { llmConfig } from '../llm/config.js';

async function main() {
  const config = llmConfig();
  const h = await new LlmClient(config).health();
  console.log(`Base URL:   ${h.baseUrl}`);
  console.log(`Reachable:  ${h.reachable ? `yes (${h.ms} ms)` : `no (${h.error ?? 'no answer'})`}`);
  if (h.reachable) {
    console.log(`Models:     ${h.models.join(', ') || '(none listed)'}`);
    console.log(`Configured: ${h.configuredModel}`);
    console.log(`Will use:   ${h.modelAvailable ? h.model : '(none)'}${h.note ? `\n Note:      ${h.note}` : ''}`);
    if (h.error) console.log(`Problem:    ${h.error}`);
  } else {
    console.log('LM Studio is off: discovery and the agent CLI run in no-LLM mode (deterministic evidence only).');
    console.log('To use the agent: open LM Studio → Developer tab → load a model → Start Server (port 1234).');
  }
  const strict = process.argv.includes('--strict');
  process.exit(strict && !(h.reachable && h.modelAvailable) ? 1 : 0);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
