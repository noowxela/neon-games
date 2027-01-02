#!/usr/bin/env node
// Frame-time benchmark for neon-games (光墙飞车 wall-rider, 弹碟对决 disc-duel).
//
//   node scripts/bench.mjs [--root DIR] [--games wall-rider,disc-duel] [--frames 180] [--json out.json]
//   node scripts/bench.mjs --compare DIR_A DIR_B [--rounds 4] [--frames 180] [--json out.json]
//
// Needs Playwright (npm i -D playwright && npx playwright install chromium), or set
// PLAYWRIGHT_MODULE to the path of an installed playwright/index.mjs.
//
// Headless Chromium, SwiftShader. Each run starts a solo match with a fixed random seed,
// skips the intro and replays a scripted key pattern at a fixed 1/60 s step.
//   step   - time of advance()+draw(): CPU simulation and submission (ms)
//   full   - same frame plus a 1-pixel readback, which waits until rendering has finished (ms)
//   raf    - real requestAnimationFrame intervals during live play (ms); --no-raf skips it
// A uses its own port, B another. Every run starts and closes its own server and verifies
// that the server and the browser received exactly the files of the requested directory.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const HERE = path.dirname(fileURLToPath(import.meta.url));
const FRAMES = +opt('--frames', 180);
const GAMES = opt('--games', 'wall-rider,disc-duel').split(',');
const RAF_MS = +opt('--raf-ms', 4000);
const WIDTH = +opt('--width', 640), HEIGHT = +opt('--height', 360);
const BASE_PORT = +opt('--port', 18210);

async function loadPlaywright() {
  const cands = [process.env.PLAYWRIGHT_MODULE, 'playwright', path.join(HERE, '..', 'node_modules', 'playwright', 'index.mjs'), '/workspace/verify-tools/node_modules/playwright/index.mjs'].filter(Boolean);
  for (const c of cands) { try { return await import(c); } catch {} }
  throw new Error('Playwright not found. npm i -D playwright && npx playwright install chromium');
}

const hash = b => crypto.createHash('sha256').update(b).digest('hex');
const q = (a, p) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const med = a => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const r2 = x => Math.round(x * 100) / 100;
const stats = a => ({ n: a.length, p50: r2(q(a, .5)), p95: r2(q(a, .95)), p99: r2(q(a, .99)), max: r2(q(a, 1)), long: a.filter(x => x > 16.6).length });
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon' };
const servers = new Set();

async function serve(root, port) {
  const srv = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.resolve(root, '.' + p);
    if (file !== root && !file.startsWith(root + path.sep)) { res.writeHead(403); res.end(); return; }
    fs.readFile(file, (e, d) => {
      if (e) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(d);
    });
  });
  // Fail if the port is taken; never reuse an existing server.
  await new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(port, '127.0.0.1', resolve); });
  servers.add(srv);
  return {
    port,
    close: async () => { srv.closeAllConnections(); await new Promise(r => srv.close(r)); servers.delete(srv); },
  };
}

const PATTERN = {
  'wall-rider': ['KeyD', null, 'KeyA', null, 'Space', 'KeyD', null, 'KeyA', 'Space', null],
  'disc-duel': ['KeyD', 'KeyW', 'KeyA', 'KeyS', null, 'KeyD', 'KeyS', 'KeyA', 'KeyW', null],
};

async function runGame(browser, root, port, g, { realtime }) {
  const expected = hash(fs.readFileSync(path.join(root, g, 'index.html')));
  const verify = async () => {
    const r = await fetch('http://127.0.0.1:' + port + '/' + g + '/');
    const got = hash(Buffer.from(await r.arrayBuffer()));
    if (got !== expected) throw new Error('Bundle mismatch for ' + g + ' on port ' + port + ': ' + got + ' != ' + expected);
  };
  await verify();
  console.error(new Date().toISOString() + ' start ' + g + ' port ' + port + ' bundle ' + expected.slice(0, 12));
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('crash', () => console.error('Renderer crashed: ' + g + ' port ' + port));
    page.on('pageerror', e => errors.push('pageerror ' + e.message));
    await page.addInitScript(() => {
      let seed = 1234567;
      Math.random = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = (t + Math.imul(t ^ t >>> 7, 61 | t)) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
      const P = WebGL2RenderingContext.prototype; window.__draws = 0;
      for (const n of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']) { const o = P[n]; P[n] = function (...a) { window.__draws++; return o.apply(this, a); }; }
      const oc = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (t, a) { const c = oc.call(this, t, a); if (c && /webgl/.test(t) && !window.__gl) window.__gl = c; return c; };
      const raf = window.requestAnimationFrame.bind(window); window.__raf = []; let prev = 0;
      window.requestAnimationFrame = cb => raf(t => {
        if (self.game && !window.__started) self.game.hold = true;
        if (window.__rec) { if (prev) window.__raf.push(t - prev); prev = t; } else prev = 0;
        return cb(t);
      });
    });
    const t0 = Date.now();
    const response = await page.goto('http://127.0.0.1:' + port + '/' + g + '/', { waitUntil: 'load' });
    await page.waitForFunction(() => !!self.game, null, { timeout: 60000 });
    const loadMs = Date.now() - t0;
    const actual = hash(await response.body());
    if (actual !== expected) throw new Error('Browser received a different ' + g + ' bundle on port ' + port);
    await page.evaluate(() => { self.game.hold = true; document.getElementById('bGo').click(); });

    await page.evaluate(async () => {
      const G = self.game;
      document.getElementById('bSkip').click();
      for (let i = 0; i < 600 && G.state !== 'play'; i++) G.advance(1 / 60);
      if (G.state !== 'play') throw new Error('Game did not reach play: ' + G.state);
      for (let i = 0; i < 20; i++) { G.advance(1 / 60); }
      G.draw(1 / 60);
      const gl = window.__gl, px = new Uint8Array(4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    });

    const cdp = await context.newCDPSession(page);
    const gcEvents = [];
    const onTrace = ({ value }) => { for (const e of value) if (e.ph === 'X' && (e.name === 'MinorGC' || e.name === 'MajorGC')) gcEvents.push({ name: e.name, dur: e.dur || 0 }); };
    cdp.on('Tracing.dataCollected', onTrace);
    await cdp.send('HeapProfiler.enable');
    await cdp.send('HeapProfiler.collectGarbage');
    const heapStart = (await cdp.send('Runtime.getHeapUsage')).usedSize;
    await cdp.send('Tracing.start', { categories: 'v8,devtools.timeline', transferMode: 'ReportEvents' });

    const step = await page.evaluate(async ({ frames, pattern }) => {
      const G = self.game, gl = window.__gl, px = new Uint8Array(4);
      const fire = (type, code) => code && dispatchEvent(new KeyboardEvent(type, { code, bubbles: true }));
      let heldKey = null;
      const times = [], full = [], draws = [], heap = [], states = {};
      for (let i = 0; i < frames; i++) {
        if (i % 20 === 0) { const k = pattern[(i / 20) % pattern.length]; if (heldKey) fire('keyup', heldKey); if (k) fire('keydown', k); heldKey = k; }
        window.__draws = 0;
        const a = performance.now();
        const d = G.advance(1 / 60); G.draw(d);
        const b = performance.now();
        const fb = gl.getParameter(gl.FRAMEBUFFER_BINDING);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        const c = performance.now();
        times.push(b - a); full.push(c - a); draws.push(window.__draws);
        heap.push(performance.memory ? performance.memory.usedJSHeapSize : 0);
        states[G.state] = (states[G.state] || 0) + 1;
        if (i % 30 === 29) await new Promise(r => setTimeout(r, 0));
      }
      if (heldKey) fire('keyup', heldKey);
      let grown = 0;
      for (let i = 1; i < heap.length; i++) { const d = heap[i] - heap[i - 1]; if (d > 0) grown += d; }
      return { times, full, draws, grownKB: grown / 1024 / frames, states, canvas: [gl.drawingBufferWidth, gl.drawingBufferHeight] };
    }, { frames: FRAMES, pattern: PATTERN[g] });

    const done = new Promise(r => cdp.once('Tracing.tracingComplete', r));
    await cdp.send('Tracing.end'); await done;
    cdp.off('Tracing.dataCollected', onTrace);
    await cdp.send('HeapProfiler.collectGarbage');
    const heapEnd = (await cdp.send('Runtime.getHeapUsage')).usedSize;
    const out = { game: g, bundle: expected.slice(0, 12), port, loadMs };
    out.step = {
      ...stats(step.times), drawsP50: q(step.draws, .5), drawsMean: r2(step.draws.reduce((a, b) => a + b, 0) / step.draws.length),
      gc: gcEvents.length, gcMs: r2(gcEvents.reduce((a, e) => a + e.dur, 0) / 1000),
      grownKBPerFrame: r2(step.grownKB), heapMB: r2(heapEnd / 1048576), heapStartMB: r2(heapStart / 1048576),
      states: step.states, canvas: step.canvas,
    };
    out.full = stats(step.full);

    if (realtime) {
      await page.evaluate(() => {
        // Keep the native resolution so adaptive quality cannot hide differences between builds.
        const v = self.game.view; if (v && v.slower) v.slower = () => {};
        self.game.hold = false; window.__started = true; window.__rec = true; window.__raf = [];
      });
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
      const raf = await page.evaluate(() => { window.__rec = false; return window.__raf; });
      out.raf = stats(raf);
    }
    out.errors = errors;
    await verify();
    await cdp.detach();
    return out;
  } finally { await context.close(); }
}

async function runRoot(browser, root, port, realtime) {
  const server = await serve(root, port);
  const res = {};
  try {
    for (const g of GAMES) {
      res[g] = await runGame(browser, root, port, g, { realtime });
      console.error(new Date().toISOString() + ' done  ' + JSON.stringify(res[g]));
    }
  } finally { await server.close(); }
  return res;
}

const identify = root => {
  let commit = 'unknown';
  try { commit = execFileSync('git', ['-C', root, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(); } catch {}
  return { root, commit, files: Object.fromEntries(GAMES.map(g => [g, hash(fs.readFileSync(path.join(root, g, 'index.html'))).slice(0, 12)])) };
};
const load = () => os.loadavg().map(x => r2(x));
const { chromium } = await loadPlaywright();
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-precise-memory-info'] });

async function shutdown() {
  for (const s of servers) { s.closeAllConnections(); s.close(); }
  servers.clear();
  try { await browser.close(); } catch {}
  process.exit(130);
}
process.once('SIGINT', shutdown); process.once('SIGTERM', shutdown);

try {
  if (args.includes('--compare')) {
    const i = args.indexOf('--compare'), A = path.resolve(args[i + 1]), B = path.resolve(args[i + 2]);
    const rounds = +opt('--rounds', 4);
    const ids = { A: identify(A), B: identify(B) };
    console.log('A port ' + BASE_PORT, JSON.stringify(ids.A));
    console.log('B port ' + (BASE_PORT + 1), JSON.stringify(ids.B));
    for (const g of GAMES) if (ids.A.files[g] === ids.B.files[g]) throw new Error('A and B have identical ' + g + ' bundles');
    const rows = [];
    const save = () => { if (opt('--json')) fs.writeFileSync(opt('--json'), JSON.stringify({ ids, cores: os.cpus().length, rows }, null, 1)); };
    for (let r = 0; r < rounds; r++) {
      const order = [['A', A, BASE_PORT], ['B', B, BASE_PORT + 1]];
      if (r % 2) order.reverse();
      for (const [label, root, port] of order) {
        const before = load();
        const res = await runRoot(browser, root, port, !args.includes('--no-raf'));
        const after = load();
        rows.push({ round: r + 1, label, load: before, loadAfter: after, res });
        save();
        for (const g of GAMES) {
          if (res[g].bundle !== ids[label].files[g]) throw new Error('Unexpected bundle for ' + label + ' ' + g);
          const x = res[g];
          console.log('round ' + (r + 1) + ' ' + label + ' ' + g + ' step p50 ' + x.step.p50 + ' p95 ' + x.step.p95 + ' p99 ' + x.step.p99 +
            ' | full p50 ' + x.full.p50 + ' p95 ' + x.full.p95 + ' p99 ' + x.full.p99 + ' long ' + x.full.long + '/' + x.full.n +
            ' | draws ' + x.step.drawsP50 + (x.raf ? ' | raf p50 ' + x.raf.p50 + ' p95 ' + x.raf.p95 : '') +
            ' | load ' + x.loadMs + 'ms heap ' + x.step.heapMB + 'MB gc ' + x.step.gc + ' | loadavg ' + before.join(' ') + ' -> ' + after.join(' ') +
            (x.errors.length ? ' | errors ' + JSON.stringify(x.errors) : ''));
        }
      }
    }
    console.log('\nSummary (median across rounds, [min..max]):');
    const summary = (g, name, get) => {
      const a = rows.filter(x => x.label === 'A').map(x => get(x.res[g])).filter(v => v !== undefined);
      const b = rows.filter(x => x.label === 'B').map(x => get(x.res[g])).filter(v => v !== undefined);
      if (!a.length) return;
      const ma = med(a), mb = med(b);
      console.log(g + ' ' + name + ': A ' + r2(ma) + ' [' + r2(Math.min(...a)) + '..' + r2(Math.max(...a)) + ']  B ' + r2(mb) +
        ' [' + r2(Math.min(...b)) + '..' + r2(Math.max(...b)) + ']  change ' + r2((mb - ma) / ma * 100) + '%');
    };
    for (const g of GAMES) {
      for (const metric of ['step', 'full', 'raf']) for (const k of ['p50', 'p95', 'p99', 'long']) summary(g, metric + '.' + k, x => x[metric]?.[k]);
      summary(g, 'loadMs', x => x.loadMs);
      for (const k of ['drawsP50', 'drawsMean', 'heapMB', 'gc', 'gcMs', 'grownKBPerFrame']) summary(g, k, x => x.step[k]);
    }
    save();
  } else {
    const root = path.resolve(opt('--root', path.join(HERE, '..')));
    const before = load();
    const res = await runRoot(browser, root, BASE_PORT + 2, !args.includes('--no-raf'));
    for (const g of GAMES) console.log(g, JSON.stringify(res[g]));
    console.log('loadavg', before.join(' '));
    if (opt('--json')) fs.writeFileSync(opt('--json'), JSON.stringify(res, null, 1));
  }
} finally {
  for (const s of servers) { s.closeAllConnections(); s.close(); }
  await browser.close();
}
