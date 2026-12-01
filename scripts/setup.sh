#!/bin/bash
# Prepare everything the editor needs on this Mac. Safe to run again: finished steps are skipped.
set -euo pipefail
cd "$(dirname "$0")/.."
root="$PWD"

say() { printf '\n==> %s\n' "$1"; }

export PATH="$HOME/.local/bin:$PATH"
export UV_PYTHON_PREFERENCE=only-managed UV_NO_MODIFY_PATH=1
if ! command -v uv >/dev/null 2>&1; then
  say "מתקין את uv (מנהל הסביבות של Python)"
  curl -LsSf https://astral.sh/uv/install.sh | sh
fi

# One Python environment per part, each pinned to the versions we tested.
environment() {
  local folder="$1" python="$2" lock="$3" label="$4"
  local stamp="$folder/.lock.sha256" fingerprint
  fingerprint="$(shasum -a 256 "$lock" | cut -d' ' -f1)"
  if [ -x "$folder/bin/python" ] && [ "$(cat "$stamp" 2>/dev/null)" = "$fingerprint" ]; then
    return
  fi
  say "מתקין $label"
  [ -x "$folder/bin/python" ] || uv venv --python "$python" "$folder"
  uv pip install --python "$folder/bin/python" -r "$lock"
  printf '%s' "$fingerprint" > "$stamp"
}
environment .venv 3.12 scripts/requirements-editor.txt "את העורך"
environment .dfenv 3.11 scripts/requirements-denoise.txt "את ניקוי הרעשים (DeepFilterNet)"
environment .reverbenv 3.11 scripts/requirements-separator.txt "את הפרדת המוזיקה והסרת ההד"

mkdir -p bin models
ffmpeg="$(.venv/bin/python -c 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())')"
ln -sf "$ffmpeg" bin/ffmpeg

if [ ! -f models/ivrit-turbo/model.bin ]; then
  say "מוריד את מודל התמלול בעברית של ivrit.ai (כ־1.6GB)"
  .venv/bin/python - <<'PY'
from huggingface_hub import snapshot_download
snapshot_download("ivrit-ai/whisper-large-v3-turbo-ct2", revision="72ad623a37947395efcc3933132353790e5a12f5",
                  local_dir="models/ivrit-turbo",
                  allow_patterns=["model.bin", "config.json", "tokenizer.json", "preprocessor_config.json",
                                  "vocabulary.json"])
PY
fi

if [ ! -f models/DeepFilterNet3/config.ini ]; then
  say "מוריד את מודל ניקוי הרעשים (8MB)"
  download="$(mktemp -d)"
  curl -fL --retry 3 -o "$download/df.zip" https://github.com/Rikorose/DeepFilterNet/raw/main/models/DeepFilterNet3.zip
  unzip -q "$download/df.zip" -d "$download"
  rm -rf models/DeepFilterNet3
  mv "$download/DeepFilterNet3" models/DeepFilterNet3
  rm -rf "$download"
fi

separator_model() {
  local folder="$1" name="$2" label="$3"
  [ -f "models/$folder/$name" ] && [ -f "models/$folder/download_checks.json" ] && return
  say "מוריד את $label"
  mkdir -p "models/$folder"
  PATH="$root/bin:$PATH" .reverbenv/bin/audio-separator --download_model_only \
    --model_filename "$name" --model_file_dir "models/$folder"
}
separator_model separation model_bs_roformer_ep_317_sdr_12.9755.ckpt "מודל הפרדת המוזיקה (כ־640MB)"
separator_model dereverb dereverb_mel_band_roformer_mono_anvuew.ckpt "מודל הסרת ההד (כ־900MB)"

# Load every library once now, so macOS finishes checking them before the editor first starts.
say "מכין את העורך להפעלה ראשונה"
warmup="$(mktemp -d)"
VIDEO_EDITOR_DATA="$warmup" .venv/bin/python -c "import app" >/dev/null
rm -rf "$warmup"
.dfenv/bin/python -c "import df.enhance" >/dev/null 2>&1 || true
.reverbenv/bin/python -c "import audio_separator.separator" >/dev/null 2>&1 || true

say "ההתקנה הושלמה"
