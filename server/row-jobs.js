// row-jobs.js - COMFY-631: the ComfyUI jobs of one Notion row, built on the PC the way the form builds a Run
// (main.js buildRun): the same presets, value ranges, size rules and memory switches, without a form.
import { injectParams } from '../app/js/lib/workflow-inject.js';
import { applyPresetParams, clampPresetValues, formatPrompt, dropEmptyOptional } from '../app/js/lib/presets.js';
import { sizeFor, aspectOf, parseAspect } from '../app/js/lib/aspect.js';
import { textEncoderOnCpu, tiledVaeDecode, wantTiledDecode, hasVaeDecode } from '../app/js/lib/memory-options.js';
import { randomSeed } from '../app/js/lib/seed.js';
import { promptOf, secondsOf, shapeOf, STEP_NAMES } from '../app/js/lib/notion-rows.js';

/** The row's file name on every Save node; a preset that saves several files keeps their own names behind it. */
function nameFiles(graph, folder, file) {
  const saves = Object.values(graph).filter((n) => /^Save/.test(n?.class_type) && typeof n.inputs?.filename_prefix === 'string');
  for (const n of saves) {
    const own = n.inputs.filename_prefix.split('/').pop();
    n.inputs.filename_prefix = `${folder ? `${folder}/` : ''}${file}${saves.length > 1 ? `_${own.replace(/^tatami_/, '')}` : ''}`;
  }
}

/** One step as a scheduler job. w: its preset; image: a file in ComfyUI's input folder (the row's own reference). */
export function stepJob({ w, role, row, style = '', image = null, folder = '', textEncoderCpu = false }) {
  const ai = w.ai, c = w.controls;
  const text = promptOf(row, role, style);
  const params = {};
  if (role === 'sound' || role === 'song') {
    const s = secondsOf(row.size), key = Object.keys(ai?.params || {}).find((k) => k === 'seconds' || /^(maximum )?length$/i.test(ai.params[k].label || ''));
    if (s && key) params[key] = s;
  }
  let size = {}, aspect;
  if (c.width.length && c.height.length && ai?.size) {
    const [bw, bh] = ai.size.base;
    aspect = shapeOf(row.size) || (row.kind === 'picture' ? aspectOf(bw, bh) : '1:1');
    size = shapeOf(row.size) || row.kind !== 'picture' ? sizeFor(aspect, bw, bh, ai.size.multiple) : { width: bw, height: bh };
  }
  let values = params;
  if (ai) { const r = clampPresetValues(ai, { params, width: size.width, height: size.height, batch: 1 }); values = r.params; if (r.size) size = r.size; }
  const slot = c.images[0], images = slot && image ? { [slot.node]: image } : {};
  const seed = c.seed.length ? randomSeed() : undefined;
  let graph = injectParams(w.workflow, c, { prompt: ai ? formatPrompt(ai, text) : text, seed, ...size, images, batchSize: 1 });
  // the picture of the step before is put in when the job starts (scheduler.js useResult): the slot counts as filled
  const filled = new Set(slot ? [slot.node] : []);
  if (ai) { graph = applyPresetParams(ai, graph, values, filled); dropEmptyOptional(ai, graph, filled); }
  nameFiles(graph, folder, row.file);
  if (textEncoderCpu) graph = textEncoderOnCpu(graph);
  if (wantTiledDecode(size).tiled && hasVaeDecode(graph)) graph = tiledVaeDecode(graph);
  return {
    graph, seeds: c.seed.map((t) => ({ node: String(t.node), input: String(t.input) })), randomSeed: true, label: row.name,
    slot: slot ? { node: slot.node, input: slot.input } : null,
    meta: {
      title: role === 'sound' || role === 'song' ? row.name : undefined, workflow: w.id, prompt: text, seed, aspect: aspect && parseAspect(aspect).ratio ? aspect : undefined,
      width: size.width, height: size.height, params: ai ? values : undefined, output: ai?.output, reference: slot && image ? images : undefined,
    },
  };
}

/**
 * Every job of a row: its steps, once per copy, each step on the picture of the one before.
 * -> [{ graph, ..., key, from, group, notion: { page, row, copy, copies, step, steps, name } }]
 */
export function rowJobs({ row, workflows, run, image, ...o }) {
  const out = [];
  for (let copy = 1; copy <= row.count; copy++) {
    let before = null;
    row.plan.forEach((s, i) => {
      const w = workflows.find((x) => x.id === s.preset);
      const { slot, ...job } = stepJob({ ...o, w, role: s.role, row, image: i === 0 ? image : null });
      const key = `${row.id}/${copy}/${i}`;
      out.push({
        ...job, key, from: before && slot ? { key: before, ...slot } : undefined, group: (run.id.replace(/^r_/, '') + row.id.replaceAll('-', '')).slice(0, 40),
        notion: { ...run, page: row.id, row: row.name, copy, copies: row.count, step: i + 1, steps: row.plan.length, role: s.role, name: STEP_NAMES[s.role] },
      });
      before = key;
    });
  }
  return out;
}
