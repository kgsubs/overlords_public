// Codex weekly allowance collector.
// Starts the installed Codex app-server over stdio, asks account/rateLimits/read
// (JSON-RPC: initialize -> initialized -> account/rateLimits/read), then closes it.
// Read-only. Sends no model prompt. Never prints secrets or raw bodies.
// Output contract: see /home/dev/repos/overlords/docs/data-sources.md
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CODEX_BIN = [path.join(os.homedir(), '.local', 'bin', 'codex'), '/usr/local/bin/codex', '/usr/bin/codex']
  .find((p) => fs.existsSync(p));
const HARD_DEADLINE_MS = 40000;
const REQUEST_TIMEOUT_MS = 20000;
const WEEK_MINUTES = 10080;
const DEFAULT_LABEL = 'Weekly limit';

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
      clientInfo: { name: 'overlords_collector', title: 'Overlords usage dashboard', version: '1.0.0' },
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

function findWeekly(result) {
  // Gather every snapshot (single-bucket view plus the per-limit_id view), prefer the "codex" bucket.
  const snaps = [];
  if (result?.rateLimitsByLimitId && typeof result.rateLimitsByLimitId === 'object') {
    for (const [key, s] of Object.entries(result.rateLimitsByLimitId)) if (s) snaps.push({ key, s });
  }
  if (result?.rateLimits) snaps.push({ key: result.rateLimits.limitId ?? '', s: result.rateLimits });
  snaps.sort((a, b) => (b.key === 'codex') - (a.key === 'codex'));
  for (const { s } of snaps) {
    for (const w of [s.primary, s.secondary]) {
      if (w && w.windowDurationMins === WEEK_MINUTES) return { window: w, snapshot: s };
    }
  }
  return null;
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
  const found = findWeekly(read.result);
  const label = (typeof found?.snapshot?.limitName === 'string' && found.snapshot.limitName.trim()) || DEFAULT_LABEL;
  const used = found?.window?.usedPercent;
  if (found && typeof used === 'number' && Number.isFinite(used) && used >= 0 && used <= 100) {
    metrics.push({
      id: 'codex.week',
      label,
      used_percent: used,
      resets_at: toIsoUtc(found.window.resetsAt),
      observed_at: read.at,
    });
  } else {
    unavailable.push({ id: 'codex.week', label, reason: 'Codex reported no 7-day (10080-minute) window for this account' });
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
  if (found?.snapshot?.credits && typeof found.snapshot.credits === 'object') {
    const c = found.snapshot.credits;
    out.overage = {
      enabled: Boolean(c.hasCredits || c.unlimited),
      unlimited: Boolean(c.unlimited),
      balance_dollars: Number.isFinite(Number(c.balance)) ? Math.round(Number(c.balance) * 100) / 100 : 0,
    };
  }
  const resets = heldResets(read.result, Date.now());
  if (resets) out.resets = resets;
  process.stdout.write(JSON.stringify(out) + '\n');
  process.exit(0);
}

main().catch(() => fail('unexpected error while reading Codex rate limits'));
