// Batch 36: video tiles get a real frame from inside the clip (not a black first
// frame), cached like the 3D stills; a play-icon placeholder until then, never black.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStack } from '../unit/helpers.js';
import { launch } from './launch.js';

let s, browser, page;
const errors = [];
before(async () => {
  s = await startStack({ stepMs: 20, folderWorkflows: false });
  browser = await launch();
  page = await (await browser.newContext({ viewport: { width: 412, height: 860 } })).newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(s.base + '/');
  await page.waitForFunction(() => window.conceptApp?.current);
});
after(async () => { await browser?.close(); await s?.close(); });

/** A short WebM recorded in the page: `blackMs` of black, then a bright orange picture. */
const makeClip = (blackMs) => page.evaluate(async (ms) => {
  const c = document.createElement('canvas'); c.width = 160; c.height = 90;
  const x = c.getContext('2d');
  const rec = new MediaRecorder(c.captureStream(30), { mimeType: 'video/webm' });
  const parts = []; rec.ondataavailable = (e) => parts.push(e.data);
  const t0 = performance.now();
  const paint = () => { x.fillStyle = performance.now() - t0 < ms ? '#000' : '#f80'; x.fillRect(0, 0, 160, 90); };
  paint(); rec.start();
  await new Promise((r) => { const id = setInterval(paint, 30); setTimeout(() => { clearInterval(id); r(); }, ms + 1500); });
  rec.stop(); await new Promise((r) => { rec.onstop = r; });
  return URL.createObjectURL(new Blob(parts, { type: 'video/webm' }));
}, blackMs);

test('a clip that starts black gets a bright frame from inside it as its still', async () => {
  const url = await makeClip(600);
  const luma = await page.evaluate(async (u) => {
    const { videoStill } = await import('/js/ui/model-thumbs.js');
    const b = await videoStill(u);
    const im = await createImageBitmap(b);
    const c = document.createElement('canvas'); c.width = c.height = 8; const x = c.getContext('2d'); x.drawImage(im, 0, 0, 8, 8);
    const d = x.getImageData(0, 0, 8, 8).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += (d[i] + d[i + 1] + d[i + 2]) / 3; return s / 64;
  }, url);
  assert.ok(luma > 60, `not black (mean ${Math.round(luma)})`);
});

test('a video tile shows a play placeholder until its still is made, then the still (cached by file)', async () => {
  const url = await makeClip(0);
  const r = await page.evaluate(async (u) => {
    const { ModelThumbs, videoStill } = await import('/js/ui/model-thumbs.js');
    let calls = 0;
    const mt = new ModelThumbs({ renderVideo: async () => { calls++; return videoStill(u); } });
    const make = () => { const t = document.createElement('button'); t.className = 'thumb s-done is-file'; const im = document.createElement('img'); t.append(im); document.body.append(t); return [t, im]; };
    const file = { filename: `t2v_${Date.now()}.mp4`, subfolder: 'concept-app', type: 'output' };
    const [t1, i1] = make();
    mt.attach(t1, i1, file, null);
    const ph = t1.classList.contains('is-video') && t1.classList.contains('ph-video');
    await new Promise((res) => { const id = setInterval(() => { if (t1.classList.contains('has-still')) { clearInterval(id); res(); } }, 50); setTimeout(res, 15000); });
    const [t2, i2] = make();
    mt.attach(t2, i2, file, null);
    await new Promise((res) => setTimeout(res, 300));
    return { ph, still: t1.classList.contains('has-still') && /^blob:/.test(i1.src), noPh: !t1.classList.contains('ph-video'), again: t2.classList.contains('has-still'), calls };
  }, url);
  assert.deepEqual(r, { ph: true, still: true, noPh: true, again: true, calls: 1 });
  assert.deepEqual(errors, []);
});
