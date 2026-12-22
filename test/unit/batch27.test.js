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

test('batch 38: Make Seamless Join cuts and joins along the best line (Pattern Tile, mode cut) in the chosen direction', () => {
  // batch 27-37 faded the picture over a shifted copy of itself (an offset blend), which doubled
  // features such as mortar lines; batch 38 replaced it with a crop and min-error cut in pattern_tile.py
  const p = read('wf-make-seamless');
  assert.equal(p.preset.params.method.labels.blend, 'Join');
  for (const tiling of ['both', 'x', 'y']) {
    const wf = applyPresetParams(p.preset, p.workflow, defaults(p.preset, { tiling, method: 'blend' }));
    const pt = Object.values(wf).filter((n) => n.class_type === 'ConceptPatternTile');
    assert.equal(pt.length, 1);
    assert.deepEqual([pt[0].inputs.mode, pt[0].inputs.direction], ['cut', tiling]);
    assert.equal(pt[0].inputs.fallback, undefined, 'no blend fallback any more');
  }
  assert.ok(!Object.values(p.workflow).some((n) => n.class_type === 'ImageStitch'), 'the offset-blend passes are gone');
});

test('batch 27: Tiling setting on the three seamless workflows; Even out lighting; repaint settings reach every pass', () => {
  for (const id of ['wf-grunge-map', 'wf-make-seamless', 'wf-photo-texture']) {
    const p = read(id); const t = p.preset.params.tiling;
    assert.deepEqual(t.options.filter((o) => o !== 'off'), ['both', 'x', 'y'], id);
    const wf = applyPresetParams(p.preset, p.workflow, defaults(p.preset, { tiling: 'x' }));
    // batch 28: the wrap-around model and the seamless decode follow the setting (and the blend passes, where there are any)
    const dirs = t.set.x.filter((s) => s.input === 'direction').map((s) => wf[s.node]);
    // batch 37: Make Seamless's Pattern tile follows it too
    // batch 38: Photo to Texture tiles with Pattern Tile only (the AI redraw is gone there); its upscale wraps round the same edges
    const want = { 'wf-grunge-map': [['ConceptSeamlessModel', 'x'], ['ConceptVAEDecodeSeamless', 'x']], 'wf-make-seamless': [['ConceptPatternTile', 'x'], ['ConceptSeamlessModel', 'x'], ['ConceptVAEDecodeSeamless', 'x']], 'wf-photo-texture': [['ConceptPatternTile', 'x'], ['ConceptWrapCrop', 'x'], ['ConceptWrapPad', 'x']] }[id];
    assert.deepEqual(dirs.map((n) => [n.class_type, n.inputs.direction]).sort(), want, id);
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
  // batch 38: no seam repaint any more, so the notes go only into the edit
  const edit = Object.values(p.workflow).filter((n) => /#prompt/.test(n._meta?.title || ''));
  assert.deepEqual(edit.map((n) => n.class_type), ['TextEncodeQwenImageEditPlus']);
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
