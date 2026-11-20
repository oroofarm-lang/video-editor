"use strict";

const $ = id => document.getElementById(id);
const video = $("video"), audio = $("audio"), sample = $("sample");
const key = location.pathname.split("/")[2];
const endpoint = `/api/projects/${key}`;
const labels = {original: "מקורי", enhanced: "משופר", custom: "קובץ קול משלי"};
let data, settings, presets, saveTimer, pendingSave = Promise.resolve(), revision = 0;
let busy = false, changed = false, captionKey = "", captionRequest = 0, loadedTrack = "";
let uploading = false, styleFrame, overlayGroup = "", overlayPending = false, fontBusy = false;
const captionCache = new Map();

async function api(url, body, image = false) {
  const options = {};
  if (body !== undefined) {
    options.method = "POST";
    options.headers = {"X-Video-Editor": "local"};
    if (body instanceof FormData) options.body = body;
    else {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
  }
  const response = await fetch(url, options);
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || `הפעולה נכשלה (${response.status})`);
  }
  return image ? response.blob() : response.json();
}

function status(message, error = false) {
  $("status").textContent = message;
  $("status").hidden = !message;
  $("status").classList.toggle("error", error);
}

function attempt(fn) {
  return async (...args) => {
    try { await fn(...args); }
    catch (error) { status(error.message, true); }
  };
}

function option(select, label, value) {
  select.add(new Option(label, value));
}

async function home() {
  $("home").hidden = false;
  const list = await api("/api/projects");
  $("projects").replaceChildren();
  if (!list.length) $("projects").textContent = "הסרטונים שתעלו יופיעו כאן.";
  for (const item of list) {
    const link = document.createElement("a");
    link.className = "project";
    link.href = "/edit/" + item.id;
    link.textContent = [item.name, item.status || item.error].filter(Boolean).join(" · ");
    $("projects").append(link);
  }
}

const upload = attempt(async file => {
  if (!file || uploading) return;
  uploading = true;
  status("מעתיק את הסרטון לתיקייה המקומית…");
  try {
    const body = new FormData();
    body.append("video", file);
    location.href = "/edit/" + (await api("/api/projects", body)).id;
  } finally { uploading = false; }
});
$("upload").onchange = event => upload(event.target.files[0]);
$("drop").ondragover = event => { event.preventDefault(); $("drop").classList.add("active"); };
$("drop").ondragleave = () => $("drop").classList.remove("active");
$("drop").ondrop = event => {
  event.preventDefault();
  $("drop").classList.remove("active");
  upload(event.dataTransfer.files[0]);
};

function controls() {
  const locked = busy || Boolean(data.action);
  for (const selector of ["#save", "#export", "#enhance", "#add", "#transcribe", "#custom", "#retry",
    "#style input", "#style select", "#style button", "#rows input", "#rows button:not(.seek)", "#tracks input"]) {
    document.querySelectorAll(selector).forEach(element => { element.disabled = locked; });
  }
  $("enhance").disabled ||= !data.meta.audio;
  $("scanFonts").disabled ||= fontBusy;
  $("uploadFont").disabled ||= fontBusy;
}

let cueMaps = [];
function setSpeechCues(project) {
  cueMaps = (project.speech_cues || []).map(cues =>
    new Map(project.rows.map((row, i) => [cueKey(row), cues[i]])));
}
function cueKey(row) {
  return JSON.stringify([row.start, row.end, row.text.trim().replace(/\s+/g, " ")]);
}

function applyProject(next) {
  data = next;
  setSpeechCues(next);
  $("identity").hidden = false;
  $("name").textContent = data.name;
  $("meta").textContent = data.ready ? `${data.meta.width}×${data.meta.height} · ${data.meta.duration.toFixed(1)} שנ׳` : "בהכנה";
  $("edit").hidden = $("commands").hidden = !data.ready;
  $("retry").hidden = data.ready || Boolean(data.action);
  status(data.error || data.status, Boolean(data.error));
  if (data.ready) {
    $("videoSeek").max = data.meta.duration;
    if (!video.getAttribute("src")) video.src = endpoint + "/media/preview.mp4";
    renderStyle();
    renderTracks();
    renderRows();
    renderDownloads();
  }
  controls();
}

async function watch() {
  while (data.action) {
    await new Promise(resolve => setTimeout(resolve, 900));
    const next = await api(endpoint);
    if (!data.ready || !next.action) applyProject(next);
    else {
      data.action = next.action;
      status(next.status);
    }
  }
}

function showStyleValues() {
  $("effectColor").hidden = data.style.effect === "none";
  $("motionDuration").hidden = data.style.motion === "none";
  $("punctuation").setAttribute("aria-pressed", String(data.style.punctuation));
}

function renderStyle() {
  data.style = {...settings.default, ...data.style};
  for (const field of ["font", "alternate_font"])
    if (!settings.fonts.some(font => font.id === data.style[field])) data.style[field] = "";
  for (const field of document.querySelectorAll("[data-style]"))
    field.value = data.style[field.dataset.style];
  showStyleValues();
  captionKey = "";
  updatePlayhead();
}

function renderPresets() {
  $("presets").length = 1;
  for (const name of Object.keys(presets)) option($("presets"), name, name);
}

function renderTracks() {
  $("tracks").replaceChildren();
  $("audioNote").textContent = data.audio_note;
  for (const track of data.tracks) {
    const row = document.createElement("div");
    row.className = "track";
    const label = document.createElement("label");
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "track";
    radio.checked = data.audio === track;
    radio.onchange = () => { data.audio = track; switchTrack(); dirty(); };
    label.append(radio, labels[track]);
    row.append(label, button("▶ האזנה", async () => {
      pause();
      sample.src = endpoint + "/media/" + track + ".wav";
      await sample.play();
    }));
    $("tracks").append(row);
  }
  switchTrack();
}

function switchTrack() {
  if (loadedTrack === data.audio) return;
  sample.pause();
  loadedTrack = data.audio;
  audio.src = endpoint + "/media/" + data.audio + ".wav?" + Date.now();
}

function button(label, fn, className) {
  const element = document.createElement("button");
  element.textContent = label;
  if (className) element.className = className;
  element.onclick = attempt(fn);
  return element;
}

function input(type, value, label) {
  const element = document.createElement("input");
  element.type = type;
  element.value = value;
  element.setAttribute("aria-label", label);
  return element;
}

function updateLengths() {
  for (const [i, row] of [...$("rows").children].entries())
    row.classList.toggle("long", data.rows[i].text.trim().length > data.style.limit);
}

function renderRows(focus) {
  $("rows").replaceChildren();
  for (const [i, row] of data.rows.entries()) {
    const element = document.createElement("div");
    element.className = "row";
    const text = input("text", row.text, `טקסט כתובית ${i + 1}`);
    text.dir = "auto";
    text.maxLength = 500;
    text.oninput = () => { row.text = text.value; dirty(); };
    text.onkeydown = event => {
      if (event.key === "Enter") {
        event.preventDefault();
        $("rows").children[i + 1]?.querySelector("input").focus();
      }
    };
    element.append(text);
    for (const field of ["start", "end"]) {
      const number = input("number", row[field], field === "start" ? "התחלה בשניות" : "סיום בשניות");
      number.step = ".001";
      number.min = "0";
      number.max = data.meta.duration;
      number.onchange = () => {
        if (!number.value || !number.validity.valid && !number.validity.stepMismatch) {
          number.value = row[field];
          return;
        }
        row[field] = Number(number.value);
        dirty();
      };
      element.append(number);
    }
    const actions = document.createElement("div");
    actions.className = "actions";
    actions.append(button("▶", async () => { seek(row.start + data.style.caption_offset); await play(); }, "seek"),
      button("פצל", () => split(i)), button("אחד", () => merge(i)),
      button("✕", () => { data.rows.splice(i, 1); renderRows(); dirty(); }));
    element.append(actions);
    $("rows").append(element);
  }
  updateLengths();
  renderTimeline();
  updatePlayhead();
  if (focus !== undefined) $("rows").children[focus]?.querySelector("input").focus();
}

function split(i) {
  const row = data.rows[i];
  const words = row.text.trim().split(/\s+/);
  if (words.length < 2) throw new Error("כדי לפצל כתובית צריכות להיות בה לפחות שתי מילים.");
  const middle = Math.ceil(words.length / 2);
  const left = words.slice(0, middle).join(" "), right = words.slice(middle).join(" ");
  const word = data.words.find(w => w.start > row.start && w.start < row.end &&
    w.text.replace(/[.,!?…]/g, "") === words[middle].replace(/[.,!?…]/g, ""));
  const cut = word?.start ?? (row.start + (row.end - row.start) * middle / words.length);
  data.rows.splice(i, 1, {start: row.start, end: cut, text: left}, {start: cut, end: row.end, text: right});
  renderRows(i + 1);
  dirty();
}

function merge(i) {
  if (i === data.rows.length - 1) throw new Error("יש לבחור שורה שיש אחריה כתובית נוספת.");
  const [a, b] = data.rows.slice(i, i + 2);
  data.rows.splice(i, 2, {start: a.start, end: b.end, text: [a.text, b.text].filter(Boolean).join(" ")});
  renderRows(i);
  dirty();
}

$("add").onclick = attempt(() => {
  const sorted = [...data.rows].sort((a, b) => a.start - b.start);
  const gaps = [];
  let cursor = 0;
  for (const row of [...sorted, {start: data.meta.duration, end: data.meta.duration}]) {
    if (row.start - cursor >= .04) gaps.push([cursor, row.start]);
    cursor = Math.max(cursor, row.end);
  }
  const time = video.currentTime;
  const gap = gaps.find(([a, b]) => time >= a && time < b - .04) ||
    gaps.find(([a]) => a >= time) || gaps.at(-1);
  if (!gap) throw new Error("אין מרווח פנוי. אפשר לפצל שורה קיימת.");
  const start = time >= gap[0] && time < gap[1] - .04 ? time : gap[0];
  sorted.push({start, end: Math.min(gap[1], start + 1), text: ""});
  data.rows = sorted.sort((a, b) => a.start - b.start);
  renderRows(data.rows.findIndex(row => row.start === start));
  dirty();
});

function dirty(deferPreview = false) {
  changed = true;
  revision++;
  data.exports = {};
  renderDownloads();
  updateLengths();
  renderTimeline();
  if (deferPreview) {
    clearTimeout(styleFrame);
    styleFrame = setTimeout(updatePlayhead, 65);
  } else updatePlayhead();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(attempt(() => persist()), 420);
}

function persist(force = false) {
  clearTimeout(saveTimer);
  pendingSave = pendingSave.catch(() => {}).then(async () => {
    if (!changed && !force) return;
    const snapshot = revision;
    const result = await api(endpoint, {rows: data.rows, style: data.style, audio: data.audio});
    if (snapshot === revision) {
      changed = false;
      setSpeechCues(result);
      if (force) {
        data.rows = result.rows;
        renderRows();
      }
      status(force ? "נשמר" : "");
    }
  });
  return pendingSave;
}

async function action(name) {
  if (busy || data.action) return;
  busy = true;
  controls();
  try {
    await persist();
    await api(endpoint + "/action/" + name, {});
    applyProject(await api(endpoint));
    await watch();
  } finally {
    busy = false;
    controls();
  }
}

function renderDownloads() {
  $("downloads").replaceChildren();
  const names = {"instagram.mp4": "גרסה מומלצת לאינסטגרם", "original-quality.mp4": "גרסה באיכות מקור"};
  for (const [file, score] of Object.entries(data.exports)) {
    const p = document.createElement("p"), link = document.createElement("a");
    link.href = endpoint + "/media/" + file;
    link.download = file;
    link.textContent = "↓ " + names[file];
    p.append(link, ` · PSNR ${score} dB${Number(score) <= 45 ? " · מתחת ליעד" : ""}`);
    $("downloads").append(p);
  }
  $("downloads").hidden = !$("downloads").children.length;
}

$("back").onclick = attempt(async event => {
  if (!changed) return;
  event.preventDefault();
  await persist();
  location.href = "/";
});
window.addEventListener("beforeunload", event => {
  if (changed) event.preventDefault();
});

$("save").onclick = $("saveStyle").onclick = attempt(() => persist(true));
$("retry").onclick = attempt(() => action("prepare"));
$("export").onclick = attempt(() => action("export"));
$("enhance").onclick = attempt(() => action("enhance"));
$("transcribe").onclick = attempt(() => {
  if (!data.rows.length || confirm("להחליף את הכתוביות הקיימות בתמלול חדש?")) return action("transcribe");
});
$("custom").onchange = attempt(async event => {
  const file = event.target.files[0];
  if (!file) return;
  await persist();
  const body = new FormData();
  body.append("audio", file);
  await api(endpoint + "/audio", body);
  loadedTrack = "";
  applyProject(await api(endpoint));
  event.target.value = "";
});

for (const tab of document.querySelectorAll("[data-tab]")) {
  tab.onclick = () => {
    for (const other of document.querySelectorAll("[data-tab]")) {
      other.classList.toggle("selected", other === tab);
      $(other.dataset.tab).hidden = other !== tab;
    }
  };
}
for (const field of document.querySelectorAll("[data-style]")) {
  field.oninput = () => {
    if (!field.validity.valid || field.value === "") {
      if (!["font", "alternate_font"].includes(field.dataset.style)) return;
    }
    data.style[field.dataset.style] = ["number", "range"].includes(field.type) ? Number(field.value) : field.value;
    for (const paired of document.querySelectorAll(`[data-style="${field.dataset.style}"]`))
      if (paired !== field) paired.value = field.value;
    showStyleValues();
    dirty(field.type === "range");
  };
  if (field.type === "number") field.onblur = () => {
    if (!field.validity.valid || field.value === "") field.value = data.style[field.dataset.style];
  };
}

function populateFonts() {
  for (const [id, placeholder] of [["font", "Assistant · ברירת מחדל"], ["alternateFont", "ללא פונט מתחלף"]]) {
    const select = $(id);
    select.replaceChildren();
    option(select, placeholder, "");
    for (const font of settings.fonts) option(select, font.label, font.id);
  }
  $("fontCount").textContent = `${settings.fonts.length} פונטים עם תמיכה בעברית`;
}

async function updateFonts(file) {
  if (fontBusy) return;
  fontBusy = true;
  controls();
  try {
    let uploaded;
    if (file) {
      const body = new FormData();
      body.append("font", file);
      uploaded = await api("/api/fonts", body);
    }
    settings = await api("/api/settings?rescan=1");
    captionCache.clear();
    overlayGroup = "";
    populateFonts();
    if (uploaded) data.style.font = uploaded.id;
    renderStyle();
    if (uploaded) dirty();
    status(uploaded ? `הפונט ${uploaded.label} נוסף ונבחר` : "רשימת הפונטים עודכנה");
  } finally {
    fontBusy = false;
    $("uploadFont").value = "";
    controls();
  }
}
$("scanFonts").onclick = attempt(() => updateFonts());
$("uploadFont").onchange = attempt(event => {
  const file = event.target.files[0];
  if (file) return updateFonts(file);
});
$("default").onclick = () => { data.style = {...settings.default}; $("presets").value = ""; renderStyle(); dirty(); };
$("presets").onchange = () => {
  if (!$("presets").value) return;
  data.style = {...presets[$("presets").value]};
  renderStyle();
  dirty();
};
$("preset").onclick = attempt(async () => {
  const name = prompt("שם התבנית");
  if (!name?.trim()) return;
  presets = await api("/api/presets", {name, style: data.style});
  renderPresets();
  $("presets").value = name.trim();
  status("התבנית נשמרה");
});

function activeCaption(time = video.currentTime) {
  if (time < 0 || time >= data.meta.duration) return -1;
  const baseTime = time - data.style.caption_offset;
  return data.rows.findIndex(row => baseTime >= row.start && baseTime < row.end);
}

$("punctuation").onclick = () => {
  data.style.punctuation = !data.style.punctuation;
  showStyleValues();
  dirty();
};
$("resetOffset").onclick = () => {
  data.style.caption_offset = 0;
  document.querySelector('[data-style="caption_offset"]').value = 0;
  dirty();
};

function replaceImage(element, blob) {
  const old = element.src;
  element.src = URL.createObjectURL(blob);
  if (old.startsWith("blob:")) URL.revokeObjectURL(old);
}

function captionPayload(index, time) {
  const row = data.rows[index];
  const text = row?.text.trim() || "";
  const style = data.style;
  const duration = row ? row.end - row.start : 0;
  const fontIndex = row && style.alternate_font
    ? data.rows.filter(other => other.start < row.start).length % 2 : 0;
  const relative = row ? time - style.caption_offset - row.start : 0;
  const cues = row && style.motion === "words" && cueMaps[Number(style.punctuation)]?.get(cueKey(row));
  if (cues?.length) {
    const count = cues.filter(cue => cue <= relative + .000001).length;
    const phase = count === cues.length ? 1 : count ? (count - .5) / cues.length : 0;
    return {text, style, phase, index: fontIndex};
  }
  const window = Math.min(style.motion_duration, duration * .8);
  let elapsed = window;
  if (style.motion !== "none" && window > 0 && relative < window) {
    const steps = Math.ceil(window * settings.motion_fps);
    const step = Math.min(steps - 1, Math.floor(Math.max(0, relative) * steps / window));
    elapsed = (step + .5) * window / steps;
    return {text, style, elapsed, duration, index: fontIndex};
  }
  return {text, style, index: fontIndex};
}

function captionBlob(payload, token) {
  if (!captionCache.has(token)) {
    const promise = api("/api/caption", payload, true).catch(error => {
      captionCache.delete(token);
      throw error;
    });
    captionCache.set(token, promise);
    if (captionCache.size > 48) captionCache.delete(captionCache.keys().next().value);
  }
  return captionCache.get(token);
}

function updateOverlay(index, time) {
  const payload = captionPayload(index, time);
  const group = JSON.stringify([index, data.rows[index], payload.index, data.style]);
  if (group !== overlayGroup) {
    overlayGroup = group;
    captionKey = "";
    captionRequest++;
    overlayPending = false;
    $("overlay").hidden = true;
  }
  if (!payload.text) return;
  const token = JSON.stringify(payload);
  if (token === captionKey || overlayPending) return;
  const request = ++captionRequest;
  overlayPending = true;
  captionKey = token;
  captionBlob(payload, token).then(blob => {
    if (request !== captionRequest) return;
    replaceImage($("overlay"), blob);
    $("overlay").hidden = false;
  }).catch(error => {
    if (request === captionRequest) status(error.message, true);
  }).finally(() => {
    if (request !== captionRequest) return;
    overlayPending = false;
    if (video.paused && captionKey !== JSON.stringify(captionPayload(activeCaption(), video.currentTime)))
      updateOverlay(activeCaption(), video.currentTime);
  });
}

function updatePlayhead() {
  if (!data?.ready) return;
  const time = video.currentTime;
  $("time").textContent = `${Math.floor(time / 60)}:${(time % 60).toFixed(1).padStart(4, "0")}`;
  $("videoSeek").value = time;
  $("cursor").style.left = `${100 * time / data.meta.duration}%`;
  const index = activeCaption();
  document.querySelector(".row.current")?.classList.remove("current");
  $("rows").children[index]?.classList.add("current");
  updateOverlay(index, time);
}

$("previewCaption").onclick = () => {
  const time = video.currentTime;
  const offset = data.style.caption_offset;
  const rows = data.rows.filter(row => row.text.trim() && row.end + offset > 0
    && row.start + offset < data.meta.duration);
  const row = data.rows[activeCaption(time)] || rows.find(row => row.start + offset >= time) || rows[0];
  if (!row) return status("הוסיפי כתובית כדי לראות את העיצוב בנגן.");
  pause();
  const animated = data.style.motion !== "none";
  const start = Math.max(0, row.start + offset);
  const end = Math.min(data.meta.duration, row.end + offset);
  seek(animated ? start : (start + end) / 2);
  if (animated) attempt(play)();
};

$("frame").onclick = attempt(async () => {
  pause();
  const time = Math.min(video.currentTime, data.meta.duration - .001);
  const blob = await api(endpoint + "/frame", {time, ...captionPayload(activeCaption(time), time)}, true);
  replaceImage($("exactImage"), blob);
  $("frameDialog").showModal();
});

function renderTimeline() {
  $("timeline").style.width = `${100 * Number($("zoom").value)}%`;
  $("blocks").replaceChildren();
  const offset = data.style.caption_offset;
  for (const row of data.rows) {
    const start = Math.max(0, row.start + offset);
    const end = Math.min(data.meta.duration, row.end + offset);
    if (end <= start) continue;
    const block = button(row.text || "כתובית", event => {
      event.stopPropagation();
      seek(start);
    }, "block");
    block.style.left = `${100 * start / data.meta.duration}%`;
    block.style.width = `${100 * (end - start) / data.meta.duration}%`;
    block.dir = "auto";
    block.title = row.text;
    $("blocks").append(block);
  }
}

$("videoSeek").oninput = event => seek(Number(event.target.value));
$("zoom").oninput = renderTimeline;
$("timelineScroll").addEventListener("wheel", event => {
  if (!event.ctrlKey && !event.metaKey) return;
  event.preventDefault();
  $("zoom").value = Math.max(1, Math.min(16, Number($("zoom").value) * Math.exp(-event.deltaY / 250)));
  renderTimeline();
}, {passive: false});
$("timeline").onclick = event => {
  const rect = $("timeline").getBoundingClientRect();
  seek((event.clientX - rect.left) / rect.width * data.meta.duration);
};

function seek(time) {
  video.currentTime = Math.max(0, Math.min(time, data.meta.duration));
  syncAudio();
  updatePlayhead();
}

function syncAudio(force = false) {
  if (!audio.getAttribute("src") || audio.readyState < 1) return;
  if (force || Math.abs(audio.currentTime - video.currentTime) > .12)
    audio.currentTime = Math.min(video.currentTime, audio.duration || video.currentTime);
}

function startAudio() {
  syncAudio(true);
  if (!video.paused && !video.ended) audio.play().catch(() => {});
}
audio.onloadedmetadata = startAudio;
video.onseeking = () => { audio.pause(); updatePlayhead(); };
video.onseeked = startAudio;
video.onwaiting = () => audio.pause();
video.onplaying = startAudio;
video.onpause = video.onended = () => { audio.pause(); $("play").textContent = "▶ נגן"; updatePlayhead(); };
video.ontimeupdate = () => { syncAudio(); updatePlayhead(); };
if (video.requestVideoFrameCallback) {
  const onFrame = () => { updatePlayhead(); video.requestVideoFrameCallback(onFrame); };
  video.requestVideoFrameCallback(onFrame);
}

async function play() {
  sample.pause();
  if (video.ended) seek(0);
  await video.play();
  $("play").textContent = "Ⅱ עצור";
}
function pause() { video.pause(); audio.pause(); }
const toggle = attempt(() => video.paused ? play() : pause());
$("play").onclick = toggle;
video.onclick = toggle;
document.addEventListener("keydown", event => {
  if (!data?.ready || $("frameDialog").open) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    if (!busy && !data.action) attempt(() => persist(true))();
  } else if (event.code === "Space" && !event.target.closest("input,button,select,textarea,a")) {
    event.preventDefault();
    toggle();
  }
});

attempt(async () => {
  if (!key) return home();
  [settings, presets] = await Promise.all([api("/api/settings"), api("/api/presets")]);
  populateFonts();
  renderPresets();
  applyProject(await api(endpoint));
  await watch();
})();
