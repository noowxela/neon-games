#!/usr/bin/env node
// Smoke check: the home page and both games load without console errors or page errors,
// and each game starts a solo match.
//   node scripts/smoke.mjs [--root DIR]
// Needs Playwright, or set PLAYWRIGHT_MODULE to an installed playwright/index.mjs.
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const ri = args.indexOf('--root');
const ROOT = path.resolve(ri >= 0 ? args[ri + 1] : path.join(HERE, '..'));
async function loadPlaywright() {
  for (const c of [process.env.PLAYWRIGHT_MODULE, 'playwright', path.join(HERE, '..', 'node_modules', 'playwright', 'index.mjs'), '/workspace/verify-tools/node_modules/playwright/index.mjs'].filter(Boolean)) { try { return await import(c); } catch {} }
  throw new Error('Playwright not found');
}
const port = await new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const srv = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
await new Promise(r => setTimeout(r, 800));
const { chromium } = await loadPlaywright();
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
let fail = 0;
try {
  for (const p of ['', 'wall-rider/', 'disc-duel/']) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const errors = [];
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', e => errors.push('pageerror ' + e.message));
    page.on('requestfailed', r => { if (r.url().startsWith('http://127.0.0.1')) errors.push('request failed ' + r.url()); });
    await page.goto(`http://127.0.0.1:${port}/${p}`, { waitUntil: 'load' });
    let state = 'home';
    if (p) {
      await page.waitForFunction(() => !!self.game, null, { timeout: 60000 });
      await page.click('#bGo');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(3000);
      state = await page.evaluate(() => self.game.state);
      if (!['count', 'play'].includes(state)) errors.push('unexpected state ' + state);
    } else {
      const links = await page.$$eval('a[href]', as => as.map(a => a.getAttribute('href')));
      if (!links.some(h => h.includes('wall-rider')) || !links.some(h => h.includes('disc-duel'))) errors.push('home page is missing a game link');
    }
    console.log((errors.length ? 'FAIL ' : 'ok   ') + '/' + p, 'state=' + state, errors.length ? errors : '');
    if (errors.length) fail++;
    await page.close();
  }
} finally { await browser.close(); srv.kill(); }
process.exit(fail ? 1 : 0);
