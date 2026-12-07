// Batch 27: seam step rewrite (no line through the middle) + Tiling Both / Horizontal / Vertical,
// Even out lighting, Photo to Texture crops + straightens, Video / Audio sub sections, Android address.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, presetFile } from './helpers.js';
import { applyPresetParams, formatPrompt, SUBGROUPS, menuParts } from '../../app/js/lib/presets.js';

const read = (id) => JSON.parse(fs.readFileSync(presetFile(id), 'utf8'));
const defaults = (pr, over = {}) => ({ ...Object.fromEntries(Object.entries(pr.params).map(([k, p]) => [k, p.default])), ...over });
const byTitle = (wf, t) => Object.keys(wf).find((k) => wf[k]._meta?.title === t);

// A tiny evaluator for the image part of the seam graphs: crops, stitches, solid masks,
// mask composites and masked composites on a small numeric "picture" (no AI, no blur), to
// check the geometry: what the output's edges and middle lines are made of.
function evalSeam(wf, outId, input, W, H) {
  const cache = new Map();
  const val = (link) => run(link[0])[link[1] ?? 0];
  const lit = (v) => (Array.isArray(v) ? val(v) : v);
  function run(id) {
    if (cache.has(id)) return cache.get(id);
    const n = wf[id]; const i = n.inputs; let out;
    switch (n.class_type) {
      case 'INPUT': out = [input]; break;
      case 'GetImageSize': { const im = lit(i.image); out = [im[0].length, im.length]; break; }
      case 'ComfyMathExpression': {
        const a = i['values.a'] !== undefined ? lit(i['values.a']) : 0; const b = i['values.b'] !== undefined ? lit(i['values.b']) : 0;
        const fd = (x, y) => Math.floor(x / y);
        const E = { a: () => a, 'a // 2': () => fd(a, 2), 'a - b': () => a - b, 'a - b // 2': () => a - fd(b, 2), 'max(64, min(a, b) // 3)': () => Math.max(64, fd(Math.min(a, b), 3)) };
        if (!E[i.expression]) throw new Error(`no evaluator for ${i.expression}`);
        const r = E[i.expression](); out = [r, r, !!r]; break;
      }
      case 'ImageCrop': { const im = lit(i.image); const x = lit(i.x), y = lit(i.y), w = lit(i.width), h = lit(i.height); out = [im.slice(y, y + h).map((r) => r.slice(x, x + w))]; break; }
      case 'ImageStitch': { const a = lit(i.image1), b = lit(i.image2); out = [i.direction === 'right' ? a.map((r, k) => [...r, ...b[k]]) : [...a, ...b]]; break; }
      case 'SolidMask': { const w = lit(i.width), h = lit(i.height); out = [Array.from({ length: h }, () => Array(w).fill(i.value))]; break; }
      case 'MaskComposite': { const d = lit(i.destination).map((r) => r.slice()); const s = lit(i.source); const x = lit(i.x), y = lit(i.y); s.forEach((r, yy) => r.forEach((v, xx) => { if (d[y + yy] && d[y + yy][x + xx] !== undefined) d[y + yy][x + xx] = Math.max(d[y + yy][x + xx], v); })); out = [d]; break; }
      case 'ComfySwitchNode': out = [lit(lit(i.switch) ? i.on_true : i.on_false)]; break;
      case 'PrimitiveBoolean': out = [i.value]; break;
      // a hard mask: inside it the source's pixel, outside the destination's (the real one fades between them)
      case 'ImageCompositeMasked': { const d = lit(i.destination); const sr = lit(i.source); const m = lit(i.mask); out = [d.map((r, y) => r.map((v, x) => (m[y][x] > 0.5 ? sr[y][x] : v)))]; break; }
      default:
        // feathering / mask <-> image conversions keep the mask as it is (no blur here)
        if (['MaskToImage', 'ImageToMask', 'ImageBlur', 'ImageScale'].includes(n.class_type)) { out = [lit(i.image ?? i.mask)]; if (n.class_type === 'ImageScale' && lit(i.width) === 64) out = [lit(i.image)]; break; }
        throw new Error(`no evaluator for ${n.class_type} (${id})`);
    }
    cache.set(id, out);
    return out;
  }
  return val([outId, 0]);
}

test('batch 27: Grunge Map seam (blend): the edges wrap, and the fix never puts the picture\'s own edges side by side', () => {
  // batch 27 tested this on Grunge Map; batch 28 draws Grunge Map tiling from the start, and the
  // offset blend lives on as Make Seamless's (and Photo to Texture's) Blend method
  const p = read('wf-make-seamless');
  for (const [tiling, wantX, wantY] of [['both', true, true], ['x', true, false], ['y', false, true]]) {
    const wf = applyPresetParams(p.preset, p.workflow, defaults(p.preset, { tiling, method: 'blend', even: false }));
    // feed a picture whose every pixel says where it came from: "x,y"
    const W = 240, H = 160;
    const pic = Array.from({ length: H }, (_, y) => Array.from({ length: W }, (_, x) => `${x},${y}`));
    wf[byTitle(wf, 'Snap to multiple of 16')] = { class_type: 'INPUT', inputs: {}, _meta: { title: 'in' } };
    const out = evalSeam(wf, byTitle(wf, 'AI redraw or pattern / blend'), pic, W, H); // batch 37: Blend picked
    const at = (x, y) => out[y][x];
    const nb = (a, b) => { // two pixels that came from neighbouring source pixels
      const [ax, ay] = a.split(',').map(Number), [bx, by] = b.split(',').map(Number);
      return Math.abs(ax - bx) + Math.abs(ay - by) === 1;
    };
    const rowOk = (y) => nb(at(W - 1, y), at(0, y));
    const colOk = (x) => nb(at(x, H - 1), at(x, 0));
    // the edges: left meets right (horizontal tiling), top meets bottom (vertical tiling)
    if (wantX) for (let y = 0; y < H; y++) assert.ok(rowOk(y), `${tiling}: left/right edge, row ${y}: ${at(W - 1, y)} | ${at(0, y)}`);
    if (wantY) for (let x = 0; x < W; x++) assert.ok(colOk(x), `${tiling}: top/bottom edge, column ${x}: ${at(x, H - 1)} | ${at(x, 0)}`);
    // the batch 26 bug: a cross mask pasted the picture's own top / bottom edges back at the ends of
    // its arms. Now every output pixel is the source shifted by an amount that depends on its column
    // only (horizontally) and on its row only (vertically): the 4-copy offset blend, never a cross.
    const off = (x, y) => { const [sx, sy] = at(x, y).split(',').map(Number); return [(sx - x + W) % W, (sy - y + H) % H]; };
    for (let x = 0; x < W; x++) for (let y = 1; y < H; y++) assert.equal(off(x, y)[0], off(x, 0)[0], `${tiling}: column ${x} mixes shifts at row ${y}`);
    for (let y = 0; y < H; y++) for (let x = 1; x < W; x++) assert.equal(off(x, y)[1], off(0, y)[1], `${tiling}: row ${y} mixes shifts at column ${x}`);
  }
});

test('batch 27: Tiling setting on the three seamless workflows; Even out lighting; repaint settings reach every pass', () => {
  for (const id of ['wf-grunge-map', 'wf-make-seamless', 'wf-photo-texture']) {
    const p = read(id); const t = p.preset.params.tiling;
    assert.deepEqual(t.options.filter((o) => o !== 'off'), ['both', 'x', 'y'], id);
    const wf = applyPresetParams(p.preset, p.workflow, defaults(p.preset, { tiling: 'x' }));
    // batch 28: the wrap-around model and the seamless decode follow the setting (and the blend passes, where there are any)
    const dirs = t.set.x.filter((s) => s.input === 'direction').map((s) => wf[s.node]);
    // batch 37: Make Seamless's Pattern tile follows it too
    assert.deepEqual(dirs.map((n) => [n.class_type, n.inputs.direction]).sort(), [...(id === 'wf-make-seamless' ? [['ConceptPatternTile', 'x']] : []), ['ConceptSeamlessModel', 'x'], ['ConceptVAEDecodeSeamless', 'x']], id);
    const flags = t.set.x.filter((s) => s.input === 'value').map((s) => wf[s.node].inputs.value);
    if (id !== 'wf-grunge-map') assert.deepEqual(flags, [true, false], `${id}: blend passes horizontal only`);
  }
  const ms = read('wf-make-seamless');
  assert.equal(ms.preset.params.even.default, true, 'batch 28: even colour by default');
  assert.equal(read('wf-photo-texture').preset.params.even.default, true, 'a phone photo: on by default');
  const ks = Object.entries(ms.workflow).filter(([, n]) => n.class_type === 'KSampler').map(([k]) => k);
  assert.equal(ks.length, 1, 'batch 28: one whole-picture redraw, no band repaints');
  assert.equal(ms.workflow[ks[0]].inputs.model[0], Object.keys(ms.workflow).find((k) => ms.workflow[k].class_type === 'ConceptSeamlessModel'), 'the redraw goes through the wrap-around model');
  assert.equal(ms.preset.params.strength.default, 0.7);
  assert.ok(!Object.values(ms.workflow).some((n) => /ZImageFunControlnet|ModelPatchLoader/.test(n.class_type)), 'no ControlNet any more');
  const even = ms.workflow[ms.preset.params.even.node];
  assert.equal(even.class_type, 'ComfySwitchNode');
  assert.ok(Object.values(ms.workflow).some((n) => n.class_type === 'ColorTransfer'), 'colours put back after evening out');
});

test('batch 27: Photo to Texture crops to the surface you name and straightens it; your notes also guide the seam repaint', () => {
  const p = read('wf-photo-texture');
  const f = formatPrompt(p.preset, 'the grey wall tiles');
  assert.match(f, /^the grey wall tiles\. Show only that surface/);
  assert.match(f, /filling the whole image edge to edge/, '"show only" alone zoomed out into a room');
  const notes = byTitle(p.workflow, 'Your notes #prompt');
  assert.equal(p.workflow[notes].class_type, 'PrimitiveString');
  const users = Object.values(p.workflow).filter((n) => Object.values(n.inputs).some((v) => Array.isArray(v) && v[0] === notes));
  assert.deepEqual(users.map((n) => n.class_type).sort(), ['StringConcatenate', 'TextEncodeQwenImageEditPlus']);
});

test('batch 27: Video and Audio sub sections in the picker and ComfyUI menus', () => {
  assert.deepEqual(SUBGROUPS.Video, ['Text to Video', 'Image to Video', 'Video to Video', 'Extend', 'Upscale']);
  assert.deepEqual(SUBGROUPS.Audio, ['Music', 'Sound Effects', 'Text to Speech', 'Voice Swap']);
  assert.deepEqual(menuParts('Video', 'Video/Image to Video/Wan 2.2 14B', 'Wan 2.2 14B Image to Video'), { subgroup: 'Image to Video', short: 'Wan 2.2 14B' });
  for (const f of fs.readdirSync(path.join(ROOT, 'workflows/ai'))) {
    const pr = JSON.parse(fs.readFileSync(path.join(ROOT, 'workflows/ai', f), 'utf8')).preset;
    if (!['Video', 'Audio'].includes(pr.group)) continue;
    assert.ok(menuParts(pr.group, pr.menuPath, pr.label).subgroup, `${f}: ${pr.menuPath}`);
    assert.doesNotMatch(pr.menuPath, /needs download/, 'availability is shown live, not in the name');
  }
});

test('batch 27: the phone app keeps the last working address; the third button fills it in, never the placeholder', () => {
  const cfg = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/app/jesse/comfyconcept/ServerConfig.java'), 'utf8');
  const main = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/app/jesse/comfyconcept/MainActivity.java'), 'utf8');
  assert.match(cfg, /KEY_LAST_GOOD = "last_good_url"/);
  assert.match(cfg, /String good = getLastGood\(c\);\s*return good != null \? good : DEFAULT_URL;/, 'saved address, then the last working one, then the placeholder');
  assert.match(main, /ServerConfig\.setLastGood\(MainActivity\.this, srv\)/, 'remembered when /api/config answers');
  assert.match(main, /url\.equals\(ServerConfig\.DEFAULT_URL\)\) url = null/, 'the placeholder cannot be saved');
  assert.doesNotMatch(main, /input\.setText\(ServerConfig\.DEFAULT_URL\)/);
  assert.match(fs.readFileSync(path.join(ROOT, 'android/app/src/main/res/values/strings.xml'), 'utf8'), /<string name="address_default">Last working<\/string>/);
});
