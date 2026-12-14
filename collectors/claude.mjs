// Claude weekly limits collector.
// Reads the same endpoint Claude Code's /usage screen reads (GET https://api.anthropic.com/api/oauth/usage),
// using the access token Claude Code already holds (~/.claude/.credentials.json, or the macOS Keychain).
// Never refreshes the token itself and never writes the sign-in. When the token is within 5 minutes
// of expiring, it runs Claude Code's own local /usage command once (`claude -p /usage`, no model
// call, 0 tokens), which makes Claude Code renew its token the normal way, then reads again.
// This matters when Claude Code is only used through the desktop app, which signs in on its own.
// Never prints secrets or raw bodies.
// Output contract: see docs/data-sources.md
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stateDir } from '../src/config.mjs';
import { findClaude, readClaudeCredentials } from '../src/sources.mjs';

// cedar_ember=1 adds the held limit resets (the grants Claude Code's /limit-reset offers) to the same answer.
// skip_spend=1 leaves out the spend block, which this collector does not use.
const URL_USAGE = 'https://api.anthropic.com/api/oauth/usage?cedar_ember=1&skip_spend=1';
const CLAUDE_BIN = findClaude();
// Claude Code renews its token when it is within 5 minutes of expiry; ask it to only then.
const RENEW_WITHIN_MS = 5 * 60 * 1000;
const RENEW_TIMEOUT_MS = 25000;
// The run's own folder, so its session record never lands in a real project's history.
const RENEW_CWD = path.join(stateDir(), 'claude-renew');
const WARN_LOGIN_END_MS = 7 * 86400 * 1000;
const HARD_DEADLINE_MS = 40000;
const FETCH_TIMEOUT_MS = 20000;
const ALL = { id: 'claude.week_all', label: 'Current week (all models)' };

function fail(reason) {
  process.stderr.write(`claude collector: ${reason}\n`);
  process.exit(1);
}

const deadline = setTimeout(() => fail('timed out after 40 seconds'), HARD_DEADLINE_MS);
deadline.unref();

function toIsoUtc(v) {
  if (v === null || v === undefined || v === '') return null;
  const d = typeof v === 'number' ? new Date(v < 1e12 ? v * 1000 : v) : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function slug(v) {
  return String(v).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
}

function validPercent(n) {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100;
}

function readCred() {
  try {
    return readClaudeCredentials();
  } catch (e) {
    fail(e.message);
  }
}

// Runs Claude Code's local /usage command so Claude Code renews its own token. No model call.
function askClaudeCodeToRenew() {
  if (!CLAUDE_BIN) return Promise.resolve(false);
  try { fs.mkdirSync(RENEW_CWD, { recursive: true, mode: 0o700 }); } catch { return Promise.resolve(false); }
  // Only the basics: no variables from whatever started this process may steer Claude Code elsewhere.
  const env = { HOME: os.homedir(), PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin', LANG: process.env.LANG || 'C.UTF-8', NO_COLOR: '1' };
  for (const k of ['USER', 'LOGNAME', 'TMPDIR']) if (process.env[k]) env[k] = process.env[k];
  return new Promise((resolve) => {
    execFile(CLAUDE_BIN, ['-p', '/usage', '--strict-mcp-config', '--output-format', 'json'],
      { cwd: RENEW_CWD, env, timeout: RENEW_TIMEOUT_MS, maxBuffer: 256 * 1024 },
      (err) => resolve(!err));
  });
}

// The service lists held resets only to Claude Code itself, so the request names Claude Code
// the way Claude Code does, with the installed version when it can be read. Reading spends nothing.
function claudeCodeAgent() {
  let v = '2.1.346';
  try {
    const real = CLAUDE_BIN ? path.basename(fs.realpathSync(CLAUDE_BIN)) : '';
    if (/^\d+\.\d+\.\d+$/.test(real)) v = real;
  } catch { /* keep the default */ }
  return `claude-cli/${v} (external, cli)`;
}

// Reset kinds as Claude Code names them: fable, full, 5-hour, weekly.
function resetName(g) {
  if (typeof g.label === 'string' && /fable/i.test(g.label)) return 'Fable reset';
  if (Array.isArray(g.clears) && g.clears.includes('seven_day_overage_included')) return 'Fable reset';
  if (g.type === 'five_hour' || g.type === '5-hour') return '5-hour reset';
  if (g.type === 'weekly') return 'weekly reset';
  return 'full reset';
}

// Held resets, grouped by kind: how many are left and the soonest use-by date.
// Undefined when the answer has no reset block, so the page keeps what it last knew.
function heldResets(ce, nowMs) {
  if (!ce || typeof ce !== 'object' || !Array.isArray(ce.grants)) return undefined;
  const byName = new Map();
  for (const g of ce.grants) {
    if (!g || typeof g !== 'object') continue;
    const left = Number.isInteger(g.resets_left) ? g.resets_left : 0;
    const ends = toIsoUtc(g.ends_at);
    if (left <= 0 || (ends && Date.parse(ends) <= nowMs)) continue;
    const name = resetName(g);
    const cur = byName.get(name) ?? { name, count: 0, expires_at: null };
    cur.count += left;
    if (ends && (!cur.expires_at || Date.parse(ends) < Date.parse(cur.expires_at))) cur.expires_at = ends;
    byName.set(name, cur);
  }
  return [...byName.values()];
}

function fmtDay(ms) {
  return new Date(ms).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

async function main() {
  let { accessToken: token, expiresAt, loginEndsAt } = readCred();
  if (typeof loginEndsAt === 'number' && loginEndsAt <= Date.now()) {
    fail('Claude Code\'s sign-in on this computer has ended; run "claude auth login" once in a terminal');
  }
  if (typeof expiresAt === 'number' && expiresAt - Date.now() <= RENEW_WITHIN_MS) {
    await askClaudeCodeToRenew();
    ({ accessToken: token, expiresAt, loginEndsAt } = readCred());
    if (typeof expiresAt === 'number' && expiresAt <= Date.now()) {
      fail('Claude Code\'s sign-in token expired and Claude Code could not renew it; run "claude auth login" once in a terminal');
    }
  }

  let res;
  try {
    res = await fetch(URL_USAGE, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'anthropic-beta': 'oauth-2025-04-20',
        'Content-Type': 'application/json',
        'User-Agent': claudeCodeAgent(),
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (e) {
    fail(`usage endpoint not reachable (${e?.name === 'TimeoutError' ? 'timeout' : 'network error'})`);
  }
  token = undefined;

  if (res.status === 401 || res.status === 403) {
    fail(`usage endpoint refused the sign-in token (HTTP ${res.status}); if it keeps happening, run "claude auth login" once in a terminal`);
  }
  if (res.status === 429) fail('usage endpoint is rate limiting requests (HTTP 429); try again later');
  if (!res.ok) fail(`usage endpoint answered HTTP ${res.status}`);

  let body;
  try {
    body = await res.json();
  } catch {
    fail('usage endpoint returned a body that is not JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail('usage endpoint returned an empty or unexpected body');

  const observedAt = toIsoUtc(res.headers.get('date')) ?? new Date().toISOString();
  const metrics = [];
  const unavailable = [];
  const used = new Set();
  const push = (id, label, node) => {
    if (used.has(id) || !node || !validPercent(node.utilization ?? node.percent)) return;
    used.add(id);
    metrics.push({
      id, label, used_percent: node.utilization ?? node.percent,
      resets_at: toIsoUtc(node.resets_at), observed_at: observedAt,
    });
  };

  // 1. Weekly, all models: Claude Code's /usage screen draws this row from seven_day.
  push(ALL.id, ALL.label, body.seven_day);

  // 2. Weekly per-model limits: entries in limits[] of kind "weekly_scoped", named by scope.model.display_name.
  //    Picked by kind and name, never by position.
  const limits = Array.isArray(body.limits) ? body.limits : [];
  for (const l of limits) {
    if (!l || typeof l !== 'object') continue;
    if (l.kind === 'weekly_all') {
      push(ALL.id, ALL.label, l);
    } else if (l.kind === 'weekly_scoped') {
      const name = l.scope?.model?.display_name;
      if (typeof name !== 'string' || !slug(name)) continue;
      push(`claude.model.${slug(name)}`, `Current week (${name.slice(0, 60)})`, l);
    }
  }
  if (!used.has(ALL.id)) {
    unavailable.unshift({ ...ALL, reason: 'the usage response had no weekly all-models figure' });
  }

  const out = {
    provider: 'claude',
    collected_at: new Date().toISOString(),
    method: "Claude's account usage endpoint, the same one Claude Code's /usage screen reads, using Claude Code's own sign-in.",
    freshness: 'live',
    freshness_note: typeof loginEndsAt === 'number' && loginEndsAt - Date.now() <= WARN_LOGIN_END_MS
      ? `Claude Code's sign-in on this computer ends ${fmtDay(loginEndsAt)}. Run "claude auth login" once in a terminal before then.`
      : '',
    metrics,
    unavailable,
  };
  const resets = heldResets(body.cedar_ember, Date.now());
  if (resets) out.resets = resets;
  process.stdout.write(JSON.stringify(out) + '\n');
  process.exit(0);
}

main().catch(() => fail('unexpected error while reading Claude usage'));
