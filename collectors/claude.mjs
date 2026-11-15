// Claude weekly limits collector.
// Reads the same endpoint Claude Code's /usage screen reads (GET https://api.anthropic.com/api/oauth/usage),
// using the access token Claude Code already holds (~/.claude/.credentials.json, or the macOS Keychain).
// Read-only. Never refreshes the token. Never prints secrets or raw bodies.
// Output contract: see docs/data-sources.md
import { readClaudeCredentials } from '../src/sources.mjs';

const URL_USAGE = 'https://api.anthropic.com/api/oauth/usage';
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

async function main() {
  let token;
  let expiresAt;
  try {
    ({ accessToken: token, expiresAt } = readClaudeCredentials());
  } catch (e) {
    fail(e.message);
  }
  if (typeof expiresAt === 'number' && expiresAt <= Date.now()) {
    const when = new Date(expiresAt).toISOString();
    fail(`Claude Code's sign-in token expired at ${when}; it renews the next time Claude Code is used (this collector never renews it)`);
  }

  let res;
  try {
    res = await fetch(URL_USAGE, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'anthropic-beta': 'oauth-2025-04-20',
        'Content-Type': 'application/json',
        'User-Agent': 'overlords-collector/1.0',
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (e) {
    fail(`usage endpoint not reachable (${e?.name === 'TimeoutError' ? 'timeout' : 'network error'})`);
  }
  token = undefined;

  if (res.status === 401 || res.status === 403) {
    fail(`usage endpoint refused the sign-in token (HTTP ${res.status}); it renews the next time Claude Code is used`);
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
    freshness_note: 'Pauses if Claude Code goes unused for 8 hours, and resumes the next time it runs.',
    metrics,
    unavailable,
  };
  process.stdout.write(JSON.stringify(out) + '\n');
  process.exit(0);
}

main().catch(() => fail('unexpected error while reading Claude usage'));
