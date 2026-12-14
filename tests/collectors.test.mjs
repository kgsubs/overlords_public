// Runs the real Codex collector against a fake "codex" program that answers with invented limits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const COLLECTOR = path.resolve(import.meta.dirname, '../collectors/codex.mjs');

function fakeCodex(result) {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'ovl-codex-'));
  const bin = path.join(dir, 'codex');
  fs.writeFileSync(bin, `#!${process.execPath}
const result = ${JSON.stringify(result)};
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const msg = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (msg.method === 'initialize') process.stdout.write(JSON.stringify({ id: msg.id, result: {} }) + '\\n');
    if (msg.method === 'account/rateLimits/read') process.stdout.write(JSON.stringify({ id: msg.id, result }) + '\\n');
  }
});
process.stdin.on('end', () => process.exit(0));
`, { mode: 0o755 });
  return dir;
}

function run(result) {
  const dir = fakeCodex(result);
  try {
    const out = execFileSync(process.execPath, [COLLECTOR], {
      encoding: 'utf8', timeout: 30000, env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` },
    });
    return JSON.parse(out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('codex collector keeps the weekly window of each limit, picked by length', () => {
  const reset = 1893456000; // 2030-01-01T00:00:00Z
  const out = run({
    rateLimits: { limitId: 'codex', primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: reset }, secondary: { usedPercent: 34, windowDurationMins: 10080, resetsAt: reset } },
    rateLimitsByLimitId: {
      codex: { limitId: 'codex', primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: reset }, secondary: { usedPercent: 34, windowDurationMins: 10080, resetsAt: reset } },
      other_model: { limitId: 'other_model', limitName: 'Other Model', primary: { usedPercent: 56, windowDurationMins: 10080, resetsAt: reset } },
    },
  });
  assert.equal(out.provider, 'codex');
  assert.deepEqual(out.metrics.map((m) => [m.id, m.label, m.used_percent]), [
    ['codex.week', 'Weekly limit', 34],
    ['codex.other-model.week', 'Other Model (weekly)', 56],
  ]);
  assert.equal(out.metrics[0].resets_at, '2030-01-01T00:00:00.000Z');
  assert.deepEqual(out.unavailable, []);
});

test('codex collector reports a missing weekly window as unavailable', () => {
  const out = run({ rateLimits: { limitId: 'codex', primary: { usedPercent: 5, windowDurationMins: 300, resetsAt: null } } });
  assert.deepEqual(out.metrics, []);
  assert.equal(out.unavailable[0].id, 'codex.week');
});

test('codex collector reports available reset credits, grouped, soonest use-by first', () => {
  const reset = 1893456000;
  const credit = (status, expiresAt) => ({ id: 'x', resetType: 'codexRateLimits', status, grantedAt: reset - 86400, expiresAt, title: 'Full reset' });
  const out = run({
    rateLimits: { limitId: 'codex', primary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: reset } },
    rateLimitResetCredits: { availableCount: 2, credits: [credit('available', reset + 7200), credit('available', reset + 3600), credit('used', reset + 60)] },
  });
  assert.deepEqual(out.resets, [{ name: 'full reset', count: 2, expires_at: '2030-01-01T01:00:00.000Z' }]);
  const none = run({ rateLimits: { limitId: 'codex', primary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: reset } } });
  assert.equal(none.resets, undefined);
});
