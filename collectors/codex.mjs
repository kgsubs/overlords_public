// Codex weekly limits collector.
// Starts the installed Codex app-server over stdio, asks account/rateLimits/read
// (JSON-RPC: initialize -> initialized -> account/rateLimits/read), then closes it.
// Read-only. Sends no model prompt. Never prints secrets or raw bodies.
// Output contract: see docs/data-sources.md
import { spawn } from 'node:child_process';
import os from 'node:os';
import { findCodex } from '../src/sources.mjs';

const CODEX_BIN = findCodex();
const HARD_DEADLINE_MS = 40000;
const REQUEST_TIMEOUT_MS = 20000;

let child = null;

function killChild() {
  if (child && child.exitCode === null && child.signalCode === null) {
    try { child.kill('SIGKILL'); } catch {}
  }
}

function fail(reason) {
  killChild();
  process.stderr.write(`codex collector: ${reason}\n`);
  process.exit(1);
}

const deadline = setTimeout(() => fail('timed out after 40 seconds'), HARD_DEADLINE_MS);
deadline.unref();
process.on('exit', killChild);

function toIsoUtc(v) {
  if (v === null || v === undefined) return null;
  const d = typeof v === 'number' ? new Date(v < 1e12 ? v * 1000 : v) : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

async function readRateLimits() {
  if (!CODEX_BIN) fail('Codex CLI not found on this machine');
  child = spawn(CODEX_BIN, ['app-server'], {
    stdio: ['pipe', 'pipe', 'ignore'],
    cwd: os.homedir(),
    env: { ...process.env, NO_COLOR: '1' },
  });
  child.on('error', () => fail('could not start the Codex app-server'));
  child.stdin.on('error', () => {});

  const waiters = new Map();
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      // Only responses to our own requests matter; notifications and server requests are ignored.
      if (msg && msg.id !== undefined && msg.method === undefined && waiters.has(msg.id)) {
        waiters.get(msg.id)(msg);
        waiters.delete(msg.id);
      }
    }
  });
  const exited = new Promise((resolve) => child.on('exit', resolve));

  const send = (obj) => child.stdin.write(JSON.stringify(obj) + '\n');
  const request = (id, method, params) => Promise.race([
    new Promise((resolve) => {
      waiters.set(id, resolve);
      send(params === undefined ? { id, method } : { id, method, params });
    }),
    exited.then(() => { throw new Error(`app-server exited before answering ${method}`); }),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`no answer to ${method} within 20 seconds`)), REQUEST_TIMEOUT_MS).unref()),
  ]);

  try {
    const init = await request(1, 'initialize', {
      clientInfo: { name: 'overlords_collector', title: 'Overlords', version: '1.0.0' },
    });
    if (init.error) throw new Error('app-server refused initialize');
    send({ method: 'initialized' });
    const rl = await request(2, 'account/rateLimits/read');
    if (rl.error) {
      const m = typeof rl.error.message === 'string' ? rl.error.message.toLowerCase() : '';
      if (m.includes('auth') || m.includes('login') || m.includes('sign')) throw new Error('Codex is not signed in, or its sign-in was refused');
      throw new Error(`app-server returned an error for account/rateLimits/read (code ${rl.error.code ?? 'unknown'})`);
    }
    return { result: rl.result, at: new Date().toISOString() };
  } finally {
    // Close cleanly: end stdin, give it 3 seconds, then terminate.
    try { child.stdin.end(); } catch {}
    const closed = await Promise.race([exited.then(() => true), new Promise((r) => setTimeout(() => r(false), 3000).unref())]);
    if (!closed) {
      try { child.kill('SIGTERM'); } catch {}
      const termed = await Promise.race([exited.then(() => true), new Promise((r) => setTimeout(() => r(false), 2000).unref())]);
      if (!termed) killChild();
    }
  }
}

const WEEK_MINUTES = 10080;
const slug = (v) => String(v).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

// The weekly (10080-minute) window of every limit the account reports, picked by length, never by position.
// The single-bucket view and the per-limit view are both read; the "codex" limit comes first.
function weeklyWindows(result) {
  const snaps = [];
  if (result?.rateLimitsByLimitId && typeof result.rateLimitsByLimitId === 'object') {
    for (const [key, s] of Object.entries(result.rateLimitsByLimitId)) if (s && typeof s === 'object') snaps.push({ key, s });
  }
  if (result?.rateLimits && typeof result.rateLimits === 'object') snaps.push({ key: result.rateLimits.limitId ?? '', s: result.rateLimits });
  snaps.sort((a, b) => (slug(b.s.limitId ?? b.key) === 'codex') - (slug(a.s.limitId ?? a.key) === 'codex'));
  const out = [];
  const seen = new Set();
  for (const { key, s } of snaps) {
    const limitId = slug(s.limitId ?? key) || 'codex';
    const id = limitId === 'codex' ? 'codex.week' : `codex.${limitId}.week`;
    if (seen.has(id)) continue;
    const w = [s.primary, s.secondary].find((x) => x && typeof x === 'object' && x.windowDurationMins === WEEK_MINUTES);
    if (!w) continue;
    seen.add(id);
    const name = typeof s.limitName === 'string' && s.limitName.trim() ? s.limitName.trim().slice(0, 60) : '';
    const label = limitId === 'codex' ? name || 'Weekly limit' : `${name || limitId} (weekly)`;
    out.push({ id, label, w });
  }
  return out;
}

// Free rate-limit resets ChatGPT has granted (rateLimitResetCredits), grouped by title:
// how many are available and the soonest use-by date. Undefined when the answer has none of this.
function heldResets(result, nowMs) {
  const rc = result?.rateLimitResetCredits;
  if (!rc || typeof rc !== 'object' || !Array.isArray(rc.credits)) return undefined;
  const byName = new Map();
  for (const c of rc.credits) {
    if (!c || typeof c !== 'object' || c.status !== 'available') continue;
    const ends = toIsoUtc(c.expiresAt);
    if (ends && Date.parse(ends) <= nowMs) continue;
    const title = typeof c.title === 'string' && c.title.trim() ? c.title.trim().slice(0, 60) : 'Full reset';
    const name = title[0].toLowerCase() + title.slice(1);
    const cur = byName.get(name) ?? { name, count: 0, expires_at: null };
    cur.count += 1;
    if (ends && (!cur.expires_at || Date.parse(ends) < Date.parse(cur.expires_at))) cur.expires_at = ends;
    byName.set(name, cur);
  }
  return [...byName.values()];
}

async function main() {
  let read;
  try {
    read = await readRateLimits();
  } catch (e) {
    fail(e?.message ?? 'could not read Codex rate limits');
  }
  const metrics = [];
  const unavailable = [];
  for (const { id, label, w } of weeklyWindows(read.result)) {
    const used = w.usedPercent;
    if (typeof used === 'number' && Number.isFinite(used) && used >= 0 && used <= 100) {
      metrics.push({ id, label, used_percent: used, resets_at: toIsoUtc(w.resetsAt), observed_at: read.at });
    } else {
      unavailable.push({ id, label, reason: 'Codex reported this window without a usage figure' });
    }
  }
  if (metrics.length === 0 && unavailable.length === 0) {
    unavailable.push({ id: 'codex.week', label: 'Weekly limit', reason: 'Codex reported no 7-day (10080-minute) window for this account' });
  }
  const out = {
    provider: 'codex',
    collected_at: new Date().toISOString(),
    method: "The installed Codex CLI's app-server, asked for account rate limits, which it fetches from ChatGPT's servers.",
    freshness: 'live',
    freshness_note: '',
    metrics,
    unavailable,
  };
  const resets = heldResets(read.result, Date.now());
  if (resets) out.resets = resets;
  process.stdout.write(JSON.stringify(out) + '\n');
  process.exit(0);
}

main().catch(() => fail('unexpected error while reading Codex rate limits'));
