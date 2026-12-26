// Usage: node tests/screenshot.mjs  (writes PNGs to /tmp/claude-1000/overlords-build/)
import { createRequire } from 'node:module';
import { startServer, ROOT, TEST_PASSWORD } from './fixtures.mjs';
const require = createRequire('/home/dev/repos/necessary-beasts/package.json');
const { chromium } = require('playwright');
const PORT = 8392;
const srv = await startServer(PORT);
const browser = await chromium.launch({ args: ['--no-sandbox'] });
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: {} });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.screenshot({ path: `${ROOT}/login.png`, fullPage: true });
  // Secure cookie is not kept over plain http, so sign in via fetch and set the cookie by hand.
  const r = await fetch(`http://127.0.0.1:${PORT}/login`, { method: 'POST', redirect: 'manual',
    headers: { Origin: 'https://overlords.keigowda.com', 'Content-Type': 'application/x-www-form-urlencoded' }, body: `password=${TEST_PASSWORD}` });
  const tok = r.headers.get('set-cookie').match(/__Host-overlords=([^;]+)/)[1];
  await ctx.setExtraHTTPHeaders({ Cookie: `__Host-overlords=${tok}` });
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForSelector('.panel');
  await page.screenshot({ path: `${ROOT}/dashboard.png`, fullPage: true });
  const wide = await browser.newContext({ viewport: { width: 1100, height: 700 }, extraHTTPHeaders: { Cookie: `__Host-overlords=${tok}` } });
  const p2 = await wide.newPage();
  await p2.goto(`http://127.0.0.1:${PORT}/`);
  await p2.waitForSelector('.panel');
  await p2.screenshot({ path: `${ROOT}/dashboard-wide.png`, fullPage: true });
  for (const scheme of ['light', 'dark']) {
    for (const [name, vp] of [['phone', { width: 390, height: 844 }], ['wide', { width: 1100, height: 700 }]]) {
      const c = await browser.newContext({ viewport: vp, colorScheme: scheme, extraHTTPHeaders: { Cookie: `__Host-overlords=${tok}` } });
      const pg = await c.newPage();
      await pg.goto(`http://127.0.0.1:${PORT}/`);
      await pg.waitForSelector('.panel');
      await pg.screenshot({ path: `${ROOT}/dashboard-${scheme}-${name}.png`, fullPage: true });
      const lc = await browser.newContext({ viewport: vp, colorScheme: scheme });
      const lp = await lc.newPage();
      await lp.goto(`http://127.0.0.1:${PORT}/`);
      await lp.screenshot({ path: `${ROOT}/login-${scheme}-${name}.png`, fullPage: true });
    }
  }
  const w = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
  console.log('scrollWidth/innerWidth', w);
} finally {
  await browser.close();
  srv.stop();
}
