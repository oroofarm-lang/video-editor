"""Set up and start an independent local copy of the editor."""
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import time
import urllib.request
import venv
import webbrowser

ROOT = Path(__file__).resolve().parent
URL = "http://127.0.0.1:7867"
MODEL = "ivrit-ai/whisper-large-v3-turbo-ct2"
REVISION = "72ad623a37947395efcc3933132353790e5a12f5"
MODEL_FILES = ["model.bin", "config.json", "tokenizer.json", "preprocessor_config.json", "vocabulary.json"]


def editor_ready():
    try:
        with urllib.request.urlopen(URL + "/api/settings", timeout=1) as response:
            import json
            return "caption_offset" in json.load(response).get("default", {})
    except (OSError, ValueError):
        return False


def prepare():
    env_dir = ROOT / ".venv"
    python = env_dir / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    if not python.is_file():
        print("Setting up a local Python environment...", flush=True)
        venv.EnvBuilder(with_pip=True).create(env_dir)
    requirements = ROOT / "requirements.txt"
    fingerprint = hashlib.sha256(requirements.read_bytes()).hexdigest()
    stamp = env_dir / ".requirements.sha256"
    if not stamp.is_file() or stamp.read_text() != fingerprint:
        print("Installing editor dependencies...", flush=True)
        subprocess.run([str(python), "-m", "pip", "install", "-r", str(requirements)], check=True)
        stamp.write_text(fingerprint)
    folder = ROOT / "models" / "ivrit-turbo"
    if not all((folder / name).is_file() for name in MODEL_FILES):
        print("Downloading the Hebrew transcription model (about 1.5 GB)...", flush=True)
        code = (
            "from huggingface_hub import snapshot_download; "
            f"snapshot_download({MODEL!r}, revision={REVISION!r}, local_dir={str(folder)!r}, "
            f"allow_patterns={MODEL_FILES!r})"
        )
        subprocess.run([str(python), "-c", code], check=True)
    return python


def main():
    if sys.version_info[:2] != (3, 12):
        raise RuntimeError("Install Python 3.12 and run this launcher again.")
    if editor_ready():
        webbrowser.open(URL)
        return
    python = prepare()
    with subprocess.Popen([str(python), str(ROOT / "app.py")], cwd=ROOT) as server:
        try:
            for _ in range(80):
                if server.poll() is not None:
                    raise RuntimeError("The editor could not start. See the message above.")
                if editor_ready():
                    print(f"Editor ready at {URL}. Keep this window open while editing.", flush=True)
                    webbrowser.open(URL)
                    return server.wait()
                time.sleep(.25)
            raise RuntimeError("The editor did not respond on port 7867.")
        finally:
            if server.poll() is None:
                server.terminate()


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(0)
    except (RuntimeError, OSError, subprocess.SubprocessError) as error:
        print(f"Startup failed: {error}", file=sys.stderr)
        sys.exit(1)
