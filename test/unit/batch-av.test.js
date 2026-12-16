// Batch for video and audio: generating presets take up to 4 per run (each job its own seed);
// tools that process a file (upscale, voice swap, stems...) and SFX (its own Takes) stay at 1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const max = (id) => JSON.parse(fs.readFileSync(new URL(`../../workflows/ai/${id}.json`, import.meta.url), 'utf8')).preset.maxBatch;

test('video and music presets: Batch up to 4', () => {
  for (const id of ['hunyuanvideo15-i2v', 'hunyuanvideo15-t2v', 'ltx25-control', 'ltx25-extend', 'ltx25-flf2v', 'ltx25-i2v', 'ltx25-t2v', 'wan22-14b-i2v', 'wan22-14b-t2v', 'ace-step-15']) assert.equal(max(id), 4, id);
  for (const id of ['seedvr2-7b-video', 'chatterbox-voice-swap', 'sa3-small-sfx', 'wf-split-stems', 'wf-fix-pops', 'wf-key-tempo']) assert.equal(max(id), 1, id);
});
