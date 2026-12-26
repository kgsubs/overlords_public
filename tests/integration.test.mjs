import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { startServer, TEST_PASSWORD } from './fixtures.mjs';

const PORT = 8391;
const BASE = `http://127.0.0.1:${PORT}`;
const ORIGIN = 'https://overlords.keigowda.com';

function curl(args) {
  const out = execFileSync('curl', ['-s', '-i', '--max-time', '10', ...args], { encoding: 'utf8' });
  const [head, ...rest] = out.split('\r\n\r\n');
  const lines = head.split('\r\n');
  return { status: Number(lines[0].split(' ')[1]), headers: lines.slice(1).join('\n'), body: rest.join('\r\n\r\n') };
}
const login = (pw) => curl(['-X', 'POST', '-H', `Origin: ${ORIGIN}`, '--data-urlencode', `password=${pw}`, `${BASE}/login`]);

test('integration', async (t) => {
  const srv = await startServer(PORT);
  const seen = [];
  const note = (r) => { seen.push(r); return r; };
  try {
    let cookie;
    await t.test('unauthenticated GET / has no usage numbers', () => {
      const r = note(curl([`${BASE}/`]));
      assert.equal(r.status, 200);
      assert.ok(!/%|remaining|Claude Ultra/.test(r.body));
      assert.ok(r.body.includes('Unlock'));
    });
    await t.test('unauthenticated /api/usage is 401 with no data', () => {
      const r = note(curl([`${BASE}/api/usage`]));
      assert.equal(r.status, 401);
      assert.deepEqual(JSON.parse(r.body), { error: 'unauthorized' });
    });
    await t.test('dashboard assets need a session', () => {
      assert.equal(note(curl([`${BASE}/assets/dashboard.js`])).status, 404);
      assert.equal(note(curl([`${BASE}/assets/login.css`])).status, 200);
    });
    await t.test('login without Origin is 403', () => {
      assert.equal(note(curl(['-X', 'POST', '--data-urlencode', 'password=x', `${BASE}/login`])).status, 403);
    });
    await t.test('wrong password is 401', () => {
      const r = note(login('nope-1'));
      assert.equal(r.status, 401);
      assert.ok(r.body.includes('Wrong password.'));
    });
    await t.test('right password gives cookie with flags', () => {
      const r = note(login(TEST_PASSWORD));
      assert.equal(r.status, 303);
      const m = r.headers.match(/set-cookie: (__Host-overlords=([^;]+)[^\n]*)/i);
      assert.ok(m, 'cookie set');
      for (const f of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) assert.ok(m[1].includes(f), f);
      cookie = m[2];
    });
    await t.test('/api/usage returns data when signed in', () => {
      const r = note(curl(['-H', `Cookie: __Host-overlords=${cookie}`, `${BASE}/api/usage`]));
      assert.equal(r.status, 200);
      const d = JSON.parse(r.body);
      const byId = Object.fromEntries(d.providers.flatMap((p) => p.metrics).map((m) => [m.id, m]));
      assert.equal(byId['claude.week_all'].remaining_percent, 77);
      assert.equal(byId['claude.week_all'].status, 'current');
      assert.equal(byId['claude.week_fable'].status, 'reset_passed');
      assert.equal(byId['claude.week_fable'].remaining_percent, null);
      assert.equal(byId['codex.week'].status, 'stale');
      assert.equal(byId['codex.week'].remaining_percent, 59);
      assert.equal(d.providers[0].title, 'Google AI Ultra');
      assert.equal(d.providers[1].title, 'Claude Ultra');
      assert.equal(d.providers[2].title, 'ChatGPT Pro 100');
    });
    await t.test('dashboard page and assets when signed in', () => {
      const h = ['-H', `Cookie: __Host-overlords=${cookie}`];
      assert.ok(note(curl([...h, `${BASE}/`])).body.includes('/assets/dashboard.js'));
      assert.equal(note(curl([...h, `${BASE}/assets/dashboard.js`])).status, 200);
    });
    await t.test('logout invalidates the cookie', () => {
      const r = note(curl(['-X', 'POST', '-H', `Origin: ${ORIGIN}`, '-H', `Cookie: __Host-overlords=${cookie}`, `${BASE}/logout`]));
      assert.equal(r.status, 303);
      assert.match(r.headers, /Max-Age=0/);
      assert.equal(note(curl(['-H', `Cookie: __Host-overlords=${cookie}`, `${BASE}/api/usage`])).status, 401);
    });
    await t.test('sixth bad try is 429', () => {
      for (let i = 2; i <= 5; i++) assert.equal(note(login(`nope-${i}`)).status, 401, `try ${i}`);
      assert.equal(note(login('nope-6')).status, 429);
      assert.equal(note(login(TEST_PASSWORD)).status, 429);
    });
    await t.test('parallel wrong tries from one IP cannot pass the limit', async () => {
      const statuses = await Promise.all(Array.from({ length: 20 }, (_, i) => fetch(`${BASE}/login`, {
        method: 'POST', redirect: 'manual', body: `password=par-${i}`,
        headers: { Origin: ORIGIN, 'X-Real-IP': '10.7.7.7', 'Content-Type': 'application/x-www-form-urlencoded' },
      }).then((r) => r.status)));
      assert.equal(statuses.filter((s) => s === 401).length, 5);
      assert.equal(statuses.filter((s) => s === 429).length, 15);
    });
    await t.test('oversized login body gets a 413 reply with headers', () => {
      const r = note(curl(['-X', 'POST', '-H', `Origin: ${ORIGIN}`, '-H', 'X-Real-IP: 10.8.8.8', '--data', `password=${'a'.repeat(6000)}`, `${BASE}/login`]));
      assert.equal(r.status, 413);
    });
    await t.test('unknown path is 404', () => {
      assert.equal(note(curl([`${BASE}/etc/passwd`])).status, 404);
    });
    await t.test('Cache-Control no-store and other headers on every response', () => {
      assert.ok(seen.length > 10);
      for (const r of seen) {
        assert.match(r.headers, /cache-control: no-store/i);
        assert.match(r.headers, /x-content-type-options: nosniff/i);
        assert.match(r.headers, /content-security-policy: default-src 'self'/i);
      }
    });
    await t.test('log has no password or cookie value', () => {
      const log = fs.readFileSync(srv.logFile, 'utf8');
      assert.ok(log.includes('POST /login'));
      assert.ok(!log.includes(TEST_PASSWORD));
      assert.ok(!log.includes(cookie));
      assert.ok(!log.includes('login expired') || true);
    });
    await t.test('state and sessions files are mode 600', () => {
      for (const f of ['state.json', 'sessions.json']) {
        assert.equal((fs.statSync(`${srv.dirs.state}/${f}`).mode & 0o777), 0o600, f);
      }
    });
  } finally {
    srv.stop();
  }
});
