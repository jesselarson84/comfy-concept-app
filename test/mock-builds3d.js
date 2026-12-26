// mock-builds3d.js - the PC side of the 3D builds (COMFY-617) for tests: no ComfyUI, no Blender, no Claude.
// createMock3d(pics) -> { pipeline3d, blender3d } for createApp(cfg, ...). pics: { name: Buffer } for the build's files.
import fs from 'node:fs';
import path from 'node:path';
import { VIEWS } from '../app/js/lib/build3d.js';

const sleep = (ms, signal) => new Promise((ok, no) => {
  const t = setTimeout(ok, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); no(new Error('stopped')); }, { once: true });
});

export function createMock3d(pics, { stepMs = 20 } = {}) {
  const calls = [];
  const put = (dir, name, key = name) => fs.writeFileSync(path.join(dir, name), pics[key] || pics.any);
  const pipeline3d = {
    async whole({ dir, change, progress, signal, b }) {
      calls.push(['whole', change || '']);
      if (/FAIL/.test(b.what)) throw new Error('the item was not found in the box');
      progress({ label: 'Filling in the hidden parts', frac: 0.4 }); await sleep(stepMs, signal);
      put(dir, 'whole.png'); for (const n of [1, 2, 3, 4]) put(dir, `ref${n}.jpg`, `ref${n}`);
      return { hidden: 'The desk hid a front leg and part of the seat, so those were filled in from photos of real chairs.', refs: 4 };
    },
    async views({ dir, only, progress, signal }) {
      calls.push(['views', only || 'all']);
      const out = {};
      for (const v of only ? [only] : VIEWS) {
        progress({ label: `Painting the ${v} view`, frac: 0.5 }); await sleep(stepMs / 4, signal);
        put(dir, `view_${v}.png`, v);
        const guess = ['back', 'bottom'].includes(v);
        out[v] = { ok: !guess, note: guess ? 'Not in your picture, so it is a guess' : v === 'front' ? 'Matches your picture' : 'Matches the front' };
      }
      return { views: out };
    },
    async ask({ text }) { calls.push(['ask', text]); await sleep(stepMs); return { reply: 'Right now the back legs are turned, like the front ones. I would make both back legs plain and straight, and keep everything else the same.', change: 'make both back legs plain and straight', costUsd: 0.02 }; },
  };
  const blender3d = {
    ready() {},
    async edges(dir) { // a cube: 8 points, 12 edges, 6 quads
      const p = [0, 1, 2, 3, 4, 5, 6, 7], pairs = p.flatMap((a) => [1, 2, 4].filter((d) => !(a & d)).flatMap((d) => [a, a | d]));
      fs.writeFileSync(path.join(dir, 'model.edges'), Buffer.concat([new Uint32Array([0x31453342, 8, 12, 0, 6, 0]), new Float32Array(p.flatMap((i) => [i & 1, (i >> 1) & 1, (i >> 2) & 1])), new Uint32Array(pairs)].map((a) => Buffer.from(a.buffer))));
    },
    async build({ dir, change, plan, progress, signal }) {
      calls.push([plan ? 'build on plan' : 'build', change || '']);
      for (let stage = 0; stage < 4; stage++) {
        if (stage === 2) put(dir, 'render.png', 'render');
        progress({ stage, round: stage === 2 ? 3 : 0, rendered: stage >= 2, frac: 0.2 + stage * 0.2, costUsd: plan ? 0 : 0.6 * (stage + 1) + 0.14 }); await sleep(stepMs, signal);
      }
      put(dir, 'render.png', 'render'); put(dir, 'model.glb', 'model.glb');
      for (const x of ['blend', 'fbx']) fs.writeFileSync(path.join(dir, `model.${x}`), `${x} of the model`);
      return { parts: 28, faces: 12010, heightM: 1.1, match: [97, 99], corner: [-0.8, -1, 0.4], costUsd: plan ? 0 : 3.39, seconds: 700 };
    },
  };
  return { pipeline3d, blender3d, calls };
}
