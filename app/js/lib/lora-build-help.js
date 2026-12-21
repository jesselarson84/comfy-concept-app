// lora-build-help.js - batch 49: the walkthrough texts of the LoRA builder.
// STEP_HELP: what happens at each step and what comes next (the card at the top of the step and the "Next:" line).
// FIELD_HELP: the ⓘ of every box the user fills in or button they choose: what it is, an example, what happens if
// it is left empty or wrong. Plain words, no jargon. A test walks the builder and fails on a field without one.
// -----------------------------------------------------------------------------

export const STEP_HELP = {
  type: {
    goal: 'Say what you are making.',
    what: 'A LoRA is a small add-on that teaches the image model one thing: a character, a look, a place. First pick which kind. The answer decides what pictures the app helps you make.',
    next: 'Next you add your starting picture and give the LoRA a name.',
  },
  pictures: {
    goal: 'Give it your picture and a name.',
    what: 'Add at least one picture of the thing you want to teach. Then give it a name, an optional trigger word (the secret word that calls it up later) and, for a character, what it is (a man, a dog, a robot).',
    next: 'Next the app makes a clean version of your picture, with no room around it, so the new pictures do not all copy that room.',
  },
  base: {
    goal: 'Get the character on its own, without the room.',
    what: 'Your picture has a room, props and light in it. If every new picture copies those, the LoRA learns the room, not the character. So the app makes one clean picture of the same person on a plain background. If it looks like them, tap Use this. Every other picture is made from it.',
    next: 'Next you choose how many new pictures of each kind to make.',
  },
  plan: {
    goal: 'Decide how many new pictures of what.',
    what: 'The app plans new pictures that each change several things at once: angle, pose, place, outfit and light, while the face and body stay. Change any number, or leave them. About 15 to 30 kept pictures train well.',
    next: 'Next the PC makes the pictures (about 40 seconds each). You can leave the app meanwhile.',
  },
  making: {
    goal: 'Wait while the PC draws them.',
    what: 'The pictures arrive one by one. You can start picking as soon as the first ones are there, or close the app and come back. Nothing else is needed from you here.',
    next: 'Next you keep the good pictures and reject the bad ones.',
  },
  pick: {
    goal: 'Keep the good ones, reject the bad ones.',
    what: 'Look at each picture. Keep it if it is clearly the same person and the background, clothes and light are different from the others. Reject it if the face changed, the body looks wrong, or it looks too much like another picture. Swipe right to keep, left to reject.',
    next: 'Next you see what is still missing, and can make more of just that.',
  },
  gaps: {
    goal: 'Check the set has enough variety.',
    what: 'This shows what your kept pictures cover: angles, poses, outfits and light. Thin spots are marked. Training wants at least 15 pictures, and a back view if you want to draw the back of the character.',
    next: 'Next the kept pictures go to the Train tab, ready to start. Nothing trains until you tap Train.',
  },
  handoff: {
    goal: 'Check the details and send it to training.',
    what: 'Your kept pictures, name and trigger word are filled into the Train tab for you. First comes a rough LoRA (about 26 minutes), which is enough to test the idea.',
    next: 'Next the PC trains it. No pictures are made while it trains, because training needs the whole graphics card.',
  },
  training: {
    goal: 'Wait while the PC trains it.',
    what: 'The PC is teaching the model your pictures. This takes a while and the graphics card is busy, so nothing else runs. You can close the app.',
    next: 'Next, with the rough LoRA done, you can make round 2 pictures with it, or finish.',
  },
  round2: {
    goal: 'Use the rough LoRA to make better training pictures.',
    what: 'The rough LoRA already knows your character, so it can draw it in new places, poses and moods from just the trigger word. You pick the best again, and train a stronger final LoRA on them.',
    next: 'Next you pick the good ones, then train the final LoRA.',
  },
  done: {
    goal: 'Your LoRA is ready.',
    what: 'It is in the Library and in the LoRA picker for FLUX 3 Klein. Use the trigger word in your prompt to call it up.',
    next: 'You can start a new build any time.',
  },
};

/** id -> { title, what, example, ifWrong } */
export const FIELD_HELP = {
  kind: {
    title: 'Kind of LoRA',
    what: 'What you want the model to learn. Character: one person, animal or object seen from many angles. The other kinds teach a look, a place or a design instead.',
    example: 'A photo of your dog = Character. Sketched blueprints = Style / rendering look.',
    ifWrong: 'The app makes the wrong kind of pictures for it (a character gets angles and outfits, a style gets many different subjects). You can change it here until you make pictures.',
  },
  starts: {
    title: 'Starting pictures',
    what: 'The pictures the new ones are made from. They show the app what the thing looks like.',
    example: 'One clear, well-lit picture of the face and body is enough. More pictures from other sides help it keep the likeness.',
    ifWrong: 'A blurry or cropped picture gives blurry or wrong copies. The room in the picture is handled for you by the clean start step.',
  },
  name: {
    title: 'Name',
    what: 'Your own label for this LoRA. It is also the file name in the Library.',
    example: 'Pimbo (my robot)',
    ifWrong: 'Nothing breaks. It only helps you find it later. It must not be empty.',
  },
  trigger: {
    title: 'Trigger word',
    what: 'A made-up word you put in a prompt to call this LoRA up. It should be a word the model has never seen, so it only means your thing.',
    example: 'pimbo7x',
    ifWrong: 'A real word (a first name, "robot") is already known to the model and gets mixed up with your thing. Leave it empty and the app makes a safe one for you.',
  },
  classWord: {
    title: 'What it is (class word)',
    what: 'One plain word for what your thing is. It is used right after the trigger word so the model knows what kind of thing it is.',
    example: 'man, woman, dog, robot',
    ifWrong: 'Too vague ("thing") or wrong (the wrong species) makes the LoRA learn badly. Empty works but is weaker.',
  },
  keepChips: {
    title: 'Keep chips',
    what: 'Things the new pictures must not change. Face, hair and body are always kept.',
    example: 'Keep markings: scars, tattoos, freckles. Keep clothing: only if the outfit is part of the character, for example a uniform.',
    ifWrong: 'Keeping clothing means every picture wears the same clothes, so the LoRA bakes them in. Leave it off unless the outfit really is the character. Switching it on turns New outfit off.',
  },
  keepNote: {
    title: 'Anything else it must keep',
    what: 'A short note about one detail the new pictures must keep.',
    example: 'a scar over the left eyebrow',
    ifWrong: 'Do not describe the room or the clothes here. Details that you want kept in every picture are baked into the LoRA. Empty is fine.',
  },
  ideas: {
    title: 'Your ideas',
    what: 'Places, clothes, moods or things you want to see. Each new picture gets one of them worked in, so the set shows what you asked for.',
    example: 'rainy street at night, a red scarf, a snowy cabin',
    ifWrong: 'Left empty, the app picks the places and clothes itself. A very odd idea can make the face drift, so check it in Pick.',
  },
  change: {
    title: 'What can change',
    what: 'Each new picture mixes the things you tick: a new camera view, pose, place, outfit and light (the plain turnaround views are separate and always made). The face, hair and body stay the same person.',
    example: 'All five ticked gives the most variety. Untick New outfit (or tick Keep clothing) if the outfit is part of the character.',
    ifWrong: 'Too few ticked and the pictures look alike, which teaches the LoRA the wrong things.',
  },
  turn: {
    title: 'Turnaround',
    what: 'Seven views round your character on the plain background: front-right, right side, back-right, back, back-left, left side and front-left. Your clean start is the front. They are always made once, so the LoRA always sees the back and the sides.',
    example: 'Back and side views are what let the LoRA draw your character from behind.',
    ifWrong: 'A view that comes out wrong can be rejected in Pick, and Make more fills the gap.',
  },
  count: {
    title: 'How many other pictures',
    what: 'How many new pictures to make. For a character each one mixes the changes you tick (camera view, pose, place, outfit, light), on top of the 7 turnaround views. For other kinds, per group. Poses in new places: new pose, new place and new outfit each time. Outfits: different clothes. Light in new places: different light and place.',
    example: 'Defaults add up to about 18. About 15 to 30 kept pictures train well.',
    ifWrong: 'Too few and the LoRA copies your one picture. Too many costs PC time (about 40 seconds each). More of one kind and none of the others leaves a gap.',
  },
  pick: {
    title: 'Keep or reject',
    what: 'You decide which pictures the LoRA learns from. Only the ones you keep are trained on.',
    example: 'Keep: same face, but a different place, clothes and light. Reject: the face changed, odd hands, or the same room again.',
    ifWrong: 'Keeping a bad picture teaches the LoRA the mistake. If you reject, tap the reason: the app uses it next round.',
  },
  base: {
    title: 'Clean start',
    what: 'One picture of the same person on a plain background, made from your starting picture. All the new pictures are made from this one instead of your original.',
    example: 'Use this: the face matches. Make another: the face drifted. Use my original: it is already on a plain background.',
    ifWrong: 'If the clean picture has a different face, everything made from it will too. Make another until it looks right.',
  },
  r2count: {
    title: 'Pictures to make with your LoRA',
    what: 'How many round 2 pictures the rough LoRA draws from the trigger word, in new places and poses.',
    example: '12',
    ifWrong: 'Too few gives little to choose from. You pick the good ones afterwards, so a few extra is fine.',
  },
  steps: {
    title: 'Training steps',
    what: 'How long the PC trains. Set for you: a rough first LoRA (500 steps, about 26 minutes), then the final one (1500 steps, about 82 minutes).',
    example: 'The Train tab shows the same number. It is filled in when you tap Open in Train.',
    ifWrong: 'Too few steps (250) and the LoRA has not learned it. Too many can make it copy the pictures too exactly.',
  },
};

export const fieldHelp = (id) => FIELD_HELP[id] || null;
