// Antigravity allowance collector.
// Runs the installed Antigravity CLI's own quota command, `agy usage --json`, and reads its buckets.
// Read-only. Sends no model prompt (the command reports 0 tokens). Never prints secrets or raw bodies.
// Output contract: see /home/dev/repos/overlords/docs/data-sources.md
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const AGY_BIN = [path.join(os.homedir(), '.local', 'bin', 'agy'), '/usr/local/bin/agy', '/usr/bin/agy']
  .find((p) => fs.existsSync(p));
const HARD_DEADLINE_MS = 40000;
const RUN_TIMEOUT_MS = 30000;

// Each metric is picked by the bucket id agy gives it; if the id ever changes, by group name and window.
const WANTED = [
  { id: 'antigravity.gemini_week', label: 'Gemini, weekly', bucket: 'gemini-weekly', group: /gemini/i, window: 'weekly' },
  { id: 'antigravity.gemini_5h', label: 'Gemini, 5 hours', bucket: 'gemini-5h', group: /gemini/i, window: '5h' },
  { id: 'antigravity.other_week', label: 'Claude and GPT, weekly', bucket: '3p-weekly', group: /claude|gpt/i, window: 'weekly' },
  { id: 'antigravity.other_5h', label: 'Claude and GPT, 5 hours', bucket: '3p-5h', group: /claude|gpt/i, window: '5h' },
];

function fail(reason) {
  process.stderr.write(`antigravity collector: ${reason}\n`);
  process.exit(1);
}

const deadline = setTimeout(() => fail('timed out after 40 seconds'), HARD_DEADLINE_MS);
deadline.unref();

function toIsoUtc(v) {
  if (v === null || v === undefined || v === '') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function runAgy() {
  if (!AGY_BIN) fail('Antigravity CLI (agy) not found on this machine');
  return new Promise((resolve) => {
    execFile(AGY_BIN, ['usage', '--json'], {
      cwd: os.homedir(),
      timeout: RUN_TIMEOUT_MS,
      maxBuffer: 256 * 1024,
      env: { ...process.env, NO_COLOR: '1' },
    }, (err, stdout) => resolve({ err, stdout: String(stdout ?? ''), at: new Date().toISOString() }));
  });
}

async function main() {
  const { err, stdout, at } = await runAgy();
  if (err && (err.killed || err.signal)) fail('agy usage did not answer within 30 seconds');
  let body;
  try {
    body = JSON.parse(stdout);
  } catch {
    if (err) fail(`agy usage failed (exit ${err.code ?? 'unknown'}); is Antigravity signed in?`);
    fail('agy usage returned output that is not JSON');
  }
  if (body?.status && body.status !== 'SUCCESS') fail(`agy usage reported status ${String(body.status).slice(0, 40)}; is Antigravity signed in?`);
  const groups = body?.command?.data?.groups;
  if (!Array.isArray(groups)) fail('agy usage returned no quota groups');

  const buckets = [];
  for (const g of groups) {
    const groupDesc = typeof g?.description === 'string'
      ? g.description.replace(/^Models within this group:\s*/i, '').trim().slice(0, 200)
      : '';
    for (const b of Array.isArray(g?.buckets) ? g.buckets : []) {
      if (b && typeof b === 'object') buckets.push({ group: typeof g.name === 'string' ? g.name : '', groupDesc, b });
    }
  }

  const metrics = [];
  const unavailable = [];
  for (const w of WANTED) {
    const hit = buckets.find((x) => x.b.id === w.bucket) ??
      buckets.find((x) => w.group.test(x.group) && x.b.window === w.window);
    const frac = hit?.b.remaining_fraction;
    if (typeof frac === 'number' && Number.isFinite(frac) && frac >= 0 && frac <= 1) {
      const entry = {
        id: w.id,
        label: w.label,
        used_percent: Math.round((1 - frac) * 10000) / 100,
        // agy leaves reset_time out when the bucket is full; there is then no reset to show.
        resets_at: toIsoUtc(hit.b.reset_time),
        observed_at: at,
      };
      if (hit.groupDesc) entry.models = hit.groupDesc;
      metrics.push(entry);
    } else {
      unavailable.push({ id: w.id, label: w.label, reason: `agy usage reported no ${w.label} limit for this account` });
    }
  }

  const out = {
    provider: 'antigravity',
    collected_at: new Date().toISOString(),
    method: "The installed Antigravity CLI's own quota command (agy usage), which asks Google's servers.",
    freshness: 'live',
    freshness_note: '',
    metrics,
    unavailable,
  };
  process.stdout.write(JSON.stringify(out) + '\n');
  process.exit(0);
}

main().catch(() => fail('unexpected error while reading Antigravity usage'));
