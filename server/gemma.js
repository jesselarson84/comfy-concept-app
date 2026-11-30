// gemma.js - batch 23: Gemma 3 12B (local, in Ollama) as a free prompt helper.
// -----------------------------------------------------------------------------
// What it does (each one a short, one-shot request; nothing is ever queued here):
//   write       Write prompt / Talk prompt on Gemma: the prompt (or the negative
//               prompt) from what you said, and nothing else
//   describe    a prompt written from a reference picture ("Prompt from reference")
//   variations  N different prompts from one idea, one per picture of a batch
//   rank        each finished picture scored against its prompt (Pick best)
//   revise      "Change it…": a result + your notes -> a rewritten prompt
// The History tagger (server/tagger.js) uses the same model for captions and tags.
//
// GPU sharing: Gemma 12B needs about 8 GB. While ComfyUI is generating it runs only
// when at least GEMMA_FREE_MB of VRAM is free (batch 25, a 16 GB RTX 5080 next to
// a small model); otherwise the request gets a 409 "wait for the run". It is loaded
// with a short keep_alive, and the memory profile unloads it before a ComfyUI job
// that needs the room (server/memory.js -> ollama.unloadAll, keep_alive 0).
//
//   GET  /api/gemma           { available, model, reason? }
//   POST /api/gemma/<task>    see the functions below
// -----------------------------------------------------------------------------

export const GEMMA_NAME = 'Gemma 3 12B';
/** Free VRAM Gemma 12B needs to run next to a ComfyUI job (8 GB + room for the picture). */
export const GEMMA_FREE_MB = 9000;
const err = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const clip = (s, n) => String(s ?? '').trim().slice(0, n);

const PROMPT_RULES = [
  'Write prompts for an AI image generator (Z-Image, FLUX, Qwen-Image): natural, concrete, visual sentences.',
  'Describe subject, setting, composition, lighting, colour and style. No lists, no hashtags, no quality-tag spam, no camera brands.',
  'Keep what the user asked for. Do not add text, logos or people they did not ask for.',
].join('\n');

const SCHEMA_PROMPT = { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'] };

/** A model answer -> object (tolerates ```json fences and prose around the JSON). */
export function parseJson(text) {
  const s = String(text || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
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

export function createGemma({ getOllamaUrl, getComfyUrl, model = 'gemma3:12b', keepAlive = '2m', freeVramMB = async () => null, fetchImpl = fetch, log = () => {} }) {
  async function status() {
    try {
      const r = await fetchImpl(getOllamaUrl() + '/api/tags', { signal: AbortSignal.timeout(3000) });
      const names = ((await r.json()).models || []).map((m) => m.name || m.model);
      const ok = names.some((n) => n === model || n === `${model}:latest`);
      return { available: ok, model, name: GEMMA_NAME, ...(ok ? {} : { reason: `${model} is not installed in Ollama (ollama pull ${model})` }) };
    } catch {
      return { available: false, model, name: GEMMA_NAME, reason: 'Ollama is not running on the PC' };
    }
  }

  /** While ComfyUI is generating, only when there is room for Gemma on the GPU. */
  async function guard() {
    let q;
    try { q = await (await fetchImpl(getComfyUrl() + '/queue', { signal: AbortSignal.timeout(3000) })).json(); } catch { return; } // ComfyUI off: nothing to share with
    if ((q.queue_running?.length || 0) + (q.queue_pending?.length || 0) === 0) return;
    const loaded = await gemmaLoaded();
    const free = await freeVramMB().catch(() => null);
    if (loaded || (free !== null && free >= GEMMA_FREE_MB)) return; // batch 25: it fits next to this job
    throw err(409, 'ComfyUI is generating and the GPU is full. Gemma runs when the run is done.', { code: 'busy' });
  }
  /** Gemma already in VRAM (it then costs nothing extra). */
  async function gemmaLoaded() {
    try { return ((await (await fetchImpl(getOllamaUrl() + '/api/ps', { signal: AbortSignal.timeout(2000) })).json()).models || []).some((m) => (m.name || m.model) === model); } catch { return false; }
  }

  /** A picture from ComfyUI (/view) as base64 for the model. */
  async function picture(img) {
    if (!img || typeof img !== 'object' || !img.filename || /[\\/]|\.\./.test(String(img.filename)) || /\.\.|:/.test(String(img.subfolder || ''))) throw err(400, 'Bad picture');
    const type = ['output', 'input', 'temp'].includes(img.type) ? img.type : 'output';
    const q = new URLSearchParams({ filename: img.filename, subfolder: img.subfolder || '', type });
    const r = await fetchImpl(`${getComfyUrl()}/view?${q}`, { signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw err(404, `Could not load ${img.filename} from ComfyUI (${r.status})`);
    return Buffer.from(await r.arrayBuffer()).toString('base64');
  }

  /** One chat request with a JSON schema. -> parsed object */
  async function ask({ system, user, images = [], format, temperature = 0.7 }) {
    await guard();
    let r;
    try {
      r = await fetchImpl(getOllamaUrl() + '/api/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(180000),
        body: JSON.stringify({
          model, stream: false, keep_alive: keepAlive, format, options: { temperature },
          messages: [{ role: 'system', content: system }, { role: 'user', content: user, ...(images.length ? { images } : {}) }],
        }),
      });
    } catch (e) { throw err(503, 'Ollama is not answering on the PC. Is it running?'); }
    if (!r.ok) { const t = await r.text().catch(() => ''); log('gemma:', r.status, t.slice(0, 200)); throw err(502, `Gemma failed (${r.status}): ${t.slice(0, 160)}`); }
    const out = parseJson((await r.json()).message?.content);
    if (!out) throw err(502, 'Gemma gave no usable answer. Try again.');
    return out;
  }

  const formLine = (form = {}) => [form.presetName ? `Model: ${clip(form.presetName, 80)}.` : '', form.prompt ? `Current prompt: """${clip(form.prompt, 2000)}"""` : 'The prompt box is empty.'].filter(Boolean).join('\n');
  const reply = (field, prompt, what) => ({ reply: what, actions: [{ type: 'form', changes: { [field]: prompt } }], model: 'gemma', modelName: GEMMA_NAME, costUsd: 0 });

  /** Write prompt / Talk prompt on Gemma: the prompt or the negative prompt only. */
  async function write({ field = 'prompt', text, form = {} }) {
    const t = clip(text, 4000);
    if (!t) throw err(400, 'Say what you want first');
    const negative = field === 'negative';
    const system = negative
      ? 'You write the NEGATIVE prompt for an AI image generator: a short comma-separated list of things to keep out of the picture. Answer with JSON {"prompt": "..."} only.'
      : `${PROMPT_RULES}\nWrite ONE prompt from what the user says. If there is a current prompt and the user asks for a change, rewrite it with the change. Answer with JSON {"prompt": "..."} only.`;
    const user = `${formLine(form)}${negative && form.negative ? `\nCurrent negative prompt: """${clip(form.negative, 1000)}"""` : ''}\n\nThe user says: ${t}`;
    const p = cleanPrompt((await ask({ system, user, format: SCHEMA_PROMPT })).prompt, negative ? 1000 : 2000);
    if (!p) throw err(502, 'Gemma wrote an empty prompt. Try again.');
    return reply(negative ? 'negative' : 'prompt', p, negative ? 'Wrote the negative prompt.' : 'Wrote the prompt.');
  }

  /** "Prompt from reference": a prompt that recreates / remixes the picture. */
  async function describe({ image, text = '', form = {} }) {
    const img = await picture(image);
    const system = `${PROMPT_RULES}\nLook at the picture and write ONE prompt that would recreate it: subject, setting, composition, lighting, colours and style. Answer with JSON {"prompt": "..."} only.`;
    const user = `${form.presetName ? `Model: ${clip(form.presetName, 80)}.\n` : ''}${clip(text, 1000) ? `Also: ${clip(text, 1000)}` : 'Describe this picture as a prompt.'}`;
    const p = cleanPrompt((await ask({ system, user, images: [img], format: SCHEMA_PROMPT, temperature: 0.4 })).prompt);
    if (!p) throw err(502, 'Gemma could not describe the picture. Try again.');
    return reply('prompt', p, 'Wrote a prompt from your reference.');
  }

  /**
   * Batch 29: a training caption for one picture of a LoRA set. Character / object: what
   * changes between pictures (pose, clothes, setting, light), not what the LoRA should learn,
   * starting with the trigger word. Style: what is shown, ending with "in <trigger> style".
   */
  async function caption({ image, trigger = '', kind = 'character' }) {
    const img = await picture(image);
    const t = String(trigger || '').replace(/[^\w -]/g, '').trim().slice(0, 40) || 'subject';
    const style = kind === 'style';
    const system = style
      ? `Write a training caption for a style LoRA. Describe what the picture shows (subjects, setting, composition) in one plain sentence, but NOT its art style, colours or technique, and end with "in ${t} style". Answer with JSON {"prompt": "..."} only.`
      : `Write a training caption for a LoRA of one character or object. Start with "photo of ${t}". Then, in one plain sentence, describe only what can change between pictures: pose, expression, clothes, setting, framing and light. Do not describe the character's own fixed features (face, body, colours, shape). Answer with JSON {"prompt": "..."} only.`;
    const p = cleanPrompt((await ask({ system, user: 'Caption this picture.', images: [img], format: SCHEMA_PROMPT, temperature: 0.3 })).prompt);
    if (!p) throw err(502, 'Gemma could not caption the picture. Try again.');
    return { caption: p };
  }

  /** One idea -> n different prompts (one per picture of the batch). */
  async function variations({ prompt, n = 4, form = {} }) {
    const base = clip(prompt, 2000);
    if (!base) throw err(400, 'Write a prompt first');
    const count = Math.max(2, Math.min(8, Number(n) || 4));
    const system = `${PROMPT_RULES}\nWrite ${count} different prompts from the user's idea, one per picture. Keep the subject and intent; vary composition, camera angle, lighting, mood, palette or setting so each picture is clearly different. Answer with JSON {"prompts": [...]} only.`;
    const format = { type: 'object', properties: { prompts: { type: 'array', items: { type: 'string' }, minItems: count, maxItems: count } }, required: ['prompts'] };
    const out = await ask({ system, user: `${form.presetName ? `Model: ${clip(form.presetName, 80)}.\n` : ''}Idea: """${base}"""`, format, temperature: 0.9 });
    const prompts = [...new Set((Array.isArray(out.prompts) ? out.prompts : []).map((p) => cleanPrompt(p)).filter(Boolean))].slice(0, count);
    if (prompts.length < 2) throw err(502, 'Gemma did not write enough variations. Try again.');
    return { prompts, model: 'gemma', modelName: GEMMA_NAME, costUsd: 0 };
  }

  /** Pick best: each picture scored 1-10 against its prompt, with a short note on problems. */
  async function rank({ items = [] }) {
    const list = (Array.isArray(items) ? items : []).slice(0, 20);
    if (list.length < 2) throw err(400, 'Need at least two pictures');
    const system = 'You judge AI-generated pictures. Score how well the picture matches its prompt and how clean it is, from 1 (wrong or broken) to 10 (spot on, no flaws). Note obvious problems: extra or melted fingers, broken anatomy, garbled text, artifacts, missing subject. Answer with JSON {"score": n, "note": "..."} only; the note is at most 12 words, empty when there is nothing wrong.';
    const format = { type: 'object', properties: { score: { type: 'integer' }, note: { type: 'string' } }, required: ['score', 'note'] };
    const ranks = [];
    for (const it of list) {
      const img = await picture(it.image);
      const out = await ask({ system, user: `Prompt: """${clip(it.prompt, 1500)}"""`, images: [img], format, temperature: 0 });
      ranks.push({ score: Math.max(1, Math.min(10, Math.round(Number(out.score) || 1))), note: clip(out.note, 120) });
    }
    return { ranks, model: 'gemma', modelName: GEMMA_NAME, costUsd: 0 };
  }

  /** "Change it…": the result + its prompt + the user's notes -> a rewritten prompt. */
  async function revise({ image, prompt, feedback, form = {} }) {
    const f = clip(feedback, 2000);
    if (!f) throw err(400, 'Say what to change first');
    const img = await picture(image);
    const system = `${PROMPT_RULES}\nThe picture was made from the prompt below. Rewrite the prompt so the next picture follows the user's notes. Keep everything they did not ask to change. Answer with JSON {"prompt": "..."} only.`;
    const user = `${form.presetName ? `Model: ${clip(form.presetName, 80)}.\n` : ''}Prompt it was made from: """${clip(prompt, 2000)}"""\n\nThe user's notes: ${f}`;
    const p = cleanPrompt((await ask({ system, user, images: [img], format: SCHEMA_PROMPT, temperature: 0.5 })).prompt);
    if (!p) throw err(502, 'Gemma wrote an empty prompt. Try again.');
    return reply('prompt', p, 'Rewrote the prompt from your notes.');
  }

  return { status, write, describe, variations, rank, revise, caption, model };
}
