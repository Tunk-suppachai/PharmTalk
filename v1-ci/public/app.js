// PharmTalk client: voice conversation with a simulated patient, then rubric feedback.
const $ = (sel) => document.querySelector(sel);
const DEMO = new URLSearchParams(location.search).has("demo");

const store = {
  get(k, d) { try { const v = localStorage.getItem("pharmtalk." + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("pharmtalk." + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};

const state = {
  config: null,
  student: store.get("student", null), // {name, id, code}
  caseDef: null,
  turns: [], // {role: "user"|"assistant", text, meta?}
  startedAt: 0,
  busy: false,
  lastFeedback: null,
};

// ---------- API ----------
async function api(path, body) {
  if (DEMO) return demoApi(path, body);
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", "x-access-code": state.student?.code || "" },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch { /* non-JSON error */ }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// ---------- views ----------
function show(view) {
  for (const v of document.querySelectorAll(".view")) v.hidden = v.id !== "view-" + view;
  window.scrollTo(0, 0);
}
function toast(msg, ms = 3500) {
  const t = $("#toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
}
function renderWho() {
  const s = state.student;
  $("#whoami").textContent = s ? `${s.name} · ${s.id}` : "";
  if (s) {
    const out = document.createElement("button");
    out.className = "btn ghost"; out.style.marginLeft = "8px"; out.style.padding = "4px 10px"; out.textContent = "Sign out";
    out.onclick = () => { state.student = null; store.set("student", null); renderWho(); show("login"); };
    $("#whoami").append(out);
  }
}

// ---------- login ----------
$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const student = { name: $("#in-name").value.trim(), id: $("#in-id").value.trim(), code: $("#in-code").value.trim() };
  if (!student.name || !student.id) return;
  $("#login-error").hidden = true;
  state.student = student;
  try {
    if (state.config.needsCode) await api("/api/login", {});
    store.set("student", student);
    renderWho();
    showCases();
  } catch (err) {
    state.student = null;
    $("#login-error").textContent = err.message;
    $("#login-error").hidden = false;
  }
});

function showCases() {
  const list = $("#case-list");
  list.replaceChildren();
  for (const c of state.config.cases) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "card case-card";
    b.innerHTML = `<div class="case-top"><img class="avatar" alt=""><div><p class="eyebrow"></p><h2></h2></div></div><p class="desc"></p><p class="meta"></p>`;
    b.querySelector(".avatar").src = c.avatar;
    b.querySelector(".eyebrow").textContent = c.title;
    b.querySelector("h2").textContent = c.patientLabel;
    b.querySelector(".desc").textContent = c.brief;
    b.querySelector(".meta").textContent = `Scored on history taking & counselling (${c.historyMax}) and English communication (${c.englishMax})`;
    b.onclick = () => startCase(c);
    list.append(b);
  }
  show("cases");
}

// ---------- practice ----------
let timerId = 0;
function startCase(c) {
  stopSpeaking();
  state.caseDef = c;
  state.turns = [];
  state.startedAt = Date.now();
  $("#p-case-title").textContent = c.title;
  $("#p-patient").textContent = c.patientLabel;
  $("#p-avatar").src = c.avatar;
  $("#p-brief").textContent = c.brief;
  $("#p-brief-th").textContent = c.briefTh;
  renderChat();
  clearInterval(timerId);
  timerId = setInterval(tick, 1000); tick();
  setMicUi("idle");
  show("practice");
}
function tick() {
  const s = Math.floor((Date.now() - state.startedAt) / 1000);
  $("#timer").textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

const EXAM_RE = /<exam>([\s\S]*?)<\/exam>/gi;
function splitReply(text) {
  const exams = [...text.matchAll(EXAM_RE)].map((m) => m[1].trim()).filter(Boolean);
  const spoken = text.replace(EXAM_RE, " ").replace(/\s+/g, " ").trim();
  return { spoken, exams };
}

const REPLAY_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10v4h4l5 5V5L7 10H3zm13.5 2A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z"/></svg>';

function renderChat(pending = false) {
  const chat = $("#chat");
  chat.replaceChildren();
  if (!state.turns.length) {
    const p = document.createElement("div");
    p.className = "chat-empty";
    p.innerHTML = `You start the conversation. Greet the patient. <br><span class="th">เริ่มบทสนทนาด้วยการทักทายผู้ป่วย</span>`;
    chat.append(p);
  }
  const hide = $("#opt-hide").checked;
  for (const t of state.turns) {
    if (t.role === "user") {
      const d = document.createElement("div");
      d.className = "msg me";
      d.innerHTML = `<span class="who">You (pharmacist)</span>`;
      d.append(document.createTextNode(t.text));
      chat.append(d);
    } else {
      const { spoken, exams } = splitReply(t.text);
      if (spoken) {
        const d = document.createElement("div");
        d.className = "msg pt" + (hide ? " hidden-text" : "");
        d.innerHTML = `<span class="who"></span><span class="say"></span><button class="replay" type="button" aria-label="Play again">${REPLAY_SVG}</button>`;
        d.querySelector(".who").textContent = state.caseDef.patientName;
        d.querySelector(".say").textContent = spoken;
        d.querySelector(".say").title = hide ? "Tap to show text" : "";
        d.querySelector(".say").onclick = () => d.classList.remove("hidden-text");
        d.querySelector(".replay").onclick = () => speak(spoken);
        chat.append(d);
      }
      for (const ex of exams) {
        const e = document.createElement("div");
        e.className = "exam";
        e.innerHTML = "<b>You observe</b>";
        e.append(document.createTextNode(ex));
        chat.append(e);
      }
    }
  }
  if (pending) {
    const p = document.createElement("div");
    p.className = "typing";
    p.textContent = `${state.caseDef.patientName} is answering…`;
    chat.append(p);
  }
  chat.scrollTop = chat.scrollHeight;
}

async function sendUtterance(text, meta) {
  text = text.trim();
  if (!text || state.busy) return;
  state.busy = true;
  stopSpeaking();
  state.turns.push({ role: "user", text, meta });
  renderChat(true);
  setMicUi("busy");
  try {
    const { reply } = await api("/api/chat", { caseId: state.caseDef.id, turns: state.turns });
    state.turns.push({ role: "assistant", text: reply });
    renderChat();
    const { spoken } = splitReply(reply);
    if (spoken) speak(spoken);
  } catch (err) {
    state.turns.pop();
    renderChat();
    $("#type-in").value = text;
    toast(err.message + " Your words were put back in the text box.");
  } finally {
    state.busy = false;
    if (!speaking) setMicUi("idle");
  }
}

$("#type-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const v = $("#type-in").value;
  $("#type-in").value = "";
  sendUtterance(v, { mode: "typed" });
});
$("#opt-hide").addEventListener("change", () => { store.set("hide", $("#opt-hide").checked); renderChat(); });
$("#opt-review").addEventListener("change", () => store.set("review", $("#opt-review").checked));
$("#opt-rate").addEventListener("change", () => store.set("rate", Number($("#opt-rate").value)));

// ---------- text-to-speech ----------
let speaking = false;
let voices = [];
function loadVoices() { voices = window.speechSynthesis ? speechSynthesis.getVoices() : []; }
if (window.speechSynthesis) { loadVoices(); speechSynthesis.onvoiceschanged = loadVoices; }

const FEMALE_HINTS = ["female", "samantha", "aria", "jenny", "ava", "allison", "susan", "zira", "karen", "moira", "tessa", "victoria", "serena", "kate", "libby", "sonia", "michelle", "emma", "google us english", "google uk english female"];
const MALE_HINTS = ["male", "daniel", "alex", "fred", "guy", "ryan", "david", "mark", "george", "thomas", "aaron", "arthur", "oliver", "rishi"];
function pickVoice() {
  const en = voices.filter((v) => /^en[-_]/i.test(v.lang));
  const score = (v) => {
    const n = v.name.toLowerCase();
    let s = 0;
    if (FEMALE_HINTS.some((h) => n.includes(h))) s += 5;
    if (MALE_HINTS.some((h) => n.includes(h)) && !n.includes("female")) s -= 10;
    if (/natural|neural|online|enhanced|premium/.test(n)) s += 3;
    if (/en[-_]us/i.test(v.lang)) s += 1;
    return s;
  };
  return en.sort((a, b) => score(b) - score(a))[0] || null;
}
function speak(text) {
  if (!window.speechSynthesis || !text) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  const v = pickVoice();
  if (v) { u.voice = v; u.lang = v.lang; } else u.lang = "en-US";
  u.rate = Number($("#opt-rate").value) || 0.95;
  u.pitch = state.caseDef?.voice?.pitch || 1;
  u.onstart = () => { speaking = true; setMicUi("speaking"); };
  u.onend = u.onerror = () => { speaking = false; if (!state.busy) setMicUi("idle"); };
  speechSynthesis.speak(u);
}
function stopSpeaking() {
  if (window.speechSynthesis) speechSynthesis.cancel();
  speaking = false;
}

// ---------- speech recognition ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null;
let recState = { active: false, finalText: "", interim: "", started: 0 };

function setMicUi(mode) {
  const mic = $("#mic");
  const status = $("#mic-status");
  mic.classList.toggle("rec", mode === "rec");
  mic.disabled = mode === "busy" || !SR;
  if (!SR) { status.textContent = "Voice input is not supported in this browser. Please use Chrome or Safari, or type."; return; }
  status.textContent = {
    idle: "Tap to speak",
    rec: "Listening… tap again to send",
    busy: "Please wait…",
    speaking: "Patient is speaking… (tap to interrupt and speak)",
  }[mode];
  mic.setAttribute("aria-label", mode === "rec" ? "Stop and send" : "Start speaking");
}

function startListening() {
  stopSpeaking();
  rec = new SR();
  rec.lang = "en-US";
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 1;
  recState = { active: true, finalText: "", interim: "", started: Date.now() };
  rec.onresult = (ev) => {
    let interim = "";
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const r = ev.results[i];
      if (r.isFinal) {
        recState.finalText += " " + r[0].transcript;
      } else interim += r[0].transcript;
    }
    recState.interim = interim;
    $("#interim").textContent = (recState.finalText + " " + interim).trim();
  };
  rec.onerror = (ev) => {
    if (ev.error === "not-allowed" || ev.error === "service-not-allowed") toast("Microphone permission is blocked. Allow the microphone in your browser settings, or type instead.", 6000);
    else if (ev.error === "no-speech") toast("No speech heard. Tap the microphone and try again.");
    else if (ev.error !== "aborted") toast("Voice input problem: " + ev.error);
  };
  rec.onend = finishListening;
  try { rec.start(); setMicUi("rec"); $("#interim").textContent = ""; }
  catch { toast("Could not start the microphone. Please try again."); recState.active = false; }
}

function finishListening() {
  if (!recState.active) return;
  recState.active = false;
  const text = (recState.finalText + " " + recState.interim).replace(/\s+/g, " ").trim();
  const meta = {
    mode: "voice",
    seconds: Math.round((Date.now() - recState.started) / 1000),
  };
  $("#interim").textContent = "";
  setMicUi("idle");
  if (!text) return;
  if ($("#opt-review").checked) showReview(text, meta);
  else sendUtterance(text, meta);
}

function showReview(text, meta) {
  const box = document.createElement("div");
  box.className = "review";
  box.innerHTML = `<label>What the computer heard (edit if needed) <span class="th">ข้อความที่ระบบได้ยิน แก้ไขได้</span></label><textarea></textarea><div class="row"><button class="btn ghost" type="button" data-x>Discard</button><button class="btn primary" type="button" data-send>Send</button></div>`;
  const ta = box.querySelector("textarea");
  ta.value = text;
  box.querySelector("[data-x]").onclick = () => box.remove();
  box.querySelector("[data-send]").onclick = () => {
    const edited = ta.value.trim() !== text;
    box.remove();
    sendUtterance(ta.value, { ...meta, edited });
  };
  $(".mic-wrap").after(box);
  ta.focus();
}

$("#mic").addEventListener("click", () => {
  if (state.busy) return;
  if (recState.active) { rec?.stop(); return; }
  startListening();
});

// ---------- end / feedback ----------
$("#btn-quit").addEventListener("click", () => {
  if (state.turns.length && !confirm("Leave this case? Your conversation will be lost.")) return;
  endSession(); showCases();
});
$("#btn-end").addEventListener("click", () => {
  if (state.turns.length < 4) { toast("Have a longer conversation with the patient before asking for feedback."); return; }
  if (!confirm("End the consultation and get feedback?")) return;
  endSession();
  requestFeedback();
});
$("#fb-retry").addEventListener("click", requestFeedback);

function endSession() {
  if (recState.active) { recState.active = false; rec?.abort(); }
  stopSpeaking();
  clearInterval(timerId);
  state.durationSeconds = Math.round((Date.now() - state.startedAt) / 1000);
}

async function requestFeedback() {
  show("feedback");
  $("#fb-loading").hidden = false; $("#fb-error").hidden = true; $("#fb-result").hidden = true;
  try {
    const fb = await api("/api/feedback", {
      caseId: state.caseDef.id,
      turns: state.turns,
      language: $("#opt-lang")?.value || store.get("lang", "en"),
      student: { name: state.student?.name, id: state.student?.id },
      durationSeconds: state.durationSeconds,
    });
    state.lastFeedback = fb;
    renderFeedback(fb);
  } catch (err) {
    $("#fb-error-msg").textContent = err.message;
    $("#fb-error").hidden = false;
  } finally {
    $("#fb-loading").hidden = true;
  }
}

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v; else if (k.startsWith("on")) e[k] = v; else e.setAttribute(k, v);
  }
  for (const k of kids) e.append(k);
  return e;
}
function pill(score, max) {
  return el("span", { class: "pill " + (score === max ? "full" : score > 0 ? "part" : "zero") }, `${score}/${max}`);
}
function scoreTable(rows, total, max, label) {
  const tbody = el("tbody");
  for (const r of rows) tbody.append(el("tr", {}, el("td", { class: "num" }, String(r.no)), el("td", {}, r.item), el("td", { class: "num" }, pill(r.score, r.max)), el("td", {}, r.comment)));
  tbody.append(el("tr", { class: "total" }, el("td", {}, ""), el("td", {}, `Total – ${label}`), el("td", { class: "num" }, `${total}/${max}`), el("td", {}, `${Math.round((100 * total) / max)}%`)));
  return el("div", { class: "table-wrap" },
    el("table", {}, el("thead", {}, el("tr", {}, el("th", { class: "num" }, "No."), el("th", {}, "Skill"), el("th", { class: "num" }, "Score"), el("th", {}, "Comments"))), tbody));
}
function tile(label, total, max) {
  const bar = el("div", { class: "bar" }, el("span", { style: `width:${Math.round((100 * total) / max)}%` }));
  const value = el("div", { class: "value" }, String(total), el("small", {}, ` / ${max}`));
  return el("div", { class: "score-tile" }, el("div", { class: "label" }, label), value, bar);
}
function transcriptPlain() {
  return state.turns.map((t) => `${t.role === "user" ? "Pharmacist" : state.caseDef.patientName}: ${t.text.replace(EXAM_RE, "[Observed: $1]")}`).join("\n");
}

function renderFeedback(fb) {
  const root = $("#fb-result");
  root.replaceChildren();
  const date = new Date().toLocaleString();
  const head = el("div", { class: "fb-head" },
    el("div", {}, el("div", { class: "eyebrow" }, `Feedback · ${fb.caseTitle}`), el("h1", {}, `${state.student?.name || ""}`),
      el("div", { class: "muted" }, `${state.student?.id || ""} · ${date} · ${Math.round((state.durationSeconds || 0) / 60)} min`)),
    el("div", { class: "actions" },
      el("button", { class: "btn", type: "button", onclick: () => window.print() }, "Print / Save PDF"),
      el("button", { class: "btn", type: "button", onclick: downloadTranscript }, "Download transcript"),
      el("button", { class: "btn", type: "button", onclick: () => startCase(state.caseDef) }, "Practise again"),
      el("button", { class: "btn primary", type: "button", onclick: showCases }, "Other cases")));
  root.append(head);
  root.append(el("div", { class: "scores" },
    tile("History taking, prescribing & advice", fb.historyTotal, fb.historyMax),
    tile("English communication", fb.englishTotal, fb.englishMax)));
  if (fb.overallComment) root.append(el("div", { class: "card fb-section" }, el("h2", {}, "Overall"), el("p", {}, fb.overallComment),
    fb.optionChosen ? el("p", { class: "muted" }, `Treatment chosen: ${fb.optionChosen}`) : ""));
  const lists = el("div", { class: "two-col fb-section" });
  for (const [title, items] of [["Strengths", fb.strengths], ["Areas for improvement", fb.improvements]]) {
    const ul = el("ul");
    for (const s of items) ul.append(el("li", {}, s));
    lists.append(el("div", { class: "card" }, el("h2", {}, title), ul));
  }
  root.append(lists);
  root.append(el("div", { class: "fb-section" }, el("h2", {}, "1. History taking, prescribing medicine, and giving advice skills"), scoreTable(fb.history, fb.historyTotal, fb.historyMax, "history taking")));
  root.append(el("div", { class: "fb-section" }, el("h2", {}, "2. English communication skills"), scoreTable(fb.english, fb.englishTotal, fb.englishMax, "English")));
  root.append(el("details", { class: "card fb-section print-open" }, el("summary", {}, "Conversation transcript"), el("p", { class: "transcript" }, transcriptPlain())));
  root.hidden = false;
}

function downloadTranscript() {
  const fb = state.lastFeedback;
  let txt = `PharmTalk – ${state.caseDef.title}\nStudent: ${state.student?.name} (${state.student?.id})\nDate: ${new Date().toLocaleString()}\n`;
  if (fb) txt += `History taking: ${fb.historyTotal}/${fb.historyMax}\nEnglish communication: ${fb.englishTotal}/${fb.englishMax}\n`;
  txt += `\n${transcriptPlain()}\n`;
  const a = el("a", { href: URL.createObjectURL(new Blob([txt], { type: "text/plain" })), download: `pharmtalk-${state.caseDef.id}-${state.student?.id || "transcript"}.txt` });
  document.body.append(a); a.click(); a.remove();
}

// ---------- boot ----------
function addLanguageSetting() {
  const label = el("label", { class: "rate" }, "Feedback comments ");
  const sel = el("select", { id: "opt-lang" }, el("option", { value: "en" }, "English"), el("option", { value: "th" }, "ภาษาไทย"));
  sel.value = store.get("lang", "en");
  sel.onchange = () => store.set("lang", sel.value);
  label.append(sel);
  $(".settings").append(label);
}

async function boot() {
  $("#opt-hide").checked = store.get("hide", false);
  $("#opt-review").checked = store.get("review", false);
  $("#opt-rate").value = store.get("rate", 0.95);
  addLanguageSetting();
  try {
    state.config = await api("/api/config");
  } catch (err) {
    document.querySelector("main").replaceChildren(el("div", { class: "card narrow" }, el("h2", {}, "Cannot reach the server"), el("p", { class: "error" }, err.message)));
    return;
  }
  $("#code-row").hidden = !state.config.needsCode;
  renderWho();
  if (state.student) showCases(); else show("login");
}
boot();

// ---------- demo mode (?demo=1): UI preview without a server ----------
function demoApi(path, body) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  if (path === "/api/config") return Promise.resolve({
    needsCode: false,
    cases: [
      { id: "luna", title: "Allergic rhinitis", patientName: "Luna", patientLabel: "Luna, a woman about 30 years old", avatar: "img/luna.jpg", brief: "A woman walks up to your pharmacy counter. Greet her, find out what she needs, take a full history, and recommend appropriate treatment and advice.", briefTh: "หญิงสาวคนหนึ่งเดินมาที่เคาน์เตอร์ร้านยา", voice: { pitch: 1.05 }, historyMax: 52, englishMax: 18 },
      { id: "minho", title: "Acute pharyngitis (child)", patientName: "Soojin", patientLabel: "Minho, 5 years old, with his mother Soojin", avatar: "img/minho.jpg", brief: "A worried mother comes to your pharmacy counter with her young son.", briefTh: "คุณแม่ท่าทางกังวลพาลูกชายมาที่ร้านยา", voice: { pitch: 1 }, historyMax: 46, englishMax: 18 },
    ],
  });
  if (path === "/api/login") return Promise.resolve({ ok: true });
  if (path === "/api/chat") {
    const n = body.turns.length;
    const lines = body.caseId === "luna"
      ? ["I'd like to buy Nasolin P.L.", "Yes, it's for me.", "I have a runny nose and a stuffy nose.", "I also sneeze a lot."]
      : ["I'd like to buy the medicine that helps relieve sore throat.", "It's for my son, Minho.", "Sure, please have a look. <exam>His throat is red and the tonsils are swollen.</exam>"];
    return wait(700).then(() => ({ reply: lines[Math.min((n - 1) / 2, lines.length - 1)] }));
  }
  if (path === "/api/feedback") {
    const mk = (names, max) => names.map((item, i) => ({ no: i + 1, item, max, score: i % 3 === 0 ? max : i % 3 === 1 ? 1 : 0, comment: "Demo comment. In a real session this explains the score and gives an example phrase." }));
    const history = mk(["Greeting and introducing yourself as a pharmacist", "Patient identification", "Age", "Disease or symptoms"], 2);
    const english = mk(["Vocabulary use", "Grammar accuracy", "Fluency", "Listening comprehension", "Organizing thoughts", "Adaptability"], 3);
    const sum = (a, k) => a.reduce((x, y) => x + y[k], 0);
    return wait(1200).then(() => ({ caseId: body.caseId, caseTitle: "Demo case", optionChosen: "Option 1 (demo)", history, historyTotal: sum(history, "score"), historyMax: sum(history, "max"), english, englishTotal: sum(english, "score"), englishMax: sum(english, "max"), strengths: ["Polite greeting", "Clear questions"], improvements: ["Ask about other symptoms", "Explain the dose with strength"], overallComment: "This is demo feedback." }));
  }
  return Promise.reject(new Error("Unknown demo path"));
}
