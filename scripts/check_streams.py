"""Release check: open media streams must not block the editor server.

Starts the editor on a spare port with a throwaway data folder holding large media files,
keeps eight range requests open without reading them (as paused browser players do),
then times an ordinary request. Exit code 0 means the server stayed responsive.
"""
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
PORT = 7891
KEY = "0" * 32
FILES = ["preview.mp4", "original.wav", "enhanced.wav", "music.wav"]


def main():
    with tempfile.TemporaryDirectory() as tmp:
        project = Path(tmp) / "projects" / KEY
        project.mkdir(parents=True)
        (project / "project.json").write_text(json.dumps(dict(
            id=KEY, name="stream-check", created=0, meta=dict(duration=600, audio=True), style={},
            rows=[], words=[], audio="original", exports={}, ready=True, audio_note="", error="",
            status="", action="")))
        with open(project / FILES[0], "wb") as big:
            big.truncate(60 * 1024 * 1024)
        for name in FILES[1:]:
            shutil.copyfile(project / FILES[0], project / name)
        env = dict(os.environ, VIDEO_EDITOR_DATA=tmp, VIDEO_EDITOR_PORT=str(PORT))
        server = subprocess.Popen([sys.executable, str(ROOT / "app.py")], cwd=ROOT, env=env,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            base = f"http://127.0.0.1:{PORT}"
            for _ in range(80):
                try:
                    urllib.request.urlopen(base + "/api/projects", timeout=1).read()
                    break
                except OSError:
                    time.sleep(.25)
            streams = []
            for name in FILES * 2:
                s = socket.create_connection(("127.0.0.1", PORT), timeout=5)
                s.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4096)
                s.sendall(f"GET /api/projects/{KEY}/media/{name} HTTP/1.1\r\nHost: 127.0.0.1:{PORT}\r\n"
                          "Range: bytes=0-\r\n\r\n".encode())
                try:
                    status = s.recv(64).split(b"\r\n")[0].decode()
                except OSError:
                    print(f"FAIL: no answer for stream {len(streams) + 1}; the server is blocked")
                    return 1
                if " 206 " not in status:
                    print(f"FAIL: {name} answered {status}")
                    return 1
                streams.append(s)
            time.sleep(2)
            start = time.time()
            try:
                urllib.request.urlopen(base + "/api/projects", timeout=5).read()
            except OSError as error:
                print(f"FAIL: server blocked by {len(streams)} open streams ({error})")
                return 1
            print(f"OK: {len(streams)} open streams, ordinary request took {time.time() - start:.2f}s")
            return 0
        finally:
            server.terminate()
            server.wait()


if __name__ == "__main__":
    sys.exit(main())
