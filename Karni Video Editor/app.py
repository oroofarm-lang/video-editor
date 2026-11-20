import copy
import hashlib
import json
import logging
import math
import os
import re
import shutil
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path
from tempfile import NamedTemporaryFile

from flask import Flask, abort, jsonify, request, send_file
from PIL import Image

import media

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 8 * 1024**3
ROOT = media.ROOT
PROJECTS = ROOT / "projects"
PROJECTS.mkdir(exist_ok=True)
PRESETS = ROOT / "presets.json"
lock = threading.RLock()
jobs = ThreadPoolExecutor(max_workers=1)
active = set()


def atomic_json(path, data):
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as temp:
        json.dump(data, temp, ensure_ascii=False, indent=2, allow_nan=False)
    Path(temp.name).replace(path)


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def locate(key):
    if not re.fullmatch(r"[a-f0-9]{32}", key):
        abort(404)
    path = PROJECTS / key
    if not (path / "project.json").is_file():
        abort(404)
    return path


def state(path):
    return read(path / "project.json")


def save(path, data):
    atomic_json(path / "project.json", data)


def source(path):
    return next(path.glob("source.*"))


def style_values(raw):
    settings = dict(media.DEFAULT)
    for field, lo, hi in (("size", 1, 10), ("position", 5, 95), ("position_x", 5, 95),
                          ("shadow", 0, 100),
                          ("outline", 0, 18), ("limit", 5, 100), ("motion_duration", .1, 2), ("caption_offset", -30, 30)):
        n = float(raw.get(field, settings[field]))
        if not math.isfinite(n) or not lo <= n <= hi:
            raise ValueError("ערך עיצוב מחוץ לטווח")
        settings[field] = int(n) if field == "limit" else n
    punctuation = raw.get("punctuation", True)
    if not isinstance(punctuation, bool):
        raise ValueError("ערך הפיסוק לא תקין")
    settings["punctuation"] = punctuation
    for field in ("color", "outline_color", "effect_color"):
        color = raw.get(field, settings[field])
        if not isinstance(color, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
            raise ValueError("צבע לא תקין")
        settings[field] = color
    for field, allowed in (("effect", media.CAPTION_EFFECTS), ("motion", media.CAPTION_MOTIONS)):
        value = raw.get(field, settings[field])
        if not isinstance(value, str) or value not in allowed:
            raise ValueError("אפקט כתוביות לא תקין")
        settings[field] = value
    for field in ("font", "alternate_font"):
        font = raw.get(field, "")
        if not isinstance(font, str):
            raise ValueError("פונט לא תקין")
        settings[field] = font if font and media.font_path(font) else ""
    return settings


def validated_rows(rows, duration):
    if not isinstance(rows, list) or len(rows) > 10000:
        raise ValueError("רשימת כתוביות לא תקינה")
    result = []
    for row in rows:
        start, end = float(row["start"]), float(row["end"])
        if not 0 <= start < end <= duration + 0.000001:
            raise ValueError("יש שורה עם זמנים מחוץ לסרטון או בסדר שגוי")
        text = " ".join(str(row["text"]).split())
        if len(text) > 500:
            raise ValueError("אורך השורה מוגבל ל־500 תווים")
        result.append(dict(start=start, end=min(duration, end), text=text))
    result.sort(key=lambda row: row["start"])
    if any(a["end"] > b["start"] for a, b in zip(result, result[1:])):
        raise ValueError("יש כתוביות שחופפות בזמן")
    return result


def queue(path, action, snapshot):
    def work():
        patch = {}
        try:
            original = source(path)
            if action == "prepare":
                meta = media.inspect(original)
                media.proxy(original, path, meta)
                media.audio_track(original, path / "original.wav", meta["duration"], not meta["audio"])
                with lock:
                    data = state(path)
                    data.update(meta=meta, ready=True, status="מתמלל בעברית…")
                    save(path, data)
                snapshot["meta"] = meta
            duration = snapshot["meta"]["duration"]
            if action in {"prepare", "transcribe"}:
                audio = "original" if action == "prepare" else snapshot["audio"]
                if action == "prepare" and not snapshot["meta"]["audio"]:
                    words, rows = [], []
                else:
                    words, rows = media.transcribe(path / f"{audio}.wav", duration, snapshot["style"]["limit"])
                patch.update(words=words, rows=rows, exports={})
            elif action == "enhance":
                patch["audio_note"] = media.enhance(path, duration)
                if snapshot["audio"] == "enhanced":
                    patch["exports"] = {}
            elif action == "export":
                patch["exports"] = media.export(original, path, snapshot)
            patch.update(status="", error="")
        except Exception:
            logging.exception("Project action failed")
            label = "תמלול" if action == "transcribe" or (action == "prepare" and snapshot["meta"]) else {
                "prepare": "הכנת הסרטון", "enhance": "שיפור אודיו", "export": "ייצוא"
            }[action]
            patch.update(status="", error=f"{label} נכשל. הפרטים מופיעים ביומן המקומי.")
        finally:
            with lock:
                data = state(path)
                data.update(patch, action="")
                save(path, data)
                active.discard(path.name)

    active.add(path.name)
    jobs.submit(work)


@app.before_request
def local_only():
    if request.host not in {"127.0.0.1:7867", "localhost:7867"}:
        abort(403)
    if request.method == "POST" and request.headers.get("X-Video-Editor") != "local":
        abort(403)


@app.errorhandler(ValueError)
@app.errorhandler(KeyError)
@app.errorhandler(TypeError)
def invalid(error):
    return jsonify(error=str(error)), 400


@app.errorhandler(409)
def busy(_):
    return jsonify(error="יש פעולה בעבודה. אפשר להמשיך כשהיא מסתיימת."), 409


@app.get("/")
@app.get("/edit/<key>")
def index(key=None):
    return app.send_static_file("index.html")


@app.get("/api/projects")
def projects():
    with lock:
        entries = [read(p) for p in PROJECTS.glob("*/project.json")]
    return jsonify([{k: x[k] for k in ("id", "name", "status", "ready", "error")}
                    for x in sorted(entries, key=lambda e: e["created"], reverse=True)])


@app.post("/api/projects")
def upload():
    file = request.files.get("video")
    if not file or not file.filename:
        raise ValueError("יש לבחור סרטון")
    from time import time
    key = uuid.uuid4().hex
    path = PROJECTS / key
    path.mkdir()
    suffix = Path(file.filename).suffix.lower()
    if not re.fullmatch(r"\.[a-z0-9]{1,8}", suffix):
        suffix = ".media"
    try:
        file.save(path / f"source{suffix}")
        with lock:
            data = dict(id=key, name=Path(file.filename).stem, created=time(), meta={},
                        style=dict(media.DEFAULT), rows=[], words=[], audio="original",
                        exports={}, ready=False, audio_note="", error="",
                        status="מכין סרטון לניגון…", action="prepare")
            save(path, data)
            queue(path, "prepare", copy.deepcopy(data))
    except Exception:
        shutil.rmtree(path)
        raise
    return jsonify(id=key), 202


@app.route("/api/projects/<key>", methods=["GET", "POST"])
def project(key):
    path = locate(key)
    with lock:
        data = state(path)
        if request.method == "POST":
            if key in active:
                abort(409)
            values = request.get_json()
            updated = dict(rows=validated_rows(values["rows"], data["meta"]["duration"]),
                           style=style_values(values["style"]), audio=values["audio"])
            if updated["audio"] not in {"original", "enhanced", "custom"} or not (
                path / f"{updated['audio']}.wav"
            ).exists():
                raise ValueError("רצועת האודיו אינה זמינה")
            if any(data[field] != value for field, value in updated.items()):
                data.update(updated, exports={})
                save(path, data)
        if data["action"] and key not in active:
            data.update(action="", status="", error="הפעולה הופסקה. אפשר להפעיל אותה שוב.")
            save(path, data)
        if data["ready"]:
            data["speech_cues"] = [
                media.speech_cues(data["rows"], data.get("words", []), punctuation)
                for punctuation in (False, True)
            ]
        data["tracks"] = [name for name in ("original", "enhanced", "custom")
                          if (path / f"{name}.wav").exists()]
    return jsonify(data)


@app.post("/api/projects/<key>/action/<action>")
def action(key, action):
    statuses = dict(transcribe="מתמלל בעברית…", enhance="משפר אודיו…", export="מייצא ובודק איכות…",
                    prepare="מכין סרטון לניגון…")
    if action not in statuses:
        abort(404)
    path = locate(key)
    with lock:
        if key in active:
            abort(409)
        data = state(path)
        if action != "prepare" and not data["ready"]:
            abort(409)
        if action == "enhance" and not data["meta"]["audio"]:
            raise ValueError("בסרטון המקורי אין רצועת אודיו")
        data.update(action=action, status=statuses[action], error="")
        save(path, data)
        queue(path, action, copy.deepcopy(data))
    return jsonify(ok=True), 202


@app.post("/api/projects/<key>/audio")
def custom_audio(key):
    path = locate(key)
    file = request.files.get("audio")
    if not file:
        raise ValueError("יש לבחור קובץ שמע")
    from tempfile import TemporaryDirectory
    with lock, TemporaryDirectory(dir=path) as tmp:
        if key in active:
            abort(409)
        data = state(path)
        incoming = Path(tmp) / "incoming"
        output = Path(tmp) / "custom.wav"
        file.save(incoming)
        try:
            media.audio_track(incoming, output, data["meta"]["duration"])
        except RuntimeError as exc:
            app.logger.warning("Custom audio decode failed: %s", exc)
            raise ValueError("לא ניתן לפתוח את קובץ השמע")
        output.replace(path / "custom.wav")
        data.update(audio="custom", exports={})
        save(path, data)
    return jsonify(ok=True)


@app.get("/api/projects/<key>/media/<name>")
def download(key, name):
    if name not in {"preview.mp4", "original.wav", "enhanced.wav", "custom.wav",
                    "instagram.mp4", "original-quality.mp4"}:
        abort(404)
    path = locate(key)
    attachment = name in {"instagram.mp4", "original-quality.mp4"}
    if not (path / name).exists() or (attachment and name not in state(path)["exports"]):
        abort(404)
    return send_file(path / name, as_attachment=attachment, conditional=True, max_age=0)


def caption_layer(payload, label):
    style = style_values(payload["style"])
    elapsed = float(payload.get("elapsed", 0))
    duration = float(payload.get("duration", 0))
    index = int(payload.get("index", 0))
    if not math.isfinite(elapsed) or not math.isfinite(duration) or duration < 0:
        raise ValueError("זמן כתובית לא תקין")
    phase = float(payload.get("phase", media.caption_phase(style, elapsed, duration)))
    if not 0 <= phase <= 1:
        raise ValueError("שלב כתובית לא תקין")
    image, _ = media.caption(label, media.caption_style(style, index), 1080, 1920, phase)
    return image


@app.post("/api/caption")
def render_caption():
    payload = request.get_json()
    label = " ".join(str(payload["text"]).split())
    if len(label) > 500:
        raise ValueError("הכתובית ארוכה מדי")
    image = caption_layer(payload, label)
    if not payload.get("full"):
        image = image.resize((540, 960), Image.Resampling.LANCZOS)
    buffer = BytesIO()
    image.save(buffer, "PNG")
    buffer.seek(0)
    return send_file(buffer, mimetype="image/png")


@app.post("/api/projects/<key>/frame")
def exact_frame(key):
    from tempfile import TemporaryDirectory
    path = locate(key)
    payload = request.get_json()
    timestamp = float(payload["time"])
    meta = state(path)["meta"]
    if not 0 <= timestamp < meta["duration"]:
        raise ValueError("הזמן מחוץ לטווח הסרטון")
    layer = caption_layer(payload, str(payload["text"])[:500])
    with TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        layer.save(tmp / "overlay.png")
        media.ff("-ss", timestamp, "-i", source(path), "-i", tmp / "overlay.png",
                 "-filter_complex_threads", 2, "-filter_complex", f"[0:V:0]{media.instagram_base(meta)}[base];[base][1:v]overlay=format=yuv420",
                 "-frames:v", 1, "-update", 1, tmp / "frame.png")
        return send_file(BytesIO((tmp / "frame.png").read_bytes()), mimetype="image/png")


@app.route("/api/presets", methods=["GET", "POST"])
def presets():
    with lock:
        saved = read(PRESETS) if PRESETS.exists() else {}
        if request.method == "POST":
            values = request.get_json()
            name = values["name"].strip()
            if not 1 <= len(name) <= 60:
                raise ValueError("יש לתת לתבנית שם באורך 1–60 תווים")
            saved[name] = style_values(values["style"])
            atomic_json(PRESETS, saved)
    return jsonify(saved)


@app.get("/api/settings")
def settings():
    if request.args.get("rescan") == "1":
        media.font_catalog.cache_clear()
    return jsonify(default=media.DEFAULT, motion_fps=media.MOTION_FPS,
                   fonts=[dict(id=str(p), label=p.stem) for p in media.fonts()])


@app.post("/api/fonts")
def upload_font():
    request.max_content_length = 17 * 1024**2
    file = request.files.get("font")
    if not file or not file.filename:
        raise ValueError("יש לבחור קובץ פונט")
    filename = Path(file.filename.replace(chr(92), "/")).name
    suffix = Path(filename).suffix.lower()
    if suffix not in media.FONT_SUFFIXES:
        raise ValueError("בחרי קובץ פונט מסוג TTF, OTF, TTC או OTC")
    content = file.read(16 * 1024**2 + 1)
    if not content or len(content) > 16 * 1024**2:
        raise ValueError("גודל הפונט צריך להיות עד 16 מגה־בייט")
    folder = ROOT / "fonts" / "uploaded"
    folder.mkdir(exist_ok=True)
    with NamedTemporaryFile(dir=folder, suffix=".tmp") as temp:
        temp.write(content)
        temp.flush()
        test_path = Path(temp.name)
        info = test_path.stat()
        if not media.supports_hebrew(test_path, info.st_mtime_ns, info.st_size):
            raise ValueError("הפונט לא נפתח או שחסרות בו אותיות בעברית")
        digest = hashlib.sha256(content).hexdigest()
        destination = folder / digest
        with lock:
            destination.mkdir(exist_ok=True)
            existing = next(destination.glob("*"), None)
            if existing is None:
                stem = re.sub(r"[^\w .-]", "_", Path(filename).stem).strip(" .")[:80] or "Font"
                existing = destination / (stem + suffix)
                with NamedTemporaryFile(dir=folder, suffix=".tmp", delete=False) as output:
                    output.write(content)
                Path(output.name).replace(existing)
    media.font_catalog.cache_clear()
    return jsonify(id=str(existing), label=existing.stem), 201


if __name__ == "__main__":
    from waitress import serve
    logging.basicConfig(level=logging.INFO)
    serve(app, host="127.0.0.1", port=7867, max_request_body_size=app.config["MAX_CONTENT_LENGTH"])
