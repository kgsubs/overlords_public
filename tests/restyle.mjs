// Usage: node tests/restyle.mjs  (browser checks of the dashboard; PNGs and result.json go to /tmp/claude-1000/overlords-restyle/)
// Run under: systemd-run --user --scope -p MemoryMax=1500M -p MemorySwapMax=0 node tests/restyle.mjs
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { writePasswordFile } from '../src/password.mjs';
const require = createRequire('/home/dev/repos/necessary-beasts/package.json');
const { chromium } = require('playwright');
const OUT = '/tmp/claude-1000/overlords-restyle';
const PW = 'correct-horse-battery-test';
const mode = process.argv[2] === 'real' ? 'real' : 'fake';
const PORT = mode === 'real' ? 8394 : 8393;
const dir = path.join(OUT, mode);
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(path.join(dir, 'state'), { recursive: true, mode: 0o700 });
fs.mkdirSync(path.join(dir, 'coll'), { recursive: true });
await writePasswordFile(path.join(dir, 'pw.json'), PW);
const valFile = path.join(dir, 'val.txt');
const setVal = (a, f) => fs.writeFileSync(valFile, `${a} ${f}`);
setVal(23, 40);
let collDir = path.resolve(import.meta.dirname, '../collectors');
if (mode === 'fake') {
  collDir = path.join(dir, 'coll');
  const col = (prov, ids) => `import fs from 'node:fs';
const [a, f] = fs.readFileSync(${JSON.stringify(valFile)}, 'utf8').split(' ').map(Number);
const now = new Date().toISOString();
const at = (d) => new Date(Date.now() + d * 3600e3).toISOString();
console.log(JSON.stringify({provider:'${prov}',collected_at:now,method:'Fake.',freshness:'live',freshness_note:${prov === 'claude' ? "'Claude readings pause after eight hours of inactivity.'" : "''"},metrics:[${ids}]}));`;
  fs.writeFileSync(path.join(collDir, 'claude.mjs'), col('claude',
    "{id:'claude.week_all',label:'Current week (all models)',used_percent:a,resets_at:at(71),observed_at:now},{id:'claude.week_fable',label:'Current week (Fable)',used_percent:f,resets_at:at(71),observed_at:now}"));
  fs.writeFileSync(path.join(collDir, 'codex.mjs'), col('codex',
    "{id:'codex.week',label:'Weekly limit',used_percent:a,resets_at:at(5.2),observed_at:now}"));
} else {
  fs.copyFileSync('/home/dev/.local/state/overlords/state.json', path.join(dir, 'state', 'state.json'));
  fs.chmodSync(path.join(dir, 'state', 'state.json'), 0o600);
}
const log = fs.openSync(path.join(dir, 'server.log'), 'w');
const child = spawn(process.execPath, [path.resolve(import.meta.dirname, '../server.mjs')], {
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', STATE_DIR: path.join(dir, 'state'), PASSWORD_FILE: path.join(dir, 'pw.json'),
    COLLECTOR_DIR: collDir, FAIL_DELAY_MS: '0', CLAUDE_INTERVAL_SEC: mode === 'fake' ? '2' : '300', CODEX_INTERVAL_SEC: mode === 'fake' ? '2' : '300' },
  stdio: ['ignore', log, log],
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${PORT}/`); break; } catch { await sleep(100); } }
await sleep(mode === 'real' ? 25000 : 3000);
const res = {};
const browser = await chromium.launch({ args: ['--no-sandbox'] });
try {
  const r = await fetch(`http://127.0.0.1:${PORT}/login`, { method: 'POST', redirect: 'manual',
    headers: { Origin: 'https://overlords.keigowda.com', 'Content-Type': 'application/x-www-form-urlencoded' }, body: `password=${PW}` });
  const tok = r.headers.get('set-cookie').match(/__Host-overlords=([^;]+)/)[1];
  const mkctx = (w, h, extra = {}) => browser.newContext({ viewport: { width: w, height: h }, extraHTTPHeaders: { Cookie: `__Host-overlords=${tok}` }, ...extra });
  const url = `http://127.0.0.1:${PORT}/`;
  const prefix = mode === 'real' ? 'real-' : '';
  for (const [w, h] of mode === 'real' ? [[360, 740], [1280, 800]] : [[1280, 800], [360, 740], [390, 844]]) {
    const c = await mkctx(w, h); const p = await c.newPage();
    await p.goto(url); await p.waitForSelector('.fill');
    await p.screenshot({ path: `${OUT}/${prefix}${mode === 'real' ? w : `${w}x${h}`}.png`, fullPage: true });
    res[`scroll${w}`] = await p.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
    await c.close();
  }
  if (mode === 'fake') {
    // instrument: record transitions and animations on the first claude meter
    const probe = `(() => { const f = document.querySelector('.fill'); window.__ev = []; const t0 = performance.now();
      for (const n of ['transitionrun','transitionend','animationstart','animationend']) f.addEventListener(n, (e) => window.__ev.push([n, Math.round(performance.now() - t0), e.propertyName || e.animationName]), true);
      window.__fill = f; return true; })()`;
    const state = (p) => p.evaluate(() => ({ w: __fill.style.width, cw: __fill.getBoundingClientRect().width / __fill.parentElement.getBoundingClientRect().width, tr: getComputedStyle(__fill).transitionDuration, ev: __ev, ts: document.getElementById('updated').textContent, pct: document.querySelector('.big').textContent }));
    for (const reduce of [false, true]) {
      const c = await mkctx(1280, 800, { reducedMotion: reduce ? 'reduce' : 'no-preference' }); const p = await c.newPage();
      await p.goto(url); await p.waitForSelector('.fill');
      const first = await p.evaluate(() => ({ w: document.querySelector('.fill').style.width, tr: getComputedStyle(document.querySelector('.fill')).transitionDuration, cls: document.querySelector('.fill').className }));
      await p.evaluate(probe);
      const key = reduce ? 'reduced' : 'normal';
      res[`${key}_first_load`] = first;
      // unchanged
      await sleep(2500);
      const before = await state(p);
      await p.evaluate('load()'); await sleep(800);
      const afterSame = await state(p);
      res[`${key}_unchanged`] = { events: afterSame.ev, width: afterSame.w, cls: await p.evaluate(() => __fill.className), tsBefore: before.ts, tsAfter: afterSame.ts };
      // changed
      setVal(reduce ? 61 : 48, 40); await sleep(3500);
      await p.evaluate('load()');
      const samples = [];
      for (let i = 0; i < 12; i++) { samples.push(Math.round((await state(p)).cw * 100)); await sleep(60); }
      await sleep(900);
      const end = await state(p);
      res[`${key}_changed`] = { targetPct: reduce ? 39 : 52, samples, events: end.ev, finalWidth: end.w, finalClass: await p.evaluate(() => __fill.className), pctText: end.pct };
      if (!reduce) {
        await p.screenshot({ path: `${OUT}/after-change-1280.png` });
        await p.evaluate(() => { __ev.length = 0; }); await p.evaluate('load()'); await sleep(900);
        res.normal_second_same = (await state(p)).ev;
      }
      await c.close();
    }
  }
} finally {
  await browser.close();
  child.kill('SIGTERM');
}
fs.writeFileSync(`${OUT}/result-${mode}.json`, JSON.stringify(res, null, 1));
console.log(JSON.stringify(res));
