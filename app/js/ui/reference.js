// reference.js - reference image slots (one per LoadImage node).
// A picture can come from: the gallery, the file picker (Files: Drive too), camera, paste (Ctrl+V / long-press
// paste), "From Comfy UI" (a grid of the app's own results, ui/output-picker.js),
// "Use as reference" in the viewer, or the Android share sheet (see
// server/share.js). Either way the full-resolution file is uploaded to
// ComfyUI's /upload/image and the returned name is what the LoadImage node gets.
import { h, toast } from './dom.js';
import { infoButton } from './info-tip.js';
import { inputViewUrl, viewUrl } from '../comfy-client.js';
import { galleryNext } from '../native.js';

/** Batch 42: true when the Create screen is the front-most (no Files / Settings / LoRA / sheet / overlay on top). */
export function createIsFront(doc = globalThis.document) {
  const sel = '.viewer, .overlay, .sheet, .history-host, .cl-chat-sheet, .prompt-editor';
  return ![...doc.querySelectorAll(sel)].some((el) => !el.hidden && el.getClientRects().length > 0);
}

/** A slot's name as the preset gives it, without the #tags; ComfyUI's own "Load Image" says nothing. */
export function slotName(title, fallback = 'Reference image') {
  const t = String(title || '').replace(/#\w+/g, '').trim();
  return t && !/^load image$/i.test(t) ? t : fallback;
}

export class ReferenceSlots {
  constructor(container, comfy, onChange) {
    this.container = container; this.comfy = comfy; this.onChange = onChange;
    this.values = {};        // nodeId -> LoadImage value ("name.png")
    this.slots = [];
    this.active = null;      // slot that receives a paste
    this.onPickFromComfy = null; // (node) => opens the "From Comfy UI" grid (set by main.js)
    document.addEventListener('paste', (e) => {
      if (!this.slots.length || !createIsFront()) return; // Batch 42: not while History / Settings / a sheet is in front
      const file = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
      if (!file) return;
      e.preventDefault();
      this.upload(this.active || this.slots[0].node, file);
    });
  }

  render(slots) {
    this.slots = slots;
    // Batch 43: a slot of the last preset no longer takes a paste (it went to the wrong slot, or nowhere).
    if (this.active && !slots.some((s) => s.node === this.active)) this.active = null;
    this.container.replaceChildren();
    this.container.hidden = !slots.length;
    for (const slot of slots) {
      const preview = h('img.ref-preview', { alt: 'reference' });
      const empty = h('i.i.i-image.ref-empty', { 'aria-hidden': 'true' });
      const set = this.values[slot.node];
      if (set) { preview.src = inputViewUrl(set); empty.hidden = true; } else preview.hidden = true;
      const fileIn = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: (e) => e.target.files[0] && this.upload(slot.node, e.target.files[0]) });
      const camIn = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true, onchange: (e) => e.target.files[0] && this.upload(slot.node, e.target.files[0]) });
      const label = slotName(slot.title, slots.length > 1 ? `Image ${slot.node}` : undefined);
      const box = h('div.ref-slot', { dataset: { node: slot.node }, onpointerdown: () => { this.active = slot.node; } },
        h('div.ref-head', {}, h('span.ref-title', {}, h('span', {}, label), infoButton(label, slot.info)), set ? h('button.link', { onclick: () => { delete this.values[slot.node]; this.render(this.slots); this.onChange?.(); } }, 'Clear') : null),
        h('div.ref-body', {}, preview, empty),
        h('div.ref-buttons', {},
          h('button.btn', { dataset: { from: 'gallery' }, onclick: () => this.openGallery(slot.node, fileIn) }, 'Gallery'), // batch 32: was "Pick"
          // batch 37: Files opens the device's file picker (Google Drive, Downloads, Files, the gallery)
          h('button.btn', { dataset: { from: 'files' }, onclick: () => fileIn.click() }, 'Files'),
          h('button.btn', { onclick: () => camIn.click() }, 'Camera'),
          h('button.btn', { onclick: () => this.pasteFromClipboard(slot.node) }, 'Paste'),
          h('button.btn', { dataset: { from: 'comfy' }, onclick: () => this.onPickFromComfy?.(slot.node) }, 'From Comfy UI')),
        fileIn, camIn);
      this.container.append(box);
    }
  }

  /** Batch 32: "Gallery" opens the device's pictures straight away (no camera):
   *  the Android app's photo picker, a desktop file dialog that starts in Pictures,
   *  else the browser's own image picker. */
  async openGallery(node, fileIn) {
    if (galleryNext()) return fileIn.click();
    if (typeof window.showOpenFilePicker === 'function') {
      try {
        const [hnd] = await window.showOpenFilePicker({ startIn: 'pictures', types: [{ description: 'Pictures', accept: { 'image/*': ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.heic', '.avif'] } }] });
        if (hnd) this.upload(node, await hnd.getFile());
      } catch (e) { if (e?.name !== 'AbortError') fileIn.click(); }
      return;
    }
    fileIn.click();
  }

  async pasteFromClipboard(node) {
    try {
      // Async Clipboard API (needs HTTPS; asks permission on Android).
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (type) { const blob = await item.getType(type); return this.upload(node, new File([blob], 'pasted.' + type.split('/')[1], { type })); }
      }
      toast('No image on the clipboard');
    } catch { toast('Clipboard not available'); }
  }

  /** at = the slot's place: the preset may be switched while the file is on its way. -> the ref, or null. */
  async upload(node, file, at = this.slots.findIndex((s) => s.node === node)) {
    const box = this.container.querySelector(`[data-node="${node}"]`);
    box?.classList.add('busy');
    try {
      const { ref } = await this.comfy.uploadImage(file);
      const slot = this.slots.find((s) => s.node === node) || this.slots[at] || (this.slots.length === 1 ? this.slots[0] : null);
      if (!slot) { toast('This preset takes no picture'); return null; }
      this.set(slot.node, ref);
      return ref;
    } catch (e) { toast(e.message); return null; } finally { box?.classList.remove('busy'); }
  }

  set(node, ref) { this.values[node] = ref; this.render(this.slots); this.onChange?.(); }

  /** One of ComfyUI's results ({ filename, subfolder, type }) -> this slot, at full
   *  resolution: the original file is fetched (no preview/thumbnail) and uploaded
   *  to ComfyUI's input folder like a picked file. */
  async useImage(node, img) {
    const at = this.slots.findIndex((s) => s.node === node);
    const box = this.container.querySelector(`[data-node="${node}"]`);
    box?.classList.add('busy');
    try {
      const r = await fetch(viewUrl(img));
      if (!r.ok) throw new Error(`Could not load ${img.filename} (${r.status})`);
      const blob = await r.blob();
      return await this.upload(node, new File([blob], img.filename, { type: blob.type || 'image/png' }), at);
    } catch (e) { toast(e.message, 6000); return null; } finally { box?.classList.remove('busy'); }
  }

  /** Slot for an incoming picture: the one last touched, else the first empty, else the first. */
  targetNode() {
    if (this.active && this.slots.some((s) => s.node === this.active)) return this.active;
    return (this.slots.find((s) => !this.values[s.node]) || this.slots[0])?.node;
  }
  missing() { return this.slots.filter((s) => !this.values[s.node] && !s.optional); }
}
