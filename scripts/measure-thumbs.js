// measure-thumbs.js - how long Files takes to show its thumbnails on a phone.
// Opens the app as an iPhone (390x844, 3x) over a throttled phone-like link,
// with an EMPTY cache (the first time), opens Files and every project, scrolls
// down the list a screen at a time, and records when each tile first shows a
// real picture. Reports:
//   first screen: when every tile on the first screen that gets a picture has it;
//   all tiles:    when the last tile got its picture (scrolling included);
//   tiles with a picture, and the bytes downloaded meanwhile.
// It stops when nothing new has loaded for 8 s (at most 150 s).
//
//   <node> scripts/measure-thumbs.js [url] [runs]
//   url default http://127.0.0.1:3100 (the live app); runs default 3.
// Throttle: 20 Mbit/s down, 60 ms round trip (a phone on Wi-Fi over the VPN).
import { launch, expandFiles } from '../test/browser/launch.js';

const url = process.argv[2] || 'http://127.0.0.1:3100';
const runs = Number(process.argv[3] || 3);

async function once(browser) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 60, downloadThroughput: 20e6 / 8, uploadThroughput: 5e6 / 8 });
  let bytes = 0;
  cdp.on('Network.loadingFinished', (e) => { bytes += e.encodedDataLength || 0; });
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForTimeout(500);
  const b0 = bytes;
  // In the page: every 30 ms, note when each tile first shows a real picture.
  await page.evaluate(() => {
    const t0 = performance.now(); window.__t0 = t0; window.__got = new Map(); window.__first = null;
    const ok = (t) => { const i = t.querySelector('img'); return !!(i && !i.hidden && i.getAttribute('src') && i.complete && i.naturalWidth > 0); };
    setInterval(() => {
      const tiles = [...document.querySelectorAll('.history .thumb')];
      tiles.forEach((t, n) => { const k = t.dataset.id || String(n); if (!window.__got.has(k) && ok(t)) window.__got.set(k, performance.now() - t0); });
      if (window.__first == null && tiles.length) window.__first = tiles.filter((t) => { const r = t.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.width > 0; }).map((t, n) => t.dataset.id || String(n));
    }, 30);
  });
  await page.click('#btn-history');
  await expandFiles(page);
  const scroller = await page.evaluateHandle(() => { let el = document.querySelector('.history .thumb'); while (el && el.scrollHeight <= el.clientHeight + 1) el = el.parentElement; return el || document.scrollingElement; });
  const start = Date.now();
  let last = -1, lastChange = Date.now(), y = 0;
  for (;;) {
    await page.waitForTimeout(400);
    y += 400; await scroller.evaluate((el, y) => { el.scrollTop = y; }, y); // a steady flick down the list
    const n = await page.evaluate(() => window.__got.size);
    if (n !== last) { last = n; lastChange = Date.now(); }
    if (Date.now() - lastChange > 8000 || Date.now() - start > 150000) break;
  }
  const r = await page.evaluate(() => {
    const got = window.__got; const first = (window.__first || []).filter((k) => got.has(k));
    return { firstScreenMs: Math.round(Math.max(0, ...first.map((k) => got.get(k)))), allTilesMs: Math.round(Math.max(0, ...got.values())), tiles: document.querySelectorAll('.history .thumb').length, withPicture: got.size };
  });
  await ctx.close();
  return { ...r, kB: Math.round((bytes - b0) / 1024) };
}

const browser = await launch();
const out = [];
for (let i = 0; i < runs; i++) { const r = await once(browser); out.push(r); console.log(JSON.stringify(r)); }
await browser.close();
const med = (k) => out.map((r) => r[k]).sort((a, b) => a - b)[Math.floor(out.length / 2)];
console.log(`median: first screen ${med('firstScreenMs')} ms, all tiles ${med('allTilesMs')} ms, ${med('withPicture')}/${med('tiles')} tiles with a picture, ${med('kB')} kB`);
