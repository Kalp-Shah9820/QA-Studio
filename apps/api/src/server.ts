import { once } from 'node:events';
import { z } from 'zod';
import { ensureSite, llmConfig, stopDemoSite } from '@qa-studio/engine';
import { openStore } from './store.js';
import { createApp } from './app.js';

llmConfig(); // load root .env before reading the ports
const port = z.coerce.number().int().min(1).max(65535);
const apiPort = port.parse(process.env.API_PORT || 4001);
const demoPort = port.parse(process.env.PORT || 4000);
if (apiPort === demoPort) throw new Error('API_PORT must differ from PORT.');
const site = 'http://localhost:' + demoPort;
const server = (await import('node:http')).createServer();
server.listen(apiPort, '127.0.0.1');
await once(server, 'listening');
const db = await openStore();
const child = await ensureSite(site);
server.on('request', createApp(db, site));
console.log(`QA Studio API http://127.0.0.1:${apiPort}/api/health · demo ${site}`);
async function stop() {
  server.close();
  if (child) stopDemoSite(child);
  await db.$disconnect();
  process.exit(0);
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
