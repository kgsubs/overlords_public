// Shared by the integration test and the screenshot script.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { writePasswordFile } from '../src/password.mjs';

export const ROOT = '/tmp/claude-1000/overlords-build';
export const TEST_PASSWORD = 'correct-horse-battery-test';

export async function makeFixtures(port) {
  const dirs = { state: path.join(ROOT, `state-${port}`), coll: path.join(ROOT, `coll-${port}`), pw: path.join(ROOT, `pw-${port}`, 'password.json') };
  fs.rmSync(dirs.state, { recursive: true, force: true });
  fs.rmSync(dirs.coll, { recursive: true, force: true });
  fs.mkdirSync(dirs.state, { recursive: true, mode: 0o700 });
  fs.mkdirSync(dirs.coll, { recursive: true });
  await writePasswordFile(dirs.pw, TEST_PASSWORD);
  const base = (provider, extra) => `
const now = new Date().toISOString();
console.log(JSON.stringify({provider:'${provider}',collected_at:now,method:'Fake collector for tests.',${extra}}));`;
  fs.writeFileSync(path.join(dirs.coll, 'claude.mjs'), base('claude', `freshness:'live',freshness_note:'',
 metrics:[{id:'claude.week_all',label:'Current week (all models)',used_percent:23,resets_at:new Date(Date.now()+3*86400e3).toISOString(),observed_at:now}],
 unavailable:[{id:'claude.week_fable',label:'Current week (Fable)',reason:'Fable meter not shown by the source.'}],
 resets:[{name:'Fable reset',count:3,expires_at:new Date(Date.now()+85*86400e3).toISOString()}]`));
  fs.writeFileSync(path.join(dirs.coll, 'codex.mjs'), `console.error('login expired'); process.exit(1);\n`);
  fs.writeFileSync(path.join(dirs.coll, 'antigravity.mjs'), base('antigravity', `freshness:'live',freshness_note:'',
 metrics:[{id:'antigravity.gemini_week',label:'Gemini, weekly',used_percent:57.95,resets_at:new Date(Date.now()+4*86400e3).toISOString(),observed_at:now},
 {id:'antigravity.gemini_5h',label:'Gemini, 5 hours',used_percent:1.84,resets_at:new Date(Date.now()+4.7*3600e3).toISOString(),observed_at:now},
 {id:'antigravity.other_week',label:'Claude and GPT, weekly',used_percent:0,resets_at:null,observed_at:now},
 {id:'antigravity.other_5h',label:'Claude and GPT, 5 hours',used_percent:0,resets_at:null,observed_at:now}],
 unavailable:[]`));
  const ago = (ms) => new Date(Date.now() - ms).toISOString();
  fs.writeFileSync(path.join(dirs.state, 'state.json'), JSON.stringify({
    providers: { codex: { resets: { list: [{ name: 'full reset', count: 1, expires_at: new Date(Date.now() + 12 * 86400e3).toISOString() }], observed_at: ago(3600e3) }, method: 'Fake previous run.', freshness: 'cli-activity', freshness_note: 'Updates only while the Codex CLI is in normal use.', last_success_at: ago(3600e3) } },
    metrics: {
      'codex.week': { last_good: { label: 'Weekly limit', used_percent: 41, resets_at: new Date(Date.now() + 2 * 86400e3).toISOString(), observed_at: ago(3600e3), collected_at: ago(3600e3) }, last_attempt: { at: ago(3600e3), ok: true, reason: '' } },
      'claude.week_fable': { last_good: { label: 'Current week (Fable)', used_percent: 60, resets_at: ago(2 * 3600e3), observed_at: ago(5 * 3600e3), collected_at: ago(5 * 3600e3) }, last_attempt: { at: ago(5 * 3600e3), ok: true, reason: '' } },
    },
  }), { mode: 0o600 });
  return dirs;
}

export async function startServer(port) {
  const dirs = await makeFixtures(port);
  const logFile = path.join(ROOT, `server-${port}.log`);
  const out = fs.openSync(logFile, 'w');
  const child = spawn(process.execPath, [path.resolve(import.meta.dirname, '../server.mjs')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', STATE_DIR: dirs.state, PASSWORD_FILE: dirs.pw, COLLECTOR_DIR: dirs.coll,
      FAIL_DELAY_MS: '0', CLAUDE_INTERVAL_SEC: '3600', CODEX_INTERVAL_SEC: '3600' },
    stdio: ['ignore', out, out],
  });
  for (let i = 0; i < 100; i++) {
    try { await fetch(`http://127.0.0.1:${port}/`); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  await new Promise((r) => setTimeout(r, 1500)); // let both collectors finish once
  return { child, logFile, dirs, stop: () => child.kill('SIGTERM') };
}
