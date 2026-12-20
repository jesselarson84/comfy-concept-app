// seed.js - seeds for a batch of N jobs.
// Random: each job gets a fresh random seed.
// Locked: job i gets seed+i, so a batch is reproducible and job 0 is exactly
// the locked seed (re-running a favourite reproduces it).
// Batch 43: 2^50, the same limit as the scheduler and Claude (server/scheduler.js,
// server/claude.js), so a big seed from either survives the form. Still exact in JS (2^53).
export const MAX_SEED = 2 ** 50;

export function randomSeed() {
  // crypto.getRandomValues exists in browsers and in Node 22.
  const a = new Uint32Array(2);
  globalThis.crypto.getRandomValues(a);
  return (a[0] * 65536 + (a[1] & 0xffff)) % MAX_SEED;
}

/** Batch 40: a seed ComfyUI accepts: a whole number from 0 to 2^50 (negative -> 0, huge -> the top, 1.5 -> 1). */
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
    // Batch 43: 0..MAX_SEED is MAX_SEED + 1 seeds, so job 0 stays the locked seed even at the very top (it wrapped to 0).
    return Array.from({ length: n }, (_, i) => (base + i) % (MAX_SEED + 1));
  }
  return Array.from({ length: n }, () => randomSeed());
}
