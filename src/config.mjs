import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = process.env.HOME || '/home/dev';

function intEnv(v, dflt) {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : dflt;
}

export function loadConfig(env = process.env) {
  return {
    repo,
    port: intEnv(env.PORT, 8310),
    host: env.HOST || '127.0.0.1',
    stateDir: env.STATE_DIR || path.join(HOME, '.local/state/overlords'),
    passwordFile: env.PASSWORD_FILE || path.join(HOME, '.config/overlords/password.json'),
    collectorDir: env.COLLECTOR_DIR || path.join(repo, 'collectors'),
    publicOrigin: env.PUBLIC_ORIGIN || 'http://127.0.0.1:8310',
    ssoAllowedEmail: (env.SSO_ALLOWED_EMAIL || '').trim().toLowerCase(),
    intervals: {
      claude: intEnv(env.CLAUDE_INTERVAL_SEC, 300),
      codex: intEnv(env.CODEX_INTERVAL_SEC, 300),
      antigravity: intEnv(env.ANTIGRAVITY_INTERVAL_SEC, 300),
    },
    failDelayMs: env.FAIL_DELAY_MS !== undefined ? Number(env.FAIL_DELAY_MS) : 500,
  };
}

// Providers, their panel titles and the metric ids each may report, in display order.
// renews: the next subscription renewal date (New York calendar day) as Kei gave it. All three plans are
// monthly, so once that day passes the page shows the same day in the following month.
export const PROVIDERS = {
  antigravity: {
    title: 'Google AI Ultra',
    price: 100,
    renews: '2027-01-14',
    primary_metrics: ['antigravity.gemini_week', 'antigravity.other_week'],
    burst_metrics: ['antigravity.gemini_5h', 'antigravity.other_5h'],
    tiers: [
      { name: 'AI Pro', price: 20, max_pct: 20, estimated: true },
    ],
    metrics: [
      { id: 'antigravity.gemini_week', label: 'Gemini, weekly', window_hours: 168 },
      { id: 'antigravity.gemini_5h', label: 'Gemini, 5 hours', window_hours: 5 },
      { id: 'antigravity.other_week', label: 'Claude and GPT, weekly', window_hours: 168 },
      { id: 'antigravity.other_5h', label: 'Claude and GPT, 5 hours', window_hours: 5 },
    ],
  },
  claude: {
    title: 'Claude Ultra',
    price: 200,
    renews: '2027-01-14',
    primary_metrics: ['claude.week_all', 'claude.week_fable'],
    burst_metrics: [],
    tiers: [
      { name: 'Pro', price: 20, max_pct: 5, excluded_metrics: ['claude.week_fable'] },
      { name: 'Max 5x', price: 100, max_pct: 25 },
    ],
    metrics: [
      { id: 'claude.week_all', label: 'Current week (all models)', window_hours: 168 },
      { id: 'claude.week_fable', label: 'Current week (Fable)', window_hours: 168 },
    ],
  },
  codex: {
    title: 'ChatGPT Pro 100',
    price: 100,
    renews: '2027-01-01',
    primary_metrics: ['codex.week'],
    burst_metrics: [],
    tiers: [
      { name: 'Plus', price: 20, max_pct: 15, estimated: true },
    ],
    metrics: [{ id: 'codex.week', label: 'Weekly limit', window_hours: 168, rolling: true }],
  },
};
