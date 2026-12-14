import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hashPassword, verifyPassword, fingerprint, writePasswordFile, PasswordStore } from '../src/password.mjs';
import { SessionStore, SESSION_MS } from '../src/sessions.mjs';
import { Throttle, originAllowed } from '../src/security.mjs';
import { metricStatus, remainingPercent, buildUsage, formatLocal } from '../src/status.mjs';
import { validateCollectorOutput, sanitizeStderr } from '../src/validate.mjs';
import { UsageState } from '../src/state.mjs';
import { Collectors } from '../src/collect.mjs';
import { loadConfig, configProblem, configDir, stateDir } from '../src/config.mjs';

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
  const A = 'https://usage.example.com';
  assert.ok(originAllowed({ origin: A }, A));
  assert.ok(!originAllowed({ origin: 'https://evil.example.com' }, A));
  assert.ok(originAllowed({ referer: `${A}/x` }, A));
  assert.ok(!originAllowed({ referer: 'https://evil.example.com/x' }, A));
  assert.ok(!originAllowed({}, A));
  assert.ok(!originAllowed({ origin: 'null' }, A));
  assert.ok(!originAllowed({ origin: 'https://evil.example.com', referer: `${A}/` }, A));
  // Real browser form post under Referrer-Policy: no-referrer: Origin "null", no Referer.
  assert.ok(originAllowed({ origin: 'null', 'sec-fetch-site': 'same-origin' }, A));
  assert.ok(originAllowed({ 'sec-fetch-site': 'same-origin' }, A));
  assert.ok(!originAllowed({ origin: 'null', 'sec-fetch-site': 'same-site' }, A));
  assert.ok(!originAllowed({ origin: 'null', 'sec-fetch-site': 'cross-site' }, A));
  assert.ok(!originAllowed({ origin: 'https://evil.example.com', 'sec-fetch-site': 'same-origin' }, A));
  assert.ok(!originAllowed({ origin: 'null', referer: 'https://evil.example.com/', 'sec-fetch-site': 'same-origin' }, A));
});

test('remaining percent', () => {
  assert.equal(remainingPercent(23), 77);
  assert.equal(remainingPercent(0), 100);
  assert.equal(remainingPercent(100), 0);
  assert.equal(remainingPercent(33.4), 67);
  assert.equal(remainingPercent(150), 0);
  assert.equal(remainingPercent(-5), 100);
});

test('time format follows the computer time zone', () => {
  const was = process.env.TZ;
  try {
    process.env.TZ = 'UTC';
    assert.equal(formatLocal('2026-11-06T19:00:00Z'), 'Fri Nov 6, 7:00 PM UTC');
    assert.equal(formatLocal('2026-07-06T18:00:00Z'), 'Mon Jul 6, 6:00 PM UTC');
    process.env.TZ = 'Asia/Tokyo';
    assert.equal(formatLocal('2026-11-06T19:00:00Z'), 'Sat Nov 7, 4:00 AM GMT+9');
    assert.equal(formatLocal(null), null);
    assert.equal(formatLocal('nonsense'), null);
  } finally {
    if (was === undefined) delete process.env.TZ; else process.env.TZ = was;
  }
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
  const st = {
    providers: { claude: { metric_ids: ['claude.model.alpha', 'claude.week_all', 'claude.model.fable'] } },
    metrics: { 'claude.week_all': { last_good: good(iso(-3600e3), iso(-1000)), last_attempt: ok } },
  };
  const u = buildUsage(st, { claude: 300, codex: 300 }, now);
  const m = P(u, 'claude').metrics[1];
  assert.equal(m.status, 'reset_passed');
  assert.equal(m.remaining_percent, null);
  assert.equal(P(u, 'claude').metrics[2].status, 'unavailable');
  assert.deepEqual(P(u, 'claude').metrics.map((x) => x.id), ['claude.model.alpha', 'claude.week_all', 'claude.model.fable']);
  // a provider with no ids shows its message; disabled providers are left out
  assert.equal(P(u, 'codex').metrics.length, 0);
  assert.equal(P(u, 'codex').message, 'No reading yet.');
  assert.deepEqual(buildUsage(st, { claude: 300, codex: 300 }, now, ['codex']).providers.map((p) => p.provider), ['codex']);
});

const goodClaude = () => ({
  provider: 'claude', collected_at: '2026-11-02T12:00:00Z', method: 'm', freshness: 'live', freshness_note: '',
  metrics: [{ id: 'claude.week_all', label: 'Current week (all models)', used_percent: 23, resets_at: '2026-11-06T19:00:00Z', observed_at: '2026-11-02T12:00:00Z' }],
  unavailable: [{ id: 'claude.model.fable', label: 'Current week (Fable)', reason: 'not shown' }],
});

test('collector validation', () => {
  const v = (o, p = 'claude') => validateCollectorOutput(typeof o === 'string' ? o : JSON.stringify(o), p);
  assert.equal(v(goodClaude()).metrics[0].used_percent, 23);
  assert.throws(() => v('not json'));
  assert.throws(() => v('[]'));
  assert.throws(() => v(goodClaude(), 'codex'), /mismatch/);
  const mut = (fn) => { const o = goodClaude(); fn(o); return o; };
  assert.equal(v(mut((o) => { o.metrics[0].id = 'claude.model.sonnet-5'; })).metrics[0].id, 'claude.model.sonnet-5');
  assert.throws(() => v(mut((o) => { o.metrics[0].id = 'codex.week'; })), /bad metric id/);
  assert.throws(() => v(mut((o) => { o.unavailable[0].id = 'Claude Secret!'; })), /bad metric id/);
  assert.throws(() => v(mut((o) => { o.metrics.push({ ...o.metrics[0] }); })), /duplicate/);
  assert.throws(() => v(mut((o) => { o.provider = 'other'; }), 'other'), /mismatch/);
  for (const bad of [-1, 101, null, '5', NaN]) {
    assert.throws(() => v(mut((o) => { o.metrics[0].used_percent = bad; })), /used_percent|bad/);
  }
  assert.throws(() => v('{"provider":"claude","collected_at":"2026-11-02T12:00:00Z","method":"m","freshness":"live","freshness_note":"","metrics":[{"id":"claude.week_all","label":"x","used_percent":1e999,"resets_at":null,"observed_at":"2026-11-02T12:00:00Z"}],"unavailable":[]}'));
  assert.throws(() => v(mut((o) => { o.metrics[0].resets_at = 'tomorrow'; })), /date/);
  assert.throws(() => v(mut((o) => { o.collected_at = 'yesterday'; })), /date/);
  assert.throws(() => v(mut((o) => { o.freshness = 'maybe'; })), /freshness/);
  assert.equal(v(mut((o) => { o.metrics[0].resets_at = null; })).metrics[0].resets_at, null);
  const codex = { provider: 'codex', collected_at: '2026-11-02T12:00:00Z', method: 'm', freshness: 'cli-activity', freshness_note: 'n', metrics: [{ id: 'codex.week', label: 'Weekly limit', used_percent: 5, resets_at: null, observed_at: '2026-11-02T12:00:00Z' }, { id: 'codex.other.week', label: 'Other (weekly)', used_percent: 9, resets_at: null, observed_at: '2026-11-02T12:00:00Z' }], unavailable: [] };
  assert.equal(v(codex, 'codex').metrics.length, 2);
  assert.equal(v(codex, 'codex').freshness, 'cli-activity');
  // Held resets: optional; absent stays absent, [] means none held.
  const base = goodClaude();
  assert.equal(v(base).resets, undefined);
  assert.deepEqual(v({ ...base, resets: [] }).resets, []);
  assert.deepEqual(v({ ...base, resets: [{ name: 'Fable reset', count: 3, expires_at: '2027-03-09T07:59:00+00:00' }] }).resets,
    [{ name: 'Fable reset', count: 3, expires_at: '2027-03-09T07:59:00.000Z' }]);
  for (const bad of [-1, 1.5, '3', 5000]) assert.throws(() => v({ ...base, resets: [{ name: 'x', count: bad, expires_at: null }] }), /count/);
  assert.throws(() => v({ ...base, resets: [{ name: '', count: 1, expires_at: null }] }), /text/);
  assert.throws(() => v({ ...base, resets: [{ name: 'x', count: 1, expires_at: 'soon' }] }), /date/);
  assert.throws(() => v({ ...base, resets: {} }), /array/);
  assert.throws(() => v({ ...base, resets: Array(11).fill({ name: 'x', count: 1, expires_at: null }) }), /array/);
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
  const c = new Collectors({ dir: '/x', providers: ['claude', 'codex'], intervals: { claude: 300, codex: 300 }, state, now: () => now, log: (s) => logs.push(s),
    run: async (file) => ({ err: null, stdout: '', stderr: '', ...outputs[path.basename(file, '.mjs')]() }) });
  await Promise.all([c.runOnce('claude'), c.runOnce('codex')]);
  let u = buildUsage(state.data, c.intervals, now);
  assert.equal(P(u, 'claude').metrics[0].status, 'current');
  assert.equal(P(u, 'claude').metrics[0].remaining_percent, 77);
  assert.equal(P(u, 'claude').metrics[1].status, 'unavailable');
  // codex has never worked: no metrics, the panel carries the plain reason
  assert.equal(P(u, 'codex').metrics.length, 0);
  assert.equal(P(u, 'codex').message, 'login expired');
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
  const c = new Collectors({ dir: '/x', providers: ['claude', 'codex'], intervals: { claude: 300, codex: 300 }, state,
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

test('metric ids can change between runs; ones no longer reported are dropped', async () => {
  const state = new UsageState(null);
  const now = Date.parse('2026-11-02T12:00:00Z');
  const run = (ids) => ({ provider: 'claude', collected_at: '2026-11-02T12:00:00Z', method: 'm', freshness: 'live', freshness_note: '',
    metrics: ids.map((id) => ({ id, label: id, used_percent: 10, resets_at: null, observed_at: '2026-11-02T12:00:00Z' })), unavailable: [] });
  state.applySuccess('claude', validateCollectorOutput(JSON.stringify(run(['claude.model.c', 'claude.week_all', 'claude.model.a'])), 'claude'), '2026-11-02T12:00:00Z');
  state.applySuccess('claude', validateCollectorOutput(JSON.stringify(run(['claude.week_all', 'claude.model.b'])), 'claude'), '2026-11-02T12:05:00Z');
  const u = buildUsage(state.data, { claude: 300, codex: 300 }, now, ['claude']);
  assert.deepEqual(P(u, 'claude').metrics.map((x) => x.id), ['claude.week_all', 'claude.model.b']);
  assert.ok(!('claude.model.c' in state.data.metrics));
  state.applySuccess('claude', validateCollectorOutput(JSON.stringify(run([])), 'claude'), '2026-11-02T12:10:00Z');
  assert.equal(P(buildUsage(state.data, { claude: 300, codex: 300 }, now, ['claude']), 'claude').message, 'The account reported no limits.');
});

test('config: file, environment, providers, safety', () => {
  const dir = tmp();
  const file = path.join(dir, 'config.json');
  const missing = path.join(dir, 'missing.json');
  const none = loadConfig({ CONFIG_FILE: missing });
  assert.equal(none.port, 8310);
  assert.equal(none.host, '127.0.0.1');
  assert.equal(none.mode, 'local');
  assert.deepEqual(none.enabled, ['antigravity', 'claude', 'codex']);
  assert.equal(none.publicOrigin, 'http://127.0.0.1:8310');
  assert.equal(configProblem(none), '');
  fs.writeFileSync(file, JSON.stringify({ providers: { antigravity: false, claude: true, codex: false }, port: 9001, host: '127.0.0.1', mode: 'server', publicOrigin: 'https://usage.example.com' }));
  const c = loadConfig({ CONFIG_FILE: file });
  assert.deepEqual(c.enabled, ['claude']);
  assert.equal(c.port, 9001);
  assert.equal(c.mode, 'server');
  assert.equal(c.publicOrigin, 'https://usage.example.com');
  assert.equal(loadConfig({ CONFIG_FILE: file, PORT: '9100' }).port, 9100);
  assert.equal(configDir({ XDG_CONFIG_HOME: '/x/cfg' }), path.join('/x/cfg', 'overlords'));
  assert.equal(stateDir({ XDG_STATE_HOME: '/x/st' }), path.join('/x/st', 'overlords'));
  assert.ok(stateDir({}).endsWith(path.join('.local', 'state', 'overlords')));
  assert.ok(loadConfig({}).passwordFile.endsWith(path.join('.config', 'overlords', 'password.json')));
  const over = loadConfig({ OVERLORDS_CONFIG_DIR: '/x/c', OVERLORDS_STATE_DIR: '/x/s', XDG_CONFIG_HOME: '/y' });
  assert.equal(over.configFile, path.join('/x/c', 'config.json'));
  assert.equal(over.passwordFile, path.join('/x/c', 'password.json'));
  assert.equal(over.stateDir, '/x/s');
  fs.writeFileSync(file, JSON.stringify({ providers: { codex: false } }));
  assert.deepEqual(loadConfig({ CONFIG_FILE: file }).enabled, ['antigravity', 'claude']);
  assert.match(configProblem(loadConfig({ CONFIG_FILE: missing, HOST: '0.0.0.0' })), /no password/);
  assert.equal(configProblem(loadConfig({ CONFIG_FILE: missing, HOST: '0.0.0.0', MODE: 'server' })), '');
});

test('held resets: kept when an answer leaves them out, expired ones dropped', () => {
  const st = new UsageState(null);
  const base = { provider: 'codex', collected_at: '2030-01-10T12:00:00.000Z', method: 'm', freshness: 'live', freshness_note: '', metrics: [], unavailable: [] };
  const now = Date.parse('2030-01-10T12:00:00Z');
  const iv = { antigravity: 300, claude: 300, codex: 300 };
  st.applySuccess('codex', { ...base, resets: [
    { name: 'full reset', count: 1, expires_at: '2030-01-20T00:00:00.000Z' },
    { name: 'weekly reset', count: 2, expires_at: '2030-01-01T00:00:00.000Z' },
  ] }, '2030-01-10T12:00:00.000Z');
  let u = buildUsage(st.data, iv, now);
  assert.deepEqual(P(u, 'codex').resets.map((r) => [r.name, r.count]), [['full reset', 1]]);
  assert.match(P(u, 'codex').resets[0].expires_display, /Jan (19|20)/);
  assert.equal(P(u, 'claude').resets, null);
  st.applySuccess('codex', base, '2030-01-10T12:05:00.000Z');
  assert.equal(P(buildUsage(st.data, iv, now), 'codex').resets.length, 1);
  st.applySuccess('codex', { ...base, resets: [] }, '2030-01-10T12:10:00.000Z');
  assert.deepEqual(P(buildUsage(st.data, iv, now), 'codex').resets, []);
});
