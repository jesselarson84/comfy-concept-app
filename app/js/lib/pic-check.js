// pic-check.js - batch 54: cheap checks on a made picture, done in the browser on a small copy of it.
//   cornerGrey   is the background a neutral grey? (the clean start must be: the corners of the picture are sampled)
//   sharpness    how crisp is it? (variance of the Laplacian of the brightness: a soft picture scores low)
// Pure functions on { data, width, height } (what canvas getImageData returns), so the tests run them in Node.
// -----------------------------------------------------------------------------

const lum = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

/** Average colour of the four corners (each a patch of `frac` of the width / height, inset a little). */
export function cornerColour({ data, width, height }, frac = 0.08) {
  const pw = Math.max(2, Math.round(width * frac)), ph = Math.max(2, Math.round(height * frac));
  const inx = Math.round(width * 0.02), iny = Math.round(height * 0.02);
  const xs = [inx, width - inx - pw], ys = [iny, height - iny - ph];
  let r = 0, g = 0, b = 0, n = 0;
  for (const y0 of ys) for (const x0 of xs) {
    for (let y = y0; y < y0 + ph; y++) for (let x = x0; x < x0 + pw; x++) { const i = (y * width + x) * 4; r += data[i]; g += data[i + 1]; b += data[i + 2]; n++; }
  }
  return n ? { r: r / n, g: g / n, b: b / n } : { r: 0, g: 0, b: 0 };
}

/** Is the background a neutral grey? R, G and B within `spread` of each other and the brightness in lo..hi. */
export function cornerGrey(img, { spread = 12, lo = 100, hi = 150 } = {}) {
  const c = cornerColour(img), l = lum(c.r, c.g, c.b), s = Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b);
  const warm = c.r - c.b > spread * 0.75;
  return { ...c, lum: l, spread: s, ok: s <= spread && l >= lo && l <= hi, warm, reason: s > spread ? (warm ? 'warm' : 'tinted') : l < lo ? 'too dark' : l > hi ? 'too light' : '' };
}

/** Variance of the Laplacian of the brightness (4-neighbour). Higher = crisper. */
export function sharpness({ data, width, height }) {
  const L = new Float32Array(width * height);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) L[p] = lum(data[i], data[i + 1], data[i + 2]);
  let sum = 0, sum2 = 0, n = 0;
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const p = y * width + x, v = 4 * L[p] - L[p - 1] - L[p + 1] - L[p - width] - L[p + width];
    sum += v; sum2 += v * v; n++;
  }
  if (!n) return 0;
  const mean = sum / n; return sum2 / n - mean * mean;
}

/** A picture (an <img> URL) -> { data, width, height } scaled so the long side is at most `max`. Browser only. */
export async function pixelsOf(url, max = 512) {
  const img = new Image(); img.crossOrigin = 'anonymous'; img.decoding = 'async';
  img.src = url;
  await img.decode();
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight)), w = Math.max(2, Math.round(img.naturalWidth * k)), h = Math.max(2, Math.round(img.naturalHeight * k));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h);
  return { data: d.data, width: w, height: h };
}

/** A made picture is soft when it is much less crisp than the reference one (both measured the same way). */
export const isSoft = (score, ref, ratio = 0.5) => ref > 0 && score < ref * ratio;
