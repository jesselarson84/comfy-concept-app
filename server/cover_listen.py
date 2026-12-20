"""cover_listen.py - what does this clip sound like? (cover art for audio with no saved prompt)

  python -I cover_listen.py <16 kHz mono wav> <48 kHz mono wav>   ->  one JSON line on stdout

Runs on the CPU in ComfyUI's Python, so it takes no GPU memory:
  * Whisper large-v3-turbo (MIT) writes down any words. It makes up a few words on instrumentals
    ("Thank you"), so the words are dropped when there are under 0.4 per second of audio, or when
    Whisper is unsure of them (average log-probability under -0.4). On 14 test files that kept every
    real one and dropped every made-up one.
  * CLAP laion/larger_clap_music_and_speech (Apache 2.0) names the genre, mood and instruments by
    comparing the sound with short text descriptions. Its guesses are rough, so the app also keeps a
    "New cover" button.
Both models load from the Hugging Face cache (HF_HUB_OFFLINE=1): nothing is downloaded here.
"""
import json
import os
import sys

os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
os.environ.setdefault("TRANSFORMERS_VERBOSITY", "error")

import numpy as np
import torch
from scipy.io import wavfile

MIN_WORDS_PER_SEC = 0.4
MIN_AVG_LOGPROB = -0.4
MAX_SECONDS = 180  # words of a long song: its first three minutes are enough for a cover

GENRES = ["pop", "rock", "metal", "hip hop", "rap", "electronic dance", "ambient", "classical orchestral", "cinematic trailer",
          "jazz", "blues", "country", "folk acoustic", "reggae", "latin", "r&b soul", "funk", "synthwave", "lo-fi chill", "punk",
          "children's song", "video game chiptune", "sound effects", "spoken word", "a person speaking"]
MOODS = ["happy and upbeat", "sad and melancholic", "dark and ominous", "calm and peaceful", "epic and powerful", "romantic",
         "angry and aggressive", "dreamy", "tense and suspenseful", "playful and funny", "mysterious", "triumphant"]
INSTRUMENTS = ["piano", "acoustic guitar", "electric guitar", "drums", "synthesizer", "strings and violin", "brass and trumpet",
               "flute", "bass", "choir", "female vocals", "male vocals", "orchestra", "saxophone", "harp"]


def load_wav(path):
    sr, data = wavfile.read(path)
    if data.ndim > 1:
        data = data.mean(axis=1)
    if data.dtype == np.int16:
        data = data.astype(np.float32) / 32768.0
    elif data.dtype == np.int32:
        data = data.astype(np.float32) / 2147483648.0
    else:
        data = data.astype(np.float32)
    return sr, data


def words(wav16):
    from transformers import WhisperForConditionalGeneration, WhisperProcessor
    name = "openai/whisper-large-v3-turbo"
    proc = WhisperProcessor.from_pretrained(name)
    model = WhisperForConditionalGeneration.from_pretrained(name, torch_dtype=torch.float32).eval()
    sr, audio = load_wav(wav16)
    seconds = len(audio) / sr
    audio = audio[: MAX_SECONDS * sr]
    texts, logp, ntok = [], 0.0, 0
    step = 30 * sr
    for i in range(0, len(audio), step):
        chunk = audio[i:i + step]
        if len(chunk) < sr:  # under a second: nothing to hear
            continue
        feats = proc(chunk, sampling_rate=sr, return_tensors="pt").input_features
        with torch.inference_mode():
            out = model.generate(feats, task="transcribe", return_dict_in_generate=True, output_scores=True, max_new_tokens=220)
        seq = out.sequences
        try:
            sc = model.compute_transition_scores(seq, out.scores, normalize_logits=True)[0]
            n = sc.shape[0]
            logp += float(sc.sum())
            ntok += int(n)
        except Exception:
            pass
        texts.append(proc.batch_decode(seq, skip_special_tokens=True)[0].strip())
    text = " ".join(t for t in texts if t).strip()
    n_words = len(text.split())
    audio_s = min(seconds, MAX_SECONDS)
    wps = n_words / max(audio_s, 1.0)
    avg = (logp / ntok) if ntok else -9.0
    keep = n_words > 0 and wps >= MIN_WORDS_PER_SEC and avg >= MIN_AVG_LOGPROB
    return {"text": text if keep else "", "heardWords": n_words, "wordsPerSec": round(wps, 3), "avgLogprob": round(avg, 3), "kept": bool(keep), "seconds": round(seconds, 1)}


def sound(wav48):
    from transformers import ClapModel, ClapProcessor
    name = "laion/larger_clap_music_and_speech"
    proc = ClapProcessor.from_pretrained(name)
    model = ClapModel.from_pretrained(name).eval()
    sr, audio = load_wav(wav48)
    n = 10 * sr
    # three 10 s crops (start, middle, end) so a long song is not judged by its intro alone
    crops = [audio[: n]] if len(audio) <= n else [audio[int(p * (len(audio) - n)): int(p * (len(audio) - n)) + n] for p in (0.1, 0.5, 0.9)]

    def feat(x):
        # transformers 5 returns an output object, older versions a tensor
        if torch.is_tensor(x):
            return x
        return x.pooler_output if getattr(x, "pooler_output", None) is not None else x[0]

    def pick(labels, template, k):
        with torch.inference_mode():
            t = proc(text=[template.format(x) for x in labels], return_tensors="pt", padding=True)
            te = feat(model.get_text_features(**t))
            te = te / te.norm(dim=-1, keepdim=True)
            a = proc(audio=crops, sampling_rate=sr, return_tensors="pt")
            ae = feat(model.get_audio_features(**a))
            ae = ae / ae.norm(dim=-1, keepdim=True)
            sim = (ae @ te.T).mean(0)
            probs = torch.softmax(sim * 100.0, dim=-1)
        idx = torch.argsort(probs, descending=True)[:k]
        return [(labels[int(i)], round(float(probs[int(i)]), 3)) for i in idx]

    return {
        "genre": pick(GENRES, "This is the sound of {}.", 2),
        "mood": pick(MOODS, "This music sounds {}.", 2),
        "instruments": pick(INSTRUMENTS, "This music features {}.", 3),
    }


def main():
    if len(sys.argv) < 3:
        print(json.dumps({"error": "usage: cover_listen.py <16k wav> <48k wav>"}))
        return
    out = {}
    try:
        out["words"] = words(sys.argv[1])
    except Exception as e:  # noqa: BLE001 - report, never crash the app
        out["words"] = {"text": "", "error": str(e)[:200]}
    try:
        out["sound"] = sound(sys.argv[2])
    except Exception as e:  # noqa: BLE001
        out["sound"] = {"error": str(e)[:200]}
    sys.stdout.write(json.dumps(out) + "\n")


if __name__ == "__main__":
    main()
