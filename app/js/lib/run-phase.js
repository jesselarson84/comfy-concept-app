// run-phase.js - is a job still being made, or is ComfyUI only finishing it? No DOM here
// (the app and server/pc-sync.js both use it).
// ComfyUI's percentage is the sampler's. After its last step comes the decode (for a song that
// is a few minutes) which reports nothing, so a tile sat at 100% long before it was done.
// The nodes that need every sampler's result are the finishing ones: while one of
// them runs, the tile says "finishing…" with a moving bar.

const SAMPLER = /^(KSampler|KSamplerAdvanced|SamplerCustom|SamplerCustomAdvanced)$/;

/** Ids of the nodes of an API-format graph that come after every sampler ([] = no sampler in it). */
export function finishingNodes(graph) {
  const nodes = graph && typeof graph === 'object' ? graph : {};
  const samplers = Object.keys(nodes).filter((id) => SAMPLER.test(nodes[id]?.class_type || ''));
  if (!samplers.length) return [];
  const seen = new Map(); // node id -> the samplers above it
  const above = (id) => {
    if (seen.has(id)) return seen.get(id);
    const found = new Set();
    seen.set(id, found); // set first: a loop in a broken graph ends here
    for (const v of Object.values(nodes[id]?.inputs || {})) {
      if (!Array.isArray(v) || !nodes[v[0]]) continue;
      const from = String(v[0]);
      if (samplers.includes(from)) found.add(from);
      for (const s of above(from)) found.add(s);
    }
    return found;
  };
  return Object.keys(nodes).filter((id) => above(id).size === samplers.length);
}

/** node: the one that runs now; ids: finishingNodes(graph); progress: 0..1 of the last step count. */
export const isFinishing = (node, ids, progress = 0) => !!node && (ids?.length ? ids.includes(String(node)) : progress >= 1);

// An ACE-Step song is made in two stages that each count 0 to 100%: the text node writes the song, then the
// sampler renders the sound. Shown as one bar: on the PC writing took 78% of the time of a 1 minute song and 84% of a 4 minute one.
// MiniMax Music 3 works the same way: about 28 s of writing, then 18 s of sound.
const WRITERS = [[/^TextEncodeAceStepAudio/, 0.8], [/^MiniMaxMusic3TextEncode$/, 0.6]]; // [node, its share of the bar]

/** (node, step 0..1) -> the percentage of the whole run, 0..1; null for a node that says nothing about it. */
export function wholeRun(graph) {
  const nodes = graph && typeof graph === 'object' ? graph : {};
  const of = (re) => Object.keys(nodes).filter((id) => re.test(nodes[id]?.class_type || ''));
  const samplers = of(SAMPLER);
  const [re, share] = WRITERS.find(([r]) => of(r).length) || [];
  const writers = re ? of(re).filter((id) => nodes[id].inputs?.generate_audio_codes !== false) : [];
  if (!samplers.length || !writers.length) return (node, step) => step;
  return (node, step) => {
    if (step === null || step === undefined) return null;
    if (writers.includes(String(node))) return step * share;
    return samplers.includes(String(node)) ? share + step * (1 - share) : null;
  };
}
