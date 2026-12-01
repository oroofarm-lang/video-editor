// Release check for playback sound. An async function body: run it with scripts/webkit_check.swift,
// or in Chrome wrapped as `await (async () => { ... })()` after one real click on the page.
// Requirements: steady.restarts 0, steadySilent 0, interaction.restarts 0 and silent 0,
// resumedMs under 300, stoppedAfterPause 0. Silent blocks only count when the source has sound.
const sleep = ms => new Promise(r => setTimeout(r, ms));
const loadStart = performance.now();
// `data` is a top-level let, so it is not on window.
const loaded = () => typeof data !== 'undefined' && data?.ready && buffers.voice && (!musicActive() || buffers.music);
for (let i = 0; i < 400 && !loaded(); i++) await sleep(100);
if (!loaded()) return JSON.stringify({error: 'sound never finished loading'});
const loadMs = Math.round(performance.now() - loadStart);
const v = document.getElementById('video');
const log = [];
for (const ev of ['seeking', 'waiting', 'stalled']) v.addEventListener(ev, () => log.push(ev));
document.getElementById('play').click();
await sleep(400);
const ctx = engine.context, tap = ctx.createScriptProcessor(1024, 2, 2), blocks = [];
tap.onaudioprocess = e => {
  const d = e.inputBuffer.getChannelData(0);
  let s = 0;
  for (const x of d) s += x * x;
  blocks.push([performance.now(), Math.sqrt(s / d.length)]);
};
engine.voice.connect(tap); engine.music.connect(tap); tap.connect(ctx.destination);
await sleep(1000);
const silentIn = (from, to) => blocks.filter(b => b[0] > from && b[0] < to && b[1] < 1e-4).length;
const r0 = driftRestarts, steadyStart = performance.now();
await sleep(Number(window.PLAYBACK_SECONDS || 10) * 1000);
const steady = {restarts: driftRestarts - r0, videoEvents: log.length, silent: silentIn(steadyStart, performance.now())};
const iStart = performance.now(), r1 = driftRestarts;
const music = document.getElementById('musicVol'), voice = document.getElementById('voiceVol');
for (let i = 0; i < 12; i++) { music.value = String(i * .5); music.dispatchEvent(new Event('input')); await sleep(50); }
document.getElementById('undo').click(); await sleep(300);
document.getElementById('redo').click(); await sleep(300);
for (let i = 0; i < 6; i++) { voice.value = String(-i); voice.dispatchEvent(new Event('input')); await sleep(50); }
await sleep(500);
const interaction = {restarts: driftRestarts - r1, silent: silentIn(iStart, performance.now()), sources: sources.length};
const on = document.getElementById('musicOn');
on.checked = false; on.dispatchEvent(new Event('change')); await sleep(300);
const offSources = sources.length;
on.checked = true; on.dispatchEvent(new Event('change')); await sleep(300);
const onSources = sources.length;
seek(Math.min(3, data.meta.duration / 2));
const seekAt = performance.now();
let resumedMs = null;
for (let i = 0; i < 40; i++) {
  await sleep(25);
  if (sources.length && !v.seeking) { resumedMs = Math.round(performance.now() - seekAt); break; }
}
await sleep(1500);
const afterSeekSilent = silentIn(seekAt + 400, performance.now());
document.getElementById('mixReset').click(); await sleep(800);
v.pause(); await sleep(200);
return JSON.stringify({engine: navigator.userAgent.includes('Chrome') ? 'chrome' : 'webkit', audio: data.audio,
  hasMusic: data.has_music, duration: data.meta.duration, loadMs, steady, interaction,
  toggle: {offSources, onSources}, resumedMs, afterSeekSilent, stoppedAfterPause: sources.length, mix: data.mix});
