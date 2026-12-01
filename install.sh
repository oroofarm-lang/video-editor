#!/bin/bash
# One-time install of Karni Video Editor (web version) on a Mac:
#   curl -fsSL https://raw.githubusercontent.com/oroofarm-lang/video-editor/main/install.sh | bash
set -euo pipefail
repo="oroofarm-lang/video-editor"
home_dir="$HOME/Karni Editor"
mkdir -p "$home_dir"
if [ ! -f "$home_dir/app.py" ]; then
  echo "==> מוריד את העורך אל $home_dir"
  curl -fsSL --retry 3 "https://codeload.github.com/$repo/tar.gz/refs/heads/main" | tar -xz -C "$home_dir" --strip-components 1
fi
# The shortcut is a convenience. If macOS refuses access to the Desktop, keep installing.
launcher="$HOME/Desktop/Karni Editor.command"
if { printf '#!/bin/bash\nexec "%s/scripts/start.sh"\n' "$home_dir" > "$launcher" && chmod +x "$launcher"; } 2>/dev/null; then
  echo "==> נוצר קיצור דרך בשולחן העבודה: Karni Editor"
else
  echo "==> לא הצלחתי ליצור קיצור דרך בשולחן העבודה. אפשר לפתוח את העורך דרך הקובץ:"
  echo "    $home_dir/scripts/start.sh"
fi
echo "==> ההתקנה הראשונה מורידה כ־4GB ולוקחת בערך 10 עד 20 דקות. אל תסגרו את החלון."
exec "$home_dir/scripts/start.sh"
