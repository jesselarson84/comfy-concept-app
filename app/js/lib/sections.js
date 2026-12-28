// sections.js - the four sections of the app (Image, Video, Music, 3D): what each one is
// called, its colour, its pages, and which presets and files belong to it. No DOM here.
// Every section has the same pages in the same order: (Home), Create, Library, then its one tool.
// Files, the fifth tile of the frame, is not a section: it is every result of every kind, in its
// projects and folders (ui/history-view.js).

/**
 * key: the id used in the page (body[data-sec]) and in localStorage.
 * type: the Files type the section's library shows (lib/history-filter.js TYPES).
 * pages: [key, label, icon]. "create" is the form; the others are full pages under the top bar.
 * Music has its own Home and Library (ui/music-view.js); the other libraries are a plain grid of
 * that type (ui/history-view.js, flat), with no folders: those are in Files.
 */
export const SECTIONS = [
  { key: 'image', label: 'Image', icon: 'i-image', type: 'image', color: '#0b8ce9',
    pages: [['create', 'Create', 'i-sparkles'], ['library', 'Library', 'i-images'], ['loras', 'LoRAs', 'i-lora-stack']] },
  { key: 'video', label: 'Video', icon: 'i-video', type: 'video', color: '#9b7bff',
    pages: [['create', 'Create', 'i-sparkles'], ['library', 'Library', 'i-images'], ['editor', 'Editor', 'i-film-edit']] },
  { key: 'music', label: 'Music', icon: 'i-music', type: 'audio', color: '#ff6b4a',
    pages: [['home', 'Home', 'i-house'], ['create', 'Create', 'i-sparkles'], ['library', 'Library', 'i-images']] },
  { key: 'd3', label: '3D', icon: 'i-box', type: '3d', color: '#3fcf6f',
    pages: [['create', 'Create', 'i-sparkles'], ['library', 'Library', 'i-images'], ['build', 'Build', 'i-image-plus']] },
];

export const sectionByKey = (key) => SECTIONS.find((s) => s.key === key) || SECTIONS[0];

const BY_OUTPUT = { image: 'image', video: 'video', audio: 'music', '3d': 'd3' };
const BY_GROUP = {
  Image: 'image', Textures: 'image', Concept: 'image',
  Video: 'video', VFX: 'video',
  Audio: 'music', Sound: 'music',
  '3D': 'd3', '3D Assets': 'd3',
};

/**
 * The section a preset lives in: by what it makes (manifest output), else by its
 * picker group. A preset that says neither (a graph saved from the node view with
 * no group) is an Image preset, the app's first section.
 */
export function sectionOfPreset(w) {
  if (!w) return 'image';
  return BY_OUTPUT[w.ai?.output] || BY_GROUP[w.group] || 'image';
}

/** The presets of one section, in the order given. */
export const presetsOf = (items, key) => (items || []).filter((w) => sectionOfPreset(w) === key);

/**
 * The preset a section opens with: the one last used there (saved), else its first
 * usable one. usable(w) says whether a preset can be picked (installed, not broken).
 */
export function sectionPreset(items, key, saved, usable = (w) => w.ok) {
  const mine = presetsOf(items, key);
  return mine.find((w) => w.id === saved && usable(w)) || mine.find((w) => usable(w)) || null;
}

/** Sections with something running: jobs = [{ workflow }] (preset ids), items = the presets. */
export function runningSections(jobs, items) {
  const out = new Set();
  for (const j of jobs || []) {
    const w = (items || []).find((x) => x.id === j.workflow);
    if (w) out.add(sectionOfPreset(w));
  }
  return out;
}
