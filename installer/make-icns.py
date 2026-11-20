"""Encode an ICNS icon with PNG representations at Finder's common sizes."""
import io
from pathlib import Path
import struct
import sys

from PIL import Image

source, output = map(Path, sys.argv[1:])
image = Image.open(source).convert("RGBA")
representations = [(b"icp4", 16), (b"icp5", 32), (b"icp6", 64), (b"ic07", 128),
                   (b"ic08", 256), (b"ic09", 512), (b"ic10", 1024)]
chunks = []
for kind, pixels in representations:
    png = io.BytesIO()
    image.resize((pixels, pixels), Image.Resampling.LANCZOS).save(png, "PNG")
    payload = png.getvalue()
    chunks.append(struct.pack(">4sI", kind, 8 + len(payload)) + payload)
data = b"".join(chunks)
output.write_bytes(struct.pack(">4sI", b"icns", 8 + len(data)) + data)
