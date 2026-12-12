// Installs Chromium for the Playwright version bundled with @playwright/mcp (it can differ from the
// demo site's @playwright/test). Usage: npm run mcp:browser
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const mcpMain = require.resolve('@playwright/mcp');
const fromMcp = createRequire(mcpMain);
const pwPkg = fromMcp.resolve('playwright/package.json');
const cli = path.join(path.dirname(pwPkg), 'cli.js');
const { version } = fromMcp('playwright/package.json');
console.log(`Installing Chromium for playwright ${version} (used by @playwright/mcp)…`);
const res = spawnSync(process.execPath, [cli, 'install', 'chromium'], { stdio: 'inherit' });
process.exit(res.status ?? 1);
