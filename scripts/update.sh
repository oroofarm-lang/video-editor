#!/bin/bash
# Bring the editor code up to date from GitHub. Projects, templates and fonts are kept
# (they live in ~/Library/Application Support/Karni Video Editor). Exits quietly when offline.
set -euo pipefail
cd "$(dirname "$0")/.."
repo="oroofarm-lang/video-editor"
latest="$(curl -fsSL --max-time 5 "https://raw.githubusercontent.com/$repo/main/version.txt" 2>/dev/null || true)"
current="$(cat version.txt 2>/dev/null || true)"
if [ -z "$latest" ] || [ "$latest" = "$current" ]; then
  exit 0
fi
printf '\n==> מעדכן את העורך מגרסה %s לגרסה %s\n' "${current:-?}" "$latest"
if [ -d .git ]; then
  # A developer copy: update only when there are no local edits.
  if git diff --quiet && git diff --cached --quiet; then
    git pull --ff-only
  else
    echo "יש שינויים מקומיים בקוד, ולכן העדכון האוטומטי דולג."
  fi
  exit 0
fi
download="$(mktemp -d)"
trap 'rm -rf "$download"' EXIT
curl -fsSL --retry 3 "https://codeload.github.com/$repo/tar.gz/refs/heads/main" | tar -xz -C "$download" --strip-components 1
rsync -a --exclude .venv --exclude .dfenv --exclude .reverbenv --exclude models --exclude bin \
  "$download/" ./
