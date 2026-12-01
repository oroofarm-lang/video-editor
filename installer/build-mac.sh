#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
root="$PWD"
version="$(cat version.txt)"
work="${KARNI_BUILD_STAGE:-$(mktemp -d /tmp/karni-editor.XXXXXXXX)}"
printf '%s\n' "$work" > /tmp/karni-installer-work
python_runtime="${1:?Pass the path to an arm64 standalone Python 3.12 runtime}"
output="${2:-$root/Karni-Video-Editor-Desktop-macOS-arm64.pkg}"
app="$work/payload/Karni Video Editor.app"
resources="$app/Contents/Resources"
if [ -z "${KARNI_BUILD_STAGE:-}" ]; then
mkdir -p "$app/Contents/MacOS" "$resources/bin" "$resources/fonts" \
  "$resources/models/ivrit-turbo" "$resources/models/DeepFilterNet3" \
  "$resources/.dfenv/bin" "$resources/.reverbenv/bin" \
  "$resources/models/separation" "$resources/models/dereverb" "$work/scripts"

cp -cR "$python_runtime" "$resources/python"
cp -cR .venv/lib/python3.12/site-packages/. "$resources/python/lib/python3.12/site-packages/"
cp -cR .python/cpython-3.11.15-macos-aarch64-none "$resources/audio-python"
cp -cR .dfenv/lib/python3.11/site-packages "$resources/.dfenv/site-packages"
cp -cR .reverbenv/lib/python3.11/site-packages "$resources/.reverbenv/site-packages"
for packages in "$resources/python/lib/python3.12/site-packages" "$resources/.dfenv/site-packages" \
    "$resources/.reverbenv/site-packages"; do
  rm -f "$packages/_virtualenv.pth" "$packages/_virtualenv.py"
done
cp -cR models/ivrit-turbo/. "$resources/models/ivrit-turbo/"
cp -cR models/DeepFilterNet3/checkpoints "$resources/models/DeepFilterNet3/"
cp models/DeepFilterNet3/config.ini "$resources/models/DeepFilterNet3/"
# Music/speech separation and de-reverb (audio-separator models). Skip partial downloads.
for name in model_bs_roformer_ep_317_sdr_12.9755.ckpt model_bs_roformer_ep_317_sdr_12.9755.yaml download_checks.json; do
  cp -c "models/separation/$name" "$resources/models/separation/"
done
for name in dereverb_mel_band_roformer_mono_anvuew.ckpt dereverb_mel_band_roformer_anvuew.yaml download_checks.json; do
  cp -c "models/dereverb/$name" "$resources/models/dereverb/"
done
cp app.py media.py denoise.py version.txt "$resources/"
cp -R static "$resources/static"
cp fonts/Assistant.ttf fonts/OFL.txt "$resources/fonts/"
cp -L bin/ffmpeg "$resources/bin/ffmpeg"
install -m 755 installer/audio-python "$resources/.dfenv/bin/python"
install -m 755 installer/audio-separator "$resources/.reverbenv/bin/audio-separator"
install -m 755 installer/postinstall "$work/scripts/postinstall"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>studio.karni.videoeditor</string>
<key>CFBundleName</key><string>Karni Video Editor</string>
<key>CFBundleDisplayName</key><string>Karni Video Editor</string>
<key>CFBundleExecutable</key><string>KarniEditor</string>
<key>CFBundleIconFile</key><string>Karni.icns</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundleVersion</key><string>5</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
</dict></plist>
PLIST
swift -module-cache-path "$work/swift-cache" installer/make-icon.swift static/karni-logo.png "$work/icon.png"
fi
.venv/bin/python installer/make-icns.py "$work/icon.png" "$resources/Karni.icns"
cp installer/start.py "$resources/"
/usr/libexec/PlistBuddy -c 'Delete :LSUIElement' "$app/Contents/Info.plist" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString ${version}" -c "Set :CFBundleVersion 5" "$app/Contents/Info.plist"
swiftc -swift-version 5 -O -target arm64-apple-macos14 -module-cache-path "$work/swift-cache" \
  installer/desktop.swift -o "$app/Contents/MacOS/KarniEditor"
plutil -lint "$app/Contents/Info.plist"
codesign --force --sign - "$app"
codesign --verify --strict "$app"

# Replace the app on upgrade, leaving user data in Application Support.
cat > "$work/components.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><array><dict>
<key>RootRelativeBundlePath</key><string>Karni Video Editor.app</string>
<key>BundleIsRelocatable</key><false/>
<key>BundleOverwriteAction</key><string>upgrade</string>
</dict></array></plist>
PLIST
pkgbuild --root "$work/payload" --component-plist "$work/components.plist" \
  --scripts "$work/scripts" --identifier studio.karni.videoeditor.pkg \
  --version ${version} --install-location /Applications "$work/KarniComponent.pkg"
cat > "$work/distribution.xml" <<XML
<?xml version="1.0" encoding="UTF-8"?>
<installer-gui-script minSpecVersion="2">
  <title>Karni Video Editor</title>
  <options customize="never" hostArchitectures="arm64"/>
  <domains enable_anywhere="false" enable_currentUserHome="false" enable_localSystem="true"/>
  <volume-check><allowed-os-versions><os-version min="14.0"/></allowed-os-versions></volume-check>
  <choices-outline><line choice="editor"/></choices-outline>
  <choice id="editor" visible="false"><pkg-ref id="studio.karni.videoeditor.pkg"/></choice>
  <pkg-ref id="studio.karni.videoeditor.pkg" version="${version}">KarniComponent.pkg</pkg-ref>
</installer-gui-script>
XML
productbuild --distribution "$work/distribution.xml" --package-path "$work" "$output"
printf 'Built %s\nStaged application: %s\n' "$output" "$app"
