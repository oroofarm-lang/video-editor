import logging
import math
import os
import shutil
import subprocess
import sys
import unicodedata
from functools import lru_cache
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic

import av
from imageio_ffmpeg import get_ffmpeg_exe
from PIL import Image, ImageColor, ImageDraw, ImageFilter, ImageFont, features

ROOT = Path(__file__).resolve().parent
DATA_ROOT = Path(os.environ.get("VIDEO_EDITOR_DATA", str(ROOT))).expanduser().resolve()
FFMPEG = os.environ.get("VIDEO_EDITOR_FFMPEG") or shutil.which("ffmpeg") or get_ffmpeg_exe()
LOCAL_MODEL = ROOT / "models/ivrit-turbo"
MODEL = "ivrit-ai/whisper-large-v3-turbo-ct2"
os.environ.setdefault("HF_HOME", str(DATA_ROOT / "model-cache" if DATA_ROOT != ROOT else ROOT / "models"))
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ["HF_HUB_OFFLINE"] = "1"
model = None


def ff(*args):
    result = subprocess.run(
        [FFMPEG, "-nostdin", "-hide_banner", "-y", *map(str, args)],
        capture_output=True, text=True, errors="replace",
    )
    if result.returncode:
        raise RuntimeError(result.stderr[-3500:])
    return result.stderr


def inspect(source):
    with av.open(str(source)) as container:
        stream = next((s for s in container.streams.video if not (s.disposition & s.disposition.attached_pic)), None)
        if stream is None:
            raise ValueError("הקובץ אינו מכיל סרטון")
        codec = stream.codec_context
        frame = next(container.decode(stream))
        rotation = getattr(frame, "rotation", 0)
        width, height = codec.width, codec.height
        if abs(rotation) % 180 == 90:
            width, height = height, width
        duration = (float(stream.duration * stream.time_base) if stream.duration and stream.time_base
                    else float(container.duration or 0) / av.time_base)
        if not duration:
            raise ValueError("לא ניתן לזהות את אורך הסרטון")
        return dict(width=width, height=height, duration=duration, fps=frame_rate(stream),
                    audio=bool(container.streams.audio), pix_fmt=codec.pix_fmt or frame.format.name,
                    primaries=codec.color_primaries, transfer=codec.color_trc,
                    matrix=codec.colorspace, range=codec.color_range)


def frame_rate(stream):
    for rate in (stream.average_rate, stream.guessed_rate, stream.base_rate):
        try:
            value = float(rate) if rate else 0
        except (TypeError, ZeroDivisionError):
            value = 0
        if 1 <= value <= 240:
            return round(value, 6)
    return 30.0


def video_fps(source):
    with av.open(str(source)) as container:
        stream = next(s for s in container.streams.video if not (s.disposition & s.disposition.attached_pic))
        return frame_rate(stream)


THUMB_HEIGHT = 96


THUMB_COLUMNS = 40
THUMB_LIMIT = 3000


def thumbnails(preview, target, duration, fps):
    """Write a grid sprite with one image per frame (sampled for long videos) and return its layout."""
    frames = max(1, round(duration * fps))
    count = min(frames, THUMB_LIMIT)
    width = round(THUMB_HEIGHT * 9 / 16)
    columns = min(THUMB_COLUMNS, count)
    rows = math.ceil(count / columns)
    sample = f"fps={count / duration:.6f}:round=down," if count < frames else ""
    ff("-i", preview, "-vf", f"{sample}scale={width}:{THUMB_HEIGHT},tile={columns}x{rows}",
       "-frames:v", 1, "-q:v", 5, target)
    return dict(count=count, columns=columns, rows=rows, width=width, height=THUMB_HEIGHT,
                interval=duration / count)


def fit(w, h):
    return f"scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1"


def proxy(source, path, meta):
    ff("-i", source, "-map", "0:V:0", "-vf", instagram_base(meta, 540, 960), "-an",
       "-c:v", "libx264", "-preset", "veryfast", "-crf", 23,
       "-pix_fmt", "yuv420p", "-movflags", "+faststart", path / "preview.mp4")


def audio_track(source, target, duration, silent=False):
    inputs = ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono"] if silent else ["-i", source]
    samples = round(duration * 48000)
    ff(*inputs, "-map", "0:a:0", "-af",
       f"aresample=48000:async=1:first_pts=0,apad,atrim=end_sample={samples}",
       "-c:a", "pcm_s16le", target)


def group(words, limit, duration=math.inf):
    # Score all possible breaks, preferring groups of 2–4 and breaks at pauses/punctuation.
    count = len(words)
    scores = [0.0] * (count + 1)
    stops = [0] * count
    for i in range(count - 1, -1, -1):
        candidates = []
        for end in range(i + 1, min(i + 4, count) + 1):
            label = " ".join(w["text"] for w in words[i:end])
            if len(label) > limit and end > i + 1:
                break
            cost = 4 if end == i + 1 else 1
            if end < count:
                gap = words[end]["start"] - words[end - 1]["end"]
                if label.endswith((".", "?", "!", ",", "…", ":")) or gap > 0.25:
                    cost -= 0.8
            candidates.append((cost + scores[end], -end))
            if end < count and (label.endswith((".", "?", "!")) or
                                words[end]["start"] - words[end - 1]["end"] > 0.55):
                break
        scores[i], stop = min(candidates)
        stops[i] = -stop
    rows = []
    i = 0
    while i < count:
        end = stops[i]
        start = max(words[i]["start"], rows[-1]["end"] if rows else 0)
        stop = min(duration, max(words[end - 1]["end"], words[end - 1]["start"] + .08))
        if end < count:
            stop = min(stop, words[end]["start"])
        if stop > start:
            rows.append(dict(start=start, end=stop, text=" ".join(w["text"] for w in words[i:end])))
        i = end
    return rows


def transcribe(track, duration, limit):
    import numpy as np
    from faster_whisper import WhisperModel
    global model
    if model is None:
        location = os.environ.get("VIDEO_EDITOR_MODEL") or (
            str(LOCAL_MODEL) if (LOCAL_MODEL / "model.bin").exists() else MODEL
        )
        model = WhisperModel(location, device="cpu", compute_type="int8",
                             cpu_threads=6, local_files_only=True)
    decoded = subprocess.run([FFMPEG, "-nostdin", "-loglevel", "error", "-i", str(track),
                              "-ac", "1", "-ar", "16000", "-f", "f32le", "-"],
                             capture_output=True, check=True)
    samples = np.frombuffer(decoded.stdout, dtype="<f4")
    segments, _ = model.transcribe(samples, language="he", word_timestamps=True, vad_filter=True)
    words = []
    for segment in segments:
        for word in segment.words or []:
            text = word.word.strip()
            if not text or not math.isfinite(word.start) or not math.isfinite(word.end):
                continue
            start = max(0, min(duration, word.start))
            end = max(start, min(duration, word.end))
            words.append(dict(start=start, end=end, text=text))
    words.sort(key=lambda word: word["start"])
    for current, following in zip(words, words[1:]):
        current["end"] = min(current["end"], following["start"])
    return words, group(words, limit, duration)


SEPARATION_MODEL = "model_bs_roformer_ep_317_sdr_12.9755.ckpt"


MIX_FORMAT = "aformat=sample_rates=48000:channel_layouts=stereo"


def loudness(track, as_mixed=False):
    # as_mixed measures the track exactly as the export mix hears it (48 kHz stereo).
    chain = f"{MIX_FORMAT}," if as_mixed else ""
    log = ff("-i", track, "-af", chain + "ebur128=framelog=quiet", "-f", "null", "-")
    import re
    match = re.findall(r"I:\s+(-?[\d.]+|-inf) LUFS", log)
    value = float(match[-1]) if match and match[-1] != "-inf" else -70.0
    return max(-70.0, value)


def separate(source, temp, duration):
    """Split speech from music and effects. Returns (speech, background) or None."""
    cli = ROOT / ".reverbenv/bin/audio-separator"
    model_dir = ROOT / "models/separation"
    if not (cli.exists() and (model_dir / SEPARATION_MODEL).is_file()):
        return None
    out = temp / "stems"
    out.mkdir()
    env = dict(os.environ, PATH=f"{ROOT / 'bin'}{os.pathsep}{os.environ.get('PATH', '')}",
               PYTORCH_ENABLE_MPS_FALLBACK="1", OMP_NUM_THREADS="4")
    try:
        subprocess.run([str(cli), str(source), "--model_filename", SEPARATION_MODEL,
                        "--model_file_dir", str(model_dir), "--output_dir", str(out),
                        "--output_format", "WAV"], check=True, capture_output=True, env=env, timeout=3600)
        stems = {p.name.lower(): p for p in out.iterdir() if p.is_file()}
        speech = next(p for name, p in stems.items() if "(vocals)" in name)
        background = next(p for name, p in stems.items() if "(instrumental)" in name)
    except (subprocess.SubprocessError, OSError, StopIteration) as exc:
        logging.warning("Separation failed: %s", getattr(exc, "stderr", None) or exc)
        return None
    samples = round(duration * 48000)
    fixed = f"aresample=48000,asetpts=N/SR/TB,apad,atrim=end_sample={samples}"
    music = temp / "music.wav"
    ff("-i", background, "-af", fixed + ",aformat=channel_layouts=stereo", "-c:a", "pcm_s24le", music)
    voice = temp / "speech.wav"
    ff("-i", speech, "-af", fixed, "-ac", 1, "-c:a", "pcm_s24le", voice)
    return voice, music, loudness(speech, as_mixed=True)


def enhance(path, duration):
    """Clean the speech. When possible, keep the music and effects as their own track."""
    clean = path / "original.wav"
    notes = []
    music_gain = None
    with TemporaryDirectory(dir=path) as tmp:
        temp = Path(tmp)
        mono = temp / "mono.wav"
        stems = separate(clean, temp, duration)
        if stems:
            clean, music, speech_level = stems
            notes.append("הפרדת מוזיקה ודיבור")
        else:
            ff("-i", clean, "-ac", 1, "-ar", 48000, mono)
            clean = mono
        denoise = []
        runner = ROOT / ".dfenv/bin/python"
        df_model = ROOT / "models/DeepFilterNet3"
        if runner.exists() and (df_model / "config.ini").exists():
            try:
                filtered = temp / "filtered.wav"
                subprocess.run([str(runner), str(ROOT / "denoise.py"), str(clean), str(filtered),
                                str(df_model)], check=True, capture_output=True, timeout=900,
                               text=True, env=dict(os.environ, OMP_NUM_THREADS="2"))
                clean = filtered
                notes.append("DeepFilterNet3")
            except (subprocess.SubprocessError, OSError) as exc:
                logging.warning("DeepFilterNet failed: %s", getattr(exc, "stderr", None) or exc)
                denoise = ["afftdn=nf=-30"]
        else:
            denoise = ["afftdn=nf=-30"]
        if denoise:
            notes.append("FFmpeg afftdn")
        polish = [*denoise, "highpass=f=80", "deesser=i=0.2:m=0.25:f=0.5",
                  "equalizer=f=300:t=q:w=1:g=-1.5", "equalizer=f=4000:t=q:w=1:g=2",
                  "loudnorm=I=-16:TP=-1.5:LRA=11", "aresample=48000"]
        polished = temp / "polished.wav"
        ff("-i", clean, "-af", ",".join(polish), "-c:a", "pcm_s24le", polished)
        clean = polished
        cli = ROOT / ".reverbenv/bin/audio-separator"
        model_dir = ROOT / "models/dereverb"
        checkpoint = "dereverb_mel_band_roformer_mono_anvuew.ckpt"
        if (cli.exists() and (model_dir / checkpoint).is_file() and
                (model_dir / "dereverb_mel_band_roformer_anvuew.yaml").is_file() and
                (model_dir / "download_checks.json").is_file()):
            try:
                ff_dir = ROOT / "bin"
                env = dict(os.environ, PATH=f"{ff_dir}{os.pathsep}{os.environ.get('PATH', '')}",
                           PYTORCH_ENABLE_MPS_FALLBACK="1", OMP_NUM_THREADS="4")
                subprocess.run([str(cli), str(polished), "--model_filename", checkpoint,
                                "--model_file_dir", str(model_dir), "--output_dir", tmp,
                                "--output_format", "WAV"],
                               check=True, capture_output=True, env=env)
                # The separator may still pick its own container (FLAC by default), so accept any.
                clean = next(p for p in temp.iterdir()
                             if p.is_file() and "(noreverb)" in p.name.lower())
                notes.append("הסרת הד")
            except (subprocess.SubprocessError, OSError, StopIteration) as exc:
                logging.warning("De-reverb failed: %s", getattr(exc, "stderr", None) or exc)
                notes.append("הסרת הד נכשלה")
        else:
            notes.append("הסרת הד אינה זמינה")
        samples = round(duration * 48000)
        final_filter = ("aformat=channel_layouts=mono,loudnorm=I=-16:TP=-1.5:LRA=11,"
                        f"aresample=48000,asetpts=N/SR/TB,apad,atrim=end_sample={samples}")
        ff("-i", clean, "-af", final_filter, "-ac", 1, temp / "enhanced.wav")
        if stems:
            # Gain that keeps the music at the same level relative to the speech as in the original.
            music_gain = round(loudness(temp / "enhanced.wav", as_mixed=True) - speech_level, 2)
            music.replace(path / "music.wav")
        else:
            (path / "music.wav").unlink(missing_ok=True)
        (temp / "enhanced.wav").replace(path / "enhanced.wav")
    return " · ".join(notes), music_gain


MIX_DEFAULT = dict(voice=0.0, music=0.0, music_on=True)


def mix_plan(data, path):
    """The audio mix the export should use: (voice track, music gain dB or None, voice gain dB)."""
    mix = MIX_DEFAULT | data.get("mix", {})
    voice = path / f"{data['audio']}.wav"
    music = path / "music.wav"
    gain = None
    if (mix["music_on"] and data["audio"] != "original" and music.is_file()
            and data.get("music_gain") is not None):
        gain = data["music_gain"] + mix["music"]
    return voice, gain, mix["voice"]


def mixed_audio(data, path, target):
    voice, music_gain, voice_gain = mix_plan(data, path)
    if music_gain is None and not voice_gain:
        return voice
    samples = round(data["meta"]["duration"] * 48000)
    limit = "alimiter=limit=0.891:attack=5:release=50:level=false"
    tail = f"aresample=48000,apad,atrim=end_sample={samples}"
    if music_gain is None:
        ff("-i", voice, "-af", f"volume={voice_gain}dB,{limit},{tail}", "-c:a", "pcm_s24le", target)
    else:
        graph = (f"[0:a]{MIX_FORMAT},volume={voice_gain}dB[v];"
                 f"[1:a]{MIX_FORMAT},volume={music_gain}dB[m];"
                 f"[v][m]amix=inputs=2:normalize=0:duration=first,{limit},{tail}")
        ff("-i", voice, "-i", path / "music.wav", "-filter_complex", graph, "-c:a", "pcm_s24le", target)
    return target


FONT_DIRS = [ROOT / "fonts"]
if DATA_ROOT != ROOT:
    FONT_DIRS.insert(0, DATA_ROOT / "fonts")
if sys.platform == "darwin":
    FONT_DIRS += [Path("/System/Library/Fonts"), Path("/Library/Fonts"), Path.home() / "Library/Fonts"]
elif sys.platform == "win32":
    FONT_DIRS += [Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts",
                  Path(os.environ.get("LOCALAPPDATA", str(Path.home() / "AppData/Local"))) / "Microsoft/Windows/Fonts"]
else:
    FONT_DIRS += [Path("/usr/share/fonts"), Path("/usr/local/share/fonts"),
                  Path(os.environ.get("XDG_DATA_HOME", str(Path.home() / ".local/share"))) / "fonts",
                  Path.home() / ".fonts"]
FONT_SUFFIXES = {".ttf", ".otf", ".ttc", ".otc"}

DEFAULT = dict(font="", size=2.65, position=64, position_x=50, shadow=35, outline=0,
               outline_color="#000000", effect="none", effect_color="#301d10",
               limit=19, color="#ffffff", punctuation=True, caption_offset=0, motion="none", motion_duration=.65, alternate_font="")
CAPTION_EFFECTS = {"none", "plate", "glow", "marker", "offset", "sticker"}
CAPTION_MOTIONS = {"none", "typewriter", "words", "fade", "rise", "pop"}
MOTION_FPS = 12
HEBREW_LETTERS = "אבגדהוזחטיךכלםמןנסעףפץצקרשת"


def load_caption_font(path, size):
    font = ImageFont.truetype(str(path), max(1, size))
    if path == ROOT / "fonts/Assistant.ttf":
        font.set_variation_by_axes([800])
    return font


@lru_cache(maxsize=1024)
def supports_hebrew(path, modified, length):
    # FreeType returns a replacement glyph for missing characters without raising.
    try:
        font = load_caption_font(path, 48)
        def glyph(char):
            mask = font.getmask(char)
            return mask.size, bytes(mask)

        missing = glyph("\u0378")
        return all((letter := glyph(char)) != missing and any(letter[1])
                   for char in HEBREW_LETTERS)
    except (OSError, ValueError, TypeError, RuntimeError):
        return False


def fonts():
    # Refresh periodically so copied fonts appear without restarting the app.
    return font_catalog(int(monotonic() // 5))


@lru_cache(maxsize=2)
def font_catalog(refresh_window):
    choices = set()
    for folder in FONT_DIRS:
        if not folder.is_dir():
            continue
        for path in folder.rglob("*"):
            if path.suffix.lower() not in FONT_SUFFIXES:
                continue
            try:
                info = path.stat()
                if path.is_file() and supports_hebrew(path, info.st_mtime_ns, info.st_size):
                    choices.add(path)
            except OSError:
                continue
    ordered = sorted(choices, key=lambda p: (p.parent != ROOT / "fonts", p.stem.casefold(), str(p)))
    return tuple(ordered)


def font_path(key):
    choices = fonts()
    if key:
        return next((p for p in choices if str(p) == key), None)
    for name in ("Assistant.ttf", "Arial Hebrew.ttc", "Arial.ttf", "DejaVuSans.ttf"):
        match = next((p for p in choices if p.name == name), None)
        if match:
            return match
    return choices[0] if choices else None


def motion_window(style, duration):
    return min(style.get("motion_duration", DEFAULT["motion_duration"]), duration * .8)


def caption_phase(style, elapsed, duration):
    window = motion_window(style, duration)
    if style.get("motion", "none") == "none" or window <= 0 or elapsed >= window:
        return 1
    steps = math.ceil(window * MOTION_FPS)
    return (min(steps - 1, math.floor(max(0, elapsed) * steps / window)) + 1) / (steps + 1)


def caption_style(style, index):
    alternate = style.get("alternate_font")
    return style | {"font": alternate} if alternate and index % 2 else style


def reveal_text(label, motion, phase):
    if motion == "words":
        parts = label.split()
        return " ".join(parts[:math.ceil(len(parts) * phase)])
    letters = []
    for char in label:
        if letters and (unicodedata.category(char).startswith("M") or char == "\u200d"
                        or letters[-1].endswith("\u200d")):
            letters[-1] += char
        else:
            letters.append(char)
    return "".join(letters[:math.ceil(len(letters) * phase)]).rstrip()


def without_punctuation(text):
    return "".join(char for char in text if not unicodedata.category(char).startswith("P"))


def speech_cues(rows, words, punctuation):
    from bisect import bisect_left

    recognized = sorted((word for word in words if without_punctuation(word["text"]).strip()),
                        key=lambda word: word["start"])
    starts = [word["start"] for word in recognized]
    cues = []
    for row in rows:
        first = bisect_left(starts, row["start"] - .001)
        last = bisect_left(starts, row["end"] - .001, first)
        window = recognized[first:last]
        label = row["text"] if punctuation else without_punctuation(row["text"])
        tokens = label.split()
        expected = [without_punctuation(token).casefold() for token in tokens]
        actual = [without_punctuation(word["text"]).casefold() for word in window]
        if not expected or expected != actual:
            cues.append([])
            continue
        cues.append([max(0, word["start"] - row["start"]) for word in window])
    return cues


def speech_phases(cues, duration):
    phases = [(0, 0)]
    for count, cue in enumerate(cues, 1):
        # Midpoint of this word count's phase so ceil is stable across renderers.
        phase = 1 if count == len(cues) else (count - .5) / len(cues)
        if cue < duration:
            if phases[-1][0] == cue:
                phases[-1] = (cue, phase)
            else:
                phases.append((cue, phase))
    return phases


def caption(label, style, w, h, phase=1):
    image = Image.new("RGBA", (w, h))
    style = DEFAULT | style
    if not style["punctuation"]:
        label = without_punctuation(label)
    label = " ".join(label.split())
    if not label or phase == 0:
        return image, h
    path = font_path(style["font"]) if style["font"] else None
    path = path or font_path("")
    if not path:
        raise ValueError("לא נמצא פונט שתומך בעברית")
    rtl = {"direction": "rtl", "language": "he"} if features.check_feature("raqm") else {}
    from bidi import get_display

    def visual(text):
        return text if rtl else get_display(text)

    logical = label
    label = visual(logical)
    motion = style["motion"]
    target_height = h * style["size"] / 100
    draw = ImageDraw.Draw(image)

    def measure(font):
        return draw.textbbox((0, 0), label, font=font, **rtl)

    initial = load_caption_font(path, round(target_height))
    ref = draw.textbbox((0, 0), "שלום", font=initial, **rtl)
    size = round(target_height * initial.size / max(ref[3] - ref[1], initial.size / 3))
    blur = max(1, round(h / 540))
    stroke = round(style["outline"] * h / 1920)
    effect = style["effect"]
    glow = max(1, round(h * .004))
    pad_x, pad_y = max(1, round(h * .009)), max(1, round(h * .005))
    offset = max(1, round(h * .004))
    if effect == "sticker":
        stroke = max(stroke, max(1, round(h * .0035)))
    outer = max(stroke, stroke + 4 * blur if style["shadow"] else 0,
                stroke + 5 * glow if effect == "glow" else 0,
                stroke + offset if effect == "offset" else 0)
    backed = effect in {"plate", "marker"}
    margin_x = max(outer, stroke + pad_x if backed else 0)
    margin_y = max(outer, stroke + pad_y if backed else 0)
    inset = max(1, round(min(w, h) * .025))
    available = max(1, w - 2 * (inset + margin_x))
    font = load_caption_font(path, size)
    box = measure(font)
    while size > 1 and box[2] - box[0] > available:
        size = max(1, min(size - 1, int(size * available / (box[2] - box[0]))))
        font = load_caption_font(path, size)
        box = measure(font)

    x = round(w * style["position_x"] / 100 - (box[2] + box[0]) / 2)
    y = round(h * style["position"] / 100) - box[3]
    x = max(inset + margin_x - box[0], min(x, w - inset - margin_x - box[2]))
    y = max(inset + margin_y - box[1], min(y, h - inset - margin_y - box[3]))
    effect_color = ImageColor.getrgb(style["effect_color"])
    if phase < 1 and motion in {"typewriter", "words"}:
        label = visual(reveal_text(logical, motion, phase))
        partial_box = measure(font)
        # Keep the full line's leading edge and baseline fixed during the reveal.
        rtl_text = next((unicodedata.bidirectional(c) in {"R", "AL"} for c in logical
                         if unicodedata.bidirectional(c) in {"L", "R", "AL"}), True)
        edge = 2 if rtl_text else 0
        x += box[edge] - partial_box[edge]
        box = partial_box

    def blurred_text(offset, color, radius, width):
        layer = Image.new("RGBA", image.size)
        ImageDraw.Draw(layer).text((x, y + offset), label, font=font, fill=color,
                                   stroke_width=width, **rtl)
        image.alpha_composite(layer.filter(ImageFilter.GaussianBlur(radius)))

    if effect == "plate":
        px, py = pad_x + stroke, pad_y + stroke
        draw.rounded_rectangle((x + box[0] - px, y + box[1] - py,
                                x + box[2] + px, y + box[3] + py),
                               radius=py, fill=(*effect_color, 225))
    if effect == "marker":
        px = pad_x + stroke
        marker_y = y + box[1] + (box[3] - box[1]) * .48
        draw.rounded_rectangle((x + box[0] - px, marker_y, x + box[2] + px,
                                y + box[3] + pad_y), radius=pad_y, fill=(*effect_color, 210))
    if style["shadow"]:
        blurred_text(blur, (0, 0, 0, round(style["shadow"] * 2.55)), blur, stroke)
    if effect == "glow":
        blurred_text(0, (*effect_color, 255), glow, stroke + glow)
    if effect == "offset":
        draw.text((x + offset, y + offset), label, font=font, fill=effect_color,
                  stroke_width=stroke, stroke_fill=effect_color, **rtl)
    draw.text((x, y), label, font=font, fill=ImageColor.getrgb(style["color"]),
              stroke_width=stroke, stroke_fill=effect_color if effect == "sticker" else style["outline_color"],
              **rtl)
    bounds = image.getbbox(alpha_only=True)
    if bounds and phase < 1 and motion in {"fade", "rise", "pop"}:
        patch = image.crop(bounds)
        left, top = bounds[:2]
        ease = 1 - (1 - phase) ** 3
        if motion == "rise":
            top = min(h - patch.height, top + round(h * .035 * (1 - ease)))
        if motion == "pop":
            scale = .65 + .35 * ease
            small = patch.resize((max(1, round(patch.width * scale)), max(1, round(patch.height * scale))),
                                 Image.Resampling.LANCZOS)
            left += (patch.width - small.width) // 2
            top += (patch.height - small.height) // 2
            patch = small
        if motion == "fade":
            patch.putalpha(patch.getchannel("A").point(lambda value: round(value * phase)))
        image = Image.new("RGBA", (w, h))
        image.paste(patch, (left, top))
        bounds = image.getbbox(alpha_only=True)
    return image, bounds[1] if bounds else h


def overlay_input(temp, rows, style, w, h, duration, words=()):
    script = ["ffconcat version 1.0"]
    blank = temp / "blank.png"
    Image.new("RGBA", (w, h)).save(blank)
    cursor = 0.0
    top = h

    def entry(file, length):
        script.extend([f"file {file.name}", "option framerate 1000", f"duration {length:.6f}"])

    offset = style.get("caption_offset", 0)
    motion = style.get("motion", "none")
    cues = speech_cues(rows, words, style.get("punctuation", True)) if motion == "words" else None
    for index, row in enumerate(rows):
        start = row["start"] + offset
        end = row["end"] + offset
        if not row["text"] or end <= 0 or start >= duration:
            continue
        length = row["end"] - row["start"]
        if cues and cues[index]:
            phases = speech_phases(cues[index], length)
        else:
            window = motion_window(style, length) if motion != "none" else 0
            steps = math.ceil(window * MOTION_FPS)
            phases = [(step * window / steps, (step + 1) / (steps + 1)) for step in range(steps)]
            phases.append((window, 1))
        for step, (elapsed, phase) in enumerate(phases):
            left = max(cursor, start + elapsed)
            next_elapsed = phases[step + 1][0] if step + 1 < len(phases) else length
            right = min(duration, start + next_elapsed)
            if right - left < .000001:
                continue
            if left > cursor:
                entry(blank, left - cursor)
            png = temp / f"caption-{index}-{step}.png"
            layer, upper = caption(row["text"], caption_style(style, index), w, h, phase)
            top = min(top, upper)
            layer.save(png, compress_level=1)
            entry(png, right - left)
            cursor = right
    if duration > cursor:
        entry(blank, duration - cursor)
    script.extend([f"file {blank.name}", "option framerate 1000"])
    manifest = temp / "overlay.ffconcat"
    manifest.write_text("\n".join(script) + "\n")
    return manifest, top


def video_colors(meta, instagram=False):
    if instagram and meta["transfer"] in (16, 18):
        return {"color_primaries": 1, "color_trc": 1, "colorspace": 1, "range": 1}
    return {name: value for name, value in (
        ("color_primaries", meta["primaries"]), ("color_trc", meta["transfer"]),
        ("colorspace", meta["matrix"]), ("range", meta["range"]),
    ) if value not in (0, 2, None) or (name == "range" and value == 2)}


def instagram_base(meta, width=1080, height=1920):
    base = fit(width, height)
    if meta["transfer"] in (16, 18):
        base = ("zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,"
                "tonemap=mobius,zscale=t=bt709:m=bt709:r=limited," + base)
    return base + ",format=yuv420p"


def export(source, path, data):
    meta = data["meta"]
    encoders = subprocess.check_output([FFMPEG, "-hide_banner", "-encoders"], text=True)
    hevc = "libx265" in encoders
    chroma = "444" if "444" in meta["pix_fmt"] else "422" if "422" in meta["pix_fmt"] else "420"
    if meta["width"] % 2:
        chroma = "444"
    elif meta["height"] % 2 and chroma == "420":
        chroma = "422"
    original_format = f"yuv{chroma}p10le" if hevc or "10" in meta["pix_fmt"] else meta["pix_fmt"]
    outputs = [
        ("instagram.mp4", 1080, 1920, "yuv420p",
         ["-c:v", "libx264", "-profile:v", "high", "-crf", 14, "-maxrate", "30M", "-bufsize", "30M"]),
        ("original-quality.mp4", meta["width"], meta["height"], original_format,
         ["-c:v", "libx265", "-crf", 9, "-tag:v", "hvc1"] if hevc else ["-c:v", "libx264", "-crf", 12]),
    ]
    reports = {}
    with TemporaryDirectory(dir=path) as tmp:
        temp = Path(tmp)
        soundtrack = mixed_audio(data, path, temp / "mix.wav")
        for name, w, h, pix, codec in outputs:
            overlay, top = overlay_input(temp, data["rows"], data["style"], w, h, meta["duration"], data.get("words", ()))
            # Overlay at the final output depth and subsampling to keep HDR precision.
            overlay_format = {"420": "yuv420", "422": "yuv422", "444": "yuv444"}
            subsampling = next((c for c in overlay_format if c in pix), "420")
            fmt = overlay_format[subsampling] + ("p10" if "10" in pix else "")
            reference = instagram_base(meta) if name == "instagram.mp4" else f"format={pix}"
            colors = video_colors(meta, name == "instagram.mp4")
            tag_filter = ",setparams=" + ":".join(f"{key}={value}" for key, value in colors.items()) if colors else ""
            graph = f"[0:V:0]{reference}[base];[base][1:v]overlay=format={fmt}:eof_action=pass{tag_filter}[v]"
            tags = [item for key, value in colors.items()
                    for item in (f"-{'color_range' if key == 'range' else key}", value)]
            ff("-i", source, "-f", "concat", "-safe", 0, "-i", overlay,
               "-i", soundtrack, "-filter_complex_threads", 2,
               "-filter_complex", graph, "-map", "[v]", "-map", "2:a:0",
               *codec, "-preset", "fast", "-pix_fmt", pix, *tags, "-fps_mode", "passthrough",
               "-c:a", "aac", "-b:a", "320k", *(["-ac", 2] if name == "instagram.mp4" else []),
               "-movflags", "+faststart+write_colr", temp / name)
            crop_h = min(h, top) // 2 * 2
            if crop_h < 2:
                raise ValueError("אין שטח מעל הכתוביות למדידת איכות התמונה")
            crop = f"crop={w}:{crop_h}:0:0,settb=AVTB,setpts=PTS-STARTPTS"
            log = ff("-i", source, "-i", temp / name, "-filter_complex_threads", 2,
                     "-filter_complex",
                     f"[0:V:0]{reference},{crop}[ref];[1:v]format={pix},{crop}[out];[out][ref]psnr=shortest=1",
                     "-an", "-f", "null", "-")
            import re
            score = re.search(r"average:([\d.]+|inf)", log)
            if not score:
                raise RuntimeError("מדידת PSNR נכשלה")
            value = float(score.group(1))
            reports[name] = "∞" if value == float("inf") else round(value, 2)
        for name in reports:
            (temp / name).replace(path / name)
    return reports
