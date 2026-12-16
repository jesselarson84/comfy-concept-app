// title-draw.js - the one title style, drawn once: the preview and the export use
// the same picture, so what you see is what you get.
export function drawTitles(canvas, titles, [W, H]) {
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  const g = canvas.getContext('2d');
  g.clearRect(0, 0, W, H);
  for (const t of titles) {
    const size = Math.round(Math.min(W, H) * 0.085);
    g.font = `800 ${size}px Inter, system-ui, "Segoe UI", Roboto, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const lines = wrap(g, t.text, W * 0.88), step = size * 1.18, block = step * lines.length;
    const top = t.pos === 'top' ? H * 0.08 : t.pos === 'center' ? (H - block) / 2 : H * 0.92 - block;
    lines.forEach((line, i) => {
      const y = top + step * (i + 0.5);
      g.shadowColor = 'rgba(0,0,0,.65)'; g.shadowBlur = size * 0.3; g.shadowOffsetY = size * 0.06;
      g.lineJoin = 'round'; g.lineWidth = size * 0.09; g.strokeStyle = 'rgba(0,0,0,.55)';
      g.strokeText(line, W / 2, y);
      g.shadowColor = 'transparent';
      g.fillStyle = '#fff';
      g.fillText(line, W / 2, y);
    });
  }
}

function wrap(g, text, max) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (line && g.measureText(next).width > max) { out.push(line); line = word; } else line = next;
    }
    out.push(line);
  }
  return out.slice(0, 5);
}

/** A full-frame transparent PNG of one title, for the export. */
export function titlePng(title, size) {
  const c = document.createElement('canvas');
  drawTitles(c, [title], size);
  return c.toDataURL('image/png');
}
