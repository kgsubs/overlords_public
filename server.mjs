#!/usr/bin/env node
import { createApp } from './src/app.mjs';
import { loadConfig, configProblem } from './src/config.mjs';

const cfg = loadConfig();
const problem = configProblem(cfg);
if (problem) {
  console.error(problem);
  process.exit(1);
}
if (cfg.enabled.length === 0) console.log('No providers are enabled in the config file; the page will be empty.');
const app = createApp(cfg);
app.server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE'
    ? `Port ${cfg.port} is already in use. Pick another port in ${cfg.configFile} or with PORT=...`
    : `Could not start: ${e.message}`);
  process.exit(1);
});
await app.listen();
console.log(`${new Date().toISOString()} overlords listening on ${cfg.host}:${cfg.port} (${cfg.mode} mode)`);
app.collectors.start();
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => app.close().then(() => process.exit(0)));
