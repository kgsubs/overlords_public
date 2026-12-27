import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { Collectors } from './collect.mjs';
import { PasswordStore, fingerprint, verifyPassword } from './password.mjs';
import { SessionStore, SESSION_MS } from './sessions.mjs';
import { originAllowed, Throttle } from './security.mjs';
import { UsageState } from './state.mjs';
import { buildUsage } from './status.mjs';
import { buildPlanFit } from './planfit.mjs';

const COOKIE = '__Host-overlords';
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; frame-ancestors 'none'; form-action 'self'; base-uri 'none'";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loginPage(message) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>BEHOLD YOUR OVERLORDS</title>
<link rel="stylesheet" href="/assets/login.css">
<script src="/assets/theme.js"></script>
</head><body>
<main class="gate">
<h1>BEHOLD YOUR OVERLORDS</h1>
${message ? `<p class="msg" role="alert">${message}</p>` : ''}
<form method="post" action="/login">
<label for="password">Password</label>
<input id="password" name="password" type="password" autocomplete="current-password" autofocus required>
<button type="submit">Unlock</button>
</form>
</main></body></html>
`;
}

const DASH = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>BEHOLD YOUR OVERLORDS</title>
<link rel="stylesheet" href="/assets/dashboard.css">
<script src="/assets/theme.js"></script>
<script src="/assets/dashboard.js" defer></script>
</head><body>
<header class="mast"><div class="wrap mast-inner"><h1 class="brand"><svg class="brand-mark" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">
<path class="throne" d="M1 1h2v9H1zm12 0h2v9h-2zM0 10h4v3h8v-3h4v2h-1v4h-2v-1H3v1H1v-4H0z"/>
<path fill-rule="evenodd" d="M7 1h2v2h3v6H4V3h3zm-2 4v2h2V5zm4 0v2h2V5z"/>
<path d="M6 10h4v1h1v2H5v-2h1z"/>
</svg>BEHOLD YOUR OVERLORDS</h1><p id="updated" class="small"></p></div></header>
<main class="wrap">
<div class="intro">
<div class="key" aria-label="Chart legend"><span><i class="solid"></i>Used this week</span><span><i class="peak-key"></i>Highest week</span><span><i class="tick"></i>Cheaper plan limit</span></div>
<p id="spend"></p></div>
<div id="panels" class="panels"><p class="small" role="status">Loading subscriptions…</p></div>
</main>
<footer class="wrap">
<div class="foot-left">
<p id="checks" class="small"></p>
<div id="details" class="hidden"><p id="details-text" class="small"></p></div>
</div>
<div class="foot-right">
<form method="post" action="/logout"><button type="submit" class="link">Log out</button></form>
<div class="modes" role="group" aria-label="Colour mode">
<button type="button" id="theme-light" class="mode" aria-pressed="false" aria-label="Light mode" title="Light mode"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg></button>
<button type="button" id="theme-dark" class="mode" aria-pressed="false" aria-label="Dark mode" title="Dark mode"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg></button>
</div>
</div>
</footer>
</body></html>
`;

function parseCookies(h) {
  const out = {};
  if (typeof h !== 'string') return out;
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let over = false;
    const chunks = [];
    // Past the limit, keep draining without storing, so the 413 reply can still be sent.
    req.on('data', (c) => {
      if (over) return;
      size += c.length;
      if (size > limit) {
        over = true;
        chunks.length = 0;
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (over) reject(Object.assign(new Error('too large'), { code: 'TOO_LARGE' }));
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

export function createApp(cfg, deps = {}) {
  const now = deps.now || Date.now;
  const log = deps.log || ((s) => console.log(s));
  const passwords = new PasswordStore(cfg.passwordFile);
  const sessions = new SessionStore(path.join(cfg.stateDir, 'sessions.json'), now);
  const throttle = new Throttle(now);
  const state = new UsageState(cfg.stateDir);
  const collectors = new Collectors({
    dir: cfg.collectorDir, intervals: cfg.intervals, state, now, run: deps.run,
    log: (s) => log(`${new Date(now()).toISOString()} ${s}`),
  });
  const assetDir = (d, f) => path.join(cfg.repo, d, f);
  const staticFiles = {
    '/assets/login.css': { file: assetDir('public', 'login.css'), type: 'text/css; charset=utf-8', auth: false },
    '/assets/theme.js': { file: assetDir('public', 'theme.js'), type: 'text/javascript; charset=utf-8', auth: false },
    '/assets/dashboard.css': { file: assetDir('private', 'dashboard.css'), type: 'text/css; charset=utf-8', auth: true },
    '/assets/dashboard.js': { file: assetDir('private', 'dashboard.js'), type: 'text/javascript; charset=utf-8', auth: true },
  };

  function send(res, status, body, type = 'text/html; charset=utf-8', extra = {}) {
    res.writeHead(status, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      Pragma: 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'X-Robots-Tag': 'noindex, nofollow',
      'Content-Security-Policy': CSP,
      ...extra,
    });
    res.end(body);
  }
  const sendJson = (res, status, obj, extra) => send(res, status, JSON.stringify(obj), 'application/json; charset=utf-8', extra);
  const redirect = (res, extra) => send(res, 303, '', 'text/plain; charset=utf-8', { Location: '/', ...extra });

  function clientIp(req) {
    const h = req.headers['x-real-ip'];
    if (typeof h === 'string' && h.length > 0 && h.length <= 64) return h;
    return req.socket.remoteAddress || 'unknown';
  }
  function signedIn(req) {
    const ssoEmail = req.headers['x-auth-request-email'];
    if (cfg.ssoAllowedEmail && typeof ssoEmail === 'string' && ssoEmail.toLowerCase() === cfg.ssoAllowedEmail) return true;
    const rec = passwords.current();
    if (!rec) return false;
    return sessions.validate(parseCookies(req.headers.cookie)[COOKIE], fingerprint(rec));
  }
  const cookieHeader = (value, maxAge) => `${COOKIE}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; Secure; SameSite=Strict`;

  async function handle(req, res) {
    const path_ = (req.url || '/').split('?')[0];
    const m = req.method;

    if (m === 'GET' && path_ === '/') {
      if (signedIn(req)) return send(res, 200, DASH);
      return send(res, 200, loginPage(passwords.current() ? '' : 'No password set yet.'));
    }
    if (m === 'GET' && staticFiles[path_]) {
      const f = staticFiles[path_];
      if (f.auth && !signedIn(req)) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
      return send(res, 200, fs.readFileSync(f.file), f.type);
    }
    if (m === 'GET' && path_ === '/api/usage') {
      if (!signedIn(req)) return sendJson(res, 401, { error: 'unauthorized' });
      const usage = buildUsage(state.data, cfg.intervals, now(), state.ledger.data.daily, state.ledger.data.cycles);
      return sendJson(res, 200, usage);
    }
    if (m === 'GET' && path_ === '/api/history') {
      if (!signedIn(req)) return sendJson(res, 401, { error: 'unauthorized' });
      return sendJson(res, 200, buildPlanFit(state.ledger.data, state.data, now()));
    }
    if (m === 'POST' && path_ === '/login') {
      if (!originAllowed(req.headers, cfg.publicOrigin)) return send(res, 403, 'Forbidden', 'text/plain; charset=utf-8');
      const ip = clientIp(req);
      if (throttle.blocked(ip)) {
        req.resume();
        return send(res, 429, loginPage('Too many tries. Wait and try again.'), 'text/html; charset=utf-8', { 'Retry-After': '900' });
      }
      let body;
      try {
        body = await readBody(req, 4096);
      } catch (e) {
        if (e.code === 'TOO_LARGE') return send(res, 413, 'Too large', 'text/plain; charset=utf-8', { Connection: 'close' });
        throw e;
      }
      if (!throttle.begin(ip)) {
        return send(res, 429, loginPage('Too many tries. Wait and try again.'), 'text/html; charset=utf-8', { 'Retry-After': '900' });
      }
      const password = new URLSearchParams(body).get('password') || '';
      const rec = passwords.current();
      let ok = false;
      try {
        ok = rec ? await verifyPassword(password, rec) : false;
        if (!ok) throttle.fail(ip);
      } finally {
        throttle.end(ip);
      }
      if (!ok) {
        await sleep(cfg.failDelayMs);
        return send(res, 401, loginPage(rec ? 'Wrong password.' : 'No password set yet.'));
      }
      const token = sessions.create(fingerprint(rec));
      return redirect(res, { 'Set-Cookie': cookieHeader(token, Math.floor(SESSION_MS / 1000)) });
    }
    if (m === 'POST' && path_ === '/logout') {
      if (!originAllowed(req.headers, cfg.publicOrigin)) return send(res, 403, 'Forbidden', 'text/plain; charset=utf-8');
      req.resume();
      sessions.destroy(parseCookies(req.headers.cookie)[COOKIE]);
      return redirect(res, { 'Set-Cookie': cookieHeader('', 0) });
    }
    return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
  }

  const server = http.createServer((req, res) => {
    const t0 = process.hrtime.bigint();
    const p = (req.url || '/').split('?')[0].replace(/[^\x20-\x7e]/g, '?').slice(0, 200);
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      log(`${new Date(now()).toISOString()} ${req.method} ${p} ${res.statusCode} ${ms.toFixed(1)}ms`);
    });
    handle(req, res).catch(() => {
      if (!res.headersSent) send(res, 500, 'Server error', 'text/plain; charset=utf-8');
      else res.end();
    });
  });
  server.requestTimeout = 15_000;

  return {
    server, state, sessions, throttle, collectors, passwords,
    listen: () => new Promise((resolve) => server.listen(cfg.port, cfg.host, resolve)),
    close: () => new Promise((resolve) => {
      collectors.stop();
      server.close(() => resolve());
      server.closeAllConnections?.();
    }),
  };
}
