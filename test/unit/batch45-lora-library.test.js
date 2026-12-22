// Batch 45: LoRA Library tidy-up: sections by model, search + chips, favorites, display names, folded older
// versions, "needs a look", hidden speed-up helpers. Prefs live in data/lora-prefs.json; files never change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LoraPrefs, LoraMeta, createLoraLibrary } from '../../server/lora-library.js';
import { displayName, loraType, foldOlder, filterLibrary, sections, groupLoras, lorasFor } from '../../app/js/lib/loras.js';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const E = (name, family, o = {}) => ({ key: name, name, family, familyName: family, mine: false, trigger: null, date: 1, prefs: null, meta: null, ...o });

test('display name: own label first, else the file name without lora / bf16 noise; type from the app or the name', () => {
  assert.equal(displayName(E('ultratex flux2 klein 9b albedo lora bf16', 'flux2')), 'ultratex flux2 klein 9b albedo');
  assert.equal(displayName(E('x', 'flux2', { prefs: { label: 'Albedo (UltraTex)' } })), 'Albedo (UltraTex)');
  assert.equal(loraType(E('qwen image edit 2511 pbr v2', 'qwen-edit')), 'Material');
  assert.equal(loraType(E('multiple angles lora', 'qwen-edit')), 'Camera');
  assert.equal(loraType(E('zimage flow dpo lighting', 'zimage')), 'Lighting');
  assert.equal(loraType(E('pimbo7x robot', 'flux3', { meta: { kind: 'character' } })), 'Character');
  assert.equal(loraType(E('mystery', 'other')), '');
});

test('older versions with the same trigger fold under the newest; queued and foreign LoRAs never fold', () => {
  const l = [
    E('a', 'flux3', { mine: true, trigger: 'pimbo7x', date: 5 }), E('b', 'flux3', { mine: true, trigger: 'PIMBO7X', date: 9 }), E('c', 'flux3', { mine: true, trigger: 'pimbo7x', date: 1 }),
    E('d', 'flux3', { mine: true, trigger: 'pimbo7x', date: 99, training: true }), E('e', 'zimage', { mine: true, trigger: 'pimbo7x', date: 3 }), E('f', 'zimage'),
  ];
  const f = foldOlder(l);
  const main = f.find((x) => x.key === 'b');
  assert.deepEqual(main.older.map((x) => x.key), ['a', 'c']);
  assert.equal(f.length, 4, 'b (with 2 older), d (queued), e (other model), f');
  assert.ok(f.every((x) => Array.isArray(x.older)));
});

test('search and chips: name, trigger, model, type, note; favorites, yours, needs a look, one model', () => {
  const l = [E('pbr v2', 'qwen-edit', { prefs: { fav: true } }), E('robot', 'flux3', { mine: true, trigger: 'pimbo7x', familyName: 'FLUX 3 Klein' }), E('mystery', 'other', { prefs: { note: 'client no' } })];
  const names = (o) => filterLibrary(l, o).map((x) => x.name);
  assert.deepEqual(names({}), ['pbr v2', 'robot', 'mystery']);
  assert.deepEqual(names({ chip: 'fav' }), ['pbr v2']);
  assert.deepEqual(names({ chip: 'mine' }), ['robot']);
  assert.deepEqual(names({ chip: 'other' }), ['mystery']);
  assert.deepEqual(names({ chip: 'flux3' }), ['robot']);
  assert.deepEqual(names({ q: 'pimbo7x' }), ['robot']);
  assert.deepEqual(names({ q: 'klein robot' }), ['robot'], 'every word must match');
  assert.deepEqual(names({ q: 'material' }), ['pbr v2'], 'type words match');
  assert.deepEqual(names({ q: 'client' }), ['mystery'], 'the note');
  assert.deepEqual(names({ q: 'zzz' }), []);
});

test('sections: Favorites first (only when not narrowed), models in order, Other last', () => {
  const l = [E('a', 'qwen-edit', { prefs: { fav: true } }), E('b', 'zimage'), E('c', 'other'), E('d', 'qwen-edit')];
  assert.deepEqual(sections(l).map((s) => [s.id, s.items.length]), [['fav', 1], ['zimage', 1], ['qwen-edit', 1], ['other', 1]]);
  assert.deepEqual(sections(l, { showFavs: false }).map((s) => [s.id, s.items.length]), [['zimage', 1], ['qwen-edit', 2], ['other', 1]]);
});

test('Anything2Real is a Qwen Image Edit LoRA, so it sits under Qwen Edit, not Other', () => {
  assert.equal(groupLoras(['anything2real_2601_A_final_patched.safetensors'])[0].family, 'qwen-edit');
});

test('distill LoRAs are speed-up helpers: not listed, not offered in a preset', () => {
  const names = ['flux-2-klein-9b_distill_lora_avg_rank_345_bf16.safetensors', 'FLUX2/ultratex_flux2_klein_9b_albedo_lora_bf16.safetensors'];
  assert.deepEqual(groupLoras(names).map((e) => e.name), ['ultratex flux2 klein 9b albedo lora bf16']);
  assert.equal(lorasFor(names, 'flux2').length, 1);
});

test('prefs: star, label (60), note (200); empty removes; survive reads; bad keys refused', () => {
  const p = new LoraPrefs(tmp('lp-'));
  assert.equal(p.get('k'), null);
  assert.deepEqual(p.set('k', { fav: true, label: '  My   name  ', note: 'x'.repeat(300) }), { fav: true, label: 'My name', note: 'x'.repeat(200) });
  assert.deepEqual(p.set('k', { fav: false }), { label: 'My name', note: 'x'.repeat(200) });
  assert.equal(p.set('k', { label: '', note: '' }), null);
  assert.deepEqual(p.all(), {});
  assert.throws(() => p.set('', { fav: true }), /Which LoRA/);
  assert.throws(() => p.set('x'.repeat(301), { fav: true }), /Which LoRA/);
  p.set('__proto__', { fav: true }); // a plain key, not the prototype
  assert.equal(({}).fav, undefined);
});

test('the library list carries prefs and the helper count; setPrefs needs a real LoRA', async () => {
  const data = tmp('lib-data-'), root = tmp('lib-root-');
  const loras = path.join(root, 'models', 'loras'); fs.mkdirSync(loras, { recursive: true });
  fs.writeFileSync(path.join(loras, 'pbr.safetensors'), 'abc');
  fs.writeFileSync(path.join(loras, 'flux-distill.safetensors'), 'abc');
  const names = ['pbr.safetensors', 'flux-distill.safetensors'];
  const fetchImpl = async (u) => (/system_stats/.test(u) ? { ok: true, json: async () => ({}) } : { ok: true, json: async () => names });
  const prefs = new LoraPrefs(data);
  const lib = createLoraLibrary({ cfg: { dataDir: data, comfyModelsDir: path.join(root, 'models') }, getComfyUrl: () => 'http://c', meta: new LoraMeta(data), prefs, trainer: { busySlugs: () => new Set(), available: () => false }, fetchImpl,
    unlink: async (f) => fs.rmSync(f) });
  assert.deepEqual(await lib.setPrefs('pbr', { fav: true, label: 'PBR' }), { prefs: { fav: true, label: 'PBR' } });
  await assert.rejects(lib.setPrefs('nope', { fav: true }), /gone/);
  const l = await lib.list();
  assert.equal(l.helpers, 1);
  assert.deepEqual(l.loras.map((e) => [e.key, e.prefs]), [['pbr', { fav: true, label: 'PBR' }]]);
});

// ---- LoRA info cards ----
import { INFO, infoKey, loraInfo } from '../../app/js/lib/lora-info.js';
import { FAMILIES, LORA_NAMES } from '../../app/js/lib/loras.js';

test('info catalog: every entry is complete, keyed like infoKey, license + a real https source', () => {
  assert.equal(infoKey('loras/Sub/My_File_high_noise.safetensors'), 'my_file');
  for (const [k, v] of Object.entries(INFO)) {
    assert.equal(k, k.toLowerCase());
    for (const f of ['what', 'use', 'how', 'works', 'license']) assert.ok(v[f] && v[f].length > 5, `${k}.${f}`);
    assert.match(v.source[1], /^https:\/\//, k);
    assert.ok(!/\bAnyLight\b/.test(v.what));
  }
});

test('info card: catalog entry, app-trained LoRA from its record, unknown LoRA says no info yet; the note shows', () => {
  const k = loraInfo({ files: ['zimage_lenovo_ultrareal.safetensors'], family: 'zimage', prefs: { note: 'client no' } });
  assert.equal(k.known, true);
  assert.deepEqual(k.sections.map((s) => s.head), ['What it does', 'Use it for', 'How to use it', 'Works with', 'License', 'Source', 'Your note']);
  assert.match(k.sections[2].text, /l3n0v0/);
  const t = loraInfo({ files: ['concept/flux3/robo.safetensors'], family: 'flux3', mine: true, trigger: 'robo7x', date: Date.UTC(2026, 11, 17), meta: { kind: 'character', classWord: 'robot', captions: 15, steps: 1500 } });
  assert.match(t.sections[0].text, /FLUX 3 Klein a character/);
  assert.match(t.sections[1].text, /robo7x robot/);
  assert.match(t.sections.at(-1).text, /15 pictures, 1500 steps/);
  const u = loraInfo({ files: ['mystery.safetensors'], family: 'other' });
  assert.equal(u.known, false);
  assert.match(u.sections[0].text, /No info yet/);
});

test('info catalog covers every LoRA the repo installs by name (SETUP.md optional LoRAs)', () => {
  const setup = fs.readFileSync(new URL('../../SETUP.md', import.meta.url), 'utf8');
  for (const f of ['ltx-2-19b-lora-camera-control-dolly-in', 'zimage_lenovo_ultrareal', 'zimage_flow_dpo_lighting', 'qwen-image-edit-2511-pbr-v2', 'qwen-image-edit-2511-multiple-angles-lora', 'anything2real_2601_a_final_patched']) {
    assert.ok(INFO[f], f); assert.ok(setup.toLowerCase().includes(f), `${f} is in SETUP.md`);
  }
  assert.ok(FAMILIES.zimage);
});

test('short plain names: every catalog LoRA has one; a typed name wins; unknown files keep their cleaned name', () => {
  for (const k of Object.keys(INFO)) assert.ok(LORA_NAMES[k] && LORA_NAMES[k].length <= 24, k);
  assert.equal(displayName({ files: ['ultratex_flux2_klein_9b_albedo_lora_bf16.safetensors'], name: 'x' }), 'Albedo (UltraTex)');
  assert.equal(displayName({ files: ['zimage_flow_dpo_lighting.safetensors'], name: 'x', prefs: { label: 'Mine' } }), 'Mine');
  assert.equal(displayName({ files: ['some_new_thing.safetensors'], name: 'some new thing' }), 'some new thing');
});
