import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hashPassword, verifyPassword, fingerprint, writePasswordFile, PasswordStore } from '../src/password.mjs';
import { SessionStore, SESSION_MS } from '../src/sessions.mjs';
import { Throttle, originAllowed } from '../src/security.mjs';
import { metricStatus, remainingPercent, remainingExact, buildUsage, formatET, nextRenewal } from '../src/status.mjs';
import { validateCollectorOutput, sanitizeStderr } from '../src/validate.mjs';
import { UsageState } from '../src/state.mjs';
import { UsageLedger } from '../src/ledger.mjs';
import { buildPlanFit } from '../src/planfit.mjs';
import { Collectors } from '../src/collect.mjs';

const P = (u, id) => u.providers.find((p) => p.provider === id);
const tmp = () => fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'ovl-'));
const FAST = { N: 1024, r: 8, p: 1, keylen: 64 };

test('password hash and verify', async () => {
  const rec = await hashPassword('secret one', FAST);
  assert.equal(rec.algo, 'scrypt');
  assert.ok(await verifyPassword('secret one', rec));
  assert.ok(!(await verifyPassword('secret two', rec)));
  assert.ok(!(await verifyPassword('', rec)));
  const full = await hashPassword('x');
  assert.deepEqual([full.N, full.r, full.p, full.keylen], [32768, 8, 3, 64]);
  assert.equal(Buffer.from(full.salt, 'base64').length, 16);
  assert.ok(await verifyPassword('x', full));
});

test('set-password write is mode 600, dir 700, store notices changes', async () => {
  const dir = path.join(tmp(), 'cfg');
  const file = path.join(dir, 'password.json');
  const store = new PasswordStore(file);
  assert.equal(store.current(), null);
  await writePasswordFile(file, 'first');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('first'));
  const fp1 = fingerprint(store.current());
  await writePasswordFile(file, 'second');
  const fp2 = fingerprint(store.current());
  assert.notEqual(fp1, fp2);
  assert.ok(await verifyPassword('second', store.current()));
  assert.deepEqual(fs.readdirSync(dir), ['password.json']);
});

test('sessions: create, validate, expiry, logout, persistence, password change', () => {
  let t = 1_000_000;
  const file = path.join(tmp(), 'sessions.json');
  const s = new SessionStore(file, () => t);
  const tok = s.create('fpA');
  assert.equal(tok.length, 43);
  assert.ok(s.validate(tok, 'fpA'));
  assert.ok(!s.validate(tok, 'fpB'), 'password change invalidates');
  assert.ok(!s.validate('bogus', 'fpA'));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(tok), 'only hash stored');
  assert.ok(new SessionStore(file, () => t).validate(tok, 'fpA'), 'survives restart');
  s.destroy(tok);
  assert.ok(!s.validate(tok, 'fpA'));
  const tok2 = s.create('fpA');
  t += SESSION_MS + 1;
  assert.ok(!s.validate(tok2, 'fpA'), 'expired');
});

test('throttle per IP and global', () => {
  let t = 0;
  const th = new Throttle(() => t);
  for (let i = 0; i < 4; i++) th.fail('1.1.1.1');
  assert.ok(!th.blocked('1.1.1.1'));
  th.fail('1.1.1.1');
  assert.ok(th.blocked('1.1.1.1'));
  assert.ok(!th.blocked('2.2.2.2'));
  t += 15 * 60 * 1000 + 1;
  assert.ok(!th.blocked('1.1.1.1'), 'window clears');
  // global: 50 failures spread over many IPs
  const g = new Throttle(() => t);
  for (let i = 0; i < 50; i++) g.fail(`10.0.0.${i}`);
  assert.ok(g.blocked('9.9.9.9'));
  t += 15 * 60 * 1000 + 1;
  assert.ok(!g.blocked('9.9.9.9'));
});

test('throttle counts tries still being checked', () => {
  const th = new Throttle(() => 0);
  for (let i = 0; i < 5; i++) assert.ok(th.begin('1.1.1.1'), `begin ${i}`);
  assert.ok(!th.begin('1.1.1.1'), 'sixth parallel try refused');
  assert.ok(th.blocked('1.1.1.1'));
  for (let i = 0; i < 5; i++) { th.fail('1.1.1.1'); th.end('1.1.1.1'); }
  assert.ok(th.blocked('1.1.1.1'));
  assert.equal(th.pending.size, 0);
  const g = new Throttle(() => 0);
  for (let i = 0; i < 50; i++) assert.ok(g.begin(`10.0.0.${i}`));
  assert.ok(!g.begin('9.9.9.9'), 'global cap counts parallel tries');
  for (let i = 0; i < 50; i++) g.end(`10.0.0.${i}`);
  assert.ok(g.begin('9.9.9.9'), 'released after the checks finish');
});

test('CSRF origin check', () => {
  const A = 'https://overlords.keigowda.com';
  assert.ok(originAllowed({ origin: A }, A));
  assert.ok(!originAllowed({ origin: 'https://evil.example' }, A));
  assert.ok(originAllowed({ referer: `${A}/x` }, A));
  assert.ok(!originAllowed({ referer: 'https://evil.example/x' }, A));
  assert.ok(!originAllowed({}, A));
  assert.ok(!originAllowed({ origin: 'null' }, A));
  assert.ok(!originAllowed({ origin: 'https://evil.example', referer: `${A}/` }, A));
  // Real browser form post under Referrer-Policy: no-referrer: Origin "null", no Referer.
  assert.ok(originAllowed({ origin: 'null', 'sec-fetch-site': 'same-origin' }, A));
  assert.ok(originAllowed({ 'sec-fetch-site': 'same-origin' }, A));
  assert.ok(!originAllowed({ origin: 'null', 'sec-fetch-site': 'same-site' }, A));
  assert.ok(!originAllowed({ origin: 'null', 'sec-fetch-site': 'cross-site' }, A));
  assert.ok(!originAllowed({ origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' }, A));
  assert.ok(!originAllowed({ origin: 'null', referer: 'https://evil.example/', 'sec-fetch-site': 'same-origin' }, A));
});

test('remaining percent', () => {
  assert.equal(remainingPercent(23), 77);
  assert.equal(remainingPercent(0), 100);
  assert.equal(remainingPercent(100), 0);
  assert.equal(remainingPercent(33.4), 67);
  assert.equal(remainingPercent(150), 0);
  assert.equal(remainingPercent(-5), 100);
  assert.equal(remainingExact(19.55), 80.4);
});

test('time format in New York', () => {
  assert.equal(formatET('2026-11-06T19:00:00Z'), 'Fri Nov 6, 2:00 PM EST');
  assert.equal(formatET('2026-07-06T18:00:00Z'), 'Mon Jul 6, 2:00 PM EDT');
});

test('status logic and ordering', () => {
  const now = Date.parse('2026-11-02T12:00:00Z');
  const iso = (ms) => new Date(now + ms).toISOString();
  const good = (obs, resets) => ({ label: 'x', used_percent: 10, resets_at: resets, observed_at: obs, collected_at: obs });
  const ok = { at: iso(0), ok: true, reason: '' };
  const bad = { at: iso(0), ok: false, reason: 'boom' };
  assert.equal(metricStatus(undefined, 300, now), 'unavailable');
  assert.equal(metricStatus({ last_good: null, last_attempt: bad }, 300, now), 'unavailable');
  assert.equal(metricStatus({ last_good: good(iso(-60e3), iso(3600e3)), last_attempt: ok }, 300, now), 'current');
  assert.equal(metricStatus({ last_good: good(iso(-60e3), iso(3600e3)), last_attempt: bad }, 300, now), 'stale');
  // 15 minute floor: 14 min old with 300s interval is still current, 16 min is stale
  assert.equal(metricStatus({ last_good: good(iso(-14 * 60e3), null), last_attempt: ok }, 300, now), 'current');
  assert.equal(metricStatus({ last_good: good(iso(-16 * 60e3), null), last_attempt: ok }, 300, now), 'stale');
  // 3 x interval when larger: 1800s interval -> 90 min
  assert.equal(metricStatus({ last_good: good(iso(-80 * 60e3), null), last_attempt: ok }, 1800, now), 'current');
  assert.equal(metricStatus({ last_good: good(iso(-100 * 60e3), null), last_attempt: ok }, 1800, now), 'stale');
  // reset_passed beats stale; unavailable beats everything
  assert.equal(metricStatus({ last_good: good(iso(-3600e3), iso(-1000)), last_attempt: bad }, 300, now), 'reset_passed');
  assert.equal(metricStatus({ last_good: good(iso(-3600e3), iso(-1000)), last_attempt: ok }, 300, now), 'reset_passed');
  // buildUsage hides the old percentage on reset_passed
  const st = { providers: {}, metrics: { 'claude.week_all': { last_good: good(iso(-3600e3), iso(-1000)), last_attempt: ok } } };
  const u = buildUsage(st, { claude: 300, codex: 300 }, now);
  const m = P(u, 'claude').metrics[0];
  assert.equal(m.status, 'reset_passed');
  assert.equal(m.remaining_percent, null);
  assert.equal(P(u, 'claude').metrics[1].status, 'unavailable');
  assert.deepEqual(P(u, 'claude').metrics.map((x) => x.id), ['claude.week_all', 'claude.week_fable']);
  assert.deepEqual(u.providers.map((x) => x.provider), ['antigravity', 'claude', 'codex']);
});

const goodClaude = () => ({
  provider: 'claude', collected_at: '2026-11-02T12:00:00Z', method: 'm', freshness: 'live', freshness_note: '',
  metrics: [{ id: 'claude.week_all', label: 'Current week (all models)', used_percent: 23, resets_at: '2026-11-06T19:00:00Z', observed_at: '2026-11-02T12:00:00Z' }],
  unavailable: [{ id: 'claude.week_fable', label: 'Current week (Fable)', reason: 'not shown' }],
});

test('collector validation', () => {
  const v = (o, p = 'claude') => validateCollectorOutput(typeof o === 'string' ? o : JSON.stringify(o), p);
  assert.equal(v(goodClaude()).metrics[0].used_percent, 23);
  assert.throws(() => v('not json'));
  assert.throws(() => v('[]'));
  assert.throws(() => v(goodClaude(), 'codex'), /mismatch/);
  const mut = (fn) => { const o = goodClaude(); fn(o); return o; };
  assert.throws(() => v(mut((o) => { o.metrics[0].id = 'claude.secret'; })), /unknown/);
  assert.throws(() => v(mut((o) => { o.unavailable[0].id = 'codex.week'; })), /unknown/);
  for (const bad of [-1, 101, null, '5', NaN]) {
    assert.throws(() => v(mut((o) => { o.metrics[0].used_percent = bad; })), /used_percent|bad/);
  }
  assert.throws(() => v('{"provider":"claude","collected_at":"2026-11-02T12:00:00Z","method":"m","freshness":"live","freshness_note":"","metrics":[{"id":"claude.week_all","label":"x","used_percent":1e999,"resets_at":null,"observed_at":"2026-11-02T12:00:00Z"}],"unavailable":[]}'));
  assert.throws(() => v(mut((o) => { o.metrics[0].resets_at = 'tomorrow'; })), /date/);
  assert.throws(() => v(mut((o) => { o.collected_at = 'yesterday'; })), /date/);
  assert.throws(() => v(mut((o) => { o.freshness = 'maybe'; })), /freshness/);
  assert.equal(v(mut((o) => { o.metrics[0].resets_at = null; })).metrics[0].resets_at, null);
  const codex = { provider: 'codex', collected_at: '2026-11-02T12:00:00Z', method: 'm', freshness: 'cli-activity', freshness_note: 'n', metrics: [{ id: 'codex.week', label: 'Weekly limit', used_percent: 5, resets_at: null, observed_at: '2026-11-02T12:00:00Z' }], unavailable: [] };
  assert.equal(v(codex, 'codex').freshness, 'cli-activity');
  const at = '2026-12-14T13:00:00Z';
  const ag = { provider: 'antigravity', collected_at: at, method: 'm', freshness: 'live', freshness_note: '',
    metrics: [
      { id: 'antigravity.gemini_week', label: 'Gemini, weekly', used_percent: 57.95, resets_at: '2026-12-18T14:18:39Z', observed_at: at },
      { id: 'antigravity.gemini_5h', label: 'Gemini, 5 hours', used_percent: 1.84, resets_at: '2026-12-14T17:48:05Z', observed_at: at },
      { id: 'antigravity.other_week', label: 'Claude and GPT, weekly', used_percent: 0, resets_at: null, observed_at: at },
    ],
    unavailable: [{ id: 'antigravity.other_5h', label: 'Claude and GPT, 5 hours', reason: 'none' }] };
  const agOut = v(ag, 'antigravity');
  assert.equal(agOut.metrics.length, 3);
  assert.equal(agOut.metrics[2].resets_at, null);
  assert.throws(() => v({ ...ag, metrics: [{ ...ag.metrics[0], id: 'claude.week_all' }] }, 'antigravity'), /unknown/);
  // Held resets: optional; absent stays absent, [] means none held.
  assert.equal(v(goodClaude()).resets, undefined);
  assert.deepEqual(v(mut((o) => { o.resets = []; })).resets, []);
  const held = v(mut((o) => { o.resets = [{ name: 'Fable reset', count: 3, expires_at: '2027-03-09T07:59:00+00:00' }]; })).resets;
  assert.deepEqual(held, [{ name: 'Fable reset', count: 3, expires_at: '2027-03-09T07:59:00.000Z' }]);
  for (const bad of [-1, 1.5, '3', 5000]) assert.throws(() => v(mut((o) => { o.resets = [{ name: 'x', count: bad, expires_at: null }]; })), /count/);
  assert.throws(() => v(mut((o) => { o.resets = [{ name: '', count: 1, expires_at: null }]; })), /text/);
  assert.throws(() => v(mut((o) => { o.resets = [{ name: 'x', count: 1, expires_at: 'soon' }]; })), /date/);
  assert.throws(() => v(mut((o) => { o.resets = {}; })), /array/);
  assert.throws(() => v(mut((o) => { o.resets = Array(11).fill({ name: 'x', count: 1, expires_at: null }); })), /array/);
});

test('held resets: kept when an answer leaves them out, expired ones dropped', () => {
  const st = new UsageState(null);
  const base = { provider: 'codex', collected_at: '2026-12-14T13:00:00.000Z', method: 'm', freshness: 'live', freshness_note: '', metrics: [], unavailable: [] };
  const now = Date.parse('2026-12-14T13:00:00Z');
  st.applySuccess('codex', { ...base, resets: [
    { name: 'full reset', count: 1, expires_at: '2026-12-26T05:49:33.000Z' },
    { name: 'weekly reset', count: 2, expires_at: '2026-12-01T00:00:00.000Z' },
  ] }, '2026-12-14T13:00:00.000Z');
  let u = buildUsage(st.data, { claude: 300, codex: 300, antigravity: 300 }, now);
  assert.deepEqual(P(u, 'codex').resets.map((r) => [r.name, r.count]), [['full reset', 1]]);
  assert.match(P(u, 'codex').resets[0].expires_display, /Dec 26/);
  assert.equal(P(u, 'claude').resets, null);
  st.applySuccess('codex', base, '2026-12-14T13:05:00.000Z');
  u = buildUsage(st.data, { claude: 300, codex: 300, antigravity: 300 }, now);
  assert.equal(P(u, 'codex').resets.length, 1);
  st.applySuccess('codex', { ...base, resets: [] }, '2026-12-14T13:10:00.000Z');
  u = buildUsage(st.data, { claude: 300, codex: 300, antigravity: 300 }, now);
  assert.deepEqual(P(u, 'codex').resets, []);
});

test('stderr sanitizing', () => {
  assert.equal(sanitizeStderr('\n  token failed\nsecond line'), 'token failed');
  assert.equal(sanitizeStderr('key sk-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123 bad'), 'key [redacted] bad');
  assert.equal(sanitizeStderr('a'.repeat(500)).length <= 200, true);
  assert.equal(sanitizeStderr('deadbeef'.repeat(8)), '[redacted]');
  assert.equal(sanitizeStderr(''), '');
});

test('one provider failing leaves the other current; failure keeps last good', async () => {
  let now = Date.parse('2026-11-02T12:00:00Z');
  const state = new UsageState(null);
  const outputs = { claude: () => ({ stdout: JSON.stringify(goodClaude()), stderr: '' }), codex: () => ({ stdout: '', stderr: 'login expired\nmore', err: Object.assign(new Error('x'), { code: 1 }) }) };
  const logs = [];
  const c = new Collectors({ dir: '/x', intervals: { claude: 300, codex: 300 }, state, now: () => now, log: (s) => logs.push(s),
    run: async (file) => ({ err: null, stdout: '', stderr: '', ...outputs[path.basename(file, '.mjs')]() }) });
  await Promise.all([c.runOnce('claude'), c.runOnce('codex')]);
  let u = buildUsage(state.data, c.intervals, now);
  assert.equal(P(u, 'claude').metrics[0].status, 'current');
  assert.equal(P(u, 'claude').metrics[0].remaining_percent, 77);
  assert.equal(P(u, 'claude').metrics[1].status, 'unavailable');
  assert.equal(P(u, 'codex').metrics[0].status, 'unavailable');
  assert.equal(P(u, 'codex').metrics[0].reason, 'login expired');
  // codex then succeeds once, then fails again: keeps last good, becomes stale
  outputs.codex = () => ({ stdout: JSON.stringify({ provider: 'codex', collected_at: new Date(now).toISOString(), method: 'm', freshness: 'cli-activity', freshness_note: 'CLI only', metrics: [{ id: 'codex.week', label: 'Weekly limit', used_percent: 40, resets_at: null, observed_at: new Date(now).toISOString() }], unavailable: [] }), stderr: '' });
  await c.runOnce('codex');
  u = buildUsage(state.data, c.intervals, now);
  assert.equal(P(u, 'codex').metrics[0].status, 'current');
  assert.equal(P(u, 'codex').freshness_note, 'CLI only');
  outputs.codex = () => ({ stdout: '', stderr: 'down', err: new Error('x') });
  await c.runOnce('codex');
  u = buildUsage(state.data, c.intervals, now);
  assert.equal(P(u, 'codex').metrics[0].status, 'stale');
  assert.equal(P(u, 'codex').metrics[0].remaining_percent, 60);
  assert.equal(P(u, 'claude').metrics[0].status, 'current');
  // bad output rejected without echoing it
  outputs.codex = () => ({ stdout: '{"secret":"abcdefghijklmnopqrstuvwxyz123456"}', stderr: '' });
  await c.runOnce('codex');
  assert.ok(!logs.join('\n').includes('abcdefghijklmnop'));
  assert.equal(P(buildUsage(state.data, c.intervals, now), 'codex').metrics[0].status, 'stale');
});

test('never two copies of one collector at once; a hanging one does not block the other', async () => {
  const state = new UsageState(null);
  let release;
  let calls = 0;
  const gate = new Promise((r) => { release = r; });
  const c = new Collectors({ dir: '/x', intervals: { claude: 300, codex: 300 }, state,
    run: async (file) => {
      if (file.endsWith('claude.mjs')) { calls++; await gate; return { err: new Error('x'), stdout: '', stderr: 'slow' }; }
      return { err: new Error('x'), stdout: '', stderr: 'fast fail' };
    } });
  const first = c.runOnce('claude');
  assert.deepEqual(await c.runOnce('claude'), { skipped: true });
  assert.equal((await c.runOnce('codex')).ok, false);
  release();
  await first;
  assert.equal(calls, 1);
});

test('renewal date: shown as given, then rolls forward a month at a time', () => {
  const ny = (s) => Date.parse(s);
  assert.equal(nextRenewal('2027-01-14', ny('2026-12-14T21:00:00Z')), '2027-01-14');
  // Renewal day itself still shows that day, all day in New York.
  assert.equal(nextRenewal('2027-01-14', ny('2027-01-15T04:30:00Z')), '2027-01-14');
  assert.equal(nextRenewal('2027-01-14', ny('2027-01-15T05:30:00Z')), '2027-02-14');
  assert.equal(nextRenewal('2027-01-01', ny('2027-12-02T12:00:00Z')), '2028-01-01');
  assert.equal(nextRenewal('2027-01-31', ny('2027-02-10T12:00:00Z')), '2027-02-28');
  assert.equal(nextRenewal('2027-01-31', ny('2027-03-01T12:00:00Z')), '2027-03-31');
  assert.equal(nextRenewal(undefined, Date.now()), null);
  assert.equal(nextRenewal('soon', Date.now()), null);
  const u = buildUsage({ providers: {}, metrics: {} }, { claude: 300, codex: 300, antigravity: 300 }, ny('2026-12-14T21:00:00Z'));
  assert.equal(P(u, 'claude').renews_on, '2027-01-14');
  assert.equal(P(u, 'antigravity').renews_on, '2027-01-14');
  assert.equal(P(u, 'codex').renews_on, '2027-01-01');
});

test('breakdown, overage, models, expiring_soon, pace, delta_24h, and sparkline', () => {
  const v = (x, p = 'claude') => validateCollectorOutput(typeof x === 'string' ? x : JSON.stringify(x), p);
  const cl = v({
    provider: 'claude',
    collected_at: '2026-12-25T04:00:00Z',
    method: 'm',
    freshness: 'live',
    freshness_note: '',
    metrics: [
      { id: 'claude.week_all', label: 'Current week (all models)', used_percent: 1.5, resets_at: '2026-12-28T16:00:00Z', observed_at: '2026-12-25T04:00:00Z' },
    ],
    unavailable: [],
    breakdown: [{ label: 'Claude Code', percent: 97 }, { label: 'Chats', percent: 3 }],
    overage: { enabled: false, used_dollars: 0, limit_dollars: null },
    resets: [
      { name: 'full weekly reset', count: 1, expires_at: '2026-12-25T07:59:00Z' },
      { name: 'Fable reset', count: 3, expires_at: '2027-03-09T07:59:00Z' },
    ],
  }, 'claude');
  assert.deepEqual(cl.breakdown, [{ label: 'Claude Code', percent: 97 }, { label: 'Chats', percent: 3 }]);
  assert.deepEqual(cl.overage, { enabled: false, used_dollars: 0, limit_dollars: null });

  const ag = v({
    provider: 'antigravity',
    collected_at: '2026-12-25T04:00:00Z',
    method: 'm',
    freshness: 'live',
    freshness_note: '',
    metrics: [
      { id: 'antigravity.gemini_week', label: 'Gemini, weekly', used_percent: 2.8, resets_at: '2026-12-28T21:31:44Z', observed_at: '2026-12-25T04:00:00Z', models: 'Gemini Neon, Gemini Carbon' },
    ],
    unavailable: [],
  }, 'antigravity');
  assert.equal(ag.metrics[0].models, 'Gemini Neon, Gemini Carbon');

  const st = new UsageState(null);
  st.applySuccess('claude', { ...cl, metrics: [{ ...cl.metrics[0], used_percent: 1.0, observed_at: '2026-12-24T12:00:00Z' }] }, '2026-12-24T12:00:00Z');
  st.applySuccess('claude', cl, '2026-12-25T04:00:00Z');
  const u = buildUsage(st.data, { claude: 300, codex: 300, antigravity: 300 }, Date.parse('2026-12-25T04:00:00Z'));
  const cp = P(u, 'claude');
  assert.equal(cp.resets[0].expiring_soon, true);
  assert.equal(cp.resets[1].expiring_soon, false);
  assert.equal(cp.metrics[0].remaining_exact, 98.5);
  assert.equal(cp.metrics[0].delta_24h, 0.5);
  assert.equal(cp.metrics[0].sparkline.length, 2);
  assert.equal(cp.metrics[0].pace.elapsed_percent, 50);
  assert.equal(cp.metrics[0].pace.projected_used_percent, 3);
  assert.equal(cp.metrics[0].pace.state, 'under');
});

test('UsageLedger: reset-safe daily delta, 5h burst, weekly cycles, and backfill', () => {
  const l = new UsageLedger(null);
  const hist = [];
  const rec = (t, v, r = '2026-12-28T15:00:00Z') => {
    hist.push([Date.parse(t), v]);
    l.record('claude.week_all', v, r, t, 168, hist);
  };
  rec('2026-12-25T15:00:00Z', 10);
  rec('2026-12-25T17:00:00Z', 18);
  // Mid-day reset drops value to 2, then rises to 6 -> daily delta should be (18-10) + (6-2) = 12, not negative.
  rec('2026-12-25T19:00:00Z', 2, '2027-01-04T15:00:00Z');
  rec('2026-12-25T20:00:00Z', 6, '2027-01-04T15:00:00Z');
  const day = l.data.daily['claude.week_all']['2026-12-25'];
  assert.equal(day.delta, 12);
  assert.equal(day.peak, 18);
  assert.equal(day.peak_5h, 12);
  assert.equal(Object.keys(l.data.cycles['claude.week_all']).length, 2);

  const l2 = new UsageLedger(null);
  assert.equal(l2.backfillFromHistory({ 'claude.week_all': hist }, { 'claude.week_all': { last_good: { resets_at: '2027-01-04T15:00:00Z' } } }), true);
  assert.equal(l2.data.daily['claude.week_all']['2026-12-25'].delta, 12);
});

test('buildPlanFit: collecting, downgrade, keep, and burst-blocked downgrade', () => {
  const nowMs = Date.parse('2026-12-25T18:00:00Z');
  const ledger = new UsageLedger(null);
  // Two light weeks with no Fable usage fit the Pro weekly budget.
  ledger.data.cycles['claude.week_all'] = {
    '2026-12-10T15': { resets_at: '2026-12-10T15:00:00Z', peak: 3.0, peak_5h: 1, hit_limit: false },
    '2026-12-17T15': { resets_at: '2026-12-17T15:00:00Z', peak: 3.5, peak_5h: 2, hit_limit: false },
  };
  // Codex: 2 completed weeks at 30% -> > 15% * 0.8 -> Keep ChatGPT Pro 100.
  ledger.data.cycles['codex.week'] = {
    '2026-12-10T15': { resets_at: '2026-12-10T15:00:00Z', peak: 30, peak_5h: 10, hit_limit: false },
    '2026-12-17T15': { resets_at: '2026-12-17T15:00:00Z', peak: 25, peak_5h: 8, hit_limit: false },
  };
  // Weekly use fits AI Pro, but the observed burst exceeds its 16% safety budget.
  ledger.data.cycles['antigravity.gemini_week'] = {
    '2026-12-10T15': { resets_at: '2026-12-10T15:00:00Z', peak: 3, peak_5h: 0, hit_limit: false },
    '2026-12-17T15': { resets_at: '2026-12-17T15:00:00Z', peak: 3, peak_5h: 0, hit_limit: false },
  };
  ledger.data.daily['antigravity.gemini_5h'] = {
    '2026-12-25': { delta: 18, peak: 18, peak_5h: 18, hit_limit: false },
  };

  for (const cycles of Object.values(ledger.data.cycles)) {
    for (const cycle of Object.values(cycles)) {
      cycle.days = Array.from({ length: 7 }, (_, i) =>
        new Date(Date.parse(cycle.resets_at) - (7 - i) * 86400e3).toISOString().slice(0, 10));
    }
  }
  ledger.data.cycles['claude.week_fable'] = Object.fromEntries(Object.entries(ledger.data.cycles['claude.week_all']).map(([key,c]) => [key,{ ...c, peak: 0 }]));
  ledger.data.cycles['antigravity.other_week'] = ledger.data.cycles['antigravity.gemini_week'];
  ledger.data.daily['antigravity.other_5h'] = ledger.data.daily['antigravity.gemini_5h'];
  const fit = buildPlanFit(ledger.data, {}, nowMs);
  assert.equal(fit.providers.find((p) => p.provider === 'claude').verdict.status, 'downgrade');
  assert.equal(fit.providers.find((p) => p.provider === 'claude').verdict.recommended, 'Max 5x');
  assert.equal(fit.providers.find((p) => p.provider === 'claude').verdict.savings, 100);
  assert.equal(fit.providers.find((p) => p.provider === 'codex').verdict.status, 'keep');
  assert.equal(fit.providers.find((p) => p.provider === 'antigravity').verdict.status, 'keep');
  assert.equal(fit.summary.potential_savings, 100);
  const fableCycle = Object.values(ledger.data.cycles['claude.week_fable'])[0];
  fableCycle.peak = 1;
  assert.equal(P(buildPlanFit(ledger.data, {}, nowMs), 'claude').verdict.recommended, 'Max 5x');
  fableCycle.peak = 41;
  assert.equal(P(buildPlanFit(ledger.data, {}, nowMs), 'claude').verdict.status, 'keep');
});

test('model resets in the same ISO week produce one partial week and no invented days', () => {
  const ledger = new UsageLedger(null);
  for (const [id, day, peak] of [['gemini_week', '28', 13], ['other_week', '30', 20]]) {
    ledger.data.cycles['antigravity.' + id] = { [day]: { resets_at: '2026-12-' + day + 'T17:00:00Z', peak } };
  }
  ledger.data.daily['antigravity.gemini_5h'] = { '2027-01-01': { peak_5h: 0 } };
  const google = buildPlanFit(ledger.data, {}, Date.parse('2027-01-01T12:00Z')).providers[0];
  assert.equal(google.weekly_8w.length, 1);
  assert.equal(google.weekly_8w[0].peak, 20);
  assert.equal(google.weekly_8w[0].full_week, false);
  assert.equal(google.verdict.status, 'collecting');
  assert.equal(google.daily_14d.length, 1);
  assert.equal(google.daily_14d[0].used, null);
  assert.equal(google.daily_14d[0].peak_5h, 0);
});

test('weekly comparison keeps precision and uses the observation time', () => {
  const observed = Date.parse('2026-12-25T12:00:00Z');
  const reset = new Date(observed + 84 * 3600e3).toISOString();
  const good = { used_percent: 10.12, observed_at: new Date(observed).toISOString(), resets_at: reset };
  const state = { providers: {}, metrics: { 'antigravity.gemini_week': { last_good: good } } };
  const data = buildUsage(state, { antigravity: 300 }, observed + 4 * 60000);
  assert.equal(data.providers[0].metrics[0].pace.projected_used_percent, 20.24);
});

test('history backfill keeps prior-week highs out of a new cycle', () => {
  const ledger = new UsageLedger(null);
  const reset = Date.parse('2027-01-01T23:30:12Z');
  const start = reset - 7 * 86400e3;
  const history = { 'codex.week': [[start - 3600e3, 21], [start + 3600e3, 1]] };
  ledger.backfillFromHistory(history, { 'codex.week': { last_good: { resets_at: new Date(reset).toISOString() } } });
  assert.equal(Object.values(ledger.data.cycles['codex.week'])[0].peak, 1);
  assert.equal(ledger.data.daily['codex.week']['2026-12-25'].peak, 21);
});

test('weekly pace requires 24h elapsed before projecting', () => {
  const observed = Date.parse('2026-12-25T12:00:00Z');
  const earlyReset = new Date(observed + (168 - 12) * 3600e3).toISOString();
  const readyReset = new Date(observed + (168 - 24) * 3600e3).toISOString();
  const stEarly = { providers: {}, metrics: { 'antigravity.gemini_week': { last_good: { used_percent: 5, observed_at: new Date(observed).toISOString(), resets_at: earlyReset } } } };
  const stReady = { providers: {}, metrics: { 'antigravity.gemini_week': { last_good: { used_percent: 5, observed_at: new Date(observed).toISOString(), resets_at: readyReset } } } };
  assert.equal(P(buildUsage(stEarly, { antigravity: 300 }, observed), 'antigravity').metrics[0].pace.projected_used_percent, null);
  assert.equal(Math.round(P(buildUsage(stReady, { antigravity: 300 }, observed), 'antigravity').metrics[0].pace.projected_used_percent), 35);
});

test('UsageLedger ignores micro-dips and groups Codex sliding resets into one weekly cycle', () => {
  const l = new UsageLedger(null);
  l.record('antigravity.gemini_week', 15.0, '2026-12-28T21:00:00Z', '2026-12-25T12:00:00Z', 168);
  l.record('antigravity.gemini_week', 14.5, '2026-12-28T21:00:00Z', '2026-12-25T13:00:00Z', 168);
  l.record('antigravity.gemini_week', 15.4, '2026-12-28T21:00:00Z', '2026-12-25T14:00:00Z', 168);
  assert.equal(l.data.daily['antigravity.gemini_week']['2026-12-25'].delta, 0.4);

  l.record('codex.week', 2, '2027-01-02T22:00:00Z', '2026-12-26T15:00:00Z', 168);
  l.record('codex.week', 5, '2027-01-02T23:19:00Z', '2026-12-26T18:00:00Z', 168);
  assert.equal(Object.keys(l.data.cycles['codex.week']).length, 1);
  assert.equal(Object.values(l.data.cycles['codex.week'])[0].peak, 5);
});

test('buildUsage computes highest_week from cycles and dip-safe delta_24h', () => {
  const now = Date.parse('2026-12-26T18:00:00Z');
  const state = {
    providers: {},
    metrics: {
      'antigravity.gemini_week': {
        last_good: {
          used_percent: 19.7,
          observed_at: new Date(now).toISOString(),
          resets_at: '2026-12-28T21:31:44Z',
        },
      },
    },
    history: {
      'antigravity.gemini_week': [
        [now - 6 * 3600e3, 15.0],
        [now - 4 * 3600e3, 14.4],
        [now - 2 * 3600e3, 15.6],
        [now, 19.7],
      ],
    },
  };
  const cycles = {
    'antigravity.gemini_week': {
      '2026-12-21T21': { peak: 24.3, resets_at: '2026-12-21T21:00:00Z' },
    },
  };
  const u = buildUsage(state, { antigravity: 300 }, now, {}, cycles);
  const m = P(u, 'antigravity').metrics[0];
  assert.equal(m.highest_week, 24.3);
  assert.equal(m.delta_24h, 4.7);
});
