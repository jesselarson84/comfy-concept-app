// COMFY-615: the left side of an animal or object is made from its finished back view (Camera Angles drew the right side again from the clean start).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LoraBuilder } from '../../app/js/ui/lora-builder.js';
import { planTurnaround, planMore, turnSource, newProject } from '../../app/js/lib/lora-build.js';
import { cleanProject } from '../../server/lora-builds.js';

const img = (filename) => ({ filename, subfolder: 'concept-app', type: 'output' });
const by = (vars, label) => vars.find((v) => v.label === label);

test('only the left side of something that is not a person waits for the back view', () => {
  for (const classWord of ['dog', 'teapot']) assert.deepEqual(planTurnaround({ classWord }).filter((v) => v.after).map((v) => [v.label, v.after]), [['Left side', 'Back view']], classWord);
  for (const classWord of ['', 'woman', 'old man']) assert.ok(planTurnaround({ classWord }).every((v) => !('after' in v)), 'people stay as they are');
  const kept = cleanProject({ ...newProject({ name: 'Rex' }), classWord: 'dog', vars: planTurnaround({ classWord: 'dog' }) }, 'lbdog12');
  assert.equal(by(kept.vars, 'Left side').after, 'Back view', 'the server keeps it with the build'); assert.ok(!('after' in by(kept.vars, 'Right side')));
});

test('turnSource: wait, make it from the back view, or fall back to the clean start', () => {
  const vars = planTurnaround({ classWord: 'dog' }), left = by(vars, 'Left side'), back = by(vars, 'Back view');
  assert.deepEqual(turnSource(vars, left), { wait: true }); assert.deepEqual(turnSource(vars, back), {});
  back.status = 'making'; assert.deepEqual(turnSource(vars, left), { wait: true });
  Object.assign(back, { status: 'done', image: img('back.png') });
  const r = turnSource(vars, left);
  assert.deepEqual(r.image, img('back.png')); assert.match(r.settings.azimuth, /right side view/, 'seen from behind, the left side is on the right');
  assert.equal(r.settings.lightning, '8'); assert.match(left.settings.azimuth, /left side view/, 'the plan itself is not changed');
  back.pick = 'reject'; assert.deepEqual(turnSource(vars, left), {}, 'a rejected back view is not used');
  back.pick = null; back.status = 'failed'; assert.deepEqual(turnSource(vars, left), {});
  Object.assign(back, { status: 'done' }); assert.deepEqual(turnSource(vars, { ...left, src: img('old.png') }), {}, 'made again: from the same picture as before');
});

test('Make: the left side is sent only when the back view is finished, and from that picture', async () => {
  const sent = [], queue = { items: [], cb: null, addEventListener(_, fn) { this.cb = fn; } };
  const b = new LoraBuilder({
    m: { tab: 'library', root: { hidden: true }, body: {}, paint() {}, toast() {}, queue: { jobs: [] } }, req: async () => ({}), comfy: {}, queue,
    generate: async (job) => { sent.push(job); const it = { key: 'k' + sent.length, promptId: 'p' + sent.length, status: 'queued' }; queue.items.push(it); return it; },
  });
  const base = img('base.png'), vars = planTurnaround({ classWord: 'dog' });
  b.p = { ...newProject({ name: 'Rex' }), id: 'b1', step: 'making', classWord: 'dog', starts: [img('start.png')], baseImg: base, vars };
  const p = b.p, left = by(vars, 'Left side'), back = by(vars, 'Back view');
  try {
    await b.submitWaiting();
    assert.equal(sent.length, 6); assert.ok(sent.every((j) => j.image === base)); assert.equal(left.status, 'waiting');
    const other = queue.items[vars.indexOf(by(vars, 'Right side'))]; Object.assign(other, { status: 'done', image: img('right.png') }); queue.cb();
    await new Promise((r) => setTimeout(r, 20)); assert.equal(sent.length, 6, 'another finished picture does not start it');
    const it = queue.items.find((i) => i.promptId === back.promptId); Object.assign(it, { status: 'done', image: img('back.png') }); queue.cb();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(sent.length, 7); assert.equal(left.status, 'making'); assert.deepEqual(sent[6].image, img('back.png')); assert.match(sent[6].settings.azimuth, /right side view/); assert.equal(left.srcLabel, 'back view');
    // "Make more" after the left side was rejected: it is planned the same way, and the finished back view is there at once
    Object.assign(left, { status: 'done', image: img('left.png'), pick: 'reject' }); for (const v of vars) if (v !== left) Object.assign(v, { status: 'done', image: v.image || img('x.png'), pick: 'keep' });
    const again = planMore(p, [{ id: 'angles', missing: 1 }]);
    assert.deepEqual(again.map((v) => [v.label, v.after]), [['Left side', 'Back view']]); assert.deepEqual(turnSource([...vars, ...again], again[0]).image, img('back.png'));
  } finally { b.stop(); clearTimeout(b.saveTimer); b.p = null; }
});
