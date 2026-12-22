// Full check: SETUP.md's model tables may not say that a preset uses a file it does not use (config/models.json is checked against the presets).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers.js';
import { loadModels } from '../../scripts/check-models.mjs';

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('SETUP.md: a workflow named in the "Used by" column of a model really uses that file', () => {
  const short = fs.readdirSync(path.join(ROOT, 'workflows/ai')).filter((f) => f.startsWith('wf-'))
    .map((f) => ({ id: f.replace('.json', ''), name: JSON.parse(read(`workflows/ai/${f}`)).preset.menuPath.split('/').at(-1) }))
    .sort((a, b) => b.name.length - a.name.length); // "PBR Maps (CHORD)" before "PBR Maps"
  const rows = read('SETUP.md').split('\n').filter((l) => /^\| (Optional|Required) \|/.test(l)).map((l) => l.split('|').slice(1, -1));
  const wrong = [];
  for (const m of loadModels()) {
    const row = rows.find((c) => c[1].includes(path.basename(m.file)));
    assert.ok(row, `${m.file} has no row in SETUP.md`);
    let used = row.at(-1);
    for (const p of short) if (used.includes(p.name)) { used = used.replaceAll(p.name, ''); if (!m.presets.includes(p.id)) wrong.push(`${m.file}: ${p.name}`); }
    if (/Qwen-Image\b/.test(row.at(-1))) wrong.push(`${m.file}: Qwen-Image in Concept Looks is gone`);
  }
  assert.deepEqual(wrong, []);
});

test('README.md names every runtime dependency', () => {
  const md = read('README.md').replaceAll('`/', '`@gltf-transform/');
  for (const d of Object.keys(JSON.parse(read('package.json')).dependencies)) assert.ok(md.includes(d), d);
});
