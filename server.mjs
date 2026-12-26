import { createApp } from './src/app.mjs';
import { loadConfig } from './src/config.mjs';

const cfg = loadConfig();
const app = createApp(cfg);
await app.listen();
console.log(`${new Date().toISOString()} overlords listening on ${cfg.host}:${cfg.port}`);
app.collectors.start();
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => app.close().then(() => process.exit(0)));
