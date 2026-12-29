// song-words.js - what a song preset with "song" in its manifest (MiniMax Music 3) needs from a short style and
// short lyrics. Used by applyPresetParams (the form, batches and Notion rows alike). No DOM here.
//  * The model was made for a description in three parts (Global Metadata / Vocal Details / Arrangement).
//  * It ends a song when the words run out, also far below the length asked for: instrumental sections are added
//    first, then the chorus is sung again.

const SECTION = /^\s*\[([^\]\n]+)\]\s*$/;
const letters = (t) => [...String(t || '').replace(/\[[^\]]*\]|\s+/g, '')].length;
export const noVocals = (lyrics) => !letters(lyrics);

const LAYOUT = /\b(global metadata|vocal details|arrangement)\s*:/i;
const VOICE = /\b(vocals?|voices?|singers?|singing|sung|rap(per|ped|ping)?|choirs?|duets?|harmon(y|ies)|falsetto|a cappella)\b/i;
const NO_VOICE = /\b(instrumental|no (vocals?|voices?|singing)|without (vocals?|voices?|singing))\b/i;
const PLAYS = /\b(guitars?|pianos?|strings?|violins?|cellos?|drums?|percussion|bass|808s?|synths?|synthesi[sz]ers?|organs?|brass|horns?|trumpets?|sax(ophones?)?|flutes?|harps?|banjos?|ukuleles?|orchestra(l)?|pads?|beats?|claps?|keys|keyboards?|bells?|accordions?|fiddles?|mandolins?)\b/i;
const sentence = (parts) => { const t = parts.join(', ').trim(); return t ? `${t[0].toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? '' : '.'}` : ''; };

/** A short style text in the layout the model expects; one already written that way is left alone. */
export function songCaption(style, instrumental = false) {
  const text = String(style || '').trim();
  if (!text || LAYOUT.test(text)) return text;
  const parts = text.split(/[,;\n]+|(?<=[a-z)])\.\s+/i).map((x) => x.trim().replace(/\.$/, '')).filter(Boolean);
  const voice = parts.filter((x) => VOICE.test(x) && !NO_VOICE.test(x)), plays = parts.filter((x) => PLAYS.test(x) && !voice.includes(x));
  return [
    `Global Metadata: ${sentence([text])}`,
    `Vocal Details: ${instrumental ? 'No vocals. Purely instrumental.' : sentence(voice) || 'A clear lead vocal that fits the style, with light harmonies in the chorus.'}`,
    `Arrangement: ${sentence(plays) || 'Instruments that fit the style.'} The parts change from section to section and build toward ${instrumental ? 'the end' : 'the chorus'}.`,
  ].join('\n\n');
}

/** Lyrics as sections: [{ tag, text }]; the words before the first tag have an empty tag. */
function sections(lyrics) {
  const out = [];
  for (const line of String(lyrics || '').replace(/\r\n?/g, '\n').split('\n')) {
    const m = SECTION.exec(line);
    if (m) out.push({ tag: m[1].trim(), lines: [] });
    else if (out.length) out.at(-1).lines.push(line);
    else if (line.trim()) out.push({ tag: '', lines: [line] });
  }
  return out.map(({ tag, lines }) => ({ tag, text: lines.join('\n').trim() }));
}
const is = (s, re) => re.test(s.tag);
const INTRO = /^intro/i, OUTRO = /^outro/i, CHORUS = /^chorus/i, INST = /^(instrumental|inst|solo|break)/i;

// How long a part takes, roughly. Measured on 2026-12-28: a verse and a chorus of 240 letters gave 27 to 35 s,
// and with an intro, an instrumental, that chorus again and an outro the full 60 s.
const secondsOf = (s) => (s.text ? letters(s.text) / 8 : is(s, INTRO) || is(s, OUTRO) ? 6 : 10);
const total = (list) => list.reduce((n, s) => n + secondsOf(s), 0);
const plainSong = (seconds) => (seconds <= 45 ? 'Intro Verse Chorus Outro' : seconds <= 120 ? 'Intro Verse Chorus Bridge Chorus Outro' : 'Intro Verse Chorus Verse Chorus Bridge Solo Chorus Outro').split(' ');

/**
 * The lyrics to send for a song of up to `seconds`. -> { lyrics, repeats } (repeats: how many times the chorus was added)
 */
export function songLyrics(lyrics, seconds) {
  let list = sections(lyrics);
  const write = (l) => l.map((s) => [s.tag && `[${s.tag}]`, s.text].filter(Boolean).join('\n')).join('\n\n');
  if (noVocals(lyrics)) {
    // An instrumental needs empty section tags, or it can stop early. Sections typed by hand stay as they are.
    const own = list.filter((s) => !/^instrumental$/i.test(s.tag));
    return { lyrics: own.length ? write(list) : plainSong(seconds).map((t) => `[${t}]`).join('\n\n'), repeats: 0 };
  }
  // Words without any tag: the block that comes back is the chorus, the others are verses.
  if (list.length === 1 && !list[0].tag) {
    const blocks = list[0].text.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);
    list = blocks.map((text) => ({ tag: blocks.filter((x) => x.toLowerCase() === text.toLowerCase()).length > 1 ? 'Chorus' : 'Verse', text }));
  }
  if (list[0] && !list[0].tag) list[0].tag = 'Verse';
  const enough = seconds * 0.8;
  if (total(list) >= enough) return { lyrics: write(list), repeats: 0 };
  if (!list.some((s) => is(s, INTRO))) list.unshift({ tag: 'Intro', text: '' });
  if (!list.some((s) => is(s, OUTRO))) list.push({ tag: 'Outro', text: '' });
  const put = (s) => { const at = list.findIndex((x) => is(x, OUTRO)); list.splice(at < 0 ? list.length : at, 0, s); };
  if (total(list) < enough && !list.some((s) => is(s, INST))) put({ tag: 'Instrumental', text: '' });
  const chorus = list.find((s) => is(s, CHORUS) && s.text);
  let repeats = 0;
  while (chorus && repeats < 3 && total(list) < enough) {
    if (repeats) put({ tag: 'Instrumental', text: '' });
    put({ ...chorus });
    repeats++;
  }
  return { lyrics: write(list), repeats };
}

/** What to tell the person about the words that are sent, or ''. */
export function songNote(manifest, params = {}) {
  if (!manifest?.song) return '';
  const n = songLyrics(params.lyrics, Number(params.seconds) || 60).repeats;
  return n ? `The lyrics are short for ${Number(params.seconds) || 60} s, so the chorus is sung ${n === 1 ? 'once more' : `${n} more times`}` : '';
}

/** Rewrites the style and lyrics nodes of a filled graph. song: { caption, lyrics, seconds } (node ids, each with its text in "value"). */
export function arrangeSong(workflow, song) {
  const v = (id) => workflow[id]?.inputs;
  const style = v(song.caption), words = v(song.lyrics), seconds = Number(v(song.seconds)?.value) || 60;
  if (!style || !words) return workflow;
  style.value = songCaption(style.value, noVocals(words.value));
  words.value = songLyrics(words.value, seconds).lyrics;
  return workflow;
}
