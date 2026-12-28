// thumbs.js - the strip (phone) / grid (tablet) of this session's jobs.
// Pending jobs show a progress bar; finished ones show a thumbnail. Elements
// are reused by item key so progress updates don't flicker.
import { h } from './dom.js';
import { viewUrl, posterUrl } from '../comfy-client.js';
import { fileLabel, fileKind, mainFile, partCount, resultName } from '../lib/outputs.js';

/** modelThumbs (ui/model-thumbs.js): 3D tiles get a rendered preview still. */
export function renderThumbs(container, items, onOpen, modelThumbs) {
  const existing = new Map([...container.children].map((el) => [el.dataset.key, el]));
  const keep = new Set();
  items.forEach((it, i) => {
    keep.add(it.key);
    let el = existing.get(it.key);
    if (!el) {
      el = h('button.thumb', { dataset: { key: it.key }, onclick: () => onOpen(it) },
        h('img', { alt: '', loading: 'lazy' }), h('span.thumb-bar', {}, h('span.thumb-fill')), h('span.thumb-label'));
    }
    // Batch 42: toggle, never reassign className: model-thumbs.js adds is-3d / is-video / ph-* / has-still to the tile.
    setStatusClasses(el, it);
    el.title = it.error || (it.rank?.note ? `${it.rank.score}/10 · ${it.rank.note}` : '') || (it.review?.note || ''); // batch 33: no prompt tooltip (it popped up on long-press)
    // batch 36: Qwen's auto-check marks the best picture and flags the ones with a problem (Keep hides
    // the flag); a video take Qwen reviewed shows its score (best blue, problem amber)
    const flag = !!(it.rank?.flag && !it.rank.kept) || !!(it.review?.problem && !it.review.best);
    el.classList.toggle('rank-best', !!(it.rank?.best || it.review?.best)); el.classList.toggle('rank-flag', flag);
    el.classList.toggle('rank-score', !!it.review);
    const img = el.querySelector('img');
    const main = mainOf(it); // the video, sound or 3D model it stands for (null: a picture)
    el.setAttribute('aria-label', `${resultName({ ...asEntry(it), prompt: it.meta?.prompt, title: it.meta?.title, autoTitle: it.meta?.autoTitle })}${it.status === 'done' ? '' : `, ${STATUS[it.status] || it.status}`}`);
    if (it.image && !main && !img.getAttribute('src')) img.src = viewUrl(it.image, { thumb: true });
    // Videos, audio and 3D: the PC's premade frame / waveform / still (server/posters.js); the old way when it has none.
    const f = it.status === 'done' ? main : null;
    if (f && !el._poster && (['video', 'audio'].includes(fileKind(f)) || /\.(glb|gltf)$/i.test(f.filename || '')) && (f.type || 'output') === 'output') {
      el._poster = true;
      img.addEventListener('error', () => { img.removeAttribute('src'); if (modelThumbs && !el._thumb) modelThumbs.attach(el, img, f, it.meta?.parent?.image || refImage(it.meta?.reference)); }, { once: true });
      img.src = posterUrl(f, { v: f.v ?? it.meta?.promptId ?? it.key });
    } else if (modelThumbs && f && !el._thumb && !el._poster) modelThumbs.attach(el, img, f, it.meta?.parent?.image || refImage(it.meta?.reference));
    // COMFY-623: after its last step (a song's decode takes minutes) there is no percentage: a moving bar, not "100%".
    const finishing = it.status === 'running' && !!it.finishing;
    el.classList.toggle('is-finishing', finishing);
    el.querySelector('.thumb-fill').style.width = finishing ? '' : `${Math.round((it.progress || 0) * 100)}%`;
    el.querySelector('.thumb-label').textContent = {
      submitting: '…', queued: 'queued', running: finishing ? 'finishing…' : `${Math.round((it.progress || 0) * 100)}%`,
      error: 'failed', cancelled: 'cancelled', done: doneLabel(it, flag),
    }[it.status] ?? '';
    if (it.status === 'done' && partCount(asEntry(it)) > 1 && !el.querySelector('.thumb-count')) el.append(h('span.thumb-count', {}, String(partCount(asEntry(it)))));
    if (container.children[i] !== el) container.insertBefore(el, container.children[i] || null);
  });
  for (const [k, el] of existing) if (!keep.has(k)) el.remove();
}

/** A session item in the shape of a History entry (lib/outputs.js reads those). */
export const asEntry = (it) => ({ images: it.image ? [it.image, ...(it.extraImages || [])] : [], files: it.files || [], favorite: it.favorite });
const mainOf = (it) => mainFile(asEntry(it));
const STATUS = { submitting: 'waiting', error: 'failed' };

/** Batch 42: the tile's status / file classes, leaving every other class (3D / video marks) alone. */
export function setStatusClasses(el, it) {
  for (const c of [...el.classList]) if (c.startsWith('s-')) el.classList.remove(c);
  el.classList.add('thumb', `s-${it.status}`);
  el.classList.toggle('is-file', !!mainOf(it));
}

/** A finished tile's corner label: Qwen's verdict first, then favorite, then the file kind. */
function doneLabel(it, flag) {
  if (it.review) return `${it.review.best ? '★ ' : flag ? '⚠ ' : ''}${Number(it.review.score).toFixed(1)}`;
  if (it.rank?.best) return 'best';
  if (flag && it.rank) return `⚠ ${it.rank.tag || ''}`.trim();
  if (it.favorite) return '★';
  return mainOf(it) ? fileLabel(mainOf(it)) : '';
}

/** The job's source picture (first LoadImage reference) as a /view ref, if any. */
function refImage(reference) {
  const ref = reference && typeof reference === 'object' ? Object.values(reference).find((x) => typeof x === 'string' && x) : null;
  if (!ref) return null;
  const i = ref.lastIndexOf('/');
  return { filename: i >= 0 ? ref.slice(i + 1) : ref, subfolder: i >= 0 ? ref.slice(0, i) : '', type: 'input' };
}
