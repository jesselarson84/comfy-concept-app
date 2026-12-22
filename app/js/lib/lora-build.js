// lora-build.js - batch 41: the guided LoRA builder (Build tab in the LoRAs screen). Pure logic, shared by
// the browser, the server (summaries of the saved projects) and the tests.
// -----------------------------------------------------------------------------
// A build is a saved project: the LoRA type, 1+ starting pictures, a name, a trigger word + class word,
// a plan (how many new pictures of what), the pictures made so far (kept / rejected by the user), and where
// the process stands. The app makes the pictures with the edit presets (FLUX 3 Klein Image Edit; Camera
// Angles for the viewing angles), the user keeps or rejects each one, and the kept set goes to the Train tab.
//
// What the Klein tests (2026-12-17) taught, built in here:
//   - one picture -> ~15 consistent ones with the Klein edit preset (~10 min), 500 steps (26 min) = a rough LoRA
//   - trigger = a rare made-up token, ALWAYS paired with a class word ("pimbo7x robot"); captions = trigger +
//     class + scene only, never the character's fixed features
//   - keep / reject is the quality control: a set that is only roughly alike gives a weak LoRA
//   - nothing else may use the GPU while a LoRA trains (the builder refuses to make pictures then)
// -----------------------------------------------------------------------------
import { defaultTrigger, cleanTrigger, cleanClassWord } from './loras.js';

/** Most pictures the Train tab takes, and the fewest it wants. */
export const TRAIN_MIN = 15, TRAIN_MAX = 30;
/** About how long one made picture takes on the 5080 (Klein edit: ~10 min for 15). */
export const SECONDS_PER_PICTURE = 40;
/** The rough first LoRA (500 steps = ~26 min; 250 is not enough) and the final one. */
export const ROUGH_STEPS = 500, FINAL_STEPS = 1500;

export const KLEIN_EDIT = 'ai:flux3-klein-edit';
export const CAMERA_ANGLES = 'ai:wf-camera-angles';
export const KLEIN_T2I = 'ai:flux3-klein-t2i';

/** What the user is making. kind = the Train tab's two kinds (Character / object = one subject, many views; Style = many subjects, one look). */
export const BUILD_TYPES = [
  { id: 'character', blurb: "One subject, many angles, outfits and lights", label: 'Character', kind: 'character', hint: 'One character or object, shown from many angles, poses and places.', unit: 'character' },
  { id: 'style', blurb: "Many different subjects in one look, e.g. sketched blueprint", label: 'Style / rendering look', kind: 'style', hint: 'One look (for example a sketched blueprint) applied to many different subjects.', unit: 'look' },
  { id: 'theme', blurb: "One kind of object, then more objects in the same look: a primal axe, then a bow", label: 'Theme / design language', kind: 'style', hint: 'One design language (for example a primal axe with feathers, vines and carved wood), then new objects in the same look.', unit: 'design' },
  { id: 'environment', blurb: "One place from many viewpoints", label: 'Environment / location', kind: 'style', hint: 'One place, seen from other viewpoints, times of day and weather.', unit: 'place' },
  { id: 'architecture', blurb: "One building or a style of buildings", label: 'Architecture', kind: 'style', hint: 'One building style, in new buildings, angles and light.', unit: 'building style' },
  { id: 'mood', blurb: "One light or atmosphere on many scenes", label: 'Mood / lighting', kind: 'style', hint: 'One lighting mood or atmosphere, on many different scenes.', unit: 'mood' },
  { id: 'asset', blurb: "A family of props, vehicles or gear", label: 'Hard-surface asset collection', kind: 'style', hint: 'A family of props or machines that share one design, with new members of the family.', unit: 'asset family' },
  { id: 'concept', blurb: "One pose or effect on many subjects", label: 'Concept (pose, action, effect)', kind: 'style', hint: 'One pose, action or effect, shown on different subjects.', unit: 'concept' },
];
export const typeOf = (id) => BUILD_TYPES.find((t) => t.id === id) || BUILD_TYPES[0];

// Batch 49: a character LoRA must learn the face and body, NOT the room, props or clothes of the one starting
// picture. So the edit prompts keep only the identity and always ask for a new background (and usually a new
// outfit and light as well); "keep clothing" is an opt-in chip on the plan screen.
const KEEP = 'Same person: keep the same facial features, age, skin, hair and body build. Their head, eyes and expression follow what they are doing, as in a real photograph, and are NOT copied from the original picture. Add no scars, cuts, tattoos or marks that are not on the person in the original. Both eyes are open, level, the same size and sharp, looking the same way.';
/**
 * lora-15: the Character type is also for animals, robots and objects, and the class word says which. thingOf() is that word when it
 * does not name a person ("dog"), else '' (a person word, or no class word): '' keeps the person texts, which were tuned with real renders.
 */
const PERSON = new Set(('man woman boy girl guy lady gentleman person people human child kid children baby toddler infant teen teenager adult men women male female dude lad '
  + 'father mother dad mum mom son daughter brother sister uncle aunt grandpa grandma grandfather grandmother granny husband wife friend couple twin bride groom '
  + 'actor actress dancer singer musician artist athlete player wrestler runner student teacher nurse doctor chef cook farmer miner builder worker engineer scientist detective officer cop sailor captain pilot driver cyclist biker monk nun priest '
  + 'king queen prince princess knight warrior soldier viking samurai ninja pirate cowboy cowgirl wizard witch mage sorcerer sorceress archer ranger hunter thief assassin astronaut hero heroine superhero superheroine villain elf dwarf fairy vampire hobbit clown character german roman').split(' '));
export function thingOf(classWord) {
  const c = cleanClassWord(classWord);
  // the word that says what it is: "old man with a beard" -> man, "guard dog" -> dog
  const w = c.split(/ (?:with|in|of|on|from|who|wearing) /)[0].split(/[\s-]+/).pop();
  if (!w || c === 'model' || PERSON.has(w) || PERSON.has(w.replace(/s$/, '')) || (/(man|woman|men|women|boy|girl)$/.test(w) && !/^(snow|otto|talis|dober|cai)m[ae]n$/.test(w))) return '';
  return c;
}
const keepThing = (t) => `Same ${t}: keep the same shape, proportions, colours, materials and markings. Its pose follows what it is doing and is NOT copied from the original picture. Add no marks, parts or damage that are not on it in the original.`;
const keepOf = (t) => (t ? keepThing(t) : KEEP);
const NEW_SCENE = 'Completely new background: nothing from the original picture\'s room, furniture or props.';
/** The clean start (character builds): the same person alone on a plain background, so the room of the starting picture never reaches the set. */
/** Batch 54: the one grey every clean start and every plain background means (a plain "light grey" came out warm beige). */
export const GREY_BG = 'neutral mid-grey studio background (about #808080), no warm or cream tint, no gradient, even light, no shadow on the wall';
export const CLEAN_START_PROMPT = `${KEEP} Remove everything else from the picture: ${GREY_BG}, no furniture, no props, nothing in the hands. Turn them to face straight toward the camera: a true front view, hips and shoulders square to the camera (not turned to either side), head straight and level, looking into the camera, arms relaxed at the sides, standing upright, full body, soft even light. Eyes: both open, level, the same size, looking at the camera, natural catchlights. Keep the clothes as they are.`;
const cleanStart = (t) => (t ? `${keepThing(t)} Remove everything else from the picture: ${GREY_BG}, no furniture, no props. Turn it to face straight toward the camera: a true front view, square to the camera (not turned to either side), upright, all of it in the frame, soft even light.` : CLEAN_START_PROMPT);
/** The second try when the first clean start came out with a warm background or odd eyes. */
export const CLEAN_START_STRONGER = ' The background must be a flat neutral grey like a grey card: red, green and blue equal, absolutely no beige, cream, yellow or warm tone anywhere on the wall. Draw the eyes carefully: two round, level eyes of the same size, both looking straight into the camera.';
const GREY_CARD = CLEAN_START_STRONGER.slice(0, CLEAN_START_STRONGER.indexOf(' Draw the eyes'));
/** The stronger ending for this class word (a dog or a mug gets no line about its eyes). */
export const strongerFor = (classWord) => (thingOf(classWord) ? GREY_CARD : CLEAN_START_STRONGER);
const KEEP_LOOK = 'Use exactly the same visual style, materials, colours and rendering as the picture.';

const AZ = { 'front-right': '<sks> front-right quarter view', right: '<sks> right side view', 'back-right': '<sks> back-right quarter view', back: '<sks> back view', 'back-left': '<sks> back-left quarter view', left: '<sks> left side view', 'front-left': '<sks> front-left quarter view', front: '<sks> front view' };
const EL = { low: 'low-angle shot', eye: 'eye-level shot', raised: 'elevated shot', high: 'high-angle shot' };
const DI = { close: 'close-up', medium: 'medium shot', wide: 'wide shot' };
// Every view, left ones too, is asked for as it is: from a true front-on clean start the model turns the character to the
// real left (a mirrored right view put one-sided details such as a sleeve pocket on the wrong side).
const angle = (label, az, el, di) => ({ label, settings: { azimuth: AZ[az], elevation: EL[el], distance: DI[di] } });

const ANGLES = [
  angle('Front right, eye level', 'front-right', 'eye', 'medium'), angle('Right side', 'right', 'eye', 'medium'), angle('Back right', 'back-right', 'eye', 'medium'),
  angle('Back view', 'back', 'eye', 'medium'), angle('Back left', 'back-left', 'eye', 'medium'), angle('Left side', 'left', 'eye', 'medium'),
  angle('Front left', 'front-left', 'eye', 'medium'), angle('Front, low angle', 'front', 'low', 'medium'), angle('Front, from above', 'front', 'high', 'medium'),
  angle('Front, close-up', 'front', 'eye', 'close'), angle('Front, wide', 'front', 'eye', 'wide'), angle('Front right, from above', 'front-right', 'raised', 'medium'),
];
/** The turnaround: the 7 other compass views round the clean start (the start itself is the front). Always made, never a chip. */
export const TURNAROUND = ANGLES.slice(0, 7);
const POSE_LIST = [
  'sitting on a wooden chair, full body, glancing off to one side',
  'walking, mid-stride, looking ahead where they are going',
  'crouching down, head tilted down, looking at something on the ground',
  'jumping in the air, head up, mouth open in a laugh',
  'waving with one hand, smiling at the camera',
  'standing with arms crossed, confident, chin slightly raised',
  'running hard, body leaning forward, head and eyes turned the way they run, effort on the face, not looking at the camera',
  'reaching up to a high shelf, head tilted up toward it',
  'leaning on a wall, relaxed, looking away into the distance',
  'looking surprised, hands raised, eyes wide',
  'sitting on the ground, head back, laughing',
  'holding a small lantern, looking at its glow',
];
/** lora-15: poses that fit an animal, a robot and an object alike. */
const THING_POSES = [
  ['Upright', 'upright and still'], ['On the ground', 'resting on the ground'], ['In motion', 'in the middle of a movement'], ['Turned', 'turned a little to one side'],
  ['Tilted', 'tilted to one side'], ['By a wall', 'close to a wall'], ['Raised', 'raised a little above the ground'], ['From afar', 'small in a wide scene'],
];
const PLACE_LIST = [
  'a forest clearing', 'a busy city street', 'a sandy beach at sunset', 'a snowy mountain path', 'a cluttered workshop', 'a quiet library', 'a rainy rooftop at night', 'a sunny meadow with flowers',
];
const OUTFIT_LIST = [
  'a plain white t-shirt and jeans', 'a smart dark suit', 'a thick winter coat and scarf', 'sportswear and running shoes', 'work overalls', 'a long raincoat with the hood up',
  'a summer shirt and shorts', 'pyjamas', 'a leather jacket', 'a warm knitted jumper',
];
const LIGHT_LIST = [
  'warm golden-hour sunlight from the side', 'soft overcast daylight', 'blue night light with a glowing moon', 'strong red and blue neon light',
  'cosy warm indoor lamp light', 'harsh midday sun with hard shadows', 'misty morning light', 'dramatic backlight with a rim of light',
];
/** Batch 54: the expressions mixed into the variety pictures and the face close-ups. */
export const EXPRESSIONS = ['a happy smile', 'angry, brows down, jaw tight', 'sad, eyes lowered', 'surprised, eyes wide, mouth open', 'laughing out loud', 'worried, brows raised in the middle', 'calm and neutral', 'cheeky, one eyebrow raised'];
const EXPR_LABEL = ['Happy', 'Angry', 'Sad', 'Surprised', 'Laughing', 'Worried', 'Calm', 'Cheeky'];
const short = (s, n) => s.split(/[,]/)[0].split(' ').slice(0, n).join(' ').replace(/^an? /, '');
const at = (list, i) => list[((i % list.length) + list.length) % list.length];
/** One idea that changes several things at once (pose, place, outfit, light), never only one. */
export const CAMERA_VIEWS = ['seen from the front', 'seen three-quarter from the left', 'seen from the side', 'seen three-quarter from the right', 'seen from slightly above', 'seen from a low angle', 'seen from directly behind: the back of the head and the shoulders toward the camera, the face not visible'];
const cameraFor = (t, i) => (t ? at(CAMERA_VIEWS, i).replace(/:.*$/, '') : at(CAMERA_VIEWS, i));
let mixN = 0;
const mix = (label, bits) => ({ label, prompt: `${KEEP} ${bits} Camera: ${at(CAMERA_VIEWS, mixN++ * 3 + 1)}. ${NEW_SCENE}`, settings: { change: 1 } });
const POSE_LABEL = ['Sitting', 'Walking', 'Crouching', 'Jumping', 'Waving', 'Arms crossed', 'Running', 'Reaching up', 'Leaning', 'Surprised', 'Laughing', 'With lantern'];
export const POSES = POSE_LIST.map((p, i) => mix(POSE_LABEL[i], `Show them ${p}, wearing ${at(OUTFIT_LIST, i * 3)}, in ${at(PLACE_LIST, i * 5 + 1)}.`));
export const OUTFITS = OUTFIT_LIST.map((o, i) => mix(short(o.replace(/^(a|an) /, ''), 3), `Dress them in ${o}. They are ${at(POSE_LIST, i * 5 + 2)}, in ${at(PLACE_LIST, i * 3 + 4)}.`));
export const LIGHT = LIGHT_LIST.map((l, i) => mix(short(l, 3), `They are ${at(POSE_LIST, i * 7)}, in ${at(PLACE_LIST, i * 3 + 2)}, wearing ${at(OUTFIT_LIST, i * 2 + 1)}. Lit by ${l}.`));
/** Head-and-shoulders close-ups of the clean start's face with another expression each (the face at a higher resolution). */
const CLOSEUPS = EXPRESSIONS.map((x, i) => ({ label: `Close-up, ${EXPR_LABEL[i].toLowerCase()}`, prompt: `${KEEP} Head-and-shoulders close-up of their face, filling the frame, looking toward the camera, expression: ${x}. Keep the plain ${GREY_BG}.`, settings: { change: 1 } }));
/** The close-ups of something that is not a person: other sides of it instead of expressions. Camera Angles makes the ones from another side: Klein kept the front view whatever it was asked for (2026-12-22). */
const THING_CLOSEUPS = [['front'], ['left', 'left', 'eye'], ['right', 'right', 'eye'], ['from above', 'front', 'high']];
const closeupIdeas = (t) => (t ? THING_CLOSEUPS.map(([l, az, el]) => (az ? { ...angle(`Close-up, ${l}`, az, el, 'close'), preset: CAMERA_ANGLES, prompt: identityPrompt('', t) }
  : { label: `Close-up, ${l}`, prompt: `${keepThing(t)} Close-up of its front, filling the frame, every detail and marking sharp. Keep the plain ${GREY_BG}.` })) : CLOSEUPS);

// r2(trigger, type): what round 2 asks the rough LoRA for (lora-14). Without one it is "<label>, in <trigger> style".
const subjectsFor = (list, tail, r2) => list.map((s) => ({ label: s, prompt: `Make a new picture of ${s}. ${tail}`, settings: { change: 1 }, ...(r2 ? { r2: (trig) => r2(s, trig) } : {}) }));
const THEME_ITEMS = ['a bow', 'a spear', 'a shield', 'a helmet', 'a drinking horn', 'a dagger', 'a staff', 'a necklace', 'a drum', 'a boat', 'a chair', 'a lantern', 'a door', 'a banner', 'a canoe paddle', 'a belt buckle'];
const STYLE_SUBJECTS = ['a portrait of an old fisherman', 'a city street', 'a bowl of fruit on a table', 'a mountain landscape', 'a motorcycle', 'a cat sleeping on a sofa', 'a castle on a hill', 'a kitchen interior', 'a robot', 'a sailing ship', 'a tree in a field', 'a market stall'];
const ASSET_ITEMS = ['a smaller version of the machine', 'a hand tool of the same family', 'a vehicle of the same family', 'a storage crate of the same family', 'a control panel of the same family', 'a wall-mounted unit of the same family', 'a heavy version of the machine', 'a door or hatch of the same family', 'a pipe and valve set of the same family', 'a drone of the same family'];
const CONCEPT_SUBJECTS = ['a child', 'an old man', 'a dog', 'a robot', 'a knight in armour', 'a cat', 'a woman in a raincoat', 'a dragon', 'a dancer', 'an astronaut'];
const VIEWS = ['from a high balcony', 'from the far end, looking back', 'from ground level, looking up', 'from the left side', 'from the right side', 'close to a wall, detail view', 'a wide establishing view', 'through a doorway'].map((v) => ({ label: v.replace(/^from /, ''), prompt: `Show the same place ${v}. Same place, same style, same materials and colours.`, settings: { change: 1 }, r2: (trig) => `the ${trig} place, ${/^(from|through) /.test(v) ? 'seen ' : ''}${v}` }));
const TIMES = ['at sunrise', 'at midday', 'at golden hour', 'at night with lights on', 'in heavy rain', 'in fog', 'in snow', 'in autumn colours'].map((v) => ({ label: v.replace(/^in /, '').replace(/^at /, ''), prompt: `Show the same place ${v}. Same place, same layout, only the light and weather change.`, settings: { change: 0.9 }, r2: (trig, type) => (type === 'architecture' ? `a building in ${trig} style ${v}` : `the ${trig} place ${v}`) }));
const BUILDINGS = ['a small house', 'a tall tower', 'a market hall', 'a bridge', 'a gate', 'a temple', 'a row of shops', 'a courtyard'].map((v) => ({ label: v, prompt: `Design ${v} in exactly the same architectural style, materials and details as the building.`, settings: { change: 1 } }));
const MOODS = ['a quiet street', 'a forest path', 'a kitchen', 'a harbour', 'a desert road', 'a bedroom', 'a train platform', 'a garden'].map((v) => ({ label: v, prompt: `Show ${v} with exactly the same lighting, mood, colour palette and atmosphere as the picture.`, settings: { change: 1 } }));

/**
 * The categories of a plan per type: { id, label, preset, target, list }. target = how many new pictures by default.
 * list = the ideas to make (each { label, prompt?, settings }); more are made by repeating with new seeds.
 */
export function categoriesFor(type) {
  switch (type) {
    case 'character': return [
      { id: 'angles', label: 'Turnaround', icon: 'i-rotate-cw', how: 'Camera Angles: all 7 other views round the character', preset: CAMERA_ANGLES, target: TURNAROUND.length, list: TURNAROUND },
      { id: 'poses', label: 'Poses in new places', icon: 'i-sparkles', how: 'FLUX 3 Klein: new pose, new place, new outfit each time', preset: KLEIN_EDIT, target: 6, list: POSES },
      { id: 'outfits', label: 'Outfits', icon: 'i-image', how: 'FLUX 3 Klein: coat, suit, sportswear, pyjamas', preset: KLEIN_EDIT, target: 4, list: OUTFITS },
      { id: 'light', label: 'Light in new places', icon: 'i-sliders-horizontal', how: 'FLUX 3 Klein: golden hour, night, neon, mist', preset: KLEIN_EDIT, target: 4, list: LIGHT },
      { id: 'closeups', label: 'Face close-ups', icon: 'i-image', how: 'FLUX 3 Klein: head and shoulders, a different expression each', preset: KLEIN_EDIT, target: 4, list: CLOSEUPS },
    ];
    case 'theme': return [{ id: 'objects', label: 'New objects in the same look', icon: 'i-box', how: 'FLUX 3 Klein edit', preset: KLEIN_EDIT, target: 12, list: subjectsFor(THEME_ITEMS, `It must clearly belong to the same design family as the object in the picture: ${KEEP_LOOK}`) }];
    case 'style': return [{ id: 'subjects', label: 'New subjects in the same style', icon: 'i-box', how: 'FLUX 3 Klein edit', preset: KLEIN_EDIT, target: 14, list: subjectsFor(STYLE_SUBJECTS, KEEP_LOOK) }];
    case 'asset': return [{ id: 'family', label: 'New members of the family', icon: 'i-box', how: 'FLUX 3 Klein edit', preset: KLEIN_EDIT, target: 10, list: subjectsFor(ASSET_ITEMS, `Same design language, materials, wear and colours as the picture.`, (s, trig) => `${s.replace(/ of the same family$/, '').replace('smaller version of the', 'small').replace('heavy version of the', 'heavy')} in ${trig} style`) }];
    case 'concept': return [{ id: 'subjects', label: 'The concept on other subjects', icon: 'i-box', how: 'FLUX 3 Klein edit', preset: KLEIN_EDIT, target: 10, list: subjectsFor(CONCEPT_SUBJECTS, 'Show it doing exactly the same pose, action or effect as in the picture, with the same framing.', (s, trig) => `${s} doing the ${trig} pose or effect`) }];
    case 'environment': return [
      { id: 'views', label: 'Viewpoints', icon: 'i-box', how: 'FLUX 3 Klein edit', preset: KLEIN_EDIT, target: 8, list: VIEWS },
      { id: 'times', label: 'Time of day and weather', icon: 'i-box', how: 'FLUX 3 Klein edit', preset: KLEIN_EDIT, target: 6, list: TIMES },
    ];
    case 'architecture': return [
      { id: 'buildings', label: 'New buildings in the same style', icon: 'i-box', how: 'FLUX 3 Klein edit', preset: KLEIN_EDIT, target: 8, list: BUILDINGS },
      { id: 'times', label: 'Light and weather', icon: 'i-box', how: 'FLUX 3 Klein edit', preset: KLEIN_EDIT, target: 5, list: TIMES },
    ];
    case 'mood': return [{ id: 'scenes', label: 'Other scenes in the same mood', icon: 'i-box', how: 'FLUX 3 Klein edit', preset: KLEIN_EDIT, target: 14, list: MOODS }];
    default: return categoriesFor('character');
  }
}

/** Counts per category from the plan screen: { angles: 6, ... }; the defaults when none were set. */
export function defaultCounts(type, startCount = 1) {
  const out = {};
  for (const c of categoriesFor(type)) out[c.id] = c.target;
  // more starting pictures = fewer new ones needed to reach about 18
  // the character turnaround (7 views) is fixed: only the other groups scale
  const fixed = type === 'character' ? ['angles', 'closeups'] : [], ids = Object.keys(out).filter((id) => !fixed.includes(id));
  const total = ids.reduce((a, id) => a + out[id], 0);
  const want = Math.max(6, 18 - Math.max(1, startCount));
  if (total > want) { const k = want / total; for (const id of ids) out[id] = Math.max(1, Math.round(out[id] * k)); }
  return out;
}

const rid = () => Math.random().toString(36).slice(2, 9);

/**
 * The pictures to make for the counts: one variation per idea (cycling through the list, a new seed each time
 * the list repeats, so a repeat is a different picture). start = which of the starting pictures it is made from.
 * `have` = the variations already in the project (their ideas are used up first).
 */
export function planVariations(type, counts, { starts = 1, have = [], round = 1 } = {}) {
  const out = [];
  let startIx = 0;
  for (const cat of categoriesFor(type)) {
    const n = Math.max(0, Math.min(40, Math.round(Number(counts?.[cat.id]) || 0)));
    const used = have.filter((v) => v.cat === cat.id).length;
    for (let i = 0; i < n; i++) {
      const idea = cat.list[(used + i) % cat.list.length];
      out.push({ id: `v${rid()}`, cat: cat.id, label: idea.label, preset: cat.preset, prompt: idea.prompt || '', settings: idea.settings || {}, from: startIx++ % Math.max(1, starts), lap: Math.floor((used + i) / cat.list.length), status: 'waiting', pick: null, round });
    }
  }
  return out;
}

/** The things a character picture may change (the chips on the Plan step). */
export const CHANGES = [{ id: 'angle', label: 'New angle' }, { id: 'pose', label: 'New pose' }, { id: 'place', label: 'New place' }, { id: 'outfit', label: 'New outfit' }, { id: 'light', label: 'New light' }, { id: 'expression', label: 'Expression' }];
/** The chips for this class word: an animal or an object has close-ups instead of expressions. */
export const changesFor = (classWord) => (thingOf(classWord) ? CHANGES.map((c) => (c.id === 'expression' ? { ...c, label: 'Close-ups' } : c)) : CHANGES);
export const defaultChanges = (keepClothing, classWord = '') => ['angle', 'pose', 'place', 'light', 'expression', ...(keepClothing || thingOf(classWord) ? [] : ['outfit'])];
const ideaList = (t) => String(t || '').split(/[,\n;]+/).map((x) => x.trim()).filter(Boolean).slice(0, 12);
/**
 * Character plan (one screen): total new pictures, each mixing the ticked changes. Every picture is a Klein edit with its own camera view, pose with a natural head
 * direction, place, outfit and light, and one of the person's own ideas. -> { vars, counts }
 */
export function planCharacter({ total = 14, changes = [], ideas = '', starts = 1, have = [], round = 1, classWord = '' } = {}) {
  const ch = new Set(changes), thing = thingOf(classWord), n = Math.max(0, Math.min(40, Math.round(Number(total) || 0)));
  const idea = ideaList(ideas), cnt = { poses: 0, outfits: 0, light: 0, closeups: 0 };
  const out = [], usedK = have.filter((v) => v.cat !== 'angles' && v.cat !== 'base').length;
  const cats = [ch.has('pose') || ch.has('place') ? 'poses' : null, ch.has('outfit') ? 'outfits' : null, ch.has('light') ? 'light' : null].filter(Boolean);
  if (!cats.length) cats.push('poses');
  for (let i = 0; i < n; i++) {
    const k = usedK + i, cat = cats[i % cats.length]; cnt[cat]++;
    const bits = [];
    if (ch.has('angle')) bits.push(`CAMERA (important, follow it): ${cameraFor(thing, k * 3 + 2)}.`);
    bits.push(!ch.has('pose') ? 'Keep the same pose.' : thing ? `Show it ${at(THING_POSES, k * 5 + 1)[1]}.` : `Show them ${at(POSE_LIST, k * 5 + 1)}.`);
    if (ch.has('outfit')) bits.push(`${thing ? 'It is' : 'They are'} wearing ${at(OUTFIT_LIST, k * 3 + 1)}.`);
    if (ch.has('place')) bits.push(`The setting is ${at(PLACE_LIST, k * 5 + 2)}.`);
    if (ch.has('light')) bits.push(`Lit by ${at(LIGHT_LIST, k * 3 + 1)}.`);
    if (ch.has('expression') && !thing) bits.push(`Their expression: ${at(EXPRESSIONS, k * 3 + 1)}.`);
    const own = idea.length ? idea[k % idea.length] : '';
    if (own) bits.push(`Include this idea: ${own}.`);
    bits.push(ch.has('place') ? NEW_SCENE : `Keep the plain ${GREY_BG}.`);
    out.push({ id: `v${rid()}`, cat, label: own ? short(own, 3) : ch.has('pose') ? (thing ? at(THING_POSES, k * 5 + 1)[0] : POSE_LABEL[(k * 5 + 1) % POSE_LABEL.length]) : ch.has('outfit') ? short(at(OUTFIT_LIST, k * 3 + 1), 3) : ch.has('light') ? short(at(LIGHT_LIST, k * 3 + 1), 3) : 'New picture', preset: KLEIN_EDIT, prompt: `${keepOf(thing)} ${bits.join(' ')}`, settings: { change: 1 }, from: out.length % Math.max(1, starts), lap: Math.floor(k / POSE_LIST.length), status: 'waiting', pick: null, round });
  }
  // the face close-ups come with the Expression chip (the face at a higher resolution, a different expression each)
  // (once: a second Make adds only what the Plan screen counts, lora-16)
  if (ch.has('expression') && !have.some((v) => v.cat === 'closeups')) { out.push(...planCloseups(CLOSEUP_COUNT, { have, round, classWord })); cnt.closeups = CLOSEUP_COUNT; }
  return { vars: out, counts: cnt };
}
export const CLOSEUP_COUNT = 4;
/** n close-ups (the face with another expression each; parts of something that is not a person), going on from the ones in `have`. */
function planCloseups(n, { have = [], round = 1, classWord = '' } = {}) {
  const list = closeupIdeas(thingOf(classWord)), used = have.filter((v) => v.cat === 'closeups').length;
  return Array.from({ length: n }, (_, i) => { const idea = list[(used + i) % list.length]; return { id: `v${rid()}`, cat: 'closeups', label: idea.label, preset: idea.preset || KLEIN_EDIT, prompt: idea.prompt, settings: idea.preset ? { ...idea.settings, ...TURNAROUND_QUALITY } : { change: 1 }, from: 0, lap: Math.floor((used + i) / list.length), status: 'waiting', pick: null, round }; });
}

/**
 * The turnaround (character builds): the 7 other compass views from the clean start with Camera Angles. Always made once,
 * first, apart from the plan's variety pictures. have = the vars already in the project (a repeat is made only when none exist).
 */
/** Batch 54: the build's own Camera Angles settings: 8-step Lightning, the angle LoRA at 0.8, and the Sharpen pass (about 1.5 MP, crisper). */
export const TURNAROUND_QUALITY = { lightning: '8', steps: 8, strength: 0.8, sharp: 'on' };
/** Batch 54: the line that keeps the same person in a turnaround picture (what the clean start shows, only the camera moves). */
export const identityPrompt = (who, thing = '') => (thing ? `The same ${thing}${who ? `: ${String(who).replace(/[.\s]+$/, '')}` : ''}. Keep the same shape, proportions, colours, materials and markings. Only the camera angle changes.` : `${who ? `The same person: ${String(who).replace(/[.\s]+$/, '')}. ` : 'The same person. '}Keep the same face, age, hair, glasses and clothes. Only the camera angle changes.`);
export function planTurnaround({ have = [], round = 1, identity = '', classWord = '' } = {}) {
  if (have.some((v) => v.cat === 'angles')) return [];
  return turnViews(TURNAROUND, { round, identity, classWord });
}
function turnViews(views, { round, identity, classWord }) {
  const thing = thingOf(classWord);
  return views.map((a) => ({ id: `v${rid()}`, cat: 'angles', label: a.label, preset: CAMERA_ANGLES, prompt: identityPrompt(identity, thing), settings: { ...a.settings, ...TURNAROUND_QUALITY }, from: 0, lap: 0, status: 'waiting', pick: null, round, ...(thing && a.label === 'Left side' ? { after: 'Back view' } : {}) }));
}
/**
 * COMFY-615: the left side of an animal or object is made from the finished back view. From a clean start whose body trails to one side Camera
 * Angles drew the side it could already see for left and right alike (dog, cat); from behind it was right every time (dog 4, cat 2, teapot 3). Seen from behind, the left side is
 * asked for as the right one. Only this view: a front quarter made from behind has a made-up face.
 * -> { wait } the back view is still coming, { image, settings } make it from there, or {} (no usable back view: from the clean start, as before).
 */
export function turnSource(vars, v) {
  if (!v?.after || v.src) return {};
  const backs = (vars || []).filter((x) => x.cat === 'angles' && x.label === v.after && x.pick !== 'reject');
  const done = backs.findLast((x) => x.status === 'done' && x.image);
  if (done) return { image: done.image, settings: { ...v.settings, azimuth: AZ.right } };
  return backs.some((x) => x.status === 'waiting' || x.status === 'making') ? { wait: true } : {};
}

/**
 * "Make more for the gaps". missing = the coverage() rows that lack pictures ([] = a few more of everything).
 * Characters (lora-05, lora-06): exactly the turnaround views with no kept or undecided picture, made like the turnaround itself, and the
 * rest planned with the user's own chips and ideas, each filed under the group that lacks one.
 */
export function planMore(p, missing = [], { changes = [], round = 1 } = {}) {
  const have = p.vars || [], starts = Math.max(1, (p.starts || []).length), classWord = p.classWord || '';
  const need = Object.fromEntries(missing.map((x) => [x.id, x.missing]));
  if (p.type !== 'character') return planVariations(p.type, missing.length ? need : Object.fromEntries(categoriesFor(p.type).map((c) => [c.id, 3])), { starts, have, round });
  const open = (label) => !have.some((v) => v.cat === 'angles' && v.label === label && v.status !== 'failed' && v.pick !== 'reject');
  const turn = need.angles ? turnViews(TURNAROUND.filter((a) => open(a.label)), { round, identity: p.identity || '', classWord }) : [];
  const groups = missing.filter((x) => x.id !== 'angles' && x.id !== 'closeups').flatMap((x) => Array(x.missing).fill(x.id));
  const mixed = planCharacter({ total: missing.length ? groups.length : 9, changes, ideas: p.ideas, starts, have, round, classWord }).vars.filter((v) => v.cat !== 'closeups');
  mixed.forEach((v, i) => { if (groups[i]) v.cat = groups[i]; });
  const close = planCloseups(missing.length ? need.closeups || 0 : changes.includes('expression') ? 3 : 0, { have, round, classWord });
  return [...turn, ...mixed, ...close];
}

/** The clean start picture (character builds): one Klein edit of the first starting picture; round 0 keeps it out of the plan's counts. */
export function planBase({ stronger = false, classWord = '' } = {}) {
  return { id: `v${rid()}`, cat: 'base', label: 'Clean start', preset: KLEIN_EDIT, prompt: cleanStart(thingOf(classWord)) + (stronger ? strongerFor(classWord) : ''), settings: { change: 1 }, from: 0, lap: 0, status: 'waiting', pick: null, round: 0 };
}
/** Batch 51: one Claude-requested picture edit (the Claude button on a build step).
 *  Batch 54: always made from the ORIGINAL picture (root) with every request so far (instructions), never from the last result:
 *  a Klein pass over a Klein result made the skin blotchier every time. */
export const CLAUDE_EDIT_KEEP = 'Keep this picture exactly as it is: the same person, face, hair, body, pose, framing, background and light. Keep natural skin pores and texture, no smoothing. Change ONLY what is listed here:';
const keepEditThing = (t) => `Keep this picture exactly as it is: the same ${t}, shape, colours, markings, pose, framing, background and light. Keep the natural surface texture, no smoothing. Change ONLY what is listed here:`;
const cleanIns = (t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 300);
export function claudeEditPrompt(instructions, { base = false, classWord = '' } = {}) {
  const thing = thingOf(classWord);
  const list = (instructions || []).map(cleanIns).filter(Boolean).map((x) => x.replace(/[.\s]+$/, ''));
  const what = list.length === 1 ? `${list[0]}.` : list.map((x, i) => `${i + 1}) ${x}.`).join(' ');
  // the clean start is made from the ORIGINAL photo again, so it must say everything the clean start says (grey room-less background, front view) plus the asked changes
  if (base && thing) return `${cleanStart(thing)} Keep the natural surface texture, no smoothing. Also change ONLY this about it: ${what} The background stays a ${GREY_BG}, whatever else is asked.`;
  if (base) return `${CLEAN_START_PROMPT} Keep natural skin pores and texture, no smoothing. Also change ONLY this about them: ${what} The background stays a ${GREY_BG}, whatever else is asked.`;
  return `${thing ? keepEditThing(thing) : CLAUDE_EDIT_KEEP} ${what}`;
}
export function planClaudeEdit({ target, instruction, instructions, root, src, round = 1, classWord = '' }) {
  const list = (instructions && instructions.length ? instructions : [instruction]).map(cleanIns).filter(Boolean);
  const last = list[list.length - 1] || '';
  const short = last.length > 28 ? `${last.slice(0, 27)}…` : last;
  const base = target === 'base', from = root || src;
  return { id: `v${rid()}`, cat: base ? 'base' : 'claude', label: base ? 'Clean start (Claude edit)' : `Claude: ${short}`, preset: KLEIN_EDIT, prompt: claudeEditPrompt(list, { base, classWord }), settings: { change: 1 }, from: 0, lap: 0, status: 'waiting', pick: null, round: base ? 0 : round, src: from, root: from, instructions: list };
}
/** Does this build make a clean start first? (Characters only: the other types want the look of the picture kept.) */
export const needsBase = (p) => p.type === 'character';

/** Minutes to make n pictures (about 40 s each). */
export const makeMinutes = (n) => Math.max(1, Math.round((n * SECONDS_PER_PICTURE) / 60));

/** The kept pictures in order: the starting pictures first, then the kept new ones. -> [{ image, label, from }] */
export function keptSet(p) {
  const starts = (p.starts || []).map((s, i) => ({ image: s, label: `Start ${i + 1}`, start: true }));
  const kept = (p.vars || []).filter((v) => v.pick === 'keep' && v.image).map((v) => ({ image: v.image, label: v.label, cat: v.cat, id: v.id, round: v.round || 1 }));
  return [...starts, ...kept];
}

/**
 * Batch 42: the pictures that go to training when there are more than `max`: the starting pictures and the round-2
 * keeps first (they are the newest and cost the most to make), then round-1 keeps fill what is left.
 * -> { use: [...] (in keptSet order), dropped: [...] }
 */
export function trainSet(p, max = TRAIN_MAX) {
  const all = keptSet(p);
  if (all.length <= max) return { use: all, dropped: [] };
  const first = all.filter((x) => x.start || x.cat === 'angles' || x.round === 2);
  const rest = all.filter((x) => !x.start && x.cat !== 'angles' && x.round !== 2);
  const room = Math.max(0, max - first.length);
  const keep = new Set([...first.slice(0, max), ...rest.slice(0, room)]);
  return { use: all.filter((x) => keep.has(x)), dropped: all.filter((x) => !keep.has(x)) };
}

/** Coverage per category for the Gaps screen: [{ id, label, kept, target, missing }] */
export function coverage(p) {
  // batch 54: the face close-ups only count when the build asked for them (the Expression chip)
  const cats = categoriesFor(p.type).filter((c) => c.id !== 'closeups' || Number(p.counts?.closeups) > 0);
  return cats.map((c) => {
    const kept = (p.vars || []).filter((v) => v.cat === c.id && v.pick === 'keep').length;
    const target = Math.max(1, Math.round(Number(p.counts?.[c.id]) || c.target));
    return { id: c.id, label: c.label, kept, target, missing: Math.max(0, target - kept) };
  });
}

/** Character sets also need the back of it: how many kept pictures show it. */
export function hasBackView(p) {
  return (p.vars || []).some((v) => v.pick === 'keep' && v.cat === 'angles' && /back/i.test(String(v.settings?.azimuth || v.label)));
}

/** Variations that still wait for a pick / are making / failed. */
export function counts(p) {
  const vars = (p.vars || []).filter((v) => v.round !== 0); // round 0 = the clean start, not part of the plan
  const c = { total: vars.length, done: 0, making: 0, failed: 0, keep: 0, reject: 0, toPick: 0 };
  for (const v of vars) {
    if (v.status === 'done') { c.done++; if (v.pick === 'keep') c.keep++; else if (v.pick === 'reject') c.reject++; else c.toPick++; }
    else if (v.status === 'failed') c.failed++;
    else c.making++;
  }
  return c;
}

/** The steps, in order. */
export const STEPS = ['type', 'pictures', 'base', 'plan', 'making', 'pick', 'gaps', 'handoff', 'training', 'round2', 'done'];
export const STEP_LABEL = { type: 'Choose the type', pictures: 'Add pictures', base: 'Clean start', plan: 'Plan', making: 'Making pictures', pick: 'Keep or reject', gaps: 'What is missing', handoff: 'Ready to train', training: 'Training', round2: 'Round 2', done: 'Done' };

/**
 * How far along the whole process a project is, for the thin bar on its thumbnail.
 * -> { fraction 0..1, who: 'you' | 'pc', label }  (blue while it waits for the user, amber while the PC works)
 */
export function progressOf(p, { training = null } = {}) {
  const c = counts(p);
  const step = p.step || 'type';
  const at = { type: 0.03, pictures: 0.1, base: 0.15, plan: 0.2, making: 0.3, pick: 0.5, gaps: 0.72, handoff: 0.82, training: 0.88, round2: 0.92, done: 1 }[step] ?? 0;
  let f = at, who = 'you', label = STEP_LABEL[step] || '';
  if (step === 'making') { f = 0.3 + 0.2 * (c.total ? (c.total - c.making) / c.total : 0); who = 'pc'; label = `Making pictures (${c.total - c.making} of ${c.total})`; }
  else if (step === 'pick') { const decided = c.keep + c.reject; f = 0.5 + 0.22 * (c.done ? decided / c.done : 0); label = c.toPick ? `${c.toPick} to pick` : 'Keep or reject'; if (c.making) who = 'pc'; }
  else if (step === 'training') {
    // only a running job is the PC at work: one that failed, was stopped or still waits in the queue is the user's turn (lora-13)
    const st = training?.state, run = !!training && (training.running || st === 'starting' || st === 'training');
    who = run ? 'pc' : 'you';
    if (run && training.max) f = 0.82 + 0.1 * Math.min(1, training.value / training.max);
    label = !training ? 'Add it to the queue' : run ? 'Training' : st === 'done' ? (p.round === 2 ? 'Final LoRA trained' : 'Rough LoRA trained') : st === 'waiting' ? 'In the training queue' : st === 'error' ? 'Training failed' : 'Training stopped';
  }
  else if (step === 'round2') { who = c.making ? 'pc' : 'you'; f = 0.92 + 0.07 * (c.total ? 0.5 : 0); }
  return { fraction: Math.max(0, Math.min(1, f)), who, label };
}

/** A new project record. */
export function newProject({ type = 'character', name = '', starts = [], now = Date.now() } = {}) {
  const t = typeOf(type);
  const slugBase = String(name || '').trim();
  return {
    id: 'lb' + now.toString(36) + rid().slice(0, 3), name: slugBase, type: t.id, kind: t.kind, step: 'pictures', starts, trigger: '', classWord: '',
    counts: defaultCounts(t.id, starts.length || 1), vars: [], round: 1, trainedSlug: '', createdAt: now, updatedAt: now,
  };
}

/** The trigger word of a project: typed, else a rare made-up one from the name. */
export const triggerOf = (p, slug) => cleanTrigger(p.trigger) || defaultTrigger(slug);
/** The word the trained LoRA really answers to: the one it was queued with (it can be changed in the Train tab, lora-09). */
export const trainedTriggerOf = (p, slug) => p.trainedTrigger || triggerOf(p, slug);
export const classOf = (p) => (p.kind === 'style' ? '' : cleanClassWord(p.classWord));

/** What the list shows for a project (also what the server returns). */
export function summary(p, opts = {}) {
  const c = counts(p);
  return { id: p.id, name: p.name || 'Untitled build', type: p.type, typeLabel: typeOf(p.type).label, step: p.step, starts: (p.starts || []).length, round: p.round || 1, stepLabel: STEP_LABEL[p.step] || '', progress: progressOf(p, opts), kept: keptSet(p).length, picked: c.keep, total: c.total, thumb: p.starts?.[0] || null, project: p.fproject || '', updatedAt: p.updatedAt || 0 };
}

/**
 * Round 2: pictures made WITH the rough LoRA (text to image, the LoRA at full strength), to curate again and
 * retrain on. Character: the trigger + class word with a pose and a place; the other types: a subject in the
 * trigger's style. -> variations like planVariations, with lora set.
 */
export function planRound2(p, n, { slug = '', file = '' } = {}) {
  const trig = trainedTriggerOf(p, slug), cw = classOf(p), thing = thingOf(cw);
  const subject = [trig, cw].filter(Boolean).join(' ');
  const cats = categoriesFor(p.type);
  const out = [];
  const used = (p.vars || []).filter((v) => v.round === 2).length;
  for (let i = 0; i < Math.max(0, Math.min(40, n)); i++) {
    let prompt, label, cat;
    if (p.kind === 'style') {
      const c = cats[(used + i) % cats.length];
      const idea = c.list[Math.floor((used + i) / cats.length) % c.list.length];
      label = idea.label; cat = c.id;
      prompt = idea.r2 ? idea.r2(trig, p.type) : `${idea.label}, in ${trig} style`;
    } else {
      const k = used + i * 3, place = at(PLACE_LIST, used + i * 5 + 1);
      label = `${thing ? at(THING_POSES, k)[0] : at(POSE_LABEL, k)}, ${place.replace(/^an? /, '')}`; cat = i % 2 ? 'light' : 'poses';
      prompt = `photo of ${subject}, ${thing ? at(THING_POSES, k)[1] : at(POSE_LIST, k)}, in ${place}${thing ? '' : `, wearing ${at(OUTFIT_LIST, used + i * 7)}`}`;
    }
    out.push({ id: `v${rid()}`, cat, label, preset: KLEIN_T2I, prompt, settings: {}, lora: file, from: 0, lap: 0, status: 'waiting', pick: null, round: 2 });
  }
  return out;
}
