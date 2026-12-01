---
name: ship
description: Release check for the Karni reels editor. Reviews the code, checks UX/UI, measures playback and export audio and video, tests a clean install, and only then bumps the version and pushes to GitHub so Karni gets the update. Run only when the user types /ship.
disable-model-invocation: true
---

# /ship: release the editor to Karni

Karni runs the editor from GitHub (`oroofarm-lang/video-editor`, public). Each time she starts it,
`scripts/start.sh` pulls the newest `main` when `version.txt` changed. **So whatever reaches `main`
runs on her Mac.** Nothing gets pushed until every step below has passed. Talk to the user in short Hebrew.

Keep a task list with one step per section. A failed step means fix the problem, then re-run that step
and every step after it. Never report a step as passed without the measured result.

## 1. What changed
- `git status`, `git diff` and `git log <last tag>..HEAD`, where the last tag comes from `git describe --tags --abbrev=0`.
- Write down which areas changed: server, editor UI, audio, export, setup scripts or environments.

## 2. Code review
- Read every changed file in full, not just the diff hunks.
- Look for:
  - logic bugs
  - unhandled errors
  - race conditions between the video and the audio players
  - server calls that can block
- Check the project rules:
  - Every new kind of edit goes into the undo history, and has visible Undo/Redo buttons (⌘Z / ⇧⌘Z).
  - All processing is local.
  - The voice is never regenerated.
  - Source quality and color tags are kept.
  - POST routes still require the `X-Video-Editor: local` header.
- Run:
  - `.venv/bin/python -m py_compile app.py media.py denoise.py installer/start.py scripts/check_streams.py`
  - `node --check static/editor.js`
  - `bash -n` on every script in `scripts/` and on `install.sh`.
  - `.venv/bin/python scripts/check_streams.py` must print OK. It proves open media streams can't block the server.

## 3. UX/UI in the browser
- Start the dev server with `preview_start` using `karni-editor` (port 7867).
- Open the home page and one project that has music (`has_music`).
- Check `read_console_messages` for errors.
- Click through every tab: עיצוב הכתוביות, תבניות ופונטים, אודיו.
- For every kind of edit, check that it changes the preview and that ⌘Z and ⇧⌘Z undo and redo it. The kinds of edit are:
  - caption text
  - caption timing
  - a drag on the timeline
  - a word drag
  - style fields
  - a template
  - the audio track
  - the mix sliders
- Take screenshots of:
  - the editor with a caption on the video
  - the timeline
  - the audio tab
- Look at every screenshot. RTL text must read correctly, nothing may overlap or be cut off, and the layout must work at a narrow width.
- Put every test change back the way it was: the mix at 0/0/on, the original audio track and the original captions.

## 4. Playback (measured, in both engines)
You can't hear. Measure instead, and say plainly that these are measurements.

How playback works: the voice and the music are decoded into Web Audio buffers (`buffers`). They start from the video position (`startAudio`) as `sources`. They are realigned only when they drift more than 0.15 seconds from the video (`driftRestarts`).

- **WebKit is mandatory.** Karni uses Safari, and the desktop app is WebKit too. The old sync passed in Chrome while it stuttered in WebKit.
  - Build the harness: `swiftc -O scripts/webkit_check.swift -o <scratchpad>/webkit_check`.
  - Run `<scratchpad>/webkit_check http://127.0.0.1:7867/edit/<id> scripts/playback_check.js`.
  - Run it on three projects: one with music, one that is enhanced but has no `music.wav`, and one with only the original sound.
  - Run it on one long video, several minutes, too. Set `window.PLAYBACK_SECONDS` for a longer steady run.
- **Chrome:** click once on the page for real, then run the same file wrapped as `await (async () => { ... })()` with `javascript_tool`.
- **Requirements:**
  - `steady.restarts` 0 and `steady.silent` 0.
  - `interaction.restarts` 0 and `interaction.silent` 0. This covers sliders, undo and redo.
  - Turning the music off and on changes `sources` between 2 and 1.
  - `resumedMs` under 300.
  - `stoppedAfterPause` 0.
  - On the long video, `loadMs` stays reasonable. Check that pressing play before loading finishes still brings the sound in once it loads.
- The harness lets sound play without a click. So once per release, ask the user to press play in real Safari and listen.

## 5. Export (measured)
- Export one project that has music.
- Check:
  - Both files exist, and the PSNR shown is above 45.
  - `ffmpeg -i <file> -af ebur128=peak=true -f null -` reports stereo, a loudness around −16 LUFS and a true peak below −1 dBFS.
  - A frame grabbed from the middle shows the caption sharp and in the right place. Look at it.
- Put the project back as it was, mix included.

## 6. Clean install (when setup changed)
Run this when `scripts/`, `install.sh`, `installer/start.py` or the `scripts/requirements-*.txt` files changed since the last tag:
- Copy the repo with `git archive HEAD` into an empty folder in the scratchpad.
- Run `scripts/setup.sh` there. Expect about 4GB of downloads; run it in the background.
- Start the editor from that folder on a spare port, with `VIDEO_EDITOR_DATA` set to an empty folder.
- Upload a test video, then run transcribe, enhance (the note must include הפרדת מוזיקה ודיבור and הסרת הד) and export.
- Delete the folder afterwards.

After pushing a release that changed setup, also run the real line from the README
(`curl -fsSL .../install.sh | bash`) with `HOME` set to an empty scratch folder. Put a fake `open` first on `PATH`.
Time the first start: it once failed only on the first run after an install.

Otherwise say that this step was skipped and why.

## 7. Release
- Bump `version.txt` with a patch increment for fixes or a minor one for features. The version is what makes Karni's copy update.
- Show the user a short Hebrew summary of what was checked and the numbers.
- Ask them to listen to one project once in the browser, because you cannot hear it.
- Commit with a clear English message.
- Then:
  - Tag the commit `v<version>`.
  - `git push origin main --tags`.
  - Check that `https://raw.githubusercontent.com/oroofarm-lang/video-editor/main/version.txt` shows the new version.
- Tell the user that Karni gets the update the next time she opens Karni Editor.

Never push when a step failed or was not run, unless the user explicitly says to skip it.
