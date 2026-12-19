// seed.js - seeds for a batch of N jobs.
// Random: each job gets a fresh random seed.
// Locked: job i gets seed+i, so a batch is reproducible and job 0 is exactly
// the locked seed (re-running a favourite reproduces it).
export const MAX_SEED = 2 ** 48; // well inside JS's exact-integer range

export function randomSeed() {
  // crypto.getRandomValues exists in browsers and in Node 22.
  const a = new Uint32Array(2);
  globalThis.crypto.getRandomValues(a);
  return (a[0] * 65536 + (a[1] & 0xffff)) % MAX_SEED;
}

/** Batch 40: a seed ComfyUI accepts: a whole number from 0 to 2^48 (negative -> 0, huge -> the top, 1.5 -> 1). */
export function clampSeed(v) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return Number(v) === Infinity ? MAX_SEED : 0;
  return Math.max(0, Math.min(MAX_SEED, n));
}

/** max: the plain Batch box stays at 20; the variants sheet (up to 48 prompts, one seed each) asks for more (Batch 42). */
export function batchSeeds(count, mode, lockedSeed, max = 20) {
  const n = Math.max(1, Math.min(max, Math.floor(count) || 1));
  if (mode === 'locked') {
    const base = clampSeed(lockedSeed);
    return Array.from({ length: n }, (_, i) => (base + i) % MAX_SEED);
  }
  return Array.from({ length: n }, () => randomSeed());
}
