"use strict";

const $ = id => document.getElementById(id);
const video = $("video"), sample = $("sample");
const key = location.pathname.split("/")[2];
const endpoint = `/api/projects/${key}`;
const labels = {original: "מקורי", enhanced: "משופר", custom: "קובץ קול משלי"};
let data, settings, presets = {}, defaultPreset = "", saveTimer, pendingSave = Promise.resolve(), revision = 0;
let wordsChanged = false, selected = -1, thumbLayout = null;
const undoStack = [], redoStack = [];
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
    "#style input", "#style select", "#style button", "#rows input", "#rows button:not(.seek)", "#tracks input",
    "#library input", "#library button", "#undo", "#redo", "#mix input", "#mix button"]) {
    document.querySelectorAll(selector).forEach(element => { element.disabled = locked; });
  }
  $("enhance").disabled ||= !data.meta.audio;
  $("scanFonts").disabled ||= fontBusy;
  $("uploadFont").disabled ||= fontBusy;
  if (data?.mix) {
    const available = data.has_music && data.audio !== "original";
    $("musicOn").disabled ||= !available;
    $("musicVol").disabled ||= !available || !data.mix.music_on;
  }
  $("undo").disabled ||= !undoStack.length;
  $("redo").disabled ||= !redoStack.length;
  timelineLocked = locked;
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
  data.words ||= [];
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
    if (!thumbLayout) loadThumbs();
    renderStyle();
    renderTracks();
    renderMix();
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

function setPresets(state) {
  presets = state.presets;
  defaultPreset = state.default;
  renderPresets();
}

function sameStyle(a, b) {
  return Object.keys(settings.default).every(field => {
    const x = a[field] ?? settings.default[field], y = b[field] ?? settings.default[field];
    return typeof x === "number" || typeof y === "number" ? Number(x) === Number(y) : String(x) === String(y);
  });
}

function currentPreset() {
  return data?.style ? Object.keys(presets).find(name => sameStyle(presets[name], data.style)) || "" : "";
}

const sampleCache = new Map();
function sampleImage(img, style, text) {
  const payload = {text, style: {...settings.default, ...style, position: 50, position_x: 50, motion: "none"}, crop: true};
  const token = JSON.stringify(payload);
  if (!sampleCache.has(token)) sampleCache.set(token, api("/api/caption", payload, true)
    .then(blob => URL.createObjectURL(blob)).catch(error => { sampleCache.delete(token); throw error; }));
  sampleCache.get(token).then(url => { img.src = url; }).catch(() => { img.alt = "אין תצוגה"; });
}

function renderPresets() {
  const select = $("presets");
  select.length = 1;
  for (const name of Object.keys(presets)) option(select, (name === defaultPreset ? "★ " : "") + name, name);
  const active = currentPreset();
  select.value = active;
  const cards = $("presetCards");
  cards.replaceChildren();
  if (!Object.keys(presets).length) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "עוד אין תבניות. עצבו כתובית בלשונית ״עיצוב הכתוביות״ ושמרו אותה כאן.";
    cards.append(empty);
  }
  for (const [name, style] of Object.entries(presets)) {
    const card = document.createElement("article");
    card.className = "card" + (name === active ? " current" : "");
    card.dataset.name = name;
    const sample = document.createElement("div");
    sample.className = "sample";
    const img = document.createElement("img");
    img.alt = "דוגמה לתבנית " + name;
    sampleImage(img, style, "כך זה ייראה");
    sample.append(img);
    const info = document.createElement("div");
    info.className = "info";
    const title = document.createElement("strong");
    title.textContent = name;
    info.append(title);
    if (name === defaultPreset) info.append(badge("★ ברירת מחדל", true));
    else if (name === active) info.append(badge("בשימוש"));
    const font = settings.fonts.find(item => item.id === style.font);
    title.title = "פונט: " + (font?.label || "Assistant");
    const actions = document.createElement("div");
    actions.className = "actions";
    actions.append(
      button("החלה על הסרטון", () => applyPreset(name), "apply"),
      button("עדכון", async () => {
        if (!confirm(`לעדכן את התבנית "${name}" לעיצוב שעל המסך עכשיו?`)) return;
        setPresets(await api("/api/presets", {name, style: data.style, overwrite: true}));
        status(`התבנית "${name}" עודכנה`);
      }),
      button("שינוי שם", async () => {
        const next = prompt("שם חדש לתבנית", name);
        if (!next?.trim() || next.trim() === name) return;
        setPresets(await api("/api/presets/rename", {name, new_name: next}));
        status("שם התבנית שונה");
      }),
      button(name === defaultPreset ? "ביטול ברירת מחדל" : "★ ברירת מחדל", async () => {
        setPresets(await api("/api/presets/default", {name: name === defaultPreset ? "" : name}));
        status(defaultPreset ? `"${defaultPreset}" תופיע אוטומטית בכל סרטון חדש` : "אין תבנית ברירת מחדל");
      }),
      button("מחיקה", async () => {
        if (!confirm(`למחוק את התבנית "${name}"? אי אפשר לבטל את זה.`)) return;
        setPresets(await api("/api/presets/delete", {name}));
        status("התבנית נמחקה");
      }));
    card.append(sample, info, actions);
    cards.append(card);
  }
  controls();
}

function markPreset() {
  const active = currentPreset();
  if ($("presets").value !== active) $("presets").value = active;
  for (const card of $("presetCards").querySelectorAll(".card"))
    card.classList.toggle("current", card.dataset.name === active);
  const used = [data.style.font, data.style.alternate_font];
  for (const item of $("fontList").querySelectorAll(".font-item"))
    item.classList.toggle("in-use", used.includes(item.dataset.id));
}

function badge(text, on = false) {
  const element = document.createElement("span");
  element.className = "badge" + (on ? " on" : "");
  element.textContent = text;
  return element;
}

function applyPreset(name) {
  pushUndo();
  data.style = {...settings.default, ...presets[name]};
  renderStyle();
  dirty();
  status(`התבנית "${name}" הוחלה`);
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
    radio.onchange = () => { pushUndo(); data.audio = track; switchTrack(); renderMix(); dirty(); };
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
  loadSound("voice", endpoint + "/media/" + data.audio + ".wav?" + Date.now());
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
    element.className = "row" + (i === selected ? " selected" : "");
    const text = input("text", row.text, `טקסט כתובית ${i + 1}`);
    text.dir = "auto";
    text.maxLength = 500;
    text.onfocus = () => selectRow(i, false);
    text.oninput = event => {
      if (!event.inputType?.startsWith("history")) pushUndo("text-" + i);
      row.text = text.value;
      dirty();
    };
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
        pushUndo();
        row[field] = Number(number.value);
        dirty();
      };
      element.append(number);
    }
    const actions = document.createElement("div");
    actions.className = "actions";
    actions.append(button("▶", async () => { seek(row.start + data.style.caption_offset); await play(); }, "seek"),
      button("פצל", () => split(i)), button("אחד", () => merge(i)),
      button("✕", () => { pushUndo(); data.rows.splice(i, 1); selected = -1; renderRows(); dirty(); }));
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
  pushUndo();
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
  pushUndo();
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
  pushUndo();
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
  markPreset();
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
    const body = {rows: data.rows, style: data.style, audio: data.audio, mix: data.mix};
    const sendWords = wordsChanged;
    if (sendWords) body.words = data.words;
    const result = await api(endpoint, body);
    if (sendWords) wordsChanged = false;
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

for (const tab of document.querySelectorAll("[data-tab]")) tab.onclick = () => showTab(tab.dataset.tab);
for (const field of document.querySelectorAll("[data-style]")) {
  field.oninput = () => {
    if (!field.validity.valid || field.value === "") {
      if (!["font", "alternate_font"].includes(field.dataset.style)) return;
    }
    pushUndo("style-" + field.dataset.style);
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
  const mine = settings.fonts.filter(font => font.mine), system = settings.fonts.filter(font => !font.mine);
  for (const [id, placeholder] of [["font", "Assistant · ברירת מחדל"], ["alternateFont", "ללא פונט מתחלף"]]) {
    const select = $(id);
    select.replaceChildren();
    option(select, placeholder, "");
    for (const [label, list] of [["הפונטים שלי", mine], ["פונטים מהמחשב", system]]) {
      if (!list.length) continue;
      const group = document.createElement("optgroup");
      group.label = label;
      for (const font of list) group.append(new Option(font.label, font.id));
      select.append(group);
    }
  }
  $("fontCount").textContent = `${settings.fonts.length} פונטים עם תמיכה בעברית`;
  $("fontsNote").textContent = `תיקיית הפונטים: ${settings.fonts_folder}. אפשר להעתיק אליה קובצי TTF או OTF ולרענן. `
    + `${system.length} פונטים נוספים מהמחשב זמינים ברשימת הבחירה.`;
  renderFontList();
}

function renderFontList() {
  const list = $("fontList");
  list.replaceChildren();
  const used = [data?.style?.font, data?.style?.alternate_font];
  for (const font of settings.fonts.filter(item => item.mine)) {
    const item = document.createElement("div");
    item.className = "font-item" + (used.includes(font.id) ? " in-use" : "");
    item.dataset.id = font.id;
    const sample = document.createElement("div");
    sample.className = "sample";
    const img = document.createElement("img");
    img.alt = "";
    sampleImage(img, {font: font.id, color: "#ffffff", effect: "none", shadow: 0, outline: 0, size: 5}, "אבג דוגמה");
    const name = document.createElement("span");
    name.textContent = font.label;
    sample.append(img, name);
    const actions = document.createElement("div");
    actions.className = "actions";
    const pick = field => () => {
      pushUndo();
      data.style[field] = font.id;
      renderStyle();
      dirty();
      renderFontList();
      status(`${font.label} נבחר כ${field === "font" ? "פונט ראשי" : "פונט מתחלף"}`);
    };
    actions.append(button("פונט ראשי", pick("font")), button("פונט מתחלף", pick("alternate_font")));
    if (font.removable) actions.append(button("מחיקה", async () => {
      if (!confirm(`למחוק את הפונט ${font.label} מהעורך?`)) return;
      await api("/api/fonts/delete", {id: font.id});
      await updateFonts();
      status(`הפונט ${font.label} נמחק`);
    }));
    item.append(sample, actions);
    list.append(item);
  }
  if (!list.children.length) list.textContent = "עוד לא הוספת פונטים משלך.";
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
    if (uploaded) {
      pushUndo();
      data.style.font = uploaded.id;
    }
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
$("default").onclick = () => { pushUndo(); data.style = {...settings.default}; renderStyle(); dirty(); };
$("presets").onchange = () => {
  if ($("presets").value) applyPreset($("presets").value);
};
function showTab(name) {
  for (const other of document.querySelectorAll("[data-tab]")) {
    other.classList.toggle("selected", other.dataset.tab === name);
    $(other.dataset.tab).hidden = other.dataset.tab !== name;
  }
}
for (const link of document.querySelectorAll("[data-goto]")) link.onclick = () => showTab(link.dataset.goto);
$("preset").onclick = () => {
  showTab("library");
  $("presetName").focus();
};
$("presetForm").onsubmit = attempt(async event => {
  event.preventDefault();
  const name = $("presetName").value.trim();
  if (!name) return;
  const exists = name in presets;
  if (exists && !confirm(`כבר יש תבנית בשם "${name}". להחליף אותה בעיצוב הנוכחי?`)) return;
  setPresets(await api("/api/presets", {name, style: data.style, overwrite: exists,
    make_default: $("presetDefault").checked}));
  $("presetName").value = "";
  $("presetDefault").checked = false;
  status(`התבנית "${name}" נשמרה`);
});
$("importPresets").onchange = attempt(async event => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const body = new FormData();
    body.append("presets", file);
    setPresets(await api("/api/presets/import", body));
    status("התבניות נטענו מהקובץ");
  } finally { event.target.value = ""; }
});
$("openFonts").onclick = attempt(async () => {
  const result = await api("/api/fonts/open", {});
  status("תיקיית הפונטים נפתחה: " + result.folder + ". אחרי שמעתיקים פונט, לוחצים על ״רענון רשימת הפונטים״.");
});

function activeCaption(time = video.currentTime) {
  if (time < 0 || time >= data.meta.duration) return -1;
  const baseTime = time - data.style.caption_offset;
  return data.rows.findIndex(row => baseTime >= row.start && baseTime < row.end);
}

$("punctuation").onclick = () => {
  pushUndo();
  data.style.punctuation = !data.style.punctuation;
  showStyleValues();
  dirty();
};
$("resetOffset").onclick = () => {
  pushUndo();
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
  updateCursor();
  if (!video.paused) followCursor();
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

/* ---------- Timeline ---------- */
let timelineLocked = false, drag = null, thumbsFrame = 0;
const THUMB_W = 32;

const fps = () => data.meta.fps || 30;
const snap = time => Math.round(time * fps()) / fps();
const frameOf = time => Math.floor(time * fps() + 1e-3);

function baseScale() {
  return Math.max(1, $("timelineScroll").clientWidth - 2) / data.meta.duration;
}
function maxZoom() {
  // Deepest zoom shows about 90 pixels per frame.
  return Math.max(1, fps() * 90 / baseScale());
}
function pps() {
  return baseScale() * maxZoom() ** Number($("zoom").value);
}
function setZoom(value, anchorTime, anchorX) {
  const scroll = $("timelineScroll");
  $("zoom").value = Math.max(0, Math.min(1, value));
  renderTimeline();
  if (anchorTime !== undefined) scroll.scrollLeft = anchorTime * pps() - anchorX;
}

/* ---------- Undo / redo for every edit ---------- */
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const shortcut = isMac ? {undo: "⌘Z", redo: "⇧⌘Z"} : {undo: "Ctrl+Z", redo: "Ctrl+Y"};
$("undo").title = `ביטול (${shortcut.undo})`;
$("redo").title = `חזרה (${shortcut.redo})`;
let undoGroup = "", undoTime = 0;

function snapshot() {
  return JSON.stringify({rows: data.rows, words: data.words, style: data.style, audio: data.audio, mix: data.mix});
}
// Repeated changes of the same kind within a moment (typing, dragging a slider)
// become a single undo step.
function pushUndo(group = "") {
  const now = Date.now();
  const merge = group && group === undoGroup && now - undoTime < 1200;
  undoGroup = group;
  undoTime = now;
  if (merge) return;
  undoStack.push(snapshot());
  if (undoStack.length > 200) undoStack.shift();
  redoStack.length = 0;
  controls();
}
function restore(from, to) {
  if (!from.length || timelineLocked) return;
  to.push(snapshot());
  const state = JSON.parse(from.pop());
  undoGroup = "";
  wordsChanged ||= JSON.stringify(state.words) !== JSON.stringify(data.words);
  const audioChanged = state.audio !== data.audio;
  data.rows = state.rows;
  data.words = state.words;
  data.style = state.style;
  data.audio = state.audio;
  data.mix = state.mix;
  renderMix();
  selected = Math.min(selected, data.rows.length - 1);
  // Keep typing in the same caption box after undo.
  const rowBox = document.activeElement?.closest?.("#rows .row");
  const focus = rowBox && document.activeElement.type === "text"
    ? [...$("rows").children].indexOf(rowBox) : undefined;
  renderStyle();
  if (audioChanged) renderTracks();
  renderRows(focus !== undefined && focus < data.rows.length ? focus : undefined);
  renderFontList();
  dirty();
  controls();
  status(from === undoStack ? "בוטל ↶" : "שוחזר ↷");
}
$("undo").onclick = () => restore(undoStack, redoStack);
$("redo").onclick = () => restore(redoStack, undoStack);

function renderTimeline() {
  if (!data?.ready) return;
  const scale = pps(), offset = data.style.caption_offset;
  $("timeline").style.width = `${Math.max($("timelineScroll").clientWidth, data.meta.duration * scale)}px`;
  $("blocks").replaceChildren();
  for (const [i, row] of data.rows.entries()) {
    const start = Math.max(0, row.start + offset);
    const end = Math.min(data.meta.duration, row.end + offset);
    if (end <= start) continue;
    const block = document.createElement("div");
    block.className = "block" + (i === selected ? " selected" : "");
    block.dataset.index = i;
    block.dir = "auto";
    block.title = `${row.text}\n${clock(start)} – ${clock(end)}`;
    block.textContent = row.text || "כתובית ריקה";
    for (const side of ["start", "end"]) {
      const grip = document.createElement("span");
      grip.className = "grip " + side;
      grip.dataset.edge = side;
      block.append(grip);
    }
    placeBlock(block, row);
    $("blocks").append(block);
  }
  $("wordsTrack").replaceChildren();
  for (const [i, word] of data.words.entries()) {
    const chip = document.createElement("div");
    chip.className = "word";
    chip.dataset.word = i;
    chip.dir = "auto";
    chip.textContent = word.text;
    chip.title = `${word.text} · ${clock(word.start + offset)}`;
    placeWord(chip, word);
    $("wordsTrack").append(chip);
  }
  renderRuler();
  renderThumbs();
  updateCursor();
}

function placeBlock(block, row) {
  const offset = data.style.caption_offset, scale = pps();
  const start = Math.max(0, row.start + offset), end = Math.min(data.meta.duration, row.end + offset);
  block.style.left = `${start * scale}px`;
  block.style.width = `${Math.max(2, (end - start) * scale)}px`;
}
function placeWord(chip, word) {
  const scale = pps(), start = word.start + data.style.caption_offset;
  chip.style.left = `${start * scale}px`;
  chip.style.width = `${Math.max(3, (word.end - word.start) * scale - 1)}px`;
}

function clock(time) {
  const sign = time < 0 ? "-" : "";
  time = Math.abs(time);
  return `${sign}${Math.floor(time / 60)}:${(time % 60).toFixed(2).padStart(5, "0")}`;
}

function visibleRange() {
  const scroll = $("timelineScroll"), scale = pps();
  return [Math.max(0, (scroll.scrollLeft - scroll.clientWidth) / scale),
    Math.min(data.meta.duration, (scroll.scrollLeft + 2 * scroll.clientWidth) / scale)];
}

function rulerLabel(time, major) {
  if (major >= 1) return clock(time).replace(/\.00$/, "");
  if (major >= .1) return time.toFixed(1);
  const whole = Math.floor(time + 1e-6);
  return `${whole}s +${frameOf(time) - Math.round(whole * fps())}f`;
}

function renderRuler() {
  const scale = pps(), frame = 1 / fps();
  const steps = [frame, 2 * frame, 5 * frame, 10 * frame, .5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
  const major = steps.find(step => step * scale >= 80) || 300;
  const minor = [...steps].reverse().find(step => step < major && step * scale >= 8
    && Math.abs(major / step - Math.round(major / step)) < 1e-6);
  const unit = minor || major;
  const [from, to] = visibleRange();
  const ruler = $("ruler");
  ruler.replaceChildren();
  for (let k = Math.floor(from / unit); k * unit <= to + 1e-9; k++) {
    const time = k * unit;
    const tick = document.createElement("span");
    const isMajor = Math.abs(time / major - Math.round(time / major)) < 1e-6;
    tick.className = "tick" + (isMajor ? " major" : "");
    tick.style.left = `${time * scale}px`;
    if (isMajor) {
      const label = document.createElement("span");
      label.textContent = rulerLabel(time, major);
      tick.append(label);
    }
    ruler.append(tick);
  }
}

async function loadThumbs() {
  thumbLayout = {pending: true};
  try {
    thumbLayout = await api(endpoint + "/thumbs");
    thumbLayout.url = endpoint + "/media/thumbs.jpg?" + thumbLayout.count + "x" + thumbLayout.columns;
    renderThumbs();
  } catch (error) {
    thumbLayout = null;
    console.warn("Thumbnails unavailable", error);
  }
}

function renderThumbs() {
  const track = $("thumbs");
  track.replaceChildren();
  if (!thumbLayout?.url) return;
  const scale = pps(), [from, to] = visibleRange();
  const {count, interval, columns, rows} = thumbLayout;
  const size = `${columns * THUMB_W}px ${rows * 56}px`;
  const last = Math.min(to, data.meta.duration) * scale;
  for (let slot = Math.floor(from * scale / THUMB_W); slot * THUMB_W <= last; slot++) {
    const time = (slot * THUMB_W + THUMB_W / 2) / scale;
    const frame = Math.min(count - 1, Math.max(0, Math.floor(time / interval)));
    const thumb = document.createElement("span");
    thumb.className = "thumb";
    thumb.style.left = `${slot * THUMB_W}px`;
    thumb.style.backgroundImage = `url("${thumbLayout.url}")`;
    thumb.style.backgroundSize = size;
    thumb.style.backgroundPosition = `-${frame % columns * THUMB_W}px -${Math.floor(frame / columns) * 56}px`;
    track.append(thumb);
  }
}

function updateCursor() {
  const time = video.currentTime;
  $("cursor").style.left = `${time * pps()}px`;
  $("frameLabel").textContent = `פריים ${frameOf(time)} · ${clock(time)}`;
}

function followCursor() {
  const scroll = $("timelineScroll"), x = video.currentTime * pps();
  if (x < scroll.scrollLeft || x > scroll.scrollLeft + scroll.clientWidth - 30)
    scroll.scrollLeft = Math.max(0, x - scroll.clientWidth * .15);
}

$("timelineScroll").addEventListener("scroll", () => {
  cancelAnimationFrame(thumbsFrame);
  thumbsFrame = requestAnimationFrame(() => { renderRuler(); renderThumbs(); });
});
window.addEventListener("resize", () => { if (data?.ready) renderTimeline(); });

function selectRow(index, scrollList = true) {
  selected = index;
  for (const block of $("blocks").children) block.classList.toggle("selected", Number(block.dataset.index) === index);
  for (const [i, row] of [...$("rows").children].entries()) row.classList.toggle("selected", i === index);
  if (scrollList) $("rows").children[index]?.scrollIntoView({block: "nearest"});
}

function timeAt(event) {
  const rect = $("timeline").getBoundingClientRect();
  return Math.max(0, Math.min(data.meta.duration, (event.clientX - rect.left) / pps()));
}

function seekFrame(frame) {
  const last = Math.max(0, Math.ceil(data.meta.duration * fps()) - 1);
  frame = Math.max(0, Math.min(last, frame));
  // A hair past the frame boundary so the browser shows exactly this frame.
  seek(Math.min(data.meta.duration - .0005, frame / fps() + .0005));
}

function rowLimits(i) {
  const prev = data.rows[i - 1], next = data.rows[i + 1];
  return [prev ? prev.end : 0, next ? next.start : data.meta.duration];
}

function wordsOf(row) {
  return data.words.filter(word => word.start >= row.start - 1e-6 && word.start < row.end - 1e-6);
}

$("timeline").addEventListener("pointerdown", event => {
  if (!data?.ready || event.button !== 0) return;
  const block = event.target.closest(".block"), chip = event.target.closest(".word");
  const startX = event.clientX;
  if ((block || chip) && !timelineLocked) {
    event.preventDefault();
    if (block) {
      const index = Number(block.dataset.index), row = data.rows[index];
      selectRow(index);
      drag = {kind: "row", index, block, edge: event.target.dataset.edge || "move", startX,
        before: snapshot(), origin: {...row}, words: wordsOf(row).map(word => [word, {...word}]), moved: false};
    } else {
      const index = Number(chip.dataset.word), word = data.words[index];
      drag = {kind: "word", index, chip, startX, before: snapshot(), origin: {...word}, moved: false};
    }
    capture(event);
    return;
  }
  // Ruler, thumbnails or empty space: scrub.
  pause();
  drag = {kind: "scrub"};
  capture(event);
  seek(timeAt(event));
});

$("timeline").addEventListener("pointermove", event => {
  if (!drag) return;
  if (drag.kind === "scrub") return seek(timeAt(event));
  const dx = event.clientX - drag.startX;
  if (!drag.moved && Math.abs(dx) < 3) return;
  if (!drag.moved) {
    drag.moved = true;
    pause();
    (drag.block || drag.chip).classList.add("dragging");
  }
  const delta = dx / pps(), frame = 1 / fps(), offset = data.style.caption_offset;
  if (drag.kind === "row") {
    const row = data.rows[drag.index], o = drag.origin, [lo, hi] = rowLimits(drag.index);
    if (drag.edge === "move") {
      const length = o.end - o.start;
      let start = snap(o.start + offset + delta) - offset;
      start = Math.max(lo, Math.min(hi - length, start));
      row.start = start;
      row.end = start + length;
      const shift = row.start - o.start;
      for (const [word, original] of drag.words) {
        word.start = Math.max(0, Math.min(data.meta.duration, original.start + shift));
        word.end = Math.max(word.start, Math.min(data.meta.duration, original.end + shift));
      }
      seek(row.start + offset + .0005);
    } else if (drag.edge === "start") {
      row.start = Math.max(lo, Math.min(o.end - frame, snap(o.start + offset + delta) - offset));
      seek(row.start + offset + .0005);
    } else {
      row.end = Math.min(hi, Math.max(o.start + frame, snap(o.end + offset + delta) - offset));
      seek(Math.max(row.start, row.end - frame) + offset + .0005);
    }
    placeBlock(drag.block, row);
    drag.block.title = `${row.text}\n${clock(row.start + offset)} – ${clock(row.end + offset)}`;
    for (const [word] of drag.words) {
      const chip = $("wordsTrack").querySelector(`[data-word="${data.words.indexOf(word)}"]`);
      if (chip) placeWord(chip, word);
    }
    status(`${clock(row.start + offset)} – ${clock(row.end + offset)} · ${Math.round((row.end - row.start) * fps())} פריימים`);
  } else {
    const word = data.words[drag.index], o = drag.origin, length = o.end - o.start;
    const prev = data.words[drag.index - 1], next = data.words[drag.index + 1];
    const row = data.rows.find(item => o.start >= item.start - 1e-6 && o.start < item.end - 1e-6);
    const lo = Math.max(prev ? prev.end : 0, row ? row.start : 0);
    const hi = Math.min(next ? next.start : data.meta.duration, row ? row.end - frame : data.meta.duration);
    word.start = Math.max(lo, Math.min(hi, snap(o.start + offset + delta) - offset));
    word.end = Math.min(next ? next.start : data.meta.duration, word.start + length);
    placeWord(drag.chip, word);
    seek(word.start + offset + .0005);
    status(`"${word.text}" נחשפת ב־${clock(word.start + offset)}`);
  }
});

function capture(event) {
  try { $("timeline").setPointerCapture(event.pointerId); } catch { /* pointer already released */ }
}

function endDrag(event) {
  if (!drag) return;
  const current = drag;
  drag = null;
  try { $("timeline").releasePointerCapture(event.pointerId); } catch { /* not captured */ }
  if (current.kind === "scrub") return;
  (current.block || current.chip).classList.remove("dragging");
  if (!current.moved) {
    // A plain click jumps to the item.
    const item = current.kind === "row" ? data.rows[current.index] : data.words[current.index];
    seekFrame(frameOf(item.start + data.style.caption_offset + .0005));
    return;
  }
  undoStack.push(current.before);
  redoStack.length = 0;
  undoGroup = "";
  if (current.kind === "word" || current.words?.length) wordsChanged = true;
  status("");
  renderRows();
  dirty();
  controls();
}
$("timeline").addEventListener("pointerup", endDrag);
$("timeline").addEventListener("pointercancel", endDrag);

function nudge(frames) {
  if (selected < 0 || timelineLocked) return;
  const row = data.rows[selected], [lo, hi] = rowLimits(selected), length = row.end - row.start;
  const offset = data.style.caption_offset;
  const start = Math.max(lo, Math.min(hi - length, snap(row.start + offset + frames / fps()) - offset));
  if (Math.abs(start - row.start) < 1e-9) return;
  pushUndo();
  const shift = start - row.start;
  for (const word of wordsOf(row)) {
    word.start = Math.max(0, word.start + shift);
    word.end = Math.min(data.meta.duration, word.end + shift);
  }
  wordsChanged = true;
  row.start = start;
  row.end = start + length;
  renderRows();
  dirty();
  seek(row.start + offset + .0005);
}

$("prevFrame").onclick = () => { pause(); seekFrame(frameOf(video.currentTime) - 1); };
$("nextFrame").onclick = () => { pause(); seekFrame(frameOf(video.currentTime) + 1); };
$("fit").onclick = () => { setZoom(0); $("timelineScroll").scrollLeft = 0; };
$("zoom").oninput = () => {
  // Keep the playhead in the middle of the view while zooming.
  setZoom(Number($("zoom").value), video.currentTime, $("timelineScroll").clientWidth / 2);
};
$("timelineScroll").addEventListener("wheel", event => {
  if (!event.ctrlKey && !event.metaKey) return;
  event.preventDefault();
  const rect = $("timelineScroll").getBoundingClientRect(), x = event.clientX - rect.left;
  const anchor = ($("timelineScroll").scrollLeft + x) / pps();
  setZoom(Number($("zoom").value) - event.deltaY / 600, anchor, x);
}, {passive: false});
$("videoSeek").oninput = event => seek(Number(event.target.value));

function seek(time) {
  video.currentTime = Math.max(0, Math.min(time, data.meta.duration));
  updatePlayhead();
}

/* ---------- Playback sound: voice and music from memory, locked to the video ---------- */
// Separate <audio> players drift from the video, and each correction is an audible jump
// (in Safari dozens of times a minute). Decoded buffers start exactly at the video position instead.
let engine = null, sources = [], anchor = null, startedWithMusic = false, driftRestarts = 0;
const buffers = {voice: null, music: null}, wanted = {voice: "", music: ""};
const MIX_DEFAULT = {voice: 0, music: 0, music_on: true};
const fromDb = db => 10 ** (db / 20);

function musicActive() {
  return Boolean(data?.has_music && data.mix?.music_on && data.audio !== "original");
}

// Web Audio also lets the preview boost above 100% and limit peaks like the export does.
function audioEngine() {
  const Context = window.AudioContext || window.webkitAudioContext;
  if (engine || !Context) return engine;
  const context = new Context();
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -1;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = .003;
  limiter.release.value = .05;
  limiter.connect(context.destination);
  const voice = context.createGain(), music = context.createGain();
  voice.connect(limiter);
  music.connect(limiter);
  engine = {context, voice, music};
  applyMix();
  return engine;
}

async function loadSound(kind, url) {
  if (wanted[kind] === url) return;
  wanted[kind] = url;
  if (!url) {
    buffers[kind] = null;
    if (!video.paused) startAudio();
    return;
  }
  const context = audioEngine()?.context;
  if (!context) return;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(response.status);
    const bytes = await response.arrayBuffer();
    const buffer = await new Promise((resolve, reject) => context.decodeAudioData(bytes, resolve, reject));
    if (wanted[kind] !== url) return;
    buffers[kind] = buffer;
    if (!video.paused) startAudio();
  } catch (error) {
    if (wanted[kind] === url) wanted[kind] = "";
    status("לא הצלחתי לטעון את הסאונד לנגן. נסו לרענן את הדף.", true);
  }
}

function stopAudio() {
  for (const source of sources) {
    try { source.stop(); } catch { /* already stopped */ }
    source.disconnect();
  }
  sources = [];
  anchor = null;
}

function startAudio() {
  stopAudio();
  if (!engine || video.paused || video.ended || video.seeking) return;
  const context = engine.context;
  context.resume().catch(() => {});
  const lead = .03, when = context.currentTime + lead, offset = video.currentTime + lead;
  startedWithMusic = musicActive();
  for (const [kind, gain] of [["voice", engine.voice], ["music", engine.music]]) {
    const buffer = buffers[kind];
    if (!buffer || (kind === "music" && !startedWithMusic) || offset >= buffer.duration) continue;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(gain);
    source.start(when, offset);
    sources.push(source);
  }
  anchor = {context: when, video: offset};
}

// The video and the sound card keep separate clocks. Re-align only if they drift apart noticeably.
function checkDrift() {
  if (!anchor || video.paused || video.seeking) return;
  const expected = anchor.video + (engine.context.currentTime - anchor.context);
  if (Math.abs(video.currentTime - expected) > .15) {
    driftRestarts++;
    startAudio();
  }
}

video.onseeking = () => { stopAudio(); updatePlayhead(); };
video.onseeked = startAudio;
video.onwaiting = stopAudio;
video.onplaying = startAudio;
video.onpause = video.onended = () => { stopAudio(); $("play").textContent = "▶ נגן"; updatePlayhead(); };
video.ontimeupdate = () => { checkDrift(); updatePlayhead(); };
if (video.requestVideoFrameCallback) {
  const onFrame = () => { updatePlayhead(); video.requestVideoFrameCallback(onFrame); };
  video.requestVideoFrameCallback(onFrame);
}

async function play() {
  sample.pause();
  // Resume inside the click, which is when browsers allow sound to start.
  audioEngine()?.context.resume().catch(() => {});
  if (video.ended) seek(0);
  await video.play();
  $("play").textContent = "Ⅱ עצור";
}
function pause() { video.pause(); stopAudio(); }

/* ---------- Voice / music mix ---------- */
function applyMix() {
  if (!data?.mix || !engine) return;
  const voice = fromDb(data.mix.voice);
  const music = musicActive() ? fromDb((data.music_gain ?? 0) + data.mix.music) : 0;
  engine.voice.gain.setTargetAtTime(voice, engine.context.currentTime, .02);
  engine.music.gain.setTargetAtTime(music, engine.context.currentTime, .02);
  // Volume changes only move the gains. A restart is needed only when the music joins or leaves.
  if (sources.length && startedWithMusic !== musicActive()) startAudio();
}

function signedDb(value) {
  return `${value > 0 ? "+" : ""}${Number(value).toFixed(1)} dB`;
}

function renderMix() {
  data.mix = {...MIX_DEFAULT, ...data.mix};
  const key = data.has_music ? `${data.music_gain}|${data.audio_note}` : "";
  loadSound("music", key ? endpoint + "/media/music.wav?v=" + encodeURIComponent(key) : "");
  const available = data.has_music && data.audio !== "original";
  $("musicOn").checked = data.mix.music_on;
  $("voiceVol").value = data.mix.voice;
  $("musicVol").value = data.mix.music;
  $("voiceVal").value = signedDb(data.mix.voice);
  $("musicVal").value = signedDb(data.mix.music);
  $("mix").classList.toggle("off", !available || !data.mix.music_on);
  $("musicSample").hidden = !data.has_music;
  $("mixNote").textContent = !data.has_music
    ? "לחצו על ״✨ שיפור איכות אודיו״. הדיבור יופרד מהמוזיקה ומהאפקטים, ותוכלו לשלב אותם מחדש."
    : data.audio === "original"
      ? "בסאונד המקורי המוזיקה כבר בפנים. בחרו ״משופר״ כדי לשלב דיבור נקי עם המוזיקה."
      : "כשהסליידר על אפס, האיזון בין הדיבור למוזיקה זהה לסרטון המקורי. אפשר להגביר או להנמיך, והייצוא מגן מפני עיוות.";
  controls();
  applyMix();
}

function mixChanged(group) {
  pushUndo(group);
}
$("voiceVol").oninput = () => { mixChanged("mix-voice"); data.mix.voice = Number($("voiceVol").value); renderMix(); dirty(true); };
$("musicVol").oninput = () => { mixChanged("mix-music"); data.mix.music = Number($("musicVol").value); renderMix(); dirty(true); };
$("musicOn").onchange = () => { mixChanged(); data.mix.music_on = $("musicOn").checked; renderMix(); dirty(); };
$("mixReset").onclick = () => { mixChanged(); data.mix = {...MIX_DEFAULT}; renderMix(); dirty(); };
$("musicSample").onclick = attempt(async () => {
  pause();
  sample.src = endpoint + "/media/music.wav";
  await sample.play();
});
const toggle = attempt(() => video.paused ? play() : pause());
$("play").onclick = toggle;
video.onclick = toggle;
// Physical key codes, so the shortcuts also work with a Hebrew keyboard layout.
function isUndoKey(event) {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return false;
  return event.code === "KeyZ" || (event.code === "KeyY" && !event.shiftKey);
}
document.addEventListener("keydown", event => {
  if (!data?.ready || $("frameDialog").open) return;
  if ((event.ctrlKey || event.metaKey) && event.code === "KeyS") {
    event.preventDefault();
    if (!busy && !data.action) attempt(() => persist(true))();
  } else if (isUndoKey(event)) {
    // One undo history for the whole editor, including text boxes (typing bursts are grouped).
    event.preventDefault();
    if (event.target.matches?.("input:not([type=text]),select")) event.target.blur();
    const redo = event.code === "KeyY" || event.shiftKey;
    if (redo) restore(redoStack, undoStack);
    else restore(undoStack, redoStack);
  } else if (event.target.closest("input,select,textarea")) {
    return;
  } else if (event.code === "Space" && !event.target.closest("button,a")) {
    event.preventDefault();
    toggle();
  } else if (event.key === "," || event.key === ".") {
    event.preventDefault();
    pause();
    seekFrame(frameOf(video.currentTime) + (event.key === "." ? 1 : -1));
  } else if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && selected >= 0
             && !event.target.closest("button,a")) {
    event.preventDefault();
    pause();
    nudge((event.key === "ArrowRight" ? 1 : -1) * (event.shiftKey ? 10 : 1));
  } else if (event.key === "Escape" && selected >= 0) {
    selectRow(-1, false);
  }
});

attempt(async () => {
  if (!key) return home();
  let state;
  [settings, state] = await Promise.all([api("/api/settings"), api("/api/presets")]);
  presets = state.presets;
  defaultPreset = state.default;
  populateFonts();
  applyProject(await api(endpoint));
  renderPresets();
  renderFontList();
  await watch();
})();
