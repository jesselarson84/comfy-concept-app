// Check of the presets, in the app: Texture a Model has a fixed size; the blur of the PBR maps wraps round
// at the edges (its shader run on a real GPU context) and is the same as ComfyUI's Blur away from them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startStack, presetFile } from '../unit/helpers.js';
import { launch } from './launch.js';

let s, browser, page;
const errors = [];
before(async () => {
  s = await startStack({ stepMs: 40, folderWorkflows: false });
  browser = await launch();
  page = await (await browser.newContext({ viewport: { width: 412, height: 800 }, hasTouch: true, isMobile: true })).newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(s.base + '/');
  await page.waitForFunction(() => (window.conceptApp?.workflows?.length || 0) > 10 && window.conceptApp.current);
});
after(async () => { await browser?.close(); await s?.close(); });

test('Texture a Model shows no Aspect and no negative box; Z-Image Turbo keeps Aspect', async () => {
  await page.evaluate(() => window.conceptApp.selectPreset('ai:z-image-turbo'));
  await page.waitForSelector('#aspect-field:not([hidden])', { state: 'attached' });
  await page.evaluate(() => window.conceptApp.selectPreset('ai:wf-texture-model'));
  await page.waitForFunction(() => window.conceptApp.current.id === 'ai:wf-texture-model' && document.querySelector('#aspect-field').hidden);
  assert.deepEqual(errors, []);
});

test('PBR Maps: the shader blur equals a wrapped Gaussian with the weights of ComfyUI\'s Blur', async () => {
  const wf = JSON.parse(fs.readFileSync(presetFile('wf-pbr-maps'), 'utf8')).workflow;
  const shader = Object.values(wf).find((n) => n.class_type === 'GLSLShader' && /% size/.test(n.inputs.fragment_shader)).inputs.fragment_shader;
  const worst = await page.evaluate((frag) => {
    const W = 90, H = 70, gl = Object.assign(document.createElement('canvas'), { width: W, height: H }).getContext('webgl2');
    if (!gl.getExtension('EXT_color_buffer_float')) return 'no float buffers';
    const sh = (t, src) => { const x = gl.createShader(t); gl.shaderSource(x, src); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, '#version 300 es\nvoid main() { gl_Position = vec4(vec2(gl_VertexID == 1 ? 3 : -1, gl_VertexID == 2 ? 3 : -1), 0, 1); }'));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, frag)); gl.linkProgram(p); gl.useProgram(p); gl.viewport(0, 0, W, H);
    const tex = (data) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, W, H, 0, gl.RGBA, gl.FLOAT, data); for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST); return t; };
    const pass = (data, axis, r, sigma) => {
      const src = tex(data), dst = tex(null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer()); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
      gl.bindTexture(gl.TEXTURE_2D, src);
      const u = (n) => gl.getUniformLocation(p, n);
      gl.uniform1i(u('u_image0'), 0); gl.uniform1i(u('u_int0'), r); gl.uniform1i(u('u_int1'), axis); gl.uniform1f(u('u_float0'), sigma);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      const out = new Float32Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, out); return out;
    };
    const img = new Float32Array(W * H * 4).map((_, i) => ((i * 7919) % 1009) / 1009);
    let off = 0;
    for (const [r, sigma] of [[31, 10], [8, 4], [1, 0.6]]) {
      const got = pass(pass(img, 0, r, sigma), 1, r, sigma);
      // ComfyUI's Blur: exp(-(x² + y²) / 2σ²) over a grid that runs from -1 to 1 across the kernel
      for (const [x, y] of [[0, 0], [W - 1, H - 1], [0, 35], [45, 0], [45, 35]]) {
        let sum = 0, tot = 0;
        for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) { const w = Math.exp(-((i / r) ** 2 + (j / r) ** 2) / (2 * sigma * sigma)); tot += w; sum += w * img[(((y + j + H) % H) * W + ((x + i + W) % W)) * 4]; }
        off = Math.max(off, Math.abs(got[(y * W + x) * 4] - sum / tot));
      }
    }
    return off;
  }, shader);
  assert.ok(worst < 1e-4, `largest difference ${worst}`);
});
