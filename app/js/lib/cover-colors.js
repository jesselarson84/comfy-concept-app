// cover-colors.js - the colours of the big song player, taken from the song's cover: the
// cover's main hue, made as dark as white text needs. No DOM here, except in colorsOf().

const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
export const luminance = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
/** Contrast of white text on this colour (4.5 = readable at any size). */
export const onWhite = (rgb) => 1.05 / (luminance(rgb) + 0.05);

/** h 0..360, s and l 0..1 -> [r, g, b] */
export function hsl(h, s, l) {
  const f = (n) => { const k = (n + h / 30) % 12; return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
  return [f(0), f(8), f(4)];
}
function toHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2;
  if (!d) return [0, 0, l];
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, d / (1 - Math.abs(2 * l - 1)), l];
}

/** The hue most of the picture has (its colourful pixels count most) and how colourful it is. pixels: RGBA bytes. */
export function mainHue(pixels) {
  const bins = Array.from({ length: 24 }, () => ({ w: 0, x: 0, y: 0, s: 0 }));
  let n = 0;
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    n++;
    const [h, s, l] = toHsl(pixels[i], pixels[i + 1], pixels[i + 2]);
    const w = s * (1 - Math.abs(2 * l - 1)); // near black, near white and gray say little
    if (w < 0.04) continue;
    const b = bins[Math.floor(h / 15) % 24], a = h * Math.PI / 180;
    b.w += w; b.x += Math.cos(a) * w; b.y += Math.sin(a) * w; b.s += Math.min(1, s) * w;
  }
  // neighbours count for half, so a hue on the edge of two bins is not split
  const score = (i) => bins[i].w + (bins[(i + 1) % 24].w + bins[(i + 23) % 24].w) / 2;
  let top = 0;
  for (let i = 1; i < 24; i++) if (score(i) > score(top)) top = i;
  const b = bins[top], all = bins.reduce((t, x) => t + x.w, 0);
  if (!n || all / n < 0.02 || !b.w) return { h: 0, s: 0 };
  return { h: (Math.atan2(b.y, b.x) * 180 / Math.PI + 360) % 360, s: b.s / b.w };
}

/** The lightest shade of this hue on which white text still has this contrast. */
function shade(h, s, contrast) {
  let lo = 0, hi = 1;
  for (let i = 0; i < 16; i++) { const m = (lo + hi) / 2; if (onWhite(hsl(h, s, m)) >= contrast) lo = m; else hi = m; }
  return hsl(h, s, lo);
}

/** { top, mid, end, card } as [r, g, b], from { h, s } (s 0: gray, for a song without a cover). */
export function paletteOf({ h, s }) {
  const sat = s ? Math.min(0.5, Math.max(0.2, s * 0.7)) : 0.04, hue = s ? h : 230;
  return { top: shade(hue, sat, 6), mid: shade(hue, sat, 10), end: shade(hue, sat, 16), card: shade(hue, sat, 5) };
}
export const GRAY = paletteOf({ h: 0, s: 0 });

/** The palette of a loaded <img> (GRAY when its pixels cannot be read). */
export function colorsOf(img) {
  try {
    const c = document.createElement('canvas'); c.width = c.height = 32;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, 32, 32);
    return paletteOf(mainHue(g.getImageData(0, 0, 32, 32).data));
  } catch { return GRAY; }
}
