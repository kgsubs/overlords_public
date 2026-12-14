// Shared by the integration tests. Every value here is invented.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { writePasswordFile } from '../src/password.mjs';

export const ORIGIN = 'https://usage.example.com';
export const TEST_PASSWORD = 'correct-horse-battery-test';

// Asks the OS for a free port, so tests never collide with a running copy.
export function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

export async function makeFixtures() {
  const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'overlords-test-'));
  const dirs = { root, state: path.join(root, 'state'), coll: path.join(root, 'coll'), cfg: path.join(root, 'cfg'), pw: path.join(root, 'cfg', 'password.json') };
  fs.mkdirSync(dirs.state, { recursive: true, mode: 0o700 });
  fs.mkdirSync(dirs.coll, { recursive: true });
  await writePasswordFile(dirs.pw, TEST_PASSWORD);
  const base = (provider, extra) => `
const now = new Date().toISOString();
console.log(JSON.stringify({provider:'${provider}',collected_at:now,method:'Fake collector for tests.',${extra}}));`;
  fs.writeFileSync(path.join(dirs.coll, 'claude.mjs'), base('claude', `freshness:'live',freshness_note:'',
 metrics:[{id:'claude.week_all',label:'Current week (all models)',used_percent:23,resets_at:new Date(Date.now()+3*86400e3).toISOString(),observed_at:now}],
 unavailable:[{id:'claude.model.fable',label:'Current week (Fable)',reason:'Model limit not shown by the source.'}],
 resets:[{name:'Fable reset',count:3,expires_at:new Date(Date.now()+85*86400e3).toISOString()}]`));
  fs.writeFileSync(path.join(dirs.coll, 'antigravity.mjs'), base('antigravity', `freshness:'live',freshness_note:'',
 metrics:[{id:'antigravity.gemini_week',label:'Gemini, weekly',used_percent:57.95,resets_at:new Date(Date.now()+4*86400e3).toISOString(),observed_at:now},
 {id:'antigravity.gemini_5h',label:'Gemini, 5 hours',used_percent:1.84,resets_at:new Date(Date.now()+4.7*3600e3).toISOString(),observed_at:now},
 {id:'antigravity.other_week',label:'Claude and GPT, weekly',used_percent:0,resets_at:null,observed_at:now},
 {id:'antigravity.other_5h',label:'Claude and GPT, 5 hours',used_percent:0,resets_at:null,observed_at:now}],
 unavailable:[]`));
  fs.writeFileSync(path.join(dirs.coll, 'codex.mjs'), `console.error('login expired'); process.exit(1);\n`);
  const ago = (ms) => new Date(Date.now() - ms).toISOString();
  fs.writeFileSync(path.join(dirs.state, 'state.json'), JSON.stringify({
    providers: { codex: { resets: { list: [{ name: 'full reset', count: 1, expires_at: new Date(Date.now() + 12 * 86400e3).toISOString() }], observed_at: ago(3600e3) }, method: 'Fake previous run.', freshness: 'cli-activity', freshness_note: 'Updates only while the Codex CLI is in normal use.', last_success_at: ago(3600e3), metric_ids: ['codex.week'] } },
    metrics: {
      'codex.week': { label: 'Weekly limit', last_good: { label: 'Weekly limit', used_percent: 41, resets_at: new Date(Date.now() + 2 * 86400e3).toISOString(), observed_at: ago(3600e3), collected_at: ago(3600e3) }, last_attempt: { at: ago(3600e3), ok: true, reason: '' } },
      'claude.model.fable': { label: 'Current week (Fable)', last_good: { label: 'Current week (Fable)', used_percent: 60, resets_at: ago(2 * 3600e3), observed_at: ago(5 * 3600e3), collected_at: ago(5 * 3600e3) }, last_attempt: { at: ago(5 * 3600e3), ok: true, reason: '' } },
    },
  }), { mode: 0o600 });
  return dirs;
}

export async function startServer(mode = 'server') {
  const port = await freePort();
  const dirs = await makeFixtures();
  const logFile = path.join(dirs.root, 'server.log');
  const out = fs.openSync(logFile, 'w');
  const child = spawn(process.execPath, [path.resolve(import.meta.dirname, '../server.mjs')], {
    env: { ...process.env, OVERLORDS_CONFIG_DIR: dirs.cfg, OVERLORDS_STATE_DIR: dirs.state, CONFIG_FILE: path.join(dirs.root, 'none.json'),
      MODE: mode, PUBLIC_ORIGIN: ORIGIN, PROVIDERS: 'antigravity,claude,codex', PORT: String(port), HOST: '127.0.0.1', COLLECTOR_DIR: dirs.coll,
      FAIL_DELAY_MS: '0', CLAUDE_INTERVAL_SEC: '3600', CODEX_INTERVAL_SEC: '3600' },
    stdio: ['ignore', out, out],
  });
  for (let i = 0; i < 100; i++) {
    try { await fetch(`http://127.0.0.1:${port}/`); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  await new Promise((r) => setTimeout(r, 1500)); // let both collectors finish once
  const exited = new Promise((r) => child.on('exit', r));
  return {
    child, port, base: `http://127.0.0.1:${port}`, logFile, dirs,
    stop: async () => {
      child.kill('SIGTERM');
      await exited;
      fs.rmSync(dirs.root, { recursive: true, force: true });
    },
  };
}
