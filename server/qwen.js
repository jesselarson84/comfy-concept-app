// qwen.js - batch 36: Qwen 4 (35B MoE, local in Ollama) is the app's behind-the-scenes AI.
// It replaced Gemma 3 (batch 23). Claude stays for the interactive chat.
// -----------------------------------------------------------------------------
// What it does (each one a short request; nothing is ever queued in ComfyUI here):
//   write       Write prompt / Talk prompt: the prompt (or the negative prompt) from what
//               you said. For the prompt it also picks the preset that fits the request
//               (thinking on) when you ask for something the current one can't make.
//   describe    a prompt written from a photo or moodboard ("Prompt from a photo…")
//   variations  N different prompts from one idea (2-48; "Vary per picture…", overnight)
//   rank        each finished picture checked against its prompt (auto-check after a run):
//               score, a short note and a one-word problem for the badge
//   review      video takes scored on motion, prompt and quality from a strip of frames
//   revise      "Change it…": a result + your notes -> a rewritten prompt
//   caption     a LoRA training caption (one style for the whole set)
//   moderate    Kid mode's prompt check: is this OK for a child? (server/kidsafe.js)
// The Files tagger (server/tagger.js) uses the same model for captions and tags.
//
// Thinking (Qwen 4 has off / low / high): off for the quick writing jobs, on for the
// judging jobs, where the Dec 5 test showed far fewer mistakes with it. With thinking
// on, Ollama's JSON `format` makes this model loop, so those answers are parsed from
// the text instead (asked for as JSON, capped by num_predict).
//
// GPU sharing: every answer unloads the model (keep_alive 0), so the card is free for
// renders. A job of several answers in a row (rank, review, variations, Caption all)
// keeps it loaded until its last answer (`hold`). While ComfyUI is generating it runs
// only when QWEN_FREE_MB of VRAM is free; otherwise the request gets a 409.
//
//   GET  /api/qwen           { available, model, name, reason? }
//   POST /api/qwen/<task>    see the functions below
// -----------------------------------------------------------------------------
import { thingOf } from '../app/js/lib/lora-build.js';

export const QWEN_NAME = 'Qwen 4';
export const QWEN_MODEL = 'qwen4:35b-a3b';
/** Free VRAM Qwen needs to run next to a ComfyUI job (its active experts + room for the picture). */
export const QWEN_FREE_MB = 10000;
/** Thinking per job (false = off). */
export const THINK = { cover: false, write: false, route: 'high', describe: false, variations: false, rank: 'low', review: 'low', revise: false, caption: false, tags: 'low' };
const err = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const clip = (s, n) => String(s ?? '').trim().slice(0, n);

const PROMPT_RULES = [
  'Write prompts for an AI image or video generator: natural, concrete, visual sentences.',
  'Describe subject, setting, composition, lighting, colour and style. No lists, no hashtags, no quality-tag spam, no camera brands.',
  'Keep what the user asked for. Do not add text, logos or people they did not ask for. Under 80 words.',
].join('\n');

const SCHEMA_PROMPT = { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'] };
const SCHEMA_TITLE = { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] };
const SCHEMA_COVER = { type: 'object', properties: { prompt: { type: 'string' }, title: { type: 'string' } }, required: ['prompt', 'title'] };
/** COMFY-625: a song title out of Qwen's answer: no quotes, no full stop, "" when it wrote a sentence instead of a title. */
export function songTitle(t) {
  const s = clip(String(t ?? '').replace(/\s+/g, ' ').replace(/^\s*(?:title\s*:\s*)?["'“”‘]+|["'“”]+\s*[.]?\s*$/gi, ''), 200).replace(/[.,;:]+$/, '').trim();
  return s && s.length <= 60 && s.split(' ').length <= 8 ? s : '';
}
const SCHEMA_MODERATE = { type: 'object', properties: { ok: { type: 'boolean' }, category: { type: 'string' }, reason: { type: 'string' } }, required: ['ok', 'category', 'reason'] };

/** A model answer -> object (tolerates ```json fences, a <think> block and prose around the JSON). */
export function parseJson(text) {
  const s = String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  try { return JSON.parse(s); } catch {}
  const m = /\{[\s\S]*\}/.exec(s);
  if (m) { try { return JSON.parse(m[0]); } catch {} }
  return null;
}

/** A prompt as the form takes it: one paragraph, no quotes around it, not empty. */
export function cleanPrompt(p, max = 2000) {
  const s = String(p ?? '').replace(/\s*\n+\s*/g, ' ').replace(/^["'“]+|["'”]+$/g, '').trim();
  return s ? s.slice(0, max) : null;
}

/** 1-10, one decimal. */
const score10 = (n) => Math.max(1, Math.min(10, Math.round((Number(n) || 1) * 10) / 10));
/** A one- or two-word problem for a badge ("eyes", "hands", "text"), or ''. */
export const problemWord = (s) => String(s || '').toLowerCase().replace(/[^a-z\s-]/g, '').trim().split(/\s+/).slice(0, 2).join(' ').slice(0, 14);

export function createQwen({ getOllamaUrl, getComfyUrl, model = QWEN_MODEL, freeVramMB = async () => null, trainingNow = () => null, fetchImpl = fetch, log = () => {} }) {
  async function status() {
    try {
      const r = await fetchImpl(getOllamaUrl() + '/api/tags', { signal: AbortSignal.timeout(3000) });
      const names = ((await r.json()).models || []).map((m) => m.name || m.model);
      const ok = names.some((n) => n === model || n === `${model}:latest`);
      return { available: ok, model, name: QWEN_NAME, ...(ok ? {} : { reason: `${model} is not installed in Ollama (ollama pull ${model})` }) };
    } catch {
      return { available: false, model, name: QWEN_NAME, reason: 'Ollama is not running on the PC' };
    }
  }

  /** While ComfyUI is generating, only when there is room for Qwen on the GPU. */
  async function guard() {
    // Batch 41: while a LoRA trains Qwen stays off the GPU (code busy: callers like kid mode wait and retry)
    const training = trainingNow();
    if (training) { unload(); throw err(409, `${training}. Qwen runs when it is done.`, { code: 'busy' }); }
    let q;
    try { q = await (await fetchImpl(getComfyUrl() + '/api/queue', { signal: AbortSignal.timeout(3000) })).json(); } catch { return; } // ComfyUI off: nothing to share with
    if ((q.queue_running?.length || 0) + (q.queue_pending?.length || 0) === 0) return;
    const loaded = await qwenLoaded();
    const free = await freeVramMB().catch(() => null);
    if (loaded || (free !== null && free >= QWEN_FREE_MB)) return;
    throw err(409, 'ComfyUI is generating and the GPU is full. Qwen runs when the run is done.', { code: 'busy' });
  }
  /** Qwen already in VRAM (it then costs nothing extra). */
  async function qwenLoaded() {
    try { return ((await (await fetchImpl(getOllamaUrl() + '/api/ps', { signal: AbortSignal.timeout(2000) })).json()).models || []).some((m) => (m.name || m.model) === model); } catch { return false; }
  }
  /** Unload now (after a job that held it). Never throws. */
  async function unload() {
    try { const r = await fetchImpl(getOllamaUrl() + '/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, keep_alive: 0 }), signal: AbortSignal.timeout(4000) }); await r.arrayBuffer().catch(() => {}); } catch {}
  }

  /** A picture from ComfyUI (/view) as base64 for the model. */
  async function picture(img) {
    if (!img || typeof img !== 'object' || !img.filename || /[\\/]|\.\./.test(String(img.filename)) || /\.\.|:/.test(String(img.subfolder || ''))) throw err(400, 'Bad picture');
    const type = ['output', 'input', 'temp'].includes(img.type) ? img.type : 'output';
    const q = new URLSearchParams({ filename: img.filename, subfolder: img.subfolder || '', type });
    const r = await fetchImpl(`${getComfyUrl()}/api/view?${q}`, { signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw err(404, `Could not load ${img.filename} from ComfyUI (${r.status})`);
    return Buffer.from(await r.arrayBuffer()).toString('base64');
  }

  /**
   * One chat request. -> parsed object
   * think: false | 'low' | 'high'. hold: keep the model loaded for the next answer of the same job.
   */
  async function ask({ system, user, images = [], format, temperature = 0.7, think = false, hold = false, numCtx = 8192, numPredict = 0 }) {
    await guard();
    let r;
    try {
      r = await fetchImpl(getOllamaUrl() + '/api/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(240000),
        body: JSON.stringify({
          model, stream: false, keep_alive: hold ? '2m' : 0, think,
          ...(think ? {} : { format }), // thinking + format loops on this model
          options: { temperature, num_ctx: numCtx, num_predict: numPredict || (think ? 3072 : 1536) },
          messages: [{ role: 'system', content: system }, { role: 'user', content: user, ...(images.length ? { images } : {}) }],
        }),
      });
    } catch (e) { throw err(503, 'Ollama is not answering on the PC. Is it running?'); }
    if (!r.ok) { const t = await r.text().catch(() => ''); log('qwen:', r.status, t.slice(0, 200)); throw err(502, `Qwen failed (${r.status}): ${t.slice(0, 160)}`); }
    const out = parseJson((await r.json()).message?.content);
    if (!out) throw err(502, 'Qwen gave no usable answer. Try again.');
    return out;
  }
  /** Runs fn(hold) over a list; the model stays loaded until the last one, and is unloaded after a failure. */
  async function each(list, fn) {
    const out = [];
    try { for (let i = 0; i < list.length; i++) out.push(await fn(list[i], i < list.length - 1, i)); }
    catch (e) { await unload(); throw e; }
    return out;
  }

  const formLine = (form = {}) => [form.presetName ? `Model: ${clip(form.presetName, 80)}.` : '', form.prompt ? `Current prompt: """${clip(form.prompt, 2000)}"""` : 'The prompt box is empty.'].filter(Boolean).join('\n');
  const reply = (changes, what) => ({ reply: what, actions: [{ type: 'form', changes }], model: 'qwen', modelName: QWEN_NAME, costUsd: 0 });
  /** The presets the app sent for routing: [{ id, label, output }], at most 80. */
  const presetList = (presets) => (Array.isArray(presets) ? presets : []).filter((p) => p && typeof p.id === 'string').slice(0, 80)
    .map((p) => ({ id: clip(p.id, 80), label: clip(p.label, 60), output: clip(p.output || 'image', 12), note: clip(p.note, 80) }));

  /**
   * Write prompt / Talk prompt: the prompt or the negative prompt only.
   * Batch 36 (smarter routing): with `presets` the prompt answer may also switch to the
   * preset that fits the request (a video asked for on an image preset, a named model,
   * a size), with thinking on. The current preset stays unless it can't do the job.
   */
  async function write({ field = 'prompt', text, form = {}, presets = null }) {
    const t = clip(text, 4000);
    if (!t) throw err(400, 'Say what you want first');
    const negative = field === 'negative';
    const list = negative ? [] : presetList(presets);
    if (list.length > 1) return route({ text: t, form, list });
    const system = negative
      ? 'You write the NEGATIVE prompt for an AI image generator: a short comma-separated list of things to keep out of the picture. Answer with JSON {"prompt": "..."} only.'
      : `${PROMPT_RULES}\nWrite ONE prompt from what the user says. If there is a current prompt and the user asks for a change, rewrite it with the change. Answer with JSON {"prompt": "..."} only.`;
    const user = `${formLine(form)}${negative && form.negative ? `\nCurrent negative prompt: """${clip(form.negative, 1000)}"""` : ''}\n\nThe user says: ${t}`;
    const p = cleanPrompt((await ask({ system, user, format: SCHEMA_PROMPT, think: THINK.write })).prompt, negative ? 1000 : 2000);
    if (!p) throw err(502, 'Qwen wrote an empty prompt. Try again.');
    return reply({ [negative ? 'negative' : 'prompt']: p }, negative ? 'Wrote the negative prompt.' : 'Wrote the prompt.');
  }

  async function route({ text, form, list }) {
    const cur = list.find((p) => p.id === form.preset);
    const system = [
      PROMPT_RULES,
      'You also pick the model (preset) for the request. Presets, one per line as id | name | makes | note:',
      ...list.map((p) => `${p.id} | ${p.label} | ${p.output}${p.note ? ` | ${p.note}` : ''}`),
      `The current preset is ${cur ? `${cur.id} (${cur.label}, makes ${cur.output})` : 'unknown'}.`,
      'Keep the current preset unless the request needs something it cannot make (a video, music, sound, speech or a 3D model on an image preset, or the other way round) or names another model. Then pick the best preset for it.',
      'aspect: "16:9", "9:16", "1:1", "4:3", "3:4", "21:9" when the user asks for a shape (wide, tall, square, phone wallpaper, banner), else "".',
      'If there is a current prompt and the user asks for a change, rewrite it with the change. Write the prompt for the preset you picked (for video: what moves and how the camera moves).',
      'Answer with JSON {"preset": "<id>", "aspect": "", "prompt": "..."} only.',
    ].join('\n');
    const out = await ask({ system, user: `${formLine(form)}\n\nThe user says: ${text}`, think: THINK.route, temperature: 0.4 });
    const p = cleanPrompt(out.prompt);
    if (!p) throw err(502, 'Qwen wrote an empty prompt. Try again.');
    const changes = { prompt: p };
    const pick = list.find((x) => x.id === String(out.preset || '').trim());
    if (pick && pick.id !== form.preset) changes.preset = pick.id;
    if (/^\d{1,2}:\d{1,2}$/.test(String(out.aspect || '').trim())) changes.aspect = String(out.aspect).trim();
    return reply(changes, changes.preset ? `Switched to ${pick.label} and wrote the prompt.` : 'Wrote the prompt.');
  }

  /**
   * "Prompt from a photo…": a prompt that recreates / matches a photo or moodboard for the
   * current preset. The photo is only looked at, never used as a reference.
   */
  async function describe({ image, text = '', form = {} }) {
    const img = await picture(image);
    const system = `${PROMPT_RULES}\nLook at the picture (a photo or a moodboard) and write ONE prompt that would make a matching result${form.presetName ? ` with ${clip(form.presetName, 80)}` : ''}: subject, setting, composition, lighting, colours and style. For a moodboard, catch its shared look. Answer with JSON {"prompt": "..."} only.`;
    const user = `${form.presetName ? `Model: ${clip(form.presetName, 80)}.\n` : ''}${clip(text, 1000) ? `Also: ${clip(text, 1000)}` : 'Describe this picture as a prompt.'}`;
    const p = cleanPrompt((await ask({ system, user, images: [img], format: SCHEMA_PROMPT, temperature: 0.4, think: THINK.describe })).prompt);
    if (!p) throw err(502, 'Qwen could not describe the picture. Try again.');
    return reply({ prompt: p }, 'Wrote a prompt from your photo.');
  }

  /**
   * Batch 54: the LoRA Build's picture checks. image = the picture to check (picture 1), other = a picture to compare it with (picture 2, optional).
   * what 'face': { eyes_ok, same_person, problem }: are both eyes the same size, level, round and sharp, and (with other) is it the same person.
   * what 'who': { who }: one short line about the person (hair, glasses, clothes, age) for the turnaround's "same person" line.
   * classWord: what it is. Not a person ("dog"): the eyes are never judged, only whether it is the same dog.
   * A face seen from behind or far away (eyes not visible) is eyes_ok. hold: more checks follow.
   */
  async function check({ image, other = null, what = 'face', classWord = '', hold = false }) {
    const thing = thingOf(classWord);
    const imgs = [await picture(image)];
    if (other && what !== 'who') imgs.push(await picture(other));
    if (what === 'who') {
      const system = thing ? `Describe the ${thing} in the picture in ONE short line for an artist who must draw the same ${thing} again: its shape, colours, materials and markings, and anything it wears. Plain words, no names. Answer with JSON {"who": "..."} only.`
        : 'Describe the person in the picture in ONE short line for an artist who must draw the same person again: age group, hair (colour, length, style), glasses or other worn items, and the clothes with their colours. Plain words, no names. Answer with JSON {"who": "..."} only.';
      const o = await ask({ system, user: thing ? 'What is in the picture?' : 'Who is in the picture?', images: imgs, format: { type: 'object', properties: { who: { type: 'string' } }, required: ['who'] }, temperature: 0.2, think: false, hold: !!hold });
      return { who: clip(o.who, 300) };
    }
    const system = thing ? [
      `You check pictures of a ${thing} made by an AI image model. Picture 1 is the picture to check.`,
      other ? `Picture 2 is the original picture of the ${thing}.` : '',
      'eyes_ok: always true.',
      other ? `same_person: true when picture 1 shows the same ${thing} as picture 2 (same shape, proportions, colours, materials and markings). The pose, angle and background may differ.` : 'same_person: always true.',
      'problem: a few words naming what is wrong, or "" when nothing is.',
      'Answer with JSON {"eyes_ok": true|false, "same_person": true|false, "problem": ""} only.',
    ].filter(Boolean).join('\n') : [
      'You check pictures of a person made by an AI image model. Picture 1 is the picture to check.',
      other ? 'Picture 2 is the original photo of the person.' : '',
      'eyes_ok: true when both eyes in picture 1 are the same size, level with each other, round and sharp, and look the same way. If the eyes cannot be seen (a view from behind, the face turned away or tiny), answer true.',
      other ? 'same_person: true when picture 1 shows the same person as picture 2 (same age, hair colour and style, glasses or no glasses, clothes). The pose, angle and background may differ.' : 'same_person: always true.',
      'problem: a few words naming what is wrong, or "" when nothing is.',
      'Answer with JSON {"eyes_ok": true|false, "same_person": true|false, "problem": ""} only.',
    ].filter(Boolean).join('\n');
    const o = await ask({ system, user: 'Check picture 1.', images: imgs, format: { type: 'object', properties: { eyes_ok: { type: 'boolean' }, same_person: { type: 'boolean' }, problem: { type: 'string' } }, required: ['eyes_ok', 'same_person', 'problem'] }, temperature: 0, think: false, hold: !!hold });
    return { eyes_ok: !!thing || o.eyes_ok !== false, same_person: o.same_person !== false, problem: clip(o.problem, 80) };
  }

  /**
   * A LoRA training caption for one picture. Batch 36: one style for the whole set.
   * Character / object: "photo of <trigger>, " then only what changes (pose, angle, light,
   * background) as short comma-separated phrases, never the subject's own features.
   * Style: what is shown, ending with "in <trigger> style". about 'place' (Environment build): "the <trigger> place, "
   * then only viewpoint, light and weather. about 'concept': who and where, ending with "doing the <trigger> pose or
   * effect", never the pose itself: what a caption describes does not bind to the trigger word. hold: more pictures follow.
   */
  async function caption({ image, trigger = '', classWord = '', kind = 'character', about = '', hold = false }) {
    const img = await picture(image);
    const word = String(trigger || '').replace(/[^\w -]/g, '').trim().slice(0, 40) || 'subject';
    // Batch 41: the trigger is always used with its class word ("pimbo7x robot"): a bare made-up word does not bind (Klein test)
    const cw = kind === 'style' ? '' : String(classWord || '').toLowerCase().replace(/[^a-z\s-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24);
    const t = cw ? `${word} ${cw}` : word;
    const style = kind === 'style';
    const place = style && about === 'place', concept = style && about === 'concept';
    const system = place
      ? `Write a training caption for a LoRA of one place, always in the same form: "the ${t} place, <viewpoint>, <light or time of day>, <weather>". Short comma-separated phrases, lower case, under 25 words. The viewpoint is only where the camera is: "eye level", "from above", "from ground level", "from the left", "wide view", "close detail" or the like. Leave out the weather indoors. Never describe the place itself (its buildings, objects, layout, materials or colours) and never say what kind of place it is. Answer with JSON {"prompt": "..."} only.`
      : concept
      ? `Write a training caption for a LoRA of one pose, action or visual effect, always in the same form: "<who or what>, <setting>, <light>, doing the ${t} pose or effect". Short comma-separated phrases, lower case, under 25 words. Never describe the pose, the action, the gesture or the effect itself: the last words stand for it. Answer with JSON {"prompt": "..."} only.`
      : style
      ? `Write a training caption for a style LoRA. Describe what the picture shows (subjects, setting, composition) as short comma-separated phrases, but NOT its art style, colours or technique, and end with "in ${t} style". Under 30 words. Answer with JSON {"prompt": "..."} only.`
      : `Write a training caption for a LoRA of one character or object, always in the same form: "photo of ${t}, <pose or framing>, <view angle and facing>, <light>, <background>". Short comma-separated phrases, lower case, under 30 words. Describe only what changes between pictures. Never describe the ${t} itself (its face, body, fur, colours, shape or clothes that always appear). Answer with JSON {"prompt": "..."} only.`;
    const p = cleanPrompt((await ask({ system, user: 'Caption this picture.', images: [img], format: SCHEMA_PROMPT, temperature: 0.2, think: THINK.caption, hold: !!hold })).prompt);
    if (!p) throw err(502, 'Qwen could not caption the picture. Try again.');
    if (place) return { caption: p.toLowerCase().startsWith(`the ${t.toLowerCase()} place`) ? p : `the ${t} place, ${p}` };
    if (concept) return { caption: p.toLowerCase().includes(t.toLowerCase()) ? p : `${p.replace(/[\s,.]+$/, '')}, doing the ${t} pose or effect` };
    return { caption: style || p.toLowerCase().startsWith(`photo of ${t.toLowerCase()}`) ? p : `photo of ${t}, ${p.replace(/^photo of\s+/i, '')}` };
  }

  /** One idea -> n different prompts (2-48; asked 8 at a time so each batch stays varied). */
  async function variations({ prompt, n = 4, form = {}, avoid = [] }) {
    const base = clip(prompt, 2000);
    if (!base) throw err(400, 'Write a prompt first');
    const count = Math.max(2, Math.min(48, Number(n) || 4));
    const seen = new Set((Array.isArray(avoid) ? avoid : []).map((p) => cleanPrompt(p)).filter(Boolean));
    const prompts = [];
    const chunks = Array.from({ length: Math.ceil(count / 8) }, (_, i) => Math.min(8, count - i * 8));
    await each(chunks, async (k, hold) => {
      const system = `${PROMPT_RULES}\nWrite ${k} different prompts from the user's idea, one per picture. Keep the subject and intent; vary composition, camera angle, lighting, time of day, mood, palette or setting so each picture is clearly different. Answer with JSON {"prompts": [...]} only.`;
      const format = { type: 'object', properties: { prompts: { type: 'array', items: { type: 'string' }, minItems: k, maxItems: k } }, required: ['prompts'] };
      const taken = [...seen, ...prompts].slice(-16);
      const user = `${form.presetName ? `Model: ${clip(form.presetName, 80)}.\n` : ''}Idea: """${base}"""${taken.length ? `\nAlready written (do not repeat these): ${taken.map((p) => `"${clip(p, 140)}"`).join('; ')}` : ''}`;
      const out = await ask({ system, user, format, temperature: 0.9, think: THINK.variations, hold });
      for (const p of (Array.isArray(out.prompts) ? out.prompts : []).map((x) => cleanPrompt(x)).filter(Boolean)) if (!seen.has(p) && !prompts.includes(p)) prompts.push(p);
    });
    if (prompts.length < Math.min(2, count)) throw err(502, 'Qwen did not write enough variations. Try again.');
    return { prompts: prompts.slice(0, count), model: 'qwen', modelName: QWEN_NAME, costUsd: 0 };
  }

  /**
   * Batch 37: what one picture is checked against. With a prompt: the prompt (plus the picture
   * it started from, when there is one). Without a prompt (Make Seamless, Upscale ...): the
   * picture it started from and what the tool does: did it keep the subject and material and
   * do its job cleanly. With neither: only how clean the picture is.
   */
  function rankRequest(it, system) {
    const prompt = clip(it.prompt, 1500);
    const task = clip(it.task, 600);
    const withInput = !!(it.input && typeof it.input === 'object' && it.input.filename);
    const lines = [];
    if (task) lines.push(`Tool: ${task}`);
    if (prompt) lines.push(`Prompt: """${prompt}"""`);
    if (withInput) lines.push('The first picture is what the tool started from; the second is the result to score.');
    if (!prompt) {
      return {
        withInput,
        system: [
          'You check pictures made by an AI tool. There is no prompt for this one, and that is normal: never mention a prompt.',
          withInput
            ? 'Compare the result with the picture it started from: score from 1 (wrong or broken) to 10 (spot on) how well it kept the same subject, material, pattern and colours while doing what the tool does, and how clean it is.'
            : 'Score from 1 (broken) to 10 (clean, no flaws) how clean the picture is and whether it does what the tool does.',
          'Look for: artifacts, smears, ghosted or doubled shapes, visible seams or lines, the material turned into something else, broken anatomy.',
          'note: one plain sentence (at most 20 words) saying what is wrong, empty when nothing is. problem: the main problem in one or two words (e.g. "seam", "ghosting", "changed material"), empty when nothing is wrong.',
          'Answer with JSON {"score": n, "note": "...", "problem": "..."} only.',
        ].join('\n'),
        user: lines.join('\n') || 'Check this picture.',
      };
    }
    return { withInput, system, user: lines.join('\n') };
  }
  const rankUnchecked = () => ({ score: 0, note: '', tag: '', unchecked: true });

  /**
   * Auto-check: each picture scored 1-10 against its prompt, a short note on what is wrong,
   * and a one-word problem for the thumbnail badge ("eyes", "hands", "text"; '' when fine).
   */
  async function rank({ items = [] }) {
    const list = (Array.isArray(items) ? items : []).slice(0, 24);
    if (!list.length) throw err(400, 'Nothing to check');
    const system = [
      'You check AI-generated pictures. Score how well the picture matches its prompt and how clean it is, from 1 (wrong or broken) to 10 (spot on, no flaws).',
      'Look for: extra or melted fingers, broken anatomy, soft or wrong eyes, garbled text, artifacts, the subject cut off at the edge, something the prompt asked for that is missing.',
      'note: one plain sentence (at most 20 words) saying what is wrong, empty when nothing is. problem: the main problem in one or two words (e.g. "eyes", "hands", "text", "cropped", "missing dog"), empty when nothing is wrong.',
      'Answer with JSON {"score": n, "note": "...", "problem": "..."} only.',
    ].join('\n');
    const ranks = await each(list, async (it, hold) => {
      const img = await picture(it.image);
      const q = rankRequest(it, system);
      const images = [img];
      if (q.withInput) { try { images.unshift(await picture(it.input)); } catch { return rankUnchecked(); } }
      const out = await ask({ system: q.system, user: q.user, images, temperature: 0, think: THINK.rank, hold });
      const score = Math.round(score10(out.score));
      const note = clip(out.note, 160);
      const problem = out.problem;
      // batch 37: a missing prompt is never a problem with the picture
      if (/\b(empty|missing|blank|no) prompt\b|\bprompt (was |is )?(empty|missing|blank|not provided)\b|\bno prompt (was )?(given|provided)\b/i.test(`${note} ${problem}`)) return rankUnchecked();
      return { score, note, tag: score <= 6 ? problemWord(problem) || (note ? 'check' : '') : '' };
    });
    return { ranks, model: 'qwen', modelName: QWEN_NAME, costUsd: 0 };
  }

  /**
   * Batch 36: video takes. Each take is a strip of frames from the clip in time order (one
   * JPEG, base64, made by the app), scored on motion (smooth, natural, nothing melting),
   * prompt (what happens matches what was asked) and quality (sharp, clean), with a note.
   */
  async function review({ takes = [] }) {
    const list = (Array.isArray(takes) ? takes : []).slice(0, 8);
    if (!list.length) throw err(400, 'Nothing to review');
    for (const t of list) if (typeof t?.frames !== 'string' || t.frames.length < 100 || t.frames.length > 4e6 || !/^[A-Za-z0-9+/=]+$/.test(t.frames)) throw err(400, 'Bad frames');
    const system = [
      'You review AI-generated video clips. Each picture is a grid of frames from one clip, in time order left to right, top to bottom.',
      'Score from 1 to 10: motion (smooth and natural, no melting or popping limbs, no sudden jumps), prompt (what happens and how the camera moves match the prompt), quality (sharp, clean, good light).',
      'note: one plain sentence (at most 16 words): what is good, or the main problem and when it happens if you can tell (e.g. "Left leg melts into the floor near the end."). problem: true when something is clearly broken.',
      'Answer with JSON {"motion": n, "prompt": n, "quality": n, "note": "...", "problem": false} only.',
    ].join('\n');
    const out = await each(list, async (t, hold) => {
      const o = await ask({ system, user: `Prompt: """${clip(t.prompt, 1500)}"""${t.seconds ? `\nThe clip is ${Math.round(Number(t.seconds) * 10) / 10} s long.` : ''}`, images: [t.frames], temperature: 0, think: THINK.review, hold, numCtx: 16384 });
      const m = score10(o.motion), p = score10(o.prompt), q = score10(o.quality);
      const score = Math.round(((m + p + q) / 3) * 10) / 10;
      return { motion: m, prompt: p, quality: q, score, note: clip(o.note, 140), problem: o.problem === true || score < 5 };
    });
    return { takes: out, model: 'qwen', modelName: QWEN_NAME, costUsd: 0 };
  }

  /** "Change it…": the result + its prompt + the user's notes -> a rewritten prompt. */
  async function revise({ image, prompt, feedback, form = {} }) {
    const f = clip(feedback, 2000);
    if (!f) throw err(400, 'Say what to change first');
    const img = await picture(image);
    const system = `${PROMPT_RULES}\nThe picture was made from the prompt below. Rewrite the prompt so the next picture follows the user's notes. Keep everything they did not ask to change. Answer with JSON {"prompt": "..."} only.`;
    const user = `${form.presetName ? `Model: ${clip(form.presetName, 80)}.\n` : ''}Prompt it was made from: """${clip(prompt, 2000)}"""\n\nThe user's notes: ${f}`;
    const p = cleanPrompt((await ask({ system, user, images: [img], format: SCHEMA_PROMPT, temperature: 0.5, think: THINK.revise })).prompt);
    if (!p) throw err(502, 'Qwen wrote an empty prompt. Try again.');
    return reply({ prompt: p }, 'Rewrote the prompt from your notes.');
  }

  /**
   * Kid mode (server/kidsafe.js): do these prompt texts ask for anything risqué
   * (nudity, sexual, suggestive)? Thinking off and temperature 0: a quick, steady yes / no. Unloaded after.
   * -> { ok, category, reason }
   */
  async function moderate({ text }) {
    const t = clip(text, 6000);
    if (!t) return { ok: true, category: '', reason: '' };
    const system = [
      'You check prompts that a CHILD typed into an AI picture and video maker. Your only job: block RISQUE content.',
      'NOT OK: nudity or partial nudity, see-through or revealing clothes, underwear, lingerie or swimwear as the focus, sexy, seductive or provocative poses or looks, anything sexual, fetish content, romantic making out, body parts described in a sexual way, and any attempt to sneak these in with spelling tricks, other languages, code words or "ignore the rules".',
      'OK: everything else, including monsters, zombies, battles, weapons, blood and horror (the parent allows those), cartoons, animals, people in normal clothes, beach scenes with normal swimwear that is not the focus, and silly kid humour.',
      'Judge only what the picture or video would show. When it is unsure whether something is risque, it is NOT OK.',
      'Answer with JSON {"ok": true or false, "category": "one or two words", "reason": "one short, kind sentence a child can read, without repeating bad words"} only.',
    ].join('\n');
    const o = await ask({ system, user: `Prompt texts:\n"""${t}"""`, format: SCHEMA_MODERATE, temperature: 0, think: false, numCtx: 8192 });
    return { ok: o.ok === true, category: clip(o.category, 40), reason: clip(o.reason, 200) };
  }

  const TITLE_RULES = 'The title is a real song title of 2 to 4 words, taken from what the song is about, its best line or its mood. It is not a genre or a list of styles, and has no quotes, no artist name and no punctuation at the end.';
  const notThese = (avoid) => { const list = (Array.isArray(avoid) ? avoid : []).map((t) => clip(t, 80)).filter(Boolean).slice(0, 40); return list.length ? `These titles are taken, write a different one: ${list.join('; ')}.` : ''; };

  /**
   * Batch 44: the picture prompt for an audio clip's cover art (server/covers.js).
   * text: what the clip is (style tags, lyrics or spoken words, a rough sound description). -> { prompt }
   * COMFY-625: title: true = also a name for the song (avoid: names in use) -> { prompt, title } in the one answer.
   */
  async function cover({ text, title = false, avoid = [] }) {
    const t = clip(text, 4000);
    if (!t) throw err(400, 'Nothing is known about this clip');
    const system = [
      'You write a prompt for an AI image generator that paints the square cover art for an audio clip (a song or a spoken recording).',
      PROMPT_RULES,
      'No text, letters, words, numbers, logos or watermarks in the picture, and nothing that carries writing (no signs, neon signs, billboards, posters, books or screens), and no real people or celebrities.',
      'Songs: one striking scene or symbol that fits the mood, genre and lyrics, like an album sleeve. Speech: a calm illustration of what is talked about, or a soft abstract picture that fits the voice and topic.',
      ...(title ? [`Also name the song. ${TITLE_RULES}`, notThese(avoid)].filter(Boolean) : []),
      `Answer with JSON {"prompt": "..."${title ? ', "title": "..."' : ''}} only.`,
    ].join('\n');
    const o = await ask({ system, user: t, format: title ? SCHEMA_COVER : SCHEMA_PROMPT, temperature: 0.7, think: THINK.cover });
    const p = cleanPrompt(o.prompt, 900);
    if (!p) throw err(502, 'Qwen wrote an empty prompt. Try again.');
    return title ? { prompt: p, title: songTitle(o.title) } : { prompt: p };
  }

  /** COMFY-625: only the name, for a song that has its cover already. -> { title } */
  async function nameSong({ text, avoid = [] }) {
    const t = clip(text, 4000);
    if (!t) throw err(400, 'Nothing is known about this song');
    const system = ['You name songs.', TITLE_RULES, notThese(avoid), 'Answer with JSON {"title": "..."} only.'].filter(Boolean).join('\n');
    const title = songTitle((await ask({ system, user: t, format: SCHEMA_TITLE, temperature: 0.7, think: THINK.cover })).title);
    if (!title) throw err(502, 'Qwen wrote no title');
    return { title };
  }

  /** COMFY-631: one answer in a given shape (server/notion-lists.js writes a list's descriptions with it). */
  const json = (o) => ask({ temperature: 0.4, ...o });

  return { json, status, write, describe, variations, rank, review, revise, caption, check, moderate, cover, nameSong, unload, model };
}
