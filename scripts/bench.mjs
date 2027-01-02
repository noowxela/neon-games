#!/usr/bin/env node
// Frame-time benchmark for neon-games (光墙飞车 wall-rider, 弹碟对决 disc-duel).
//
//   node scripts/bench.mjs [--root DIR] [--games wall-rider,disc-duel] [--frames 600] [--json out.json]
//   node scripts/bench.mjs --compare DIR_A DIR_B [--rounds 6] [--frames 600] [--json out.json]
//
// Needs Playwright (npm i -D playwright && npx playwright install chromium), or set
// PLAYWRIGHT_MODULE to the path of an installed playwright/index.mjs.
//
// Each run opens the game in headless Chromium on SwiftShader (software GL), starts a
// solo match and skips the intro. Two measures:
//   step - the loop is taken over (self.game.hold) and stepped with a fixed 1/60 s dt
//          while a scripted key pattern is replayed; time of advance()+draw() per frame (ms)
//   raf  - real requestAnimationFrame intervals while the game runs by itself and the
//          same scripted keys are played (ms); this is what a player feels
// Also: load time (navigation -> self.game exists), draw calls per frame, JS heap,
// heap growth per frame and GC events (heap drops > 1 MB between frames).
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const HERE = path.dirname(fileURLToPath(import.meta.url));
const FRAMES = +opt('--frames', 600);
const GAMES = opt('--games', 'wall-rider,disc-duel').split(',');
const RAF_MS = +opt('--raf-ms', 8000);

async function loadPlaywright() {
  const cands = [process.env.PLAYWRIGHT_MODULE, 'playwright', path.join(HERE, '..', 'node_modules', 'playwright', 'index.mjs'), '/workspace/verify-tools/node_modules/playwright/index.mjs'].filter(Boolean);
  for (const c of cands) { try { return await import(c); } catch {} }
  throw new Error('Playwright not found. npm i -D playwright && npx playwright install chromium');
}

const freePort = () => new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const q = (a, p) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const r2 = x => Math.round(x * 100) / 100;
const stats = a => ({ n: a.length, p50: r2(q(a, .5)), p95: r2(q(a, .95)), p99: r2(q(a, .99)), max: r2(q(a, 1)), long: a.filter(x => x > 16.6).length });

async function serve(root) {
  const port = await freePort();
  const srv = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd: root, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/`); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
  return { port, srv };
}

// Scripted input: same key pattern for every run.
const PATTERN = {
  'wall-rider': ['KeyD', null, 'KeyA', null, 'Space', 'KeyD', null, 'KeyA', 'Space', null],
  'disc-duel': ['KeyD', 'KeyW', 'KeyA', 'KeyS', null, 'KeyD', 'KeyS', 'KeyA', 'KeyW', null],
};

async function runGame(browser, port, g, { realtime }) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('pageerror ' + e.message));
  await page.addInitScript(() => {
    const P = WebGL2RenderingContext.prototype; window.__draws = 0;
    for (const n of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']) { const o = P[n]; P[n] = function (...a) { window.__draws++; return o.apply(this, a); }; }
    const raf = window.requestAnimationFrame.bind(window); window.__raf = []; let prev = 0;
    window.requestAnimationFrame = cb => raf(t => { if (window.__rec) { if (prev) window.__raf.push(t - prev); prev = t; } else prev = 0; return cb(t); });
  });
  const t0 = Date.now();
  await page.goto(`http://127.0.0.1:${port}/${g}/`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!self.game, null, { timeout: 60000 });
  const loadMs = Date.now() - t0;
  await page.waitForTimeout(500);
  await page.click('#bGo');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  await page.evaluate(() => { if (self.game.skip) self.game.skip(); });
  await page.waitForTimeout(2500); // let the countdown finish
  const out = { game: g, loadMs };

  // 1) stepped simulation
  await page.evaluate(() => { self.game.hold = true; });
  const step = await page.evaluate(async ({ frames, pattern }) => {
    const G = self.game;
    const fire = (type, code) => code && dispatchEvent(new KeyboardEvent(type, { code, bubbles: true }));
    let heldKey = null;
    for (let i = 0; i < 60; i++) { const d = G.advance(1 / 60); G.draw(d); }
    const times = [], draws = [], heap = [];
    for (let i = 0; i < frames; i++) {
      if (i % 20 === 0) { const k = pattern[(i / 20) % pattern.length]; if (heldKey) fire('keyup', heldKey); if (k) fire('keydown', k); heldKey = k; }
      window.__draws = 0;
      const a = performance.now(); const d = G.advance(1 / 60); G.draw(d); const b = performance.now();
      times.push(b - a); draws.push(window.__draws); heap.push(performance.memory ? performance.memory.usedJSHeapSize : 0);
      if (i % 30 === 29) await new Promise(r => setTimeout(r, 0));
    }
    if (heldKey) fire('keyup', heldKey);
    let gc = 0, grown = 0;
    for (let i = 1; i < heap.length; i++) { const d = heap[i] - heap[i - 1]; if (d < -1e6) gc++; else if (d > 0) grown += d; }
    return { times, draws, gc, grownKB: grown / 1024 / frames, heapMB: heap[heap.length - 1] / 1048576, state: G.state };
  }, { frames: FRAMES, pattern: PATTERN[g] });
  out.step = { ...stats(step.times), drawsP50: q(step.draws, .5), drawsMax: Math.max(...step.draws), gc: step.gc, grownKBPerFrame: r2(step.grownKB), heapMB: r2(step.heapMB), state: step.state };

  // 2) realtime rAF
  if (realtime) {
    await page.evaluate(() => { self.game.hold = false; window.__rec = true; window.__raf = []; });
    const pat = PATTERN[g]; let heldKey = null;
    const end = Date.now() + RAF_MS;
    for (let i = 0; Date.now() < end; i++) {
      const k = pat[i % pat.length];
      if (heldKey) await page.keyboard.up(heldKey);
      if (k) await page.keyboard.down(k);
      heldKey = k;
      await page.waitForTimeout(400);
    }
    if (heldKey) await page.keyboard.up(heldKey);
    const raf = await page.evaluate(() => { window.__rec = false; return { raf: window.__raf, state: self.game.state }; });
    out.raf = { ...stats(raf.raf), state: raf.state };
  }
  out.errors = errors;
  await page.close();
  return out;
}

async function runRoot(browser, root, realtime) {
  const { port, srv } = await serve(root);
  const res = {};
  try { for (const g of GAMES) res[g] = await runGame(browser, port, g, { realtime }); }
  finally { srv.kill(); }
  return res;
}

const { chromium } = await loadPlaywright();
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-precise-memory-info'] });
const load = () => os.loadavg().map(x => r2(x)).join(' ');
try {
  if (args.includes('--compare')) {
    const i = args.indexOf('--compare'), A = path.resolve(args[i + 1]), B = path.resolve(args[i + 2]);
    const rounds = +opt('--rounds', 6);
    const rows = [];
    for (let r = 0; r < rounds; r++) {
      const order = r % 2 ? [['B', B], ['A', A]] : [['A', A], ['B', B]]; // alternate order each round
      for (const [label, root] of order) {
        const la = load();
        const res = await runRoot(browser, root, !args.includes('--no-raf'));
        rows.push({ round: r + 1, label, load: la, res });
        for (const g of GAMES) { const x = res[g]; console.log(`round ${r + 1} ${label} ${g} step p50 ${x.step.p50} p95 ${x.step.p95} p99 ${x.step.p99} long ${x.step.long}/${x.step.n} draws ${x.step.drawsP50}` + (x.raf ? ` | raf p50 ${x.raf.p50} p95 ${x.raf.p95} p99 ${x.raf.p99} long ${x.raf.long}/${x.raf.n}` : '') + ` | load ${x.loadMs}ms heap ${x.step.heapMB}MB gc ${x.step.gc} | loadavg ${la}`); }
      }
    }
    console.log('\nSummary (median across rounds, [min..max]):');
    const med = a => q(a, .5);
    for (const g of GAMES) for (const metric of ['step', 'raf']) for (const k of ['p50', 'p95', 'p99', 'long']) {
      const vals = l => rows.filter(x => x.label === l).map(x => x.res[g][metric]?.[k]).filter(v => v !== undefined);
      const a = vals('A'), b = vals('B'); if (!a.length) continue;
      const ma = med(a), mb = med(b);
      console.log(`${g} ${metric}.${k}: A ${r2(ma)} [${r2(Math.min(...a))}..${r2(Math.max(...a))}]  B ${r2(mb)} [${r2(Math.min(...b))}..${r2(Math.max(...b))}]  change ${r2((mb - ma) / ma * 100)}%`);
    }
    for (const g of GAMES) { const a = rows.filter(x => x.label === 'A').map(x => x.res[g].loadMs), b = rows.filter(x => x.label === 'B').map(x => x.res[g].loadMs); console.log(`${g} loadMs: A ${med(a)} [${Math.min(...a)}..${Math.max(...a)}]  B ${med(b)} [${Math.min(...b)}..${Math.max(...b)}]`); }
    for (const g of GAMES) for (const k of ['drawsP50', 'heapMB', 'gc', 'grownKBPerFrame']) { const a = rows.filter(x => x.label === 'A').map(x => x.res[g].step[k]), b = rows.filter(x => x.label === 'B').map(x => x.res[g].step[k]); console.log(`${g} ${k}: A ${med(a)}  B ${med(b)}`); }
    if (opt('--json')) fs.writeFileSync(opt('--json'), JSON.stringify(rows, null, 1));
  } else {
    const root = path.resolve(opt('--root', path.join(HERE, '..')));
    const la = load();
    const res = await runRoot(browser, root, !args.includes('--no-raf'));
    for (const g of GAMES) console.log(g, JSON.stringify(res[g]));
    console.log('loadavg', la);
    if (opt('--json')) fs.writeFileSync(opt('--json'), JSON.stringify(res, null, 1));
  }
} finally { await browser.close(); }
