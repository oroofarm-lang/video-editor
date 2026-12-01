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
if not (ROOT / "app.py").is_file():
    # Web version: this file sits in installer/ next to the code.
    ROOT = ROOT.parent


VERSION = (ROOT / "version.txt").read_text().strip()


def running(url):
    """Version of the editor server answering on this address, or None."""
    try:
        with urlopen(url + "/api/settings", timeout=1) as response:
            settings = json.load(response)
            return settings.get("version", "old") if "caption_offset" in settings["default"] else None
    except (OSError, ValueError, KeyError):
        return None


def ready(url):
    return running(url) == VERSION


def stop_old(port):
    """The server outlives the app window. After an update, replace the old one."""
    result = subprocess.run(["/usr/sbin/lsof", "-nP", f"-iTCP:{port}", "-sTCP:LISTEN", "-t"],
                            capture_output=True, text=True)
    for pid in {int(p) for p in result.stdout.split()}:
        command = subprocess.run(["/bin/ps", "-o", "command=", "-p", str(pid)],
                                 capture_output=True, text=True).stdout
        if "app.py" in command:
            os.kill(pid, 15)
    for _ in range(40):
        if subprocess.run(["/usr/sbin/lsof", f"-iTCP:{port}", "-sTCP:LISTEN", "-t"],
                          capture_output=True).returncode:
            return
        time.sleep(.25)


def launch(data, port):
    url = f"http://127.0.0.1:{port}"
    data.mkdir(parents=True, exist_ok=True)
    with (data / "launch.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if running(url) not in (None, VERSION):
            stop_old(port)
        if not ready(url):
            env = dict(os.environ, VIDEO_EDITOR_DATA=str(data), VIDEO_EDITOR_PORT=str(port),
                       VIDEO_EDITOR_FFMPEG=str(ROOT / "bin/ffmpeg"))
            with (data / "server.log").open("ab") as log:
                server = subprocess.Popen(
                    [sys.executable, str(ROOT / "app.py")], cwd=ROOT, env=env,
                    stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
            # The first start after an install or update can take minutes: macOS checks every
            # new library the first time it loads. Wait while the server process is alive.
            deadline = time.time() + 300
            told = False
            while server.poll() is None and not ready(url) and time.time() < deadline:
                if not told and time.time() > deadline - 290:
                    print("מפעיל את העורך. בפעם הראשונה זה יכול לקחת כמה דקות...", file=sys.stderr, flush=True)
                    told = True
                time.sleep(.25)
            if server.poll() is None and not ready(url):
                server.terminate()
            if not ready(url):
                raise RuntimeError(f"Could not start the editor. See {data / 'server.log'}.")
    print(url)


if __name__ == "__main__":
    default_data = Path.home() / "Library/Application Support/Karni Video Editor"
    launch(Path(os.environ.get("VIDEO_EDITOR_DATA", default_data)), int(os.environ.get("VIDEO_EDITOR_PORT", "7869")))
