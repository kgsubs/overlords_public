// Claude weekly allowance collector.
// Reads the same endpoint Claude Code's /usage screen reads (GET https://api.anthropic.com/api/oauth/usage),
// using the access token Claude Code already holds in ~/.claude/.credentials.json.
// Never refreshes the token itself and never writes the sign-in file. When the token is within
// 5 minutes of expiring, it runs Claude Code's own local /usage command once (`claude -p /usage`,
// no model call, 0 tokens), which makes Claude Code renew its token the normal way, then reads again.
// This is needed because the Claude desktop app signs in on its own and never renews that file.
// Never prints secrets or raw bodies.
// Output contract: see /home/dev/repos/overlords/docs/data-sources.md
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CRED_FILE = path.join(os.homedir(), '.claude', '.credentials.json');
const CLAUDE_BIN = [path.join(os.homedir(), '.local', 'bin', 'claude'), '/usr/local/bin/claude', '/usr/bin/claude']
  .find((p) => fs.existsSync(p));
// Claude Code renews its token when it is within 5 minutes of expiry; ask it to only then.
const RENEW_WITHIN_MS = 5 * 60 * 1000;
const RENEW_TIMEOUT_MS = 25000;
// The run's own folder, so its session record never lands in a real project's history.
const RENEW_CWD = path.join(os.homedir(), '.local', 'state', 'overlords', 'claude-renew');
const WARN_LOGIN_END_MS = 7 * 86400 * 1000;
// cedar_ember=1 adds the held limit resets (Claude Code's /limit-reset grants) to the same answer.
// skip_spend=1 leaves out the spend block, which this collector does not use.
const URL_USAGE = 'https://api.anthropic.com/api/oauth/usage?cedar_ember=1';
const HARD_DEADLINE_MS = 40000;
const FETCH_TIMEOUT_MS = 20000;

// Claude Code 2.1.316 shows a model row on /usage for weekly_scoped limits whose
// scope.model.display_name matches its allowlist (fallback: "Fable", "Fable 5", "Fable 5.1").
const FABLE_NAMES = ['fable', 'fable 5', 'fable 5.1', 'fable 5.2'];

// The server lists held resets only to Claude Code itself, so the request names Claude Code
// the way Claude Code does, with the installed version. Reading the list spends nothing.
function claudeCodeAgent() {
  let v = '2.1.346';
  try {
    const real = CLAUDE_BIN ? path.basename(fs.realpathSync(CLAUDE_BIN)) : '';
    if (/^\d+\.\d+\.\d+$/.test(real)) v = real;
  } catch { /* keep the default */ }
  return `claude-cli/${v} (external, cli)`;
}

// Reset kinds as Claude Code names them: full weekly, fable, 5-hour, weekly.
function resetName(g) {
  const clears = Array.isArray(g.clears) ? g.clears : [];
  if (clears.includes('seven_day')) return 'full weekly reset';
  if ((typeof g.label === 'string' && /fable/i.test(g.label)) || clears.includes('seven_day_overage_included')) return 'Fable reset';
  if (g.type === 'five_hour' || g.type === '5-hour') return '5-hour reset';
  if (g.type === 'weekly') return 'weekly reset';
  return 'full reset';
}

// Held resets, grouped by kind: how many are left and the soonest use-by date.
// Undefined when the answer has no reset block, so the dashboard keeps what it last knew.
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

const LABELS = {
  'claude.week_all': 'Current week (all models)',
  'claude.week_fable': 'Current week (Fable)',
};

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

function validPercent(n) {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100;
}

function readCred() {
  try {
    const cred = JSON.parse(fs.readFileSync(CRED_FILE, 'utf8')).claudeAiOauth;
    return { token: cred?.accessToken, expiresAt: cred?.expiresAt, loginEndsAt: cred?.refreshTokenExpiresAt };
  } catch {
    fail('could not read the Claude Code sign-in file; is Claude Code signed in as this user?');
  }
}

// Runs Claude Code's local /usage command so Claude Code renews its own token. No model call.
function askClaudeCodeToRenew() {
  if (!CLAUDE_BIN) return Promise.resolve(false);
  try { fs.mkdirSync(RENEW_CWD, { recursive: true, mode: 0o700 }); } catch { return Promise.resolve(false); }
  // Only the basics: no variables from whatever started this process may steer Claude Code elsewhere.
  const env = { HOME: os.homedir(), PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin', LANG: process.env.LANG || 'C.UTF-8', NO_COLOR: '1' };
  return new Promise((resolve) => {
    execFile(CLAUDE_BIN, ['-p', '/usage', '--strict-mcp-config', '--output-format', 'json'],
      { cwd: RENEW_CWD, env, timeout: RENEW_TIMEOUT_MS, maxBuffer: 256 * 1024 },
      (err) => resolve(!err));
  });
}

function fmtDay(ms) {
  return new Date(ms).toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' });
}

async function main() {
  let { token, expiresAt, loginEndsAt } = readCred();
  if (typeof token !== 'string' || token.length === 0) {
    fail('Claude Code is not signed in to a Claude account on this machine');
  }
  if (typeof loginEndsAt === 'number' && loginEndsAt <= Date.now()) {
    fail('Claude Code\'s sign-in on this machine has ended; run "claude auth login" once in a terminal');
  }
  if (typeof expiresAt === 'number' && expiresAt - Date.now() <= RENEW_WITHIN_MS) {
    await askClaudeCodeToRenew();
    ({ token, expiresAt, loginEndsAt } = readCred());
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

  // 1. Current week (all models): /usage renders this row from seven_day.{utilization,resets_at}.
  const sd = body.seven_day;
  const sdUsed = sd && (validPercent(sd.utilization_precise) ? sd.utilization_precise : validPercent(sd.utilization) ? sd.utilization : null);
  if (validPercent(sdUsed)) {
    metrics.push({
      id: 'claude.week_all',
      label: LABELS['claude.week_all'],
      used_percent: sdUsed,
      resets_at: toIsoUtc(sd.resets_at),
      observed_at: observedAt,
    });
  } else {
    unavailable.push({ id: 'claude.week_all', label: LABELS['claude.week_all'], reason: 'the usage response had no weekly all-models figure' });
  }

  // 2. Current week (Fable): /usage renders model rows from limits[] entries with
  //    kind "weekly_scoped" and scope.model.display_name, using .percent and .resets_at.
  const limits = Array.isArray(body.limits) ? body.limits : [];
  const fableRows = limits.filter(
    (l) => l && typeof l === 'object' && l.kind === 'weekly_scoped' &&
      typeof l.scope?.model?.display_name === 'string' &&
      FABLE_NAMES.includes(l.scope.model.display_name.toLowerCase()),
  );
  const fable = fableRows.find((l) => l.scope.model.display_name.toLowerCase() === 'fable') ?? fableRows[0];
  const fableUsed = fable && (validPercent(fable.percent_precise) ? fable.percent_precise : validPercent(fable.percent) ? fable.percent : null);
  if (validPercent(fableUsed)) {
    metrics.push({
      id: 'claude.week_fable',
      label: LABELS['claude.week_fable'],
      used_percent: fableUsed,
      resets_at: toIsoUtc(fable.resets_at),
      observed_at: observedAt,
    });
  } else {
    unavailable.push({ id: 'claude.week_fable', label: LABELS['claude.week_fable'], reason: 'the usage response had no weekly Fable limit for this account' });
  }

  const out = {
    provider: 'claude',
    collected_at: new Date().toISOString(),
    method: "Claude's account usage endpoint, the same one Claude Code's /usage screen reads, using Claude Code's own sign-in.",
    freshness: 'live',
    freshness_note: typeof loginEndsAt === 'number' && loginEndsAt - Date.now() <= WARN_LOGIN_END_MS
      ? `Claude Code's sign-in on this machine ends ${fmtDay(loginEndsAt)}. Run "claude auth login" once in a terminal before then.`
      : '',
    metrics,
    unavailable,
  };
  const rows = body.seven_day_breakdown?.rows;
  if (Array.isArray(rows)) {
    out.breakdown = rows
      .filter((r) => r && typeof r.display_name === 'string' && validPercent(r.percent))
      .map((r) => ({ label: r.display_name.trim(), percent: r.percent }))
      .sort((a, b) => b.percent - a.percent);
  }
  if (body.extra_usage || body.spend) {
    const usedMinor = body.spend?.used?.amount_minor;
    const usedExp = body.spend?.used?.exponent ?? 2;
    const limMinor = body.spend?.limit?.amount_minor;
    const limExp = body.spend?.limit?.exponent ?? 2;
    out.overage = {
      enabled: Boolean(body.extra_usage?.is_enabled || body.spend?.enabled),
      used_dollars: typeof usedMinor === 'number' ? Math.round((usedMinor / 10 ** usedExp) * 100) / 100 : 0,
      limit_dollars: typeof limMinor === 'number' ? Math.round((limMinor / 10 ** limExp) * 100) / 100 : null,
    };
  }
  const resets = heldResets(body.cedar_ember, Date.now());
  if (resets) out.resets = resets;
  process.stdout.write(JSON.stringify(out) + '\n');
  process.exit(0);
}

main().catch(() => fail('unexpected error while reading Claude usage'));
