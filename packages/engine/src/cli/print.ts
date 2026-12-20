/** Console output shared by the codegen and suite CLIs. */
import type { Coverage } from '../codegen/coverage.js';

export function printCoverage(c: Coverage, indent = '    '): void {
  for (const r of c.rules) {
    console.log(`${indent}${r.ok ? '✔' : '✘'} ${r.title}`);
    for (const d of r.details.slice(0, 8)) console.log(`${indent}    ${d}`);
    if (r.details.length > 8) console.log(`${indent}    … ${r.details.length - 8} more`);
  }
}
