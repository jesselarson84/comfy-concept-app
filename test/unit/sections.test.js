// The frame's four sections (app/js/lib/sections.js): which presets and pages each one has.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SECTIONS, sectionByKey, sectionOfPreset, presetsOf, sectionPreset, runningSections } from '../../app/js/lib/sections.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('four sections, each with Create, a library of its own kind and its own colour', () => {
  assert.deepEqual(SECTIONS.map((s) => s.key), ['image', 'video', 'music', 'd3']);
  assert.deepEqual(SECTIONS.map((s) => s.type), ['image', 'video', 'audio', '3d']);
  for (const s of SECTIONS) {
    assert.equal(s.pages[0][0], s.key === 'music' ? 'home' : 'create');
    assert.ok(s.pages.some(([k]) => k === 'create'), s.key);
    assert.ok(s.pages.some(([k]) => k === 'library'), s.key);
  }
  assert.equal(new Set(SECTIONS.map((s) => s.color)).size, 4);
  assert.deepEqual(sectionByKey('image').pages.map(([k]) => k), ['create', 'library', 'loras']);
  assert.deepEqual(sectionByKey('video').pages.map(([k]) => k), ['create', 'library', 'editor']);
  assert.deepEqual(sectionByKey('music').pages.map(([k]) => k), ['home', 'create', 'library']);
  assert.deepEqual(sectionByKey('d3').pages.map(([k]) => k), ['create', 'library', 'build']);
  assert.equal(sectionByKey('nope').key, 'image');
});

test('a preset lives in the section of what it makes, else of its group', () => {
  assert.equal(sectionOfPreset({ group: 'Image', ai: { output: 'image' } }), 'image');
  assert.equal(sectionOfPreset({ group: 'Audio', ai: { output: 'audio' } }), 'music');
  assert.equal(sectionOfPreset({ group: 'Sound', ai: { output: 'audio' } }), 'music');
  assert.equal(sectionOfPreset({ group: '3D Assets', ai: { output: '3d' } }), 'd3');
  assert.equal(sectionOfPreset({ group: 'VFX', ai: { output: 'image' } }), 'image', 'what it makes wins over the group');
  assert.equal(sectionOfPreset({ group: 'VFX' }), 'video');
  assert.equal(sectionOfPreset({ group: 'Textures' }), 'image');
  assert.equal(sectionOfPreset({}), 'image');
  assert.equal(sectionOfPreset(null), 'image');
});

test('every shipped preset lands in a section, and no section is empty', () => {
  const dir = path.join(ROOT, 'workflows/ai');
  const seen = new Set();
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).preset;
    if (!m?.group) continue; // not a preset file
    seen.add(sectionOfPreset({ group: m.group, ai: m }));
  }
  assert.deepEqual([...seen].sort(), ['d3', 'image', 'music', 'video']);
});

test('opening a section: the preset last used there, else its first usable one', () => {
  const items = [
    { id: 'a', group: 'Image', ok: true }, { id: 'b', group: 'Image', ok: true },
    { id: 'v0', group: 'Video', ok: false }, { id: 'v1', group: 'Video', ok: true },
  ];
  assert.deepEqual(presetsOf(items, 'image').map((w) => w.id), ['a', 'b']);
  assert.equal(sectionPreset(items, 'image', 'b').id, 'b');
  assert.equal(sectionPreset(items, 'image', 'gone').id, 'a');
  assert.equal(sectionPreset(items, 'video', 'v0').id, 'v1', 'a broken saved pick is skipped');
  assert.equal(sectionPreset(items, 'music', null), null);
});

test('the running dot: sections of the presets that have jobs', () => {
  const items = [{ id: 'a', group: 'Image' }, { id: 's', group: 'Audio' }];
  assert.deepEqual([...runningSections([{ workflow: 's' }, { workflow: 'unknown' }], items)], ['music']);
  assert.deepEqual([...runningSections([], items)], []);
});
