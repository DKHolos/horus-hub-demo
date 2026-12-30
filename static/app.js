"use strict";
// Horus Hub: the chat (one WebSocket per open chat) and the cards beside it.

const $ = (s) => document.querySelector(s);
const esc = window.escapeHtml;
function el(tag, cls, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
}
function button(label, cls, onclick, title) {
  const b = el("button", cls, esc(label));
  b.type = "button";
  b.onclick = onclick;
  if (title) b.title = title;
  return b;
}

const S = {
  chatId: null, ws: null, meta: null, modes: {},
  pending: new Set(), tools: new Map(), asks: new Map(),
  live: null, liveText: "", painting: false,
  queue: [],                // messages waiting for the socket to open
  clockTouched: false, linksDone: false,
  anyBusy: false,           // some chat is working (from the chat list)
  turn: null, turnHead: null,   // the activity column's group for the current message, and that message
  todos: [], todoSeq: {},       // the to-do list, and the latest change sent for each item
  inbox: null, inboxKnown: null, inboxTimer: null,   // the sidebar's mail and Slack, and the ones already shown
  cal: null, calTimer: null,    // the calendar page's events
};

async function api(path, opts = {}) {
  const r = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}
const post = (path, data) => api(path, { method: "POST", body: JSON.stringify(data || {}) });

/* ---------------- chat list */
function when(ts) {
  const d = new Date(ts * 1000);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : d.toLocaleDateString([], { month: "short", day: "numeric" });
}

async function loadChats() {
  try {
    const d = await api("/api/chats");
    S.modes = d.modes || S.modes;
    S.anyBusy = d.chats.some((c) => c.busy && !c.waiting);
    setThinking();
    const nav = $("#chat-list");
    nav.replaceChildren(...d.chats.map((c) => {
      const a = el("a", "chat-item" + (c.id === S.chatId ? " on" : ""));
      a.href = "#" + c.id;
      a.title = c.title;
      a.append(el("span", "t", esc(c.title)));
      a.append(c.waiting ? el("span", "dot ask") : c.busy ? el("span", "dot") : el("span", "w", esc(when(c.updated))));
      return a;
    }));
    if (!d.chats.length) nav.append(el("div", "sub", "No chats yet."));
  } catch { /* the hub restarting: try again on the next tick */ }
}

window.addEventListener("hashchange", () => {
  const id = location.hash.slice(1);
  if (PAGES[id]) { showPage(id); return; }
  showPage(null);
  if (id && id !== S.chatId) openChat(id);
});

function openChat(id) {
  S.chatId = id;
  connect();
  loadChats();
}

async function newChat() {
  const c = await post("/api/chats");
  history.pushState(null, "", "#" + c.id);
  openChat(c.id);
  $("#input").focus();
  return c.id;
}

/* ---------------- the socket */
function setConn(text) { $("#conn").textContent = text; }

function connect() {
  if (S.ws) { S.ws.onclose = null; S.ws.close(); }
  const id = S.chatId;
  const ws = new WebSocket(`ws://${location.host}/ws/chat/${id}`);
  S.ws = ws;
  setConn("Connecting…");
  ws.onopen = () => setConn("");
  ws.onmessage = (e) => onEvent(JSON.parse(e.data));
  ws.onclose = (e) => {
    if (S.ws !== ws) return;
    if (e.code === 4404) {                      // that chat is gone
      S.chatId = null; S.ws = null;
      history.replaceState(null, "", location.pathname);
      setConn(""); showEmpty(); loadChats();
      return;
    }
    setConn("Reconnecting…");
    setTimeout(() => { if (S.ws === ws && S.chatId === id) connect(); }, 1500);
  };
}

function send(obj) {
  if (S.ws && S.ws.readyState === WebSocket.OPEN) { S.ws.send(JSON.stringify(obj)); return true; }
  return false;
}

function onEvent(ev) {
  switch (ev.t) {
    case "hello":
      S.modes = ev.modes || S.modes;
      resetLog();
      S.pending = new Set(ev.pending);
      for (const e of ev.events) show(e, true);
      if (!ev.events.length) showEmpty();
      if (ev.live != null) { liveStart(); S.liveText = ev.live; paintLive(); }
      setStatus(ev.chat);
      scrollDown();
      while (S.queue.length) send(S.queue.shift());
      break;
    case "status": setStatus(ev); loadChats(); break;
    case "live_start": $("#log .empty")?.remove(); liveStart(); break;
    case "delta": S.liveText += ev.text; paintLive(); break;
    case "live_clear": liveDrop(); break;
    default: show(ev, false);
  }
}

/* ---------------- the conversation */
const log = () => $("#log");
const nearBottom = () => { const l = log(); return l.scrollHeight - l.scrollTop - l.clientHeight < 140; };
const scrollDown = () => { const l = log(); l.scrollTop = l.scrollHeight; };

function resetLog() {
  log().replaceChildren();
  S.tools.clear(); S.asks.clear(); S.live = null; S.liveText = "";
  $("#acts").replaceChildren(el("div", "acts-empty", "Commands, file reads and searches show up here as I run them."));
  S.turn = null; S.turnHead = null;
}

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning, Daniel." : h < 18 ? "Good afternoon, Daniel." : "Good evening, Daniel.";
}

function showEmpty() {
  if (!S.chatId) resetLog();
  if ($("#log .empty")) return;
  const box = el("div", "empty", `<h2>${esc(greeting())}</h2><div>What can I do for you?</div>`);
  const tips = el("div", "tips");
  for (const t of ["Are the printers done?", "Run a sync cable test", "Print a label that says ", "What's on my calendar today?"]) {
    tips.append(button(t.trim(), "btn small", () => { const i = $("#input"); i.value = t; i.focus(); grow(); }));
  }
  box.append(tips);
  log().append(box);
  if (!S.chatId) { $("#chat-title").textContent = "Horus"; $("#mode").hidden = true; $("#chat-state").hidden = true; $("#chat-model").textContent = ""; $("#stop").hidden = true; $("#delete").hidden = true; }
}

function show(ev, replay) {
  const stick = replay || nearBottom();
  if (ev.t !== "hello") $("#log .empty")?.remove();
  switch (ev.t) {
    case "user": { const m = userMsg(ev.text); log().append(m); S.turn = null; S.turnHead = { text: ev.text, ts: ev.ts, msg: m }; break; }
    case "text": finalText(ev.text); break;
    case "tool": addStep(toolRow(ev), replay); break;
    case "tool_result": toolResult(ev); break;
    case "ask": log().append(askCard(ev, replay)); if (!replay) ping(ev.tool === "AskUserQuestion" ? "Horus has a question" : "Horus needs your OK", ev.summary || ev.label); break;
    case "answered": answered(ev); break;
    case "result": liveDrop(); if (!ev.stopped) { log().append(resultNote(ev)); if (!replay) ping("Horus is done", S.meta?.title || ""); } break;
    case "error": log().append(el("div", "note error", esc(ev.text))); break;
    case "notice": log().append(el("div", "note", esc(ev.text))); break;
  }
  if (stick || ev.t === "user") scrollDown();
}

function userMsg(text) {
  const m = el("div", "msg user");
  m.append(el("div", "bubble", esc(text)));
  return m;
}

function assistantMsg(text) {
  const m = el("div", "msg assistant");
  m.append(el("div", "body", window.md(text)));
  return m;
}

function finalText(text) {
  if (S.live) {
    S.live.classList.remove("live");
    S.live.querySelector(".body").innerHTML = window.md(text);
    S.live = null; S.liveText = "";
  } else {
    log().append(assistantMsg(text));
  }
}

function liveStart() {
  S.liveText = "";
  if (!S.live) { S.live = assistantMsg(""); S.live.classList.add("live"); log().append(S.live); }
  S.live.querySelector(".body").innerHTML = "";
}

function paintLive() {
  if (S.painting) return;
  S.painting = true;
  requestAnimationFrame(() => {
    S.painting = false;
    if (!S.live) return;
    const stick = nearBottom();
    S.live.querySelector(".body").innerHTML = window.md(S.liveText);
    if (stick) scrollDown();
  });
}

function liveDrop() {
  if (S.live) { S.live.remove(); S.live = null; S.liveText = ""; }
}

const VERBS = { Bash: "Command", Read: "Read", Write: "Write", Edit: "Edit", NotebookEdit: "Edit", Glob: "Find files",
  Grep: "Search", WebFetch: "Fetch", WebSearch: "Web search", Agent: "Agent", Task: "Agent",
  Skill: "Skill", ToolSearch: "Tools", TodoWrite: "To-dos", AskUserQuestion: "Question" };

function toolDetail(ev) {
  const i = ev.input || {};
  switch (ev.name) {
    case "Bash": return i.command || "";
    case "Edit": return `${i.file_path || ""}\n\n− ${i.old_string || ""}\n\n+ ${i.new_string || ""}`;
    case "Write": return `${i.file_path || ""}\n\n${i.content || ""}`;
    case "Read": case "TodoWrite": return "";
    default: return Object.keys(i).length ? JSON.stringify(i, null, 2) : "";
  }
}

function toolRow(ev) {
  const wrap = el("div", "tool");
  if (ev.ts) wrap.dataset.start = ev.ts;
  const det = el("details");
  const sum = el("summary");
  sum.append(el("span", "st run"), el("span", "name", esc(VERBS[ev.name] || ev.label || ev.name)), el("span", "dur"),
    el("span", "sum", esc(ev.summary || "")));
  det.append(sum);
  const detail = toolDetail(ev);
  if (detail) det.append(el("pre", "", esc(detail)));
  wrap.append(det);
  S.tools.set(ev.id, wrap);
  return wrap;
}

function toolResult(ev) {
  const row = S.tools.get(ev.id);
  if (!row) return;
  row.querySelector(".st").className = "st " + (ev.is_error ? "err" : "ok");
  if (ev.ts && row.dataset.start) row.querySelector(".dur").textContent = stepTime(ev.ts - Number(row.dataset.start));
  if (ev.text) row.querySelector("details").append(el("pre", ev.is_error ? "err" : "", esc(ev.text)));
}

/* the activity column: each step goes under the message that asked for it; click a message to find it in the chat */
function stepTime(s) {
  if (s < 0.05) return "";
  return s < 10 ? `${s.toFixed(1)} s` : seconds(s);
}

function addStep(row, replay) {
  const box = $("#acts");
  const stick = replay || box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  box.querySelector(".acts-empty")?.remove();
  if (!S.turn) {
    const h = S.turnHead || { text: "" };
    const head = el("div", "turn-head", `<span class="q">${esc(h.text.split("\n")[0] || "Horus")}</span>` +
      `<span class="w">${h.ts ? esc(when(h.ts)) : ""}</span>`);
    if (h.msg) {
      head.title = "Show this message in the chat";
      head.onclick = () => {
        h.msg.scrollIntoView({ block: "center", behavior: "smooth" });
        h.msg.classList.remove("flash"); void h.msg.offsetWidth; h.msg.classList.add("flash");
      };
    }
    S.turn = el("section", "turn");
    S.turn.append(head, el("div", "steps"));
    box.append(S.turn);
  }
  S.turn.querySelector(".steps").append(row);
  if (stick) box.scrollTop = box.scrollHeight;
}

function askTitle(ev) {
  if (ev.tool === "AskUserQuestion") return "Horus has a question";
  if (ev.title) return ev.title;
  if (ev.tool === "Bash") return "Run this command?";
  return `${VERBS[ev.tool] ? ev.tool : ev.label}${ev.summary ? ": " + ev.summary : ""}?`;
}

function askDetail(ev) {
  const i = ev.input || {};
  if (ev.tool === "Bash") return (i.description ? i.description + "\n\n" : "") + (i.command || "");
  if (ev.tool === "Edit" || ev.tool === "Write") return toolDetail({ name: ev.tool, input: i });
  return Object.keys(i).length ? JSON.stringify(i, null, 2) : "";
}

function askCard(ev, replay) {
  const box = el("div", "ask");
  const card = el("div", "card");
  box.append(card);
  S.asks.set(ev.id, { box, ev });
  if (ev.tool === "AskUserQuestion") questionCard(card, ev); else permissionCard(card, ev);
  if (replay && !S.pending.has(ev.id)) settle(ev.id, "No longer waiting for an answer.");
  return box;
}

function answer(id, decision) {
  const a = S.asks.get(id);
  if (a) a.box.querySelectorAll("button, input").forEach((x) => (x.disabled = true));
  if (!send({ op: "answer", id, ...decision })) {
    if (a) a.box.querySelectorAll("button, input").forEach((x) => (x.disabled = false));
  }
}

function permissionCard(card, ev) {
  card.append(el("div", "what", esc(askTitle(ev))));
  if (ev.reason) card.append(el("div", "why", esc(ev.reason)));
  const detail = askDetail(ev);
  if (detail) card.append(el("pre", "", esc(detail)));
  const row = el("div", "row");
  const reason = el("input");
  reason.type = "text";
  reason.placeholder = "Or tell Horus what to do instead";
  reason.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); answer(ev.id, { allow: false, message: reason.value }); }
  });
  row.append(button("Allow", "btn small ok", () => answer(ev.id, { allow: true })));
  if (ev.always && ev.always.length) {
    row.append(button("Always allow", "btn small", () => answer(ev.id, { allow: true, always: true }),
      "Don't ask again for: " + ev.always.join("; ")));
  }
  row.append(button("Deny", "btn small", () => answer(ev.id, { allow: false, message: reason.value })), reason);
  card.append(row);
}

function questionCard(card, ev) {
  card.append(el("div", "what", "Horus has a question"));
  const picked = {}, others = {};
  for (const q of ev.questions || []) {
    const qd = el("div", "q");
    if (q.header) qd.append(el("div", "h", esc(q.header)));
    qd.append(el("div", "", esc(q.question)));
    const opts = el("div", "opts");
    picked[q.question] = new Set();
    const other = el("input");
    for (const o of q.options || []) {
      const b = el("button", "opt", esc(o.label) + (o.description ? `<small>${esc(o.description)}</small>` : ""));
      b.type = "button";
      b.onclick = () => {
        const set = picked[q.question];
        if (q.multiSelect) {
          set.has(o.label) ? set.delete(o.label) : set.add(o.label);
          b.classList.toggle("sel");
        } else {
          set.clear(); set.add(o.label);
          opts.querySelectorAll(".opt").forEach((x) => x.classList.remove("sel"));
          b.classList.add("sel");
          other.value = "";
        }
      };
      opts.append(b);
    }
    other.type = "text";
    other.placeholder = "Something else: type it here";
    other.oninput = () => {
      if (other.value && !q.multiSelect) {
        picked[q.question].clear();
        opts.querySelectorAll(".opt").forEach((x) => x.classList.remove("sel"));
      }
    };
    others[q.question] = other;
    opts.append(other);
    qd.append(opts);
    card.append(qd);
  }
  const row = el("div", "row");
  row.append(button("Send answers", "btn small primary", () => {
    const answers = {};
    for (const q of ev.questions || []) {
      const text = others[q.question].value.trim();
      const labels = [...picked[q.question]];
      if (q.multiSelect) { if (text) labels.push(text); if (labels.length) answers[q.question] = labels; }
      else if (text || labels.length) answers[q.question] = text || labels[0];
    }
    if (Object.keys(answers).length) answer(ev.id, { allow: true, answers });
  }), button("Skip", "btn small ghost", () => answer(ev.id, { allow: false })));
  card.append(row);
}

function settle(id, verdict) {
  const a = S.asks.get(id);
  if (!a) return;
  a.box.classList.add("done");
  const title = a.ev.tool === "AskUserQuestion" ? "Question" : askTitle(a.ev);
  a.box.querySelector(".card").replaceChildren(el("div", "verdict", `<b>${esc(title)}</b> · ${esc(verdict)}`));
}

function answered(ev) {
  S.pending.delete(ev.id);
  let verdict;
  if (ev.answers && Object.keys(ev.answers).length) {
    verdict = Object.values(ev.answers).map((v) => (Array.isArray(v) ? v.join(", ") : v)).join("; ");
  } else if (ev.allow) {
    verdict = ev.always ? "Allowed, and won't ask again" : "Allowed";
  } else {
    verdict = ev.message && ev.message.startsWith("The user said no:") ? "Denied: " + ev.message.slice(18).trim()
      : ev.message && !ev.message.startsWith("The user said no") ? ev.message : "Denied";
  }
  settle(ev.id, verdict);
}

function seconds(s) {
  if (s < 60) return `${Math.round(s)} s`;
  return `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
}

function resultNote(ev) {
  if (!ev.is_error) return el("div", "note done", `<span>Done in ${esc(seconds(ev.seconds || 0))}</span>`);
  const why = (ev.errors && ev.errors.length ? ev.errors.join("; ") : ev.text) || "Stopped before finishing.";
  return el("div", "note error", esc(why));
}

/* the thinking circle pulses while Horus works on any chat; not while it waits for an answer.
   The open chat's status arrives at once; the others with the chat list. */
function setThinking() {
  const m = S.meta && S.meta.id === S.chatId ? S.meta : null;
  const working = (m && m.busy && !m.waiting) || S.anyBusy;
  $("#thinking").classList.toggle("working", !!working);
}

function setStatus(m) {
  if (!m || m.id !== S.chatId) return;
  const wasBusy = S.meta && S.meta.id === m.id && S.meta.busy;
  S.meta = m;
  if (wasBusy && !m.busy) refreshOverview();
  setThinking();
  $("#chat-title").textContent = m.title;
  document.title = (m.waiting ? "● " : "") + "Horus";
  const chip = $("#chat-state");
  chip.hidden = !(m.busy || m.waiting);
  chip.className = "chip " + (m.waiting ? "warn" : "busy");
  chip.textContent = m.waiting ? "Waiting for you" : "Working…";
  $("#stop").hidden = !m.busy;
  $("#delete").hidden = false;
  $("#chat-model").textContent = m.model ? m.model.replace(/^claude-/, "") : "";
  const sel = $("#mode");
  if (!sel.options.length) {
    for (const [value, label] of Object.entries(S.modes)) sel.append(new Option(label, value));
  }
  sel.value = m.mode;
  sel.hidden = false;
  if (!m.busy) document.querySelectorAll(".tool .st.run").forEach((s) => (s.className = "st"));
}

/* ---------------- composer */
function grow() {
  const i = $("#input");
  i.style.height = "auto";
  i.style.height = Math.min(i.scrollHeight, 260) + "px";
}

async function sendText(text) {
  leavePage();
  askToNotify();
  if (!S.chatId) await newChat();
  const msg = { op: "send", text };
  if (!send(msg)) S.queue.push(msg);
}

function submit() {
  const i = $("#input");
  const text = i.value.trim();
  if (!text) return;
  i.value = "";
  grow();
  sendText(text);
}

/* ---------------- notifications, when you're in another tab or app: a reply is done, or Horus needs you.
   (A chat with no page open on it is announced by the hub itself, as a Mac notification.) */
function askToNotify() {
  if ("Notification" in window && Notification.permission === "default") Notification.requestPermission().then(notifyState);
}
function notifyState() {   // the composer's "Turn on notifications" link, while they're off
  const b = $("#notify-on"), p = "Notification" in window ? Notification.permission : "granted";
  b.hidden = p === "granted";
  b.classList.toggle("off", p === "denied");
  b.textContent = p === "denied" ? "Notifications are blocked" : "Turn on notifications";
  b.title = p === "denied"
    ? "Chrome is blocking notifications from the hub. Click the icon at the left end of the address bar and allow Notifications."
    : "So Horus can tell you when a reply is done, or when it needs you, while you're in another tab or app";
}
function ping(title, body) {
  if (document.hasFocus() || !("Notification" in window) || Notification.permission !== "granted") return;
  const id = S.chatId;
  const n = new Notification(title, { body, tag: "horus-" + id, renotify: true });
  n.onclick = () => { window.focus(); if (id && location.hash.slice(1) !== id) location.hash = id; n.close(); };
}

/* ---------------- cards */
function nowRounded() {
  const d = new Date();
  d.setMinutes(Math.round(d.getMinutes() / 5) * 5, 0, 0);
  return d.toTimeString().slice(0, 5);
}

function clockText(kind) {
  const [h, m] = ($("#clock-time").value || nowRounded()).split(":").map(Number);
  const t = new Date();
  t.setHours(h, m, 0, 0);
  const time = t.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const day = t.toLocaleDateString([], { weekday: "long", month: "numeric", day: "numeric" });
  return `Clock me ${kind} at ${time} today (${day}).`;
}

function renderOffice(o) {
  $("#today-date").textContent = new Date().toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
  if (!S.clockTouched) $("#clock-time").value = nowRounded();
  const state = $("#office-state"), sub = $("#office-sub");
  if (o.state === "in") { state.textContent = `In since ${o.in}`; sub.textContent = "Print notifications are on."; }
  else if (o.state === "out") { state.textContent = `Out at ${o.out}`; sub.textContent = `In at ${o.in}. Print notifications are off.`; }
  else { state.textContent = "Not clocked in"; sub.textContent = "Print notifications are off until you clock in."; }
  $("#tb-office").textContent = state.textContent;
  $("#tb-office-dot").className = "dot" + (o.state === "in" ? " ok" : "");
  S.office = o;
  tick();
}

/* the live clock in the top bar, and how long you've been clocked in, every second */
function todayAt(t) {   // "8:00 AM" (or "08:00") as a time today
  const m = /^(\d{1,2}):(\d{2})\s*([AP]M)?$/i.exec((t || "").trim());
  if (!m) return null;
  let h = Number(m[1]) % (m[3] ? 12 : 24);
  if (m[3] && m[3].toUpperCase() === "PM") h += 12;
  const d = new Date();
  d.setHours(h, Number(m[2]), 0, 0);
  return d;
}

function duration(ms) {
  const mins = Math.max(0, Math.floor(ms / 60000));
  const h = Math.floor(mins / 60), m = mins % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
}

function setText(sel, text) { const e = $(sel); if (e.textContent !== text) e.textContent = text; }

function tick() {
  const now = new Date();
  const h = now.getHours() % 12 || 12, two = (n) => String(n).padStart(2, "0");
  $("#tb-clock").innerHTML = `${h}:${two(now.getMinutes())}<span class="s">:${two(now.getSeconds())}</span> ${now.getHours() < 12 ? "AM" : "PM"}`;
  $("#tb-clock").title = now.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  const o = S.office, start = o && todayAt(o.in), end = o && o.state === "out" ? todayAt(o.out) : now;
  const spent = start && end ? duration(end - start) : "";
  setText("#tb-dur", spent);
  setText("#office-dur", !spent ? "" : o.state === "in" ? `Clocked in for ${spent}` : `${spent} today`);
  $("#tb-today").title = spent ? `${$("#tb-office").textContent}, ${spent}` : "Clock in and out";
  calBadge();
  if (now.getSeconds() === 0 && pageName() === "calendar") renderCalendar();
  document.querySelectorAll("#acts .st.run").forEach((st) => {
    const row = st.closest(".tool");
    if (row.dataset.start) row.querySelector(".dur").textContent = seconds(Math.max(0, now / 1000 - Number(row.dataset.start)));
  });
}

function clockLoop() { tick(); setTimeout(clockLoop, 1000 - (Date.now() % 1000) + 5); }

const PRINTER_STATES = { printing: ["Printing", "busy"], moving: ["Moving", "busy"], idle: ["Idle", ""],
  "camera down": ["Camera down", "bad"], unknown: ["Unknown", ""] };

function renderPrinters(p) {
  const chip = $("#watcher");
  chip.textContent = p.watcher ? "Watching" : "Watcher off";
  chip.className = "chip " + (p.watcher ? "ok" : "bad");
  const box = $("#printers");
  for (const pr of p.printers) {
    let tile = box.querySelector(`[data-name="${pr.name}"]`);
    if (!tile) {
      tile = el("div", "printer");
      tile.dataset.name = pr.name;
      tile.innerHTML = `<a href="${esc(pr.page)}" target="_blank" rel="noopener" title="Open the ${esc(pr.name)} camera page">
        <div class="cam"><span>Loading…</span></div></a>
        <div class="cap"><b>${esc(pr.name)}</b><span class="chip"></span></div><div class="when"></div>`;
      box.append(tile);
    }
    const [label, cls] = PRINTER_STATES[pr.state] || [pr.state, ""];
    const c = tile.querySelector(".cap .chip");
    c.textContent = label;
    c.className = "chip " + cls;
    tile.querySelector(".when").textContent =
      pr.state === "idle" && pr.still_since ? `Still since ${pr.still_since}` : pr.last_stop ? `Last stopped ${pr.last_stop}` : "";
  }
  const dots = p.printers.map((pr) => {
    const [label, cls] = PRINTER_STATES[pr.state] || [pr.state, ""];
    const d = el("i", "dot " + cls);
    d.title = `${pr.name}: ${label}`;
    return d;
  });
  if (!p.watcher) { const d = el("i", "dot bad"); d.title = "The print watcher is off"; dots.push(d); }
  $("#tb-printers").replaceChildren(...dots);
  $("#tb-printers-btn").title = dots.map((d) => d.title).join(", ");
  $("#printers-sub").textContent = !p.watcher ? "The print watcher isn't running, so no notifications."
    : p.in_office ? "You'll get a notification when a print finishes or stops early."
    : "Notifications start when you clock in.";
}

function refreshFrames() {
  document.querySelectorAll("#printers .printer").forEach((tile) => {
    const cam = tile.querySelector(".cam");
    const img = new Image();
    img.alt = `${tile.dataset.name} camera`;
    img.onload = () => cam.replaceChildren(img);
    img.onerror = () => { if (!cam.querySelector("img")) cam.replaceChildren(el("span", "", "No picture")); };
    img.src = `/api/printers/${tile.dataset.name}/frame.jpg?t=${Date.now()}`;
  });
}

function renderLinks(links) {
  const box = $("#links");
  let group = null;
  for (const l of links) {
    if (l.group !== group) { group = l.group; box.append(el("div", "g", esc(group))); }
    const a = el("a", "", esc(l.name));
    a.href = l.url; a.target = "_blank"; a.rel = "noopener";
    box.append(a);
  }
  S.linksDone = true;
}

async function refreshOverview() {
  try {
    const d = await api("/api/overview");
    renderOffice(d.office);
    const first = !$("#printers").children.length;
    renderPrinters(d.printers);
    if (first) refreshFrames();
    if (!S.linksDone) renderLinks(d.links);
  } catch { /* next tick */ }
  loadTodos();
}

let labelTimer = null;
function labelForm() {
  return { text: $("#label-text").value, copies: Number($("#label-copies").value) || 1,
    align: $("#label-align").value, fit: $("#label-fit").checked };
}

async function labelPreview() {
  const box = $("#label-preview"), printBtn = $("#label-print");
  let d;
  try { d = await post("/api/label/preview", labelForm()); } catch { d = { error: "The hub didn't answer." }; }
  if (d.empty) {
    box.innerHTML = '<span class="sub">The preview shows here.</span>';
    $("#label-summary").textContent = "";
    printBtn.disabled = true;
    return;
  }
  if (d.error) { box.innerHTML = `<span class="sub">${esc(d.error)}</span>`; printBtn.disabled = true; return; }
  box.innerHTML = `<img alt="Label preview" src="data:image/png;base64,${d.png}">`;
  $("#label-summary").textContent = d.summary + (d.warnings && d.warnings.length ? ". " + d.warnings.join(" ") : "");
  printBtn.disabled = false;
}

async function labelPrint() {
  const b = $("#label-print"), msg = $("#label-msg");
  b.disabled = true;
  msg.className = "msgline";
  msg.textContent = "Printing…";
  try {
    const d = await post("/api/label/print", labelForm());
    msg.textContent = d.message;
    msg.className = "msgline " + (d.ok ? "ok" : "bad");
  } catch {
    msg.textContent = "The hub didn't answer.";
    msg.className = "msgline bad";
  } finally {
    b.disabled = false;
  }
}

async function syncTest() {
  const b = $("#sync-run"), v = $("#sync-verdict");
  b.disabled = true;
  b.textContent = "Running…";
  v.hidden = true;
  const dot = $("#tb-sync-dot");
  dot.hidden = false;
  dot.className = "dot busy";
  try {
    const d = await post("/api/bench/sync-test");
    v.hidden = false;
    v.textContent = d.verdict;
    v.className = "chip " + (d.code === 0 ? "ok" : d.code === 1 ? "bad" : "warn");
    dot.className = "dot " + (d.code === 0 ? "ok" : d.code === 1 ? "bad" : "warn");
    $("#sync-out").textContent = d.output || "(no output)";
    $("#sync-details").hidden = false;
    $("#sync-details").open = d.code !== 0;
  } catch {
    v.hidden = false; v.textContent = "No answer"; v.className = "chip warn";
    dot.className = "dot warn";
  } finally {
    b.disabled = false;
    b.textContent = "Run sync cable test";
  }
}

/* ---------------- pages that take the place of the chat: #todo and #calendar, each with its top-bar button */
const PAGES = {
  todo: { cls: "on-todo", btn: "#tb-todo", open: () => { loadTodos(); $("#todo-text").focus(); } },
  calendar: { cls: "on-cal", btn: "#tb-cal", open: () => loadCalendar("/api/calendar?page=1") },
};

function pageName() { const h = location.hash.slice(1); return PAGES[h] ? h : null; }

function showPage(name) {   // null: back to the chat
  for (const [k, p] of Object.entries(PAGES)) {
    $("#app").classList.toggle(p.cls, k === name);
    $(p.btn).classList.toggle("on", k === name);
  }
  if (name) PAGES[name].open();
}

function leavePage() {   // back to the chat without a hash change, e.g. to send a message
  if (pageName()) history.replaceState(null, "", S.chatId ? "#" + S.chatId : location.pathname);
  showPage(null);
}

function togglePage(name) { location.hash = pageName() === name ? S.chatId || "" : name; }

/* ---------------- the to-do page (#todo): add things, tick them off, count the ones that need doing several times */

async function loadTodos() {
  try {
    S.todos = (await api("/api/todos")).todos;
  } catch {
    $("#todo-empty").innerHTML = "The to-do list needs the hub to restart once. Paste this into Terminal: " +
      "<code>launchctl kickstart -k gui/$(id -u)/local.horus-hub</code>";
    return;
  }
  renderTodos();
}

function renderTodos() {
  const open = S.todos.filter((t) => !t.done);
  const done = S.todos.filter((t) => t.done).sort((a, b) => (b.done_at || 0) - (a.done_at || 0));
  $("#todo-open").replaceChildren(...open.map(todoRow));
  $("#todo-done").replaceChildren(...done.map(todoRow));
  $("#todo-done-wrap").hidden = !done.length;
  $("#todo-done-count").textContent = done.length ? `(${done.length})` : "";
  $("#todo-clear").hidden = !done.length;
  $("#todo-empty").textContent = open.length ? "" : done.length ? "All done." : "Nothing on the list yet. Add something above.";
  $("#todo-summary").textContent = `${open.length} to do` + (done.length ? ` · ${done.length} done` : "");
  const badge = $("#tb-todo-count");
  badge.hidden = !open.length;
  badge.textContent = open.length;
}

function todoRow(t) {
  const li = el("li", "todo-item" + (t.done ? " is-done" : ""));
  const check = button("", "check", () => changeTodo(t, { done: !t.done }), t.done ? "Mark as not done" : "Mark as done");
  check.setAttribute("aria-label", check.title);
  li.append(check, el("span", "text", esc(t.text)));
  if (t.target) {
    const c = el("span", "counter");
    const less = button("−", "", () => changeTodo(t, { count: t.count - 1 }), "One less");
    const more = button("+", "", () => changeTodo(t, { count: t.count + 1 }), "One more");
    less.disabled = t.count <= 0;
    more.disabled = t.count >= t.target;
    c.append(less, el("span", "n", `${t.count}<small> / ${t.target}</small>`), more);
    const bar = el("span", "bar");
    bar.style.width = `${(100 * t.count) / t.target}%`;
    li.append(c, bar);
  }
  li.append(button("×", "del", () => deleteTodo(t), "Delete"));
  return li;
}

function putTodo(item) {
  const i = S.todos.findIndex((t) => t.id === item.id);
  if (i >= 0) S.todos[i] = item; else S.todos.push(item);
}

async function changeTodo(t, changes) {   // shown at once; the server's answer replaces it unless a newer change is on its way
  const next = { ...t, ...changes };
  if ("count" in changes) {
    next.count = Math.max(0, Math.min(t.target, changes.count));
    next.done = next.count >= t.target;
  }
  if (next.done && !t.done) next.done_at = Date.now() / 1000;
  putTodo(next);
  renderTodos();
  const seq = (S.todoSeq[t.id] = (S.todoSeq[t.id] || 0) + 1);
  try {
    const item = await api(`/api/todos/${t.id}`, { method: "PATCH", body: JSON.stringify(changes) });
    if (S.todoSeq[t.id] === seq) { putTodo(item); renderTodos(); }
  } catch { loadTodos(); }
}

async function deleteTodo(t) {
  S.todos = S.todos.filter((x) => x.id !== t.id);
  renderTodos();
  await api(`/api/todos/${t.id}`, { method: "DELETE" }).catch(() => loadTodos());
}

async function addTodo(e) {
  e.preventDefault();
  const text = $("#todo-text").value.trim();
  if (!text) return;
  const target = parseInt($("#todo-target").value, 10) || null;
  try {
    putTodo(await post("/api/todos", { text, target }));
  } catch { loadTodos(); return; }
  $("#todo-text").value = "";
  $("#todo-target").value = "";
  renderTodos();
  $("#todo-text").focus();
}

/* ---------------- the inbox under the chats: the server checks Gmail and Slack through Claude while this page
   is open; the page asks for the latest every 30 s while it's visible, every 4 s while a check runs */
async function loadInbox(path = "/api/inbox", opts) {
  clearTimeout(S.inboxTimer);
  try {
    S.inbox = await api(path, opts);
  } catch {
    $("#inbox-list").replaceChildren(el("div", "ib-note", "The inbox needs the hub to restart once."));
    S.inboxTimer = setTimeout(() => { if (!document.hidden) loadInbox(); }, 60000);
    return;
  }
  renderInbox();
  S.inboxTimer = setTimeout(() => { if (!document.hidden) loadInbox(); }, S.inbox.checking ? 4000 : 30000);
}

function ago(ts) {
  const s = Date.now() / 1000 - ts;
  return s < 60 ? "just now" : s < 3600 ? `${Math.floor(s / 60)} min ago` : when(ts);
}

function inboxTime(d) {
  return !d || isNaN(d) ? "" : when(d.getTime() / 1000);
}

function inboxItem(from, where, time, text, url, isNew) {
  const a = el("a", "ib-item" + (isNew ? " new" : ""));
  a.href = url || "#";
  a.target = "_blank";
  a.rel = "noopener";
  a.title = text;
  a.innerHTML = `<span class="ib-from">${esc(from)}${where ? ` <span class="ib-where">${esc(where)}</span>` : ""}</span>` +
    `<span class="ib-time">${esc(time)}</span><span class="ib-text">${esc(text)}</span>`;
  return a;
}

function inboxGroup(name, count, action) {
  const g = el("div", "ib-group", `${esc(name)} <span class="n">${esc(String(count))}</span>`);
  if (action) g.append(button(action[0], "", action[1]));
  return g;
}

function renderInbox() {
  const d = S.inbox, known = S.inboxKnown;
  $("#inbox").classList.toggle("checking", d.checking);
  $("#inbox-when").textContent = d.checking ? "checking…" : d.checked ? `checked ${ago(d.checked)}` : "";
  const isNew = (id) => known !== null && !known.has(id);
  const out = [];
  if (d.error) out.push(el("div", "ib-note", esc(d.error)));
  out.push(inboxGroup("Email", d.email.length + (d.email_more ? "+" : ""), null));
  if (!d.email.length) out.push(el("div", "ib-empty", d.checked ? "No unread email." : "Not checked yet."));
  for (const m of d.email) {
    out.push(inboxItem(m.from, "", inboxTime(new Date(m.date)), m.subject || m.snippet || "", m.url, isNew("e" + m.id)));
  }
  if (d.email_more) {
    const more = el("a", "ib-more", "More in Gmail");
    more.href = "https://mail.google.com/mail/u/0/#inbox"; more.target = "_blank"; more.rel = "noopener";
    out.push(more);
  }
  out.push(inboxGroup("Slack", d.slack.length, d.slack.length ? ["Clear", clearSlack] : null));
  if (!d.slack.length) out.push(el("div", "ib-empty", d.checked ? "No new DMs or mentions." : "Not checked yet."));
  for (const m of d.slack) {
    const a = inboxItem(m.from, m.where && m.where !== "DM" ? m.where : "", inboxTime(new Date(Number(m.ts || m.id) * 1000)),
      m.text, m.url, isNew("s" + m.id));
    if (m.app) { a.href = m.app; a.removeAttribute("target"); }   // straight to the Slack app, no new tab
    a.addEventListener("click", () => seenSlack(m.id));
    out.push(a);
  }
  $("#inbox-list").replaceChildren(...out);
  S.inboxKnown = new Set([...d.email.map((m) => "e" + m.id), ...d.slack.map((m) => "s" + m.id), ...(known || [])]);
}

function seenSlack(id) {   // opening a Slack message takes it off the list
  S.inbox.slack = S.inbox.slack.filter((m) => m.id !== id);
  renderInbox();
  post("/api/inbox/seen", { id }).catch(() => {});
}

async function clearSlack() {
  await loadInbox("/api/inbox/seen", { method: "POST", body: JSON.stringify({ all: true }) });
}

/* ---------------- the calendar page (#calendar): today and the next six days from Google Calendar, which the server
   checks through Claude; the page asks for the latest every minute while it's visible (the top bar shows the next
   meeting), every 4 s while a check runs */
async function loadCalendar(path = "/api/calendar", opts) {
  clearTimeout(S.calTimer);
  try {
    S.cal = await api(path, opts);
  } catch {
    S.cal = null;
    setText("#cal-when", "");
    $("#cal-days").replaceChildren(el("div", "cal-none", "The calendar needs the hub to restart once."));
    S.calTimer = setTimeout(() => { if (!document.hidden) loadCalendar(); }, 60000);
    return;
  }
  renderCalendar();
  calBadge();
  S.calTimer = setTimeout(() => { if (!document.hidden) loadCalendar(); }, S.cal.checking ? 4000 : 60000);
}

function midnight(d, plusDays = 0) { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() + plusDays); return x; }
function clockOf(ts) { return new Date(ts * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); }

function calDays() {   // [{date, start, end, events}] for today and the days after, in your time zone
  const days = [];
  for (let i = 0; i < (S.cal.days || 7); i++) {
    const date = midnight(new Date(), i);
    days.push({ date, start: date / 1000, end: midnight(date, 1) / 1000, events: [] });
  }
  for (const ev of S.cal.events) {
    for (const day of days) if (ev.start_ts < day.end && ev.end_ts > day.start) day.events.push(ev);
  }
  return days;
}

function dayName(date, i) {
  return i === 0 ? "Today" : i === 1 ? "Tomorrow" : date.toLocaleDateString([], { weekday: "long" });
}

const RESPONSE = { tentative: "maybe", needsAction: "not answered yet", declined: "declined" };

function calEvent(ev, now) {
  const row = el("div", "cal-ev");
  const live = !ev.all_day && ev.start_ts <= now && now < ev.end_ts, past = !ev.all_day && ev.end_ts <= now;
  row.classList.toggle("now", live);
  row.classList.toggle("past", past);
  row.classList.toggle("allday", ev.all_day);
  row.classList.toggle("declined", ev.response === "declined");
  const when = ev.all_day ? "All day" : `${clockOf(ev.start_ts)} – ${clockOf(ev.end_ts)}`;
  const sub = [ev.calendar, ev.location && !/^https?:/.test(ev.location) ? ev.location : "", ev.organizer && `from ${ev.organizer}`,
    ev.people > 1 ? `${ev.people} people` : "", RESPONSE[ev.response]].filter(Boolean).join(" · ");
  row.innerHTML = `<span class="when">${esc(when)}</span><span class="what"><a class="title" target="_blank" rel="noopener"></a>` +
    `${sub ? `<span class="cal-sub">${esc(sub)}</span>` : ""}</span><span class="cal-right"></span>`;
  const title = row.querySelector(".title");
  title.textContent = ev.title;
  title.href = ev.url || "https://calendar.google.com/";
  title.title = "Open in Google Calendar";
  const right = row.querySelector(".cal-right");
  if (live) right.append(el("span", "cal-tag", "now"));
  else if (!ev.all_day && !past && ev.start_ts - now < 3600) right.append(el("span", "cal-tag", `in ${Math.max(1, Math.ceil((ev.start_ts - now) / 60))} min`));
  if (ev.join && !past) {
    const j = el("a", "btn small primary cal-join", "Join");
    j.href = ev.join; j.target = "_blank"; j.rel = "noopener";
    right.append(j);
  }
  return row;
}

function renderCalendar() {
  const d = S.cal;
  if (!d) return;
  $("#cal-page").classList.toggle("checking", d.checking);
  setText("#cal-when", d.checking ? "checking…" : d.checked ? `checked ${ago(d.checked)}` : "not checked yet");
  $("#cal-note").hidden = !d.error;
  setText("#cal-note", d.error || "");
  const now = Date.now() / 1000;
  $("#cal-days").replaceChildren(...calDays().map((day, i) => {
    const sec = el("section", "cal-day" + (i === 0 ? " today" : ""));
    sec.append(el("h3", "", `${esc(dayName(day.date, i))} <span class="d">${esc(day.date.toLocaleDateString([], { month: "short", day: "numeric" }))}</span>`));
    const list = el("div", "cal-list");
    if (!day.events.length) list.append(el("div", "cal-none", d.checked ? "Nothing scheduled." : "Not checked yet."));
    for (const ev of day.events) list.append(calEvent(ev, now));
    sec.append(list);
    return sec;
  }));
}

function nextMeeting(now) {   // today's next (or current) timed event you haven't declined
  if (!S.cal) return null;
  const end = midnight(new Date(), 1) / 1000;
  return S.cal.events.filter((e) => !e.all_day && e.response !== "declined" && e.end_ts > now && e.start_ts < end)
    .sort((a, b) => a.start_ts - b.start_ts)[0] || null;
}

function calBadge() {   // the Calendar button: "now", "in 12 min", or the time of today's next meeting
  const now = Date.now() / 1000, ev = nextMeeting(now);
  const text = !ev ? "" : ev.start_ts <= now ? "now" : ev.start_ts - now < 3600 ? `in ${Math.max(1, Math.ceil((ev.start_ts - now) / 60))} min` : clockOf(ev.start_ts);
  $("#tb-cal-next").hidden = !text;
  setText("#tb-cal-next", text);
  const title = ev ? `${ev.start_ts <= now ? "Now" : "Next"}: ${ev.title}, ${clockOf(ev.start_ts)}` : "Your calendar";
  if ($("#tb-cal").title !== title) $("#tb-cal").title = title;
}

/* ---------------- the Restart button: launchd stops the hub and starts it again, then the page reloads */
function toast(text) {
  let t = $("#toast");
  if (!t) { t = el("div", "toast"); t.id = "toast"; t.setAttribute("role", "status"); document.body.append(t); }
  t.textContent = text;
}

async function restartHub() {
  let busy = 0;
  try { busy = (await api("/api/chats")).chats.filter((c) => c.busy).length; } catch { /* asked anyway below */ }
  const warn = busy ? `\n\nHorus is working in ${busy === 1 ? "a chat" : `${busy} chats`}; restarting stops ${busy === 1 ? "it" : "them"}.` : "";
  if (!confirm(`Restart the hub?${warn}\n\nChats are saved and carry on where they left off.`)) return;
  const r = await fetch("/api/restart", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).catch(() => null);
  const d = r ? await r.json().catch(() => ({})) : {};
  if (!r || !r.ok) { alert(d.error || "The hub couldn't restart itself. Its log is ~/.horus-hub/hub.log."); return; }
  const before = d.boot;
  toast("Restarting the hub…");
  const started = Date.now();
  const wait = async () => {
    try {
      const h = await api("/api/health");
      if (h.boot && h.boot !== before) { location.reload(); return; }
    } catch { /* still down */ }
    if (Date.now() - started > 60000) { toast("The hub hasn't come back after a minute. Its log is ~/.horus-hub/hub.log."); return; }
    setTimeout(wait, 1000);
  };
  setTimeout(wait, 1500);
}

/* ---------------- the top bar's dropdowns */
function dropButton(pop) { return document.querySelector(`[popovertarget="${pop.id}"]`); }

function placeDrop(pop) {   // just under its button, right edges lined up, kept on screen
  const r = dropButton(pop).getBoundingClientRect();
  pop.style.top = `${Math.round(r.bottom + 8)}px`;
  pop.style.right = `${Math.max(12, Math.round(innerWidth - r.right))}px`;
}

function printersOpen() { return !HTMLElement.prototype.togglePopover || $("#drop-printers").matches(":popover-open"); }

function initDrops() {
  if (!HTMLElement.prototype.togglePopover) return;
  document.querySelectorAll(".drop").forEach((pop) => {
    pop.addEventListener("beforetoggle", (e) => {
      const open = e.newState === "open";
      if (open) placeDrop(pop);
      dropButton(pop).classList.toggle("open", open);
      if (open && pop.id === "drop-printers") refreshFrames();
    });
  });
  addEventListener("resize", () => document.querySelectorAll(".drop:popover-open").forEach(placeDrop));
}

/* ---------------- start */
function init() {
  $("#new-chat").onclick = () => { leavePage(); newChat(); };
  $("#composer").addEventListener("submit", (e) => { e.preventDefault(); submit(); });
  $("#input").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
  });
  $("#input").addEventListener("input", grow);
  $("#stop").onclick = () => send({ op: "stop" });
  $("#mode").onchange = (e) => send({ op: "mode", mode: e.target.value });
  $("#delete").onclick = async () => {
    if (!S.chatId || !confirm("Delete this chat from the hub? Claude Code keeps its own transcript.")) return;
    const id = S.chatId;
    S.chatId = null;
    if (S.ws) { S.ws.onclose = null; S.ws.close(); S.ws = null; }
    await api(`/api/chats/${id}`, { method: "DELETE" }).catch(() => {});
    history.replaceState(null, "", location.pathname);
    showEmpty();
    loadChats();
  };
  $("#clock-time").addEventListener("input", () => (S.clockTouched = true));
  $("#clock-in").onclick = () => { $("#drop-today").hidePopover?.(); sendText(clockText("in")); };
  $("#clock-out").onclick = () => { $("#drop-today").hidePopover?.(); sendText(clockText("out")); };
  for (const s of ["#label-text", "#label-copies", "#label-align", "#label-fit"]) {
    $(s).addEventListener("input", () => { clearTimeout(labelTimer); labelTimer = setTimeout(labelPreview, 250); });
  }
  $("#label-print").onclick = labelPrint;
  $("#sync-run").onclick = syncTest;
  initDrops();
  $("#tb-todo").onclick = () => togglePage("todo");
  $("#tb-cal").onclick = () => togglePage("calendar");
  $("#cal-refresh").onclick = () => loadCalendar("/api/calendar/refresh", { method: "POST", body: "{}" });
  $("#tb-restart").onclick = restartHub;
  $("#notify-on").onclick = () => { if (Notification.permission === "denied") alert($("#notify-on").title); else askToNotify(); };
  notifyState();
  loadCalendar();
  $("#todo-add").addEventListener("submit", addTodo);
  $("#inbox-refresh").onclick = () => loadInbox("/api/inbox/refresh", { method: "POST", body: "{}" });
  loadInbox();
  $("#todo-clear").onclick = async () => { await post("/api/todos/clear-done").catch(() => {}); loadTodos(); };
  clockLoop();

  loadChats();
  const id = location.hash.slice(1);
  if (PAGES[id]) { showEmpty(); showPage(id); } else if (id) openChat(id); else showEmpty();
  refreshOverview();
  setInterval(refreshOverview, 20000);
  setInterval(() => { if (!document.hidden && printersOpen()) refreshFrames(); }, 30000);
  setInterval(loadChats, 15000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) { refreshOverview(); if (printersOpen()) refreshFrames(); loadInbox(); loadCalendar(); notifyState(); }
  });
}

init();
