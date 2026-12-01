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
launcher="$HOME/Desktop/Karni Editor.command"
cat > "$launcher" <<LAUNCH
#!/bin/bash
exec "$home_dir/scripts/start.sh"
LAUNCH
chmod +x "$launcher"
echo "==> נוצר קיצור דרך בשולחן העבודה: Karni Editor"
echo "==> ההתקנה הראשונה מורידה כ־4GB ולוקחת בערך 10 עד 20 דקות. אל תסגרו את החלון."
exec "$home_dir/scripts/start.sh"
