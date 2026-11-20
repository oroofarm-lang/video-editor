"""Start the installed editor on loopback and return its address to the desktop app."""
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parent


def ready(url):
    try:
        with urlopen(url + "/api/settings", timeout=1) as response:
            return "caption_offset" in json.load(response)["default"]
    except (OSError, ValueError, KeyError):
        return False


def launch(data, port):
    url = f"http://127.0.0.1:{port}"
    data.mkdir(parents=True, exist_ok=True)
    with (data / "launch.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not ready(url):
            env = dict(os.environ, VIDEO_EDITOR_DATA=str(data), VIDEO_EDITOR_PORT=str(port),
                       VIDEO_EDITOR_FFMPEG=str(ROOT / "bin/ffmpeg"))
            with (data / "server.log").open("ab") as log:
                server = subprocess.Popen(
                    [sys.executable, str(ROOT / "app.py")], cwd=ROOT, env=env,
                    stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
            for _ in range(80):
                if server.poll() is not None:
                    break
                if ready(url):
                    break
                time.sleep(.25)
            else:
                server.terminate()
            if not ready(url):
                raise RuntimeError(f"Could not start the editor. See {data / 'server.log'}.")
    print(url)


if __name__ == "__main__":
    default_data = Path.home() / "Library/Application Support/Karni Video Editor"
    launch(Path(os.environ.get("VIDEO_EDITOR_DATA", default_data)), int(os.environ.get("VIDEO_EDITOR_PORT", "7869")))
