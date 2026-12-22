// file-inputs.js - upload slots for inputs that are not pictures (the video
// presets' LoadVideo node). The file goes to ComfyUI's /upload/image (which
// stores any file in input/; ComfyUI's own frontend uploads videos the same
// way) and the returned name is written into the node's input.
import { h, toast } from './dom.js';
import { infoButton } from './info-tip.js';
import { startRecording } from '../lib/recorder.js';

const ACCEPT = { video: 'video/*', audio: 'audio/*', '3d': '.glb,.gltf,.obj,.stl,.ply,.fbx,.usdz' };
const NAME = { '3d': '3D model' };
/** What a slot's kind is called in a message. */
export const FILE_NAME = { video: 'video', audio: 'sound', '3d': '3D model' };

export class FileInputs {
  constructor(container, comfy, { fromComfy = null, onChange = null } = {}) { this.container = container; this.comfy = comfy; this.fromComfy = fromComfy; this.onChange = onChange; this.values = {}; this.slots = []; }

  key(s) { return `${s.node}.${s.input}`; }

  render(slots = []) {
    this.slots = slots;
    this.container.replaceChildren();
    this.container.hidden = !slots.length;
    for (const s of slots) {
      const k = this.key(s), set = this.values[k];
      const fileIn = h('input', { type: 'file', accept: ACCEPT[s.kind] || '*/*', hidden: true, onchange: (e) => e.target.files[0] && this.upload(s, e.target.files[0]) });
      // Batch 8: video slots can record straight from the camera too (the system camera app).
      const camIn = s.kind === 'video' ? h('input', { type: 'file', accept: 'video/*', capture: 'environment', hidden: true, onchange: (e) => e.target.files[0] && this.upload(s, e.target.files[0]) }) : null;
      this.container.append(h('div.ref-slot', { dataset: { input: k } },
        h('div.ref-head', {}, h('span.ref-title', {}, h('span', {}, s.label || s.kind), infoButton(s.label || s.kind, s.info)), set ? h('button.link', { onclick: () => { delete this.values[k]; this.render(this.slots); this.onChange?.(); } }, 'Clear') : null),
        h('div.ref-body', {}, h('span.ref-empty', {}, set ? set : s.defaultAvailable ? `Using ${s.default}` : '')),
        // audio slots (batch 7, voice swap): record straight from the microphone too
        h(`div.ref-buttons${s.kind === 'audio' || camIn || this.fromComfy ? '.files' : '.one'}`, {}, h('button.btn', { onclick: () => fileIn.click() }, `Pick ${NAME[s.kind] || s.kind}`),
          s.kind === 'audio' ? h('button.btn.rec-btn', { type: 'button', dataset: { act: 'record' }, onclick: (e) => this.toggleRecord(s, e.currentTarget) }, this.recording?.slot === k ? 'Stop ●' : 'Record') : null,
          camIn ? h('button.btn', { type: 'button', dataset: { act: 'record-video' }, onclick: () => camIn.click() }, 'Record video') : null,
          // a result from Files; on a row of its own under Pick and Record
          this.fromComfy ? h(`button.btn${s.kind === 'audio' || camIn ? '.wide' : ''}`, { type: 'button', dataset: { act: 'from-comfy' }, onclick: () => this.fromComfy(s, (file) => this.upload(s, file)) }, 'From Comfy UI') : null),
        fileIn, camIn));
    }
  }

  async upload(slot, file) {
    const box = this.container.querySelector(`[data-input="${this.key(slot)}"]`);
    box?.classList.add('busy');
    const same = (list) => list.filter((s) => s.kind === slot.kind);
    const at = same(this.slots).findIndex((s) => this.key(s) === this.key(slot));
    try {
      const { ref } = await this.comfy.uploadImage(file, undefined, slot.kind === '3d' ? { subfolder: '3d' } : {});
      // the preset may have been switched meanwhile: its slot of the same kind gets the file
      const now = same(this.slots), to = now.find((s) => this.key(s) === this.key(slot)) || now[at] || (now.length === 1 ? now[0] : null);
      if (to) this.set(to, ref); else toast(`This preset takes no ${FILE_NAME[slot.kind] || slot.kind}`);
    } catch (e) { toast(e.message); } finally { box?.classList.remove('busy'); }
  }

  /** Record into an audio slot: first tap starts, second tap stops and uploads. */
  async toggleRecord(slot, btn) {
    if (this.recording) {
      const r = this.recording; this.recording = null;
      try { await this.upload(slot, await r.rec.stop()); } catch (e) { toast(e.message, 6000); this.render(this.slots); }
      return;
    }
    try { this.recording = { slot: this.key(slot), rec: await startRecording() }; btn.textContent = 'Stop ●'; btn.classList.add('on'); toast('Recording… tap Stop when done'); } catch (e) { toast(e.message, 7000); }
  }

  set(slot, ref) { this.values[this.key(slot)] = ref; this.render(this.slots); this.onChange?.(); }
  /** A result's files ("node.input" -> name) into the slots; the ones it left empty are emptied. */
  load(values = {}) { this.values = Object.fromEntries(this.slots.map((s) => this.key(s)).filter((k) => values[k]).map((k) => [k, values[k]])); this.render(this.slots); }
  missing() { return this.slots.filter((s) => !this.values[this.key(s)] && !s.defaultAvailable && !s.optional); }
  /** Nodes of the slots that have a file (optional slots left empty are dropped from the graph). */
  filled() { return this.slots.filter((s) => this.values[this.key(s)]).map((s) => s.node); }
  /** Write the uploaded names into a graph copy. */
  apply(graph) { for (const s of this.slots) { const v = this.values[this.key(s)]; if (v && graph[s.node]) graph[s.node].inputs[s.input] = v; } return graph; }
}
