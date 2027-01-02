// Browser regression tests. See qa/README.md.
const assert = require('assert/strict');

function loadPlaywright() {
  for (const name of [process.env.PLAYWRIGHT_PATH, 'playwright', 'playwright-core'].filter(Boolean)) {
    try { return require(name); } catch (e) { if (name === process.env.PLAYWRIGHT_PATH) throw e; }
  }
  throw new Error('Playwright not found. Set PLAYWRIGHT_PATH to your Playwright installation.');
}
const { chromium } = loadPlaywright();
const BASE = process.env.BASE_URL || 'http://localhost:8000/';

// Local substitute for the signaling server, so these tests do not need the internet.
function mockPeer() {
  window.qaPeers = [];
  window.qaFailPeers = 0;
  class Emitter {
    constructor() { this.handlers = {}; }
    on(name, fn) { (this.handlers[name] || (this.handlers[name] = [])).push(fn); return this; }
    emit(name, value) { for (const fn of this.handlers[name] || []) fn(value); }
  }
  window.Peer = class extends Emitter {
    constructor(id) {
      super();
      this.host = typeof id === 'string';
      this.label = this.host ? id : 'guest';
      this.open = true;
      window.qaPeers.push(this);
      const fail = window.qaFailPeers > 0;
      if (fail) window.qaFailPeers--;
      setTimeout(() => fail ? this.emit('error', { type: 'network' }) : this.emit('open'), 0);
    }
    connect() {
      const c = new Emitter();
      c.close = () => c.emit('close');
      return c;
    }
    reconnect() {}
    destroy() { this.destroyed = true; this.open = false; }
  };
}

(async () => {
  const launchOptions = {
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  };
  if (process.env.CHROME_PATH) launchOptions.executablePath = process.env.CHROME_PATH;
  let failures = 0, passes = 0;

  for (const mobile of [false, true]) {
    const browser = await chromium.launch(launchOptions);
    try {
      const test = async (name, fn) => {
        const full = (mobile ? 'mobile' : 'desktop') + ' ' + name;
        if (process.env.QA_FILTER && !new RegExp(process.env.QA_FILTER, 'i').test(full)) return;
        const context = await browser.newContext({
          viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
          isMobile: mobile, hasTouch: mobile, locale: 'zh-CN'
        });
        const page = await context.newPage();
        page.setDefaultTimeout(30000);
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        page.on('response', r => { if (r.status() >= 400) errors.push(r.status() + ' ' + r.url()); });
        await context.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort());
        await context.route('**/peerjs.min.js', route => route.fulfill({
          contentType: 'application/javascript', body: '(' + mockPeer.toString() + ')();'
        }));
        const tap = selector => mobile ? page.locator(selector).tap() : page.locator(selector).click();
        const open = async route => {
          await page.goto(new URL(route, BASE).href, { waitUntil: 'domcontentloaded' });
          await page.waitForFunction(() => !!window.game);
        };
        try {
          await fn({ page, context, tap, open, errors });
          assert.deepEqual(errors, []);
          passes++;
          console.log('PASS [' + full + ']');
        } catch (e) {
          failures++;
          console.error('FAIL [' + full + '] ' + (e.stack || e));
        } finally {
          await context.close();
        }
      };

      await test('home links, covers and favicon', async ({ page, context }) => {
        await page.goto(BASE, { waitUntil: 'load' });
        assert.equal(await page.locator('a[href="wall-rider/"]').count(), 1);
        assert.equal(await page.locator('a[href="disc-duel/"]').count(), 1);
        assert(await page.evaluate(() => [...document.images].every(i => i.complete && i.naturalWidth > 0)));
        for (const route of ['', 'wall-rider/', 'disc-duel/']) {
          await page.goto(new URL(route, BASE).href, { waitUntil: 'load' });
          const icon = await page.evaluate(async () => {
            const link = document.querySelector('link[rel="icon"]');
            if (!link) return false;
            const img = new Image();
            img.src = link.href;
            try { await img.decode(); return img.naturalWidth > 0; } catch { return false; }
          });
          assert(icon, 'missing or invalid favicon on /' + route);
          assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        }
      });

      for (const g of ['wall-rider', 'disc-duel']) {
        const modes = mobile && g === 'disc-duel' ? ['solo'] : ['solo', 'duel'];
        for (const mode of modes) {
          await test(g + ' ' + mode + ' play, pause, finish and restart', async ({ page, context, tap, open }) => {
            await open(g + '/');
            if (await page.locator('#o-mode-' + mode).count()) await tap('#o-mode-' + mode);
            if (g === 'wall-rider' && mode === 'solo') await tap('#o-foes-1');
            await tap('#bGo');
            const begin = () => page.evaluate(() => {
              game.hold = true;
              const skip = document.querySelector('#bSkip');
              if (skip && !skip.hidden) skip.click();
              for (let i = 0; i < 1000 && game.state === 'count'; i++) game.advance(1 / 30);
              return game.state;
            });
            assert.equal(await begin(), 'play');
            const advance = seconds => page.evaluate(seconds => {
              for (let i = 0; i < Math.round(seconds * 30); i++) {
                game.advance(1 / 30);
                if (['paused', 'done'].includes(game.state)) break;
              }
              return game.state;
            }, seconds);
            if (!mobile) {
              const key = g === 'wall-rider' ? 'KeyD' : 'KeyA';
              await page.keyboard.down(key);
              await advance(.15);
              await page.keyboard.up(key);
              if (g === 'disc-duel') {
                assert(await page.evaluate(() => game.P[0].x < 0), 'player did not move left');
                await page.keyboard.press('KeyF');
                assert.equal(await page.evaluate(() => game.P[0].held.length), 0);
              }
            } else {
              const cdp = await context.newCDPSession(page);
              const [x, y] = g === 'wall-rider' ? [195, 200] : [80, 740];
              await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
              await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 50, y, id: 1 }] });
              await advance(.15);
              const moved = await page.evaluate(g => g === 'wall-rider' ? game.riders[0].steer > 0 : game.P[0].x > 0, g);
              await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
              assert(moved, 'touch control did not respond');
            }

            await page.evaluate(() => {
              for (let i = 0; i < 1000 && game.state === 'over'; i++) game.advance(1 / 30);
            });
            if (mobile) await tap('#bPause'); else await page.keyboard.press('Escape');
            assert.equal(await page.evaluate(() => game.state), 'paused');
            const snapshot = () => page.evaluate(() => JSON.stringify(
              game.riders ? [game.clock, game.riders.map(r => [r.x, r.z])] : game.P.map(p => [p.x, p.y, p.z, p.hp])
            ));
            const before = await snapshot();
            await advance(1);
            assert.equal(await snapshot(), before);
            // Holding a toggle key must not immediately undo the first press.
            await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', {
              code: 'Escape', bubbles: true, repeat: true
            })));
            assert.equal(await page.evaluate(() => game.state), 'paused');
            await tap('#bRes');
            assert.notEqual(await page.evaluate(() => game.state), 'paused');

            for (let i = 0; i < 400; i++) {
              const state = await page.evaluate(() => game.state);
              if (state === 'done') break;
              if (g === 'wall-rider' && state === 'play') {
                await page.keyboard.down('KeyA'); await advance(.4); await page.keyboard.up('KeyA');
              } else {
                if (g === 'disc-duel' && state === 'play') {
                  await page.keyboard.press('KeyF');
                  if (mode === 'duel') await page.keyboard.press('Comma');
                }
                await advance(.5);
              }
            }
            assert.equal(await page.evaluate(() => game.state), 'done');
            await tap('#bRes');
            assert.deepEqual(await page.evaluate(() => Array.from(game.score || game.wins)), [0, 0]);
            await begin();
            await tap('#bPause');
            await tap('#bMenu');
            assert(await page.locator('#menu').isVisible());
          });
        }

        await test(g + ' mute persistence and phone lobby', async ({ page, tap, open }) => {
          await open(g + '/');
          await page.keyboard.press('KeyM');
          await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', {
            code: 'KeyM', bubbles: true, repeat: true
          })));
          assert.equal(await page.evaluate(() => game.cfg.mute), true);
          await page.reload({ waitUntil: 'domcontentloaded' });
          await page.waitForFunction(() => !!window.game);
          assert.equal(await page.evaluate(() => game.cfg.mute), true);
          assert.equal(await page.locator('#bMute').getAttribute('aria-label'), '静音');
          assert.equal(await page.locator('#bMute').getAttribute('aria-pressed'), 'true');

          if (await page.locator('#o-mode-phone').count()) {
            await page.evaluate(() => { window.qaFailPeers = 1; });
            await tap('#o-mode-phone');
            await tap('#bGo');
            await page.waitForFunction(() => game.net.dead);
            assert.match(await page.locator('#lobby').innerText(), /连不上配对服务器/);
            await tap('#bLeave');
            await tap('#bGo');
            await page.waitForFunction(() => !!game.net.link);
            assert.equal(await page.locator('#qr svg').count(), 1);
            assert.match(await page.locator('#lCode').innerText(), /房间号\s+[A-Z0-9]{4}/);
            await tap('#bLeave');
            assert.equal(await page.evaluate(() => game.net.role), null);
          }

          await page.evaluate(() => { location.hash = '#join-2222'; });
          await page.waitForFunction(() => game.net.role === 'pad' && !!game.net.link);
          await tap('#bStart');
          assert.equal(await page.evaluate(() => game.net.in), true);
          await tap('#bLeave');
          assert(await page.locator('#menu').isVisible());
          assert.equal(await page.evaluate(() => game.net.role), null);
        });
      }

      await test('disc-duel guest retry is cancelled when leaving', async ({ page, context }) => {
        await context.unroute('**/peerjs.min.js');
        await context.route('**/peerjs.min.js', route => route.fulfill({
          contentType: 'application/javascript',
          body: '(' + mockPeer.toString() + ')(); window.qaFailPeers = 1;'
        }));
        // Control retry timing so a slow test machine cannot blur the order of events.
        await context.addInitScript(() => {
          const original = window.setTimeout.bind(window);
          window.qaRetries = [];
          window.setTimeout = (fn, ms, ...args) => {
            if (ms === 3000) {
              window.qaRetries.push(() => fn(...args));
              return original(() => {}, 0);
            }
            return original(fn, ms, ...args);
          };
        });
        const runRetries = () => page.evaluate(() => {
          const retries = window.qaRetries;
          window.qaRetries = [];
          retries.forEach(fn => fn());
        });
        await page.goto(new URL('disc-duel/#join-2222', BASE).href, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.game && window.qaRetries && qaRetries.length === 1);
        await tapStartAndLeave(page);
        await runRetries();
        await page.waitForTimeout(150);
        assert.equal(await page.evaluate(() => qaPeers.length), 1, 'a cancelled guest session retried');

        // Retrying still works if the guest stays in the same room and presses Join.
        await page.goto(new URL('disc-duel/#join-3333', BASE).href, { waitUntil: 'domcontentloaded' });
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.locator('#bStart').click();
        await page.waitForFunction(() => window.game && game.net.role === 'pad' && window.qaRetries && qaRetries.length === 1);
        await runRetries();
        await page.waitForFunction(() => window.game && game.net.role === 'pad' && !!game.net.link, null, { timeout: 10000 });
        assert.equal(await page.evaluate(() => qaPeers.length), 2);

        // A pending successful connection must survive pressing Join before it completes.
        await context.unroute('**/peerjs.min.js');
        await context.route('**/peerjs.min.js', route => route.fulfill({
          contentType: 'application/javascript',
          body: '(' + mockPeer.toString() + ')(); const emit = Peer.prototype.emit; Peer.prototype.emit = function(name, value) { if (name === "open") window.qaOpen = () => emit.call(this, name, value); else return emit.call(this, name, value); };'
        }));
        await page.goto('about:blank');
        await page.goto(new URL('disc-duel/#join-4444', BASE).href, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.game && window.qaOpen);
        await page.locator('#bStart').click();
        await page.evaluate(() => window.qaOpen());
        await page.waitForFunction(() => !!game.net.link);
        assert.equal(await page.evaluate(() => qaPeers.length), 1);
      });
    } finally {
      await browser.close();
    }
  }
  console.log(passes + ' passed, ' + failures + ' failed');
  if (failures) process.exitCode = 1;

  async function tapStartAndLeave(page) {
    await page.locator('#bStart').click();
    await page.locator('#bLeave').click();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
