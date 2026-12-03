// Penpal front end. Everything you write stays in localStorage; the server is
// stateless and only forwards the conversation to the model.

const $ = (id) => document.getElementById(id);
const KEY = "penpal.v1";
const NATIVE = ["English", "Russian", "Ukrainian", "Spanish", "French", "German", "Italian", "Portuguese", "Polish", "Turkish", "Arabic", "Hindi", "Chinese", "Japanese", "Korean", "Vietnamese", "Indonesian", "Thai"];

let config = null;
let store = load();
let busy = false;

// --- storage --------------------------------------------------------------------------
function blank() {
  return { profile: null, current: null, pals: {} };
}
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return s && typeof s === "object" && s.pals ? s : blank();
  } catch {
    return blank();
  }
}
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(store));
  } catch {
    showError("This browser won't store more letters. Export your notebook and clear old ones.");
  }
}
function pal() {
  const id = store.current;
  if (!store.pals[id]) store.pals[id] = { history: [], facts: [], mistakes: [], words: [], days: [] };
  return store.pals[id];
}

// --- start --------------------------------------------------------------------------
init();
async function init() {
  config = await fetch("/api/config").then((r) => r.json());
  if (store.profile && store.current && config.personas[store.current]) openDesk();
  else openSetup();
}

function openSetup() {
  $("desk").hidden = true;
  $("setup").hidden = false;
  const p = store.profile ?? {};
  $("f-name").value = p.learner ?? "";
  $("f-native").innerHTML = "";
  for (const n of NATIVE) $("f-native").append(new Option(n, n, false, n === (p.native ?? "English")));
  $("f-levels").innerHTML = "";
  for (const l of config.levels) {
    const lab = document.createElement("label");
    lab.className = "chip-radio";
    lab.innerHTML = `<input type="radio" name="level" value="${l}"><span>${l}</span>`;
    lab.querySelector("input").checked = l === (p.level ?? "A2");
    $("f-levels").append(lab);
  }
  $("f-pals").innerHTML = "";
  for (const [id, x] of Object.entries(config.personas)) {
    const lab = document.createElement("label");
    lab.className = "pal-card";
    const known = store.pals[id]?.history?.length;
    lab.innerHTML = `<input type="radio" name="pal" value="${id}"><i class="dot"></i><b></b><small></small><span class="lang"></span>`;
    lab.querySelector(".dot").style.background = x.color;
    lab.querySelector("b").textContent = x.name;
    lab.querySelector("small").textContent = x.city;
    lab.querySelector(".lang").textContent = x.lang + (known ? ` · ${known} letters` : "");
    lab.querySelector("input").checked = id === (store.current ?? Object.keys(config.personas)[0]);
    $("f-pals").append(lab);
  }
}

$("setup-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  store.profile = { learner: $("f-name").value.trim(), native: $("f-native").value, level: f.get("level") || "A2" };
  store.current = f.get("pal") || Object.keys(config.personas)[0];
  save();
  openDesk();
});
$("switch").addEventListener("click", openSetup);

// --- desk -----------------------------------------------------------------------------
function openDesk() {
  $("setup").hidden = true;
  $("desk").hidden = false;
  const x = config.personas[store.current];
  $("stamp").style.background = x.color;
  $("stamp").textContent = store.current.toUpperCase();
  $("pal-name").textContent = x.name;
  $("pal-meta").textContent = `${x.city} · writes in ${x.lang} · your level ${store.profile.level}`;
  document.documentElement.style.setProperty("--accent", x.color);
  $("letters").innerHTML = "";
  for (const m of pal().history) renderLetter(m);
  renderNotebook();
  scrollDown();
  if (!pal().history.length) send(""); // the first letter comes from them
  else $("msg").focus();
}

$("compose").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("msg").value.trim();
  if (text && !busy) send(text);
});
$("msg").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $("compose").requestSubmit();
  }
});

async function send(text) {
  const p = pal();
  const now = new Date().toISOString();
  let mine = null;
  if (text) {
    mine = { who: "me", text, at: now };
    renderLetter(mine);
    $("msg").value = "";
  }
  setBusy(true);
  const typing = el("div", "typing", `${config.personas[store.current].name} is writing…`);
  $("letters").append(typing);
  scrollDown();

  let data;
  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        persona: store.current,
        level: store.profile.level,
        native: store.profile.native,
        learner: store.profile.learner,
        message: text,
        opening: !text,
        now,
        history: p.history.map(({ who, text, at }) => ({ who, text, at })),
        facts: p.facts,
        mistakes: topMistakes(p),
      }),
    });
    data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  } catch (e) {
    typing.remove();
    if (mine) {
      $("letters").lastElementChild?.remove(); // un-send; the text goes back to the box
      $("msg").value = text;
    }
    showError(e.message);
    setBusy(false);
    return;
  }
  typing.remove();

  if (mine) {
    mine.fixes = data.corrections;
    p.history.push(mine);
    $("letters").lastElementChild.replaceWith(letterEl(mine));
    for (const c of data.corrections) addMistake(p, c);
  }
  const theirs = { who: "pal", text: data.reply, translation: data.translation, words: data.newWords, at: new Date().toISOString() };
  p.history.push(theirs);
  for (const w of data.newWords) if (!p.words.some((x) => x.word.toLowerCase() === w.word.toLowerCase())) p.words.push({ ...w, at: theirs.at });
  for (const f of data.remember) if (!p.facts.includes(f)) p.facts.push(f);
  p.facts = p.facts.slice(-40);
  const day = new Date().toLocaleDateString("en-CA");
  if (text && !p.days.includes(day)) p.days.push(day);
  save();

  renderLetter(theirs);
  renderNotebook();
  if (data.usage) {
    const t = (data.usage.prompt_tokens ?? 0) + (data.usage.completion_tokens ?? 0);
    $("usage").textContent = `${t.toLocaleString("en-US")} tokens · ${(data.ms / 1000).toFixed(1)} s · ${data.model} on Gonka${data.trimmed ? " · oldest letters trimmed to fit" : ""}`;
  }
  setBusy(false);
  scrollDown();
}

function setBusy(b) {
  busy = b;
  $("send").disabled = b;
  $("msg").disabled = b;
  if (!b) $("msg").focus();
}

function scrollDown() {
  requestAnimationFrame(() => window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" }));
}

function showError(msg) {
  const e = el("div", "error", msg);
  $("letters").append(e);
  setTimeout(() => e.remove(), 8000);
}

// --- mistakes & notebook -----------------------------------------------------------------
function addMistake(p, c) {
  const key = `${c.wrong.toLowerCase()}→${c.right.toLowerCase()}`;
  const m = p.mistakes.find((x) => x.key === key);
  if (m) {
    m.count++;
    m.last = new Date().toISOString();
  } else {
    p.mistakes.push({ key, wrong: c.wrong, right: c.right, note: c.note, count: 1, last: new Date().toISOString() });
  }
}
function topMistakes(p) {
  return [...p.mistakes].sort((a, b) => b.count - a.count || b.last.localeCompare(a.last)).slice(0, 12).map(({ wrong, right, note, count }) => ({ wrong, right, note, count }));
}

let tab = "mistakes";
$("tabs").addEventListener("click", (e) => {
  if (!e.target.dataset.tab) return;
  tab = e.target.dataset.tab;
  for (const b of $("tabs").children) b.classList.toggle("on", b.dataset.tab === tab);
  renderNotebook();
});

function renderNotebook() {
  const p = pal();
  const name = config.personas[store.current].name;
  const chars = p.history.reduce((n, m) => n + m.text.length, 0);
  const tokens = Math.round(chars / 3.9);
  $("mem-bar").style.width = `${Math.min(100, (chars / config.maxHistoryChars) * 100)}%`;
  $("mem-text").textContent = p.history.length
    ? `${name} remembers all ${p.history.length} letters, ~${tokens.toLocaleString("en-US")} tokens of you${chars > config.maxHistoryChars ? " (the oldest are summarised by the facts)" : ""}.`
    : `${name} doesn't know you yet.`;

  const pane = $("pane");
  pane.innerHTML = "";
  const empty = (t) => pane.append(el("li", "empty", t));
  if (tab === "mistakes") {
    const list = topMistakes(p);
    if (!list.length) empty("No mistakes yet. Suspicious.");
    for (const m of [...p.mistakes].sort((a, b) => b.count - a.count || b.last.localeCompare(a.last))) {
      const li = el("li");
      li.append(el("span", "count", m.count > 1 ? `×${m.count}` : ""), el("s", "", m.wrong), document.createTextNode(" → "), el("b", "", m.right));
      if (m.note) li.append(el("small", "", m.note));
      pane.append(li);
    }
  } else if (tab === "words") {
    if (!p.words.length) empty("New words from the letters land here.");
    for (const w of [...p.words].reverse()) {
      const li = el("li");
      li.append(el("b", "", w.word), el("small", "", w.meaning));
      pane.append(li);
    }
  } else {
    if (!p.facts.length) empty(`What ${name} learns about you shows up here.`);
    for (const f of p.facts) pane.append(el("li", "", f));
  }

  const mine = p.history.filter((m) => m.who === "me");
  const clean = mine.filter((m) => Array.isArray(m.fixes) && !m.fixes.length).length;
  $("stats").innerHTML = "";
  for (const [n, label] of [[mine.length, "letters sent"], [mine.length ? `${Math.round((clean / mine.length) * 100)}%` : "–", "without mistakes"], [streak(p.days), "day streak"]]) {
    const d = el("div");
    d.append(el("b", "", String(n)), el("span", "", label));
    $("stats").append(d);
  }
}

function streak(days) {
  const set = new Set(days);
  let n = 0;
  const d = new Date();
  if (!set.has(d.toLocaleDateString("en-CA"))) d.setDate(d.getDate() - 1); // today not written yet: count up to yesterday
  while (set.has(d.toLocaleDateString("en-CA"))) {
    n++;
    d.setDate(d.getDate() - 1);
  }
  return n;
}

// --- letters ---------------------------------------------------------------------------------
function renderLetter(m) {
  $("letters").append(letterEl(m));
}

function letterEl(m) {
  const wrap = el("div", `letter ${m.who}`);
  wrap.append(el("div", "body", m.text));
  const meta = el("div", "meta");
  if (m.at) meta.append(el("span", "", new Date(m.at).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })));
  wrap.append(meta);

  if (m.who === "pal") {
    if (m.translation) {
      const tr = el("div", "translation", m.translation);
      tr.hidden = true;
      const b = el("button", "", "translation");
      b.type = "button";
      b.addEventListener("click", () => {
        tr.hidden = !tr.hidden;
        b.textContent = tr.hidden ? "translation" : "hide translation";
      });
      meta.append(b);
      wrap.append(tr);
    }
    if (m.words?.length) {
      const ws = el("div", "words");
      for (const w of m.words) {
        const s = el("span", "", w.word + " ");
        s.append(el("i", "", w.meaning));
        ws.append(s);
      }
      wrap.append(ws);
    }
  } else if (Array.isArray(m.fixes)) {
    const fx = el("div", "fixes");
    if (!m.fixes.length) fx.append(el("div", "fix perfect", "✓ no mistakes"));
    for (const c of m.fixes) {
      const f = el("div", "fix");
      f.append(el("s", "", c.wrong), document.createTextNode(" → "), el("b", "", c.right));
      if (c.note) f.append(el("small", "", c.note));
      fx.append(f);
    }
    wrap.append(fx);
  }
  return wrap;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

// --- export / import / forget ---------------------------------------------------------------
$("export").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(store, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `penpal-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

$("import").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data || typeof data.pals !== "object" || !data.profile) throw new Error();
    store = data;
    save();
    openDesk();
  } catch {
    showError("That file isn't a Penpal notebook.");
  }
  e.target.value = "";
});

let forgetArmed = null;
$("forget").addEventListener("click", () => {
  const name = config.personas[store.current].name;
  if (!forgetArmed) {
    $("forget").textContent = `Sure? ${name} forgets you. Click again`;
    forgetArmed = setTimeout(() => {
      $("forget").textContent = "Forget everything";
      forgetArmed = null;
    }, 4000);
    return;
  }
  clearTimeout(forgetArmed);
  forgetArmed = null;
  $("forget").textContent = "Forget everything";
  delete store.pals[store.current];
  save();
  openDesk();
});
