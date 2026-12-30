"use strict";
/* Horus Hub demo: a stand-in for the hub's server, so the same page runs with nothing behind it.

   It answers the page's /api/ requests and its chat sockets from canned data kept in this browser
   (localStorage). Nothing here reaches Claude Code, a printer, the bench, a calendar, a mailbox,
   Slack or a sheet; the people, mail and meetings are made up.
   Load it before app.js; app.js itself is the real hub's, unchanged. */
(() => {
  const MODES = { default: "Ask first", acceptEdits: "Accept edits", auto: "Auto", plan: "Plan only" };
  const NEW_MODE = "default";            // Ask first, so the permission buttons show up in the demo
  const MODEL = "claude-opus-5-5";
  const KEY = "horus-hub-demo:v1";
  const STOPPED = Symbol("stopped");
  const VIDEO = new URLSearchParams(location.search).has("video");   // demo/record.py: no "this is the demo" notes on screen

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const nowS = () => Date.now() / 1000;
  const uid = () => Math.random().toString(16).slice(2, 14);
  const clip = (t, n) => (t.length <= n ? t : t.slice(0, n - 1) + "…");
  const two = (n) => String(n).padStart(2, "0");
  const hm = (d) => `${d.getHours() % 12 || 12}:${two(d.getMinutes())} ${d.getHours() < 12 ? "AM" : "PM"}`;
  const round5 = (d) => { d = new Date(d); d.setMinutes(Math.round(d.getMinutes() / 5) * 5, 0, 0); return d; };
  const dayKey = () => new Date().toDateString();
  const quote = (s) => /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;

  /* ---------------- what the tools are called on the page (as the hub's chat.py does it) */
  function pretty(name) {
    if (!name.startsWith("mcp__")) return name;
    const parts = name.split("__");
    const server = (parts[1] || "").replace(/^claude_ai_/, "").replace(/_/g, " ");
    const method = parts.slice(2).join(" ").replace(/_/g, " ");
    return method ? `${server}: ${method}` : server;
  }
  function summarize(name, i) {
    i = i || {};
    if (name === "Bash") return i.description || (i.command || "").split("\n")[0];
    if (["Read", "Write", "Edit"].includes(name)) return i.file_path || "";
    if (name === "Skill") return i.skill || "";
    if (name === "AskUserQuestion") return (i.questions && i.questions[0] && i.questions[0].question) || "";
    for (const k of ["description", "query", "title", "name"]) if (typeof i[k] === "string" && i[k]) return clip(i[k], 120);
    return "";
  }

  /* ---------------- the demo's state: chats, today's clock-in, the printers */
  let state = null;
  let chats = new Map();

  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify({ v: 2, day: state.day, office: state.office, printers: state.printers,
        todos: state.todos, inbox: state.inbox, cal: state.cal, chats: [...chats.values()].map((c) => c.data()) }));
    } catch { /* private window or full storage: the demo still works until the page reloads */ }
  }

  function load() {
    let s = null;
    try { s = JSON.parse(localStorage.getItem(KEY)); } catch { /* start fresh */ }
    if (!s || s.v !== 2 || s.day !== dayKey()) s = seed();     // a fresh demo every day, so the times make sense
    state = s;
    chats = new Map(s.chats.map((d) => [d.id, new Chat(d)]));
  }

  /* three earlier chats, timed around now, so the list and the Activity column have something in them */
  function seed() {
    const now = new Date();
    const inAt = round5(now.getTime() - (3 * 60 + 10) * 60000);
    const x2dStop = round5(now.getTime() - 38 * 60000);
    const s = { v: 2, day: dayKey(), office: { in: hm(inAt), out: null },
      printers: { x2dStop: x2dStop.getTime() / 1000, h2cDone: now.getTime() / 1000 + 42 * 60 }, chats: [],
      todos: seedTodos(), inbox: seedInbox(), cal: seedCalendar() };

    const build = (t0) => {
      const events = [];
      let t = t0;
      return { events, at: (dt, e) => { t += dt; events.push({ ...e, ts: t }); }, end: () => t };
    };

    // 1. this morning's clock-in
    const day = inAt.toLocaleDateString("en-US", { weekday: "long", month: "numeric", day: "numeric" });
    const a = build(inAt.getTime() / 1000 + 90);
    a.at(0, { t: "user", text: `Clock me in at ${hm(inAt)} today (${day}).` });
    a.at(3, { t: "tool", id: "toolu_s1a", name: "mcp__claude_ai_Google_Sheets__get_values", label: "Google Sheets: get values",
      summary: "Hours sheet", input: { range: "Hours!A:D" } });
    a.at(1.4, { t: "tool_result", id: "toolu_s1a", is_error: false, text: '[["Date", "In", "Out", "Hours"], ["12/28", "8:35 AM", "5:10 PM", "8.6"]]' });
    a.at(2, { t: "tool", id: "toolu_s1b", name: "mcp__claude_ai_Google_Sheets__update_values", label: "Google Sheets: update values",
      summary: "Hours sheet: today's row", input: { range: "Hours!A3:B3", values: [[now.toLocaleDateString("en-US", { month: "numeric", day: "numeric" }), hm(inAt)]] } });
    a.at(1.1, { t: "tool_result", id: "toolu_s1b", is_error: false, text: "Updated 1 row." });
    a.at(1.5, { t: "tool", id: "toolu_s1c", name: "Edit", label: "Edit", summary: "~/.printwatch/office.json",
      input: { file_path: "~/.printwatch/office.json", old_string: '"in": null', new_string: `"in": "${two(inAt.getHours())}:${two(inAt.getMinutes())}"` } });
    a.at(0.3, { t: "tool_result", id: "toolu_s1c", is_error: false, text: "The file has been updated." });
    a.at(2.2, { t: "text", text: `Clocked in at **${hm(inAt)}**. Today's row is on the hours sheet, and print notifications are on until you clock out.` });
    a.at(0.1, { t: "result", subtype: "success", is_error: false, seconds: 11.6, errors: [] });
    s.chats.push({ id: "demo-clock", title: clip(a.events[0].text, 60), created: a.events[0].ts, updated: a.end(),
      mode: "auto", model: MODEL, events: a.events, always: [] });

    // 2. a label, yesterday afternoon
    const y = new Date(now); y.setDate(y.getDate() - 1); y.setHours(16, 12, 0, 0);
    const b = build(y.getTime() / 1000);
    const printCmd = { command: "uv run ~/.claude/skills/print-label/d30.py -- 'BENCH 2'", description: "Print the label on the D30" };
    b.at(0, { t: "user", text: "Print a label that says BENCH 2" });
    b.at(2.5, { t: "tool", id: "toolu_s2a", name: "Skill", label: "Skill", summary: "print-label", input: { skill: "print-label" } });
    b.at(0.4, { t: "tool_result", id: "toolu_s2a", is_error: false, text: "Launching skill: print-label" });
    b.at(2, { t: "tool", id: "toolu_s2b", name: "Bash", label: "Bash", summary: "Draw a preview of the label",
      input: { command: "uv run ~/.claude/skills/print-label/d30.py --preview /tmp/label.png -- 'BENCH 2'", description: "Draw a preview of the label" } });
    b.at(1.6, { t: "tool_result", id: "toolu_s2b", is_error: false, text: "Label: 40 x 12 mm, 1 line, Arial Bold 9.9 pt (28 dots), capitals 2.5 mm tall\nPreview: /tmp/label.png" });
    b.at(1.2, { t: "tool", id: "toolu_s2c", name: "Bash", label: "Bash", summary: printCmd.description, input: printCmd });
    b.at(0.2, { t: "ask", id: "ask_s2", tool: "Bash", label: "Bash", summary: printCmd.description, input: printCmd, title: null,
      reason: null, description: null, always: ["Bash(uv run ~/.claude/skills/print-label/d30.py:*)"] });
    b.at(6, { t: "answered", id: "ask_s2", allow: true, always: false, answers: null, response: null, message: null });
    b.at(3.1, { t: "tool_result", id: "toolu_s2c", is_error: false, text: "Looking for the D30…\nConnected.\nPrinted 1 label." });
    b.at(2, { t: "text", text: "Printed **BENCH 2** on one 40 × 12 mm label, ready to peel off the D30." });
    b.at(0.1, { t: "result", subtype: "success", is_error: false, seconds: 19.3, errors: [] });
    s.chats.push({ id: "demo-label", title: "Print a label that says BENCH 2", created: b.events[0].ts, updated: b.end(),
      mode: "default", model: MODEL, events: b.events, always: [] });

    // 3. the printers, a little while ago
    const c = build(nowS() - 50 * 60);
    c.at(0, { t: "user", text: "Are the printers done?" });
    c.at(2.4, { t: "tool", id: "toolu_s3a", name: "Bash", label: "Bash", summary: "Read the print watcher's status",
      input: { command: "cat ~/.printwatch/status.json", description: "Read the print watcher's status" } });
    c.at(0.6, { t: "tool_result", id: "toolu_s3a", is_error: false, text: statusJson(s, "printing", "printing") });
    c.at(3.2, { t: "text", text: "Not yet: **both are still printing**. The X2D is nearly done (about 10 minutes left); the H2C has well over an hour to go. You're clocked in, so you'll get a notification when each one finishes." });
    c.at(0.1, { t: "result", subtype: "success", is_error: false, seconds: 6.4, errors: [] });
    s.chats.push({ id: "demo-printers", title: "Are the printers done?", created: c.events[0].ts, updated: c.end(),
      mode: "auto", model: MODEL, events: c.events, always: [] });
    return s;
  }

  /* ---------------- the to-do list, the inbox and the calendar: made up, timed around the first visit of the day */
  function todoItem(text, target = null, count = 0, done = false, agoMin = 60) {
    return { id: uid().slice(0, 10), text, done, target, count: target ? count : 0, created: nowS() - agoMin * 60,
      done_at: done ? nowS() - 25 * 60 : null };
  }
  function seedTodos() {
    return [todoItem("Print 6 camera mounts", 6, 2, false, 300), todoItem("Order more M3 standoffs", null, 0, false, 200),
      todoItem("Re-flash the sync board firmware", null, 0, false, 120), todoItem("Label the new cable bins", null, 0, true, 400)];
  }
  // the to-do list's rules, as the hub's todos.py has them
  function todoAdd(text, target) {
    text = String(text || "").trim().slice(0, 500);
    if (!text) return null;
    let t = Math.max(1, Math.min(9999, parseInt(target, 10) || 1));
    const item = todoItem(text, t > 1 ? t : null, 0, false, 0);
    state.todos.push(item);
    save();
    return item;
  }
  function todoUpdate(id, ch) {
    const item = state.todos.find((t) => t.id === id);
    if (!item) return null;
    if ("text" in ch && String(ch.text || "").trim()) item.text = String(ch.text).trim().slice(0, 500);
    if ("count" in ch && item.target) {
      const n = parseInt(ch.count, 10);
      if (!Number.isNaN(n)) {
        item.count = Math.max(0, Math.min(item.target, n));
        if (!("done" in ch)) ch = { ...ch, done: item.count >= item.target };
      }
    }
    if ("done" in ch && !!ch.done !== item.done) { item.done = !!ch.done; item.done_at = item.done ? nowS() : null; }
    save();
    return item;
  }

  const minsAgo = (m) => nowS() - m * 60;
  function seedInbox() {
    const iso = (ts) => new Date(ts * 1000).toISOString();
    const msg = (from, where, text, ago) => { const ts = minsAgo(ago).toFixed(6); return { id: ts, from, where, text, ts, url: "#demo" }; };
    return {
      email: [
        { id: "e1", from: "Bambu Lab", subject: "Your order has shipped", snippet: "2 × PLA Basic, 1 × hardened steel nozzle", date: iso(minsAgo(24)), url: "#demo" },
        { id: "e2", from: "Jordan Park", subject: "Parts list for rev C", snippet: "Here's the BOM with the new connectors", date: iso(minsAgo(72)), url: "#demo" },
      ],
      slack: [
        msg("Sam Rivera", "DM", "can you print two more camera mounts before Friday?", 6),
        msg("Alex Kim", "#hardware", "@Daniel sync board rev B just came in, it's on your bench", 41),
        msg("Priya Shah", "Sam, Alex", "lunch at 12:30?", 96),
      ],
      checked: minsAgo(1), cleared: 0, dismissed: [], extra: false,
    };
  }
  let inboxChecking = false;
  function inboxSnapshot() {
    const ib = state.inbox, gone = new Set(ib.dismissed);
    const slack = ib.slack.filter((m) => !gone.has(m.id) && Number(m.ts) >= ib.cleared).sort((a, b) => b.ts - a.ts);
    return { email: ib.email, email_more: false, slack, checked: ib.checked, error: null, checking: inboxChecking, every: 180 };
  }
  function inboxRefresh() {
    if (!inboxChecking) {
      inboxChecking = true;
      setTimeout(() => {
        const ib = state.inbox;
        if (!ib.extra) {     // the first check brings in one new message
          const ts = nowS().toFixed(6);
          ib.slack.push({ id: ts, from: "Jordan Park", where: "DM", text: "the scope probe is back on the shelf, thanks!", ts, url: "#demo" });
          ib.extra = true;
        }
        ib.checked = nowS();
        inboxChecking = false;
        save();
      }, 1500);
    }
    return inboxSnapshot();
  }

  function seedCalendar() {
    const t = nowS(), r5 = (ts) => Math.round(ts / 300) * 300;
    const at = (days, h, m) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, m, 0, 0); return d.getTime() / 1000; };
    const ev = (title, start, mins, more = {}) => ({ id: "demo/" + uid(), cal: "primary", calendar: "", title, all_day: false,
      start_ts: start, end_ts: start + mins * 60, location: "", join: "", url: "#demo", response: "accepted", organizer: "",
      people: 0, type: "DEFAULT", ...more });
    const day = (n) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + n); return d.getTime() / 1000; };
    return { checked: minsAgo(3), events: [
      ev("Standup", r5(t - 3.2 * 3600), 15, { join: "#demo", people: 6, organizer: "Jordan Park" }),
      ev("Bench review with the hardware team", r5(t + 15 * 60), 45, { location: "Lab, bench 2", people: 4, organizer: "Alex Kim" }),
      ev("Design sync", r5(t + 2.4 * 3600), 30, { join: "#demo", people: 5, response: "tentative" }),
      ev("Standup", at(1, 9, 30), 15, { join: "#demo", people: 6, organizer: "Jordan Park" }),
      ev("Vendor call: connectors", at(1, 14, 0), 30, { join: "#demo", people: 3, organizer: "Priya Shah" }),
      ev("Lunch and learn", at(2, 12, 0), 60, { location: "Kitchen", people: 12, response: "needsAction" }),
      { ...ev("Team offsite", day(3), 24 * 60, { people: 14 }), all_day: true },
    ] };
  }
  let calChecking = false;
  function calSnapshot() {
    const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
    const events = state.cal.events.filter((e) => e.end_ts > midnight / 1000).sort((a, b) => (b.all_day - a.all_day) || a.start_ts - b.start_ts);
    return { events, days: 7, checked: state.cal.checked, error: null, checking: calChecking, every: 900 };
  }

  // Restart: the hub "goes down" for a moment and comes back as a new one, so the page reloads as it would
  const BOOT = String(Date.now());
  let downUntil = 0, restarted = false;

  /* ---------------- the cards: hours, printers, links */
  function office() {
    const o = state.office;
    if (!o.in) return { state: "none" };
    return { state: o.out ? "out" : "in", in: o.in, out: o.out };
  }

  function printerList() {
    const now = nowS(), p = state.printers;
    const h2cBusy = now < p.h2cDone;
    return [
      { name: "H2C", state: h2cBusy ? "printing" : "idle", still_since: h2cBusy ? null : hm(new Date(p.h2cDone * 1000)),
        last_stop: hm(new Date(p.x2dStop * 1000 - 3 * 3600 * 1000)), page: "#demo" },
      { name: "X2D", state: "idle", still_since: hm(new Date(p.x2dStop * 1000)), last_stop: hm(new Date(p.x2dStop * 1000)), page: "#demo" },
    ];
  }

  function printers() {
    return { watcher: true, in_office: office().state === "in", printers: printerList() };
  }

  function statusJson(s, h2c, x2d) {
    return JSON.stringify({ updated: new Date().toISOString().slice(0, 19), in_office: true,
      printers: { H2C: { state: h2c, still_since: null }, X2D: { state: x2d, still_since: null } } }, null, 2);
  }

  const LINKS = [
    { group: "Bench", name: "Bench camera", url: "#demo" },
    { group: "Bench", name: "Oscilloscope", url: "#demo" },
    { group: "Bench", name: "H2C printer camera", url: "#demo" },
    { group: "Bench", name: "X2D printer camera", url: "#demo" },
    { group: "Bench", name: "Sync cable test page", url: "#demo" },
    { group: "Work", name: "Hours tracker", url: "#demo" },
    { group: "Work", name: "Slack", url: "#demo" },
    { group: "Work", name: "Team repo", url: "#demo" },
  ];

  /* a printer camera picture, drawn here: a bed, a part and the toolhead */
  function camFrame(name) {
    const printing = printerList().find((p) => p.name === name)?.state === "printing";
    const d = new Date();
    const stamp = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
    const color = name === "H2C" ? "#e07a3c" : "#4d8fd6";
    const top = printing ? 296 : 246;           // a printing part is still short
    const head = printing ? `<g><rect x="286" y="${top - 92}" width="68" height="62" rx="6" fill="#30343d" stroke="#4a505c"/>
        <rect x="298" y="${top - 84}" width="44" height="10" rx="3" fill="#1d2026"/><polygon points="312,${top - 30} 328,${top - 30} 320,${top - 6}" fill="#b9a46a"/>
        <circle cx="320" cy="${top - 4}" r="3" fill="#ffcf73"/></g>`
      : `<g><rect x="70" y="58" width="68" height="62" rx="6" fill="#30343d" stroke="#4a505c"/><polygon points="96,120 112,120 104,140" fill="#b9a46a"/></g>`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400">
      <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1c222d"/><stop offset="1" stop-color="#0a0d13"/></linearGradient>
      <radialGradient id="l" cx=".5" cy=".1" r=".9"><stop offset="0" stop-color="#fff3d6" stop-opacity=".22"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>
      <rect width="640" height="400" fill="url(#g)"/>
      <path d="M0 0 L640 0 L560 230 L80 230 Z" fill="#141922"/>
      <polygon points="140,252 500,252 600,372 40,372" fill="#2b303a" stroke="#454c5a"/>
      <g stroke="#363c48" stroke-width="1">${[0.2, 0.4, 0.6, 0.8].map((f) => {
        const xt = 140 + 360 * f, xb = 40 + 560 * f;
        return `<line x1="${xt}" y1="252" x2="${xb}" y2="372"/>`;
      }).join("")}<line x1="115" y1="282" x2="525" y2="282"/><line x1="90" y1="312" x2="550" y2="312"/><line x1="65" y1="342" x2="575" y2="342"/></g>
      <polygon points="272,${top} 368,${top} 380,${top + 14} 260,${top + 14}" fill="${color}" opacity=".85"/>
      <rect x="260" y="${top + 14}" width="120" height="${340 - top - 14}" fill="${color}"/>
      <rect x="260" y="${top + 14}" width="120" height="${340 - top - 14}" fill="#000" opacity=".18"/>
      ${head}
      <rect width="640" height="400" fill="url(#l)"/>
      <text x="16" y="28" fill="#fff" fill-opacity=".85" font-family="Menlo, monospace" font-size="15">${name}  ${stamp}</text>
      <text x="624" y="388" text-anchor="end" fill="#fff" fill-opacity=".4" font-family="sans-serif" font-size="13" letter-spacing="2">DEMO</text>
    </svg>`;
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }

  /* ---------------- the label maker: a 40 x 12 mm label at 8 dots per mm, drawn in one bit like the D30's */
  function labelPreview(form) {
    const text = String(form.text || "").replace(/\r\n/g, "\n").replace(/^\n+|\n+$/g, "");
    if (!text.trim()) return { empty: true };
    const copies = Number(form.copies);
    if (!(copies >= 1 && copies <= 50)) return { error: "--copies is 1 to 50" };
    const lines = text.split("\n");
    const W = 320, H = 96, pad = 6;
    const cv = document.createElement("canvas");
    cv.width = W; cv.height = H;
    const ctx = cv.getContext("2d");
    const font = (px) => `bold ${px}px Arial, Helvetica, sans-serif`;
    const fits = (px) => {
      ctx.font = font(px);
      return lines.length * px * 1.12 <= H - 2 * pad && lines.every((l) => ctx.measureText(l).width <= W - 2 * pad);
    };
    const want = form.fit ? 96 : 28;              // 10 pt at 203 dpi is 28 dots
    let px = want;
    while (px > 8 && !fits(px)) px--;
    const warnings = [];
    if (!form.fit && px < want) warnings.push("Shrunk from 10 pt: the text does not fit at that size");
    const caps = Math.round(px * 0.716);
    if (caps < 14) warnings.push(`Small text (capitals ${(caps / 8).toFixed(1)} mm): shorten it, split it into lines, or use a longer label`);
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "#000"; ctx.font = font(px); ctx.textBaseline = "middle";
    const left = form.align === "left";
    ctx.textAlign = left ? "left" : "center";
    const lh = px * 1.12, y0 = H / 2 - (lines.length * lh) / 2 + lh / 2;
    lines.forEach((l, i) => ctx.fillText(l, left ? pad : W / 2, y0 + i * lh));
    const img = ctx.getImageData(0, 0, W, H);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = img.data[i] < 140 ? 0 : 255;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    }
    ctx.putImageData(img, 0, 0);
    const pt = (px * 72 / 203).toFixed(1);
    return { png: cv.toDataURL("image/png").split(",")[1], warnings,
      summary: `40 x 12 mm, ${lines.length} line${lines.length > 1 ? "s" : ""}, Arial Bold ${pt} pt (${px} dots), capitals ${(caps / 8).toFixed(1)} mm tall` };
  }

  /* ---------------- the bench */
  function syncOutput() {
    const row = (c, f, m, e, q, u, r) => `  ${c.padEnd(13)}${String(f).padStart(7)}${String(m).padStart(8)}${String(e).padStart(7)}` +
      `${String(q).padStart(7)}${String(u).padStart(10)}   ${r}`;
    return ["Sync board found (demo)", "Cameras: #1 DEMO-0001, #2 DEMO-0002", "", "60 pulses at 30 Hz", "",
      row("camera", "frames", "missed", "extra", "quiet", "usb lost", "result"),
      row("#1 DEMO-0001", 60, 0, 0, 0, 0, "PASS"),
      row("#2 DEMO-0002", 60, 0, 0, 0, 0, "PASS"),
      "", "", "  All 2 cables pass.", "", "  Board LED: green.", "", "  Logged to logs/cable_test.csv"].join("\n");
  }

  /* ---------------- a chat: what the hub's Chat class does, with canned replies instead of Claude Code */
  class Chat {
    constructor(d) {
      Object.assign(this, { id: d.id, title: d.title, created: d.created, updated: d.updated, mode: d.mode,
        model: d.model, events: d.events || [], always: d.always || [] });
      this.busy = false; this.pending = new Map(); this.subs = new Set(); this.live = null; this.run = null; this.queue = [];
    }
    data() {
      return { id: this.id, title: this.title, created: this.created, updated: this.updated, mode: this.mode,
        model: this.model, events: this.events, always: this.always };
    }
    meta() {
      return { id: this.id, title: this.title, updated: this.updated, busy: this.busy, waiting: this.pending.size > 0,
        running: true, mode: this.mode, model: this.model };
    }
    emit(ev, persist = true) {
      if (ev.ts == null) ev.ts = nowS();
      if (persist) { this.events.push(ev); this.updated = ev.ts; save(); }
      for (const s of this.subs) s._deliver(ev);
    }
    status() { this.emit({ t: "status", ...this.meta() }, false); }

    send(text) {
      text = String(text || "").trim();
      if (!text) return;
      if (this.title === "New chat") this.title = clip(text.split("\n")[0], 60);
      this.emit({ t: "user", text });
      this.queue.push(text);
      if (!this.busy) this.next();
    }
    async next() {
      const text = this.queue.shift();
      if (text == null) return;
      this.busy = true;
      this.status();
      const run = this.run = { stopped: false, t0: Date.now() };
      try {
        await reply(this, run, text);
      } catch (e) {
        if (e === STOPPED) return;
        this.emit({ t: "error", text: `Demo: ${e && e.message}` });
      }
      if (run.stopped) return;
      this.live = null;
      this.emit({ t: "result", subtype: "success", is_error: false, seconds: Math.round((Date.now() - run.t0) / 100) / 10, errors: [] });
      this.busy = false;
      this.status();
      this.next();
    }
    stop() {
      if (!this.busy || !this.run) return;
      this.run.stopped = true;
      for (const [id, p] of this.pending) {
        this.emit({ t: "answered", id, allow: false, always: false, answers: null, response: null, message: "Stopped by the user." });
        p.res({ allow: false, stopped: true });
      }
      this.pending.clear();
      if (this.live != null) { this.live = null; this.emit({ t: "live_clear" }, false); }
      this.queue = [];
      this.emit({ t: "notice", text: "Stopped." });
      this.emit({ t: "result", stopped: true, subtype: "error_during_execution" });
      this.busy = false;
      this.status();
    }
    setMode(mode) { this.mode = mode; save(); this.status(); }
    answer(id, d) {
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      if (d.always && p.ev.always.length) this.always.push(...p.ev.always);
      p.res(d);
    }

    // the steps a reply is made of
    async wait(run, ms) { await sleep(ms); if (run.stopped) throw STOPPED; }
    start(name, input, summary) {
      const id = "toolu_" + uid();
      this.emit({ t: "tool", id, name, label: pretty(name), summary: summary ?? summarize(name, input), input });
      return id;
    }
    done(id, text, error = false) { this.emit({ t: "tool_result", id, is_error: error, text }); }
    async tool(run, name, input, out, ms = 700, summary) {
      const id = this.start(name, input, summary);
      await this.wait(run, ms);
      this.done(id, out);
    }
    async ask(run, tool, input, always = []) {
      const id = uid();
      const ev = { t: "ask", id, tool, label: pretty(tool), summary: summarize(tool, input), input, title: null,
        reason: null, description: null, always };
      if (tool === "AskUserQuestion") ev.questions = input.questions;
      const answer = new Promise((res) => this.pending.set(id, { res, ev }));
      this.emit(ev);
      this.status();
      const d = await answer;
      if (d.stopped || run.stopped) throw STOPPED;
      let message = null;
      if (!d.allow && tool !== "AskUserQuestion") message = d.message ? `The user said no: ${d.message}` : "The user said no.";
      this.emit({ t: "answered", id, allow: !!d.allow, always: !!d.always, answers: d.answers || null, response: null, message });
      this.status();
      return { ...d, message };
    }
    // ask first, when the chat's mode calls for it: kind "bash" or "edit"
    needsOk(kind, rule) {
      if (rule && this.always.includes(rule)) return false;
      return this.mode === "default" || (this.mode === "acceptEdits" && kind !== "edit");
    }
    async say(run, text) {
      if (VIDEO) text = text.replace(/\n\n_This is the demo[^_]*_/g, "");
      this.live = "";
      this.emit({ t: "live_start" }, false);
      for (let i = 0; i < text.length;) {
        const chunk = text.slice(i, i + 2 + Math.floor(Math.random() * 6));
        i += chunk.length;
        this.live += chunk;
        this.emit({ t: "delta", text: chunk }, false);
        await this.wait(run, 16 + Math.random() * 22);
      }
      this.live = null;
      this.emit({ t: "text", text });
    }
  }

  /* ---------------- the canned replies */
  async function reply(c, run, text) {
    const low = text.toLowerCase();
    await c.wait(run, 600 + Math.random() * 500);
    if (/clock me (in|out)/.test(low)) return clockReply(c, run, text);
    if (/\blabel\b/.test(low)) return labelReply(c, run, text);
    if (/\bsync\b|\bcable/.test(low)) return syncReply(c, run);
    if (/printer|\bprints?\b|h2c|x2d/.test(low)) return printersReply(c, run);
    if (/calendar|meeting|schedule|agenda/.test(low)) return calendarReply(c, run);
    return c.say(run, "This is the Horus Hub **demo**, so there's no Claude Code behind it and I can't really answer that here.\n\n" +
      "In the real hub this chat is Claude Code itself, with the same login, skills, memory and connectors as the terminal. " +
      "To see how it works, try one of these:\n\n- Are the printers done?\n- Run a sync cable test\n- Print a label that says HOLOS\n" +
      "- What's on my calendar today?\n- Clock me in at 8:00 AM\n\nThe buttons along the top work too: Today, Printers, Label maker, Sync test and Links.");
  }

  function planOnly(c, run, steps) {
    return c.say(run, "We're in **Plan only** mode, so I haven't done anything yet. Here's what I'd do:\n\n" +
      steps.map((s, i) => `${i + 1}. ${s}`).join("\n") + "\n\nSwitch the mode above the chat to **Ask first** or **Auto** and send it again to run it.");
  }

  async function printersReply(c, run) {
    const [h2c, x2d] = printerList();
    await c.tool(run, "Bash", { command: "cat ~/.printwatch/status.json", description: "Read the print watcher's status" },
      statusJson(state, h2c.state, x2d.state), 500);
    const left = Math.max(1, Math.round((state.printers.h2cDone - nowS()) / 60));
    let h2cLine;
    if (h2c.state === "printing") {
      await c.tool(run, "Read", { file_path: "~/.printwatch/progress.json" },
        JSON.stringify({ H2C: { layer: 118, layers: 260, minutes_left: left } }, null, 2), 400);
      h2cLine = `**H2C**: still printing. It's on layer 118 of 260, about ${left} minutes to go (around ${hm(new Date(state.printers.h2cDone * 1000))}).`;
    } else {
      h2cLine = `**H2C**: done. It finished at ${h2c.still_since}.`;
    }
    const note = office().state === "in" ? "You're clocked in, so you'll get a notification when the H2C finishes."
      : "You're not clocked in, so print notifications are off.";
    return c.say(run, `${h2cLine}\n\n**X2D**: done. It stopped at ${x2d.still_since} and has been still since, so the plate is ready to come off.\n\n${note}`);
  }

  async function labelReply(c, run, text) {
    let words = ((/(?:says?|reads?|saying|with)\s+([\s\S]+)$/i.exec(text) || [])[1] || "").trim().replace(/^["“'‘]+|["”'’.]+$/g, "");
    if (!words) {
      const q = { question: "What should the label say?", header: "Label", multiSelect: false, options: [
        { label: "HOLOS", description: "The company name, centered" },
        { label: "BENCH 2", description: "For the second test bench" },
        { label: "DO NOT TOUCH", description: "For a print that's cooling" }] };
      const id = c.start("AskUserQuestion", { questions: [q] });
      const d = await c.ask(run, "AskUserQuestion", { questions: [q] });
      if (!d.allow || !d.answers || !d.answers[q.question]) {
        c.done(id, "The user skipped the question.", true);
        return c.say(run, "No problem, I won't print anything. Tell me what it should say whenever you're ready.");
      }
      words = String(d.answers[q.question]);
      c.done(id, `User has answered: "${q.question}"="${words}"`);
    }
    if (c.mode === "plan") {
      return planOnly(c, run, ["Load the print-label skill.", `Draw a preview of a 40 × 12 mm label that says **${words}**, and check it fits.`,
        "Print one copy on the D30 over Bluetooth."]);
    }
    await c.tool(run, "Skill", { skill: "print-label" }, "Launching skill: print-label", 400);
    const preview = labelPreview({ text: words, copies: 1, align: "center" });
    await c.tool(run, "Bash", { command: `uv run ~/.claude/skills/print-label/d30.py --preview /tmp/label.png -- ${quote(words)}`,
      description: "Draw a preview of the label" }, `Label: ${preview.summary}\nPreview: /tmp/label.png`, 1300);
    await c.tool(run, "Read", { file_path: "/tmp/label.png" }, "[image]", 300);
    const cmd = { command: `uv run ~/.claude/skills/print-label/d30.py -- ${quote(words)}`, description: "Print the label on the D30" };
    const rule = "Bash(uv run ~/.claude/skills/print-label/d30.py:*)";
    const id = c.start("Bash", cmd);
    if (c.needsOk("bash", rule)) {
      const d = await c.ask(run, "Bash", cmd, [rule]);
      if (!d.allow) {
        c.done(id, d.message, true);
        return c.say(run, d.message.startsWith("The user said no:")
          ? `OK, I didn't print it. You said: “${d.message.slice(18).trim()}”. The real hub would do that next; the demo stops here.`
          : "OK, I didn't print it. The preview is ready if you change your mind.");
      }
    }
    await c.wait(run, 2600);
    c.done(id, "Looking for the D30…\nConnected.\nPrinted 1 label.");
    return c.say(run, `Printed **${words}** on one 40 × 12 mm label, ready to peel off the D30.\n\n_This is the demo: no printer is connected, so nothing actually printed._`);
  }

  async function syncReply(c, run) {
    if (c.mode === "plan") {
      return planOnly(c, run, ["Load the sync-cable-test skill.", "Run the counted test: 60 pulses at 30 Hz from the sync board, about 5 seconds.",
        "Compare each camera's frame count with the pulses and report pass or fail per cable."]);
    }
    await c.tool(run, "Skill", { skill: "sync-cable-test" }, "Launching skill: sync-cable-test", 400);
    const cmd = { command: "uv run --directory ~/code/qa-ee-testbench/sync-cable-test cable_test.py",
      description: "Run the counted sync cable test (60 pulses at 30 Hz)" };
    const rule = "Bash(uv run --directory ~/code/qa-ee-testbench/sync-cable-test cable_test.py)";
    const id = c.start("Bash", cmd);
    if (c.needsOk("bash", rule)) {
      const d = await c.ask(run, "Bash", cmd, [rule]);
      if (!d.allow) { c.done(id, d.message, true); return c.say(run, "OK, I didn't run the test. Say the word when the cables are ready."); }
    }
    await c.wait(run, 5200);
    c.done(id, syncOutput());
    return c.say(run, "**Pass.** Both cameras caught all 60 pulses, with nothing missed or extra, and neither dropped off USB. The board LED is green.\n\n" +
      "| Camera | Frames | Missed | Extra | Result |\n|---|---|---|---|---|\n| #1 | 60 | 0 | 0 | PASS |\n| #2 | 60 | 0 | 0 | PASS |\n\n" +
      "_This is the demo: no bench hardware is connected, so these numbers are made up._");
  }

  async function calendarReply(c, run) {
    const at = (h, m) => { const d = new Date(); d.setHours(h, m, 0, 0); return d; };
    const tomorrow = at(24, 0) / 1000;
    const events = state.cal.events.filter((e) => !e.all_day && e.start_ts >= at(0, 0) / 1000 && e.start_ts < tomorrow)
      .map((e) => ({ summary: e.title, start: new Date(e.start_ts * 1000), mins: Math.round((e.end_ts - e.start_ts) / 60) }));
    const start = at(0, 0), end = at(23, 59);
    await c.tool(run, "mcp__claude_ai_Google_Calendar__list_events", { calendarId: "primary", timeMin: start.toISOString(), timeMax: end.toISOString() },
      JSON.stringify(events.map((e) => ({ summary: e.summary, start: e.start.toISOString(), end: new Date(e.start.getTime() + e.mins * 60000).toISOString() })), null, 2),
      900, "Today");
    const next = events.find((e) => e.start > new Date());
    return c.say(run, `${["Nothing", "One thing", "Two things", "Three things", "Four things"][events.length] || `${events.length} things`} today:\n\n` + events.map((e) => `- **${hm(e.start)}** ${e.summary} (${e.mins} min)`).join("\n") +
      (next ? `\n\nNext up is **${next.summary}** at ${hm(next.start)}.` : "\n\nThat's all of them done for today.") +
      "\n\n_This is the demo: these meetings are made up._");
  }

  async function clockReply(c, run, text) {
    const out = /clock me out/i.test(text);
    const m = /(\d{1,2}):(\d{2})(?:\s*([ap])\.?m\.?)?/i.exec(text);     // "8:30 AM", or "08:30" on a 24-hour clock
    let when = round5(new Date());
    if (m) when.setHours(m[3] ? (Number(m[1]) % 12) + (m[3].toLowerCase() === "p" ? 12 : 0) : Number(m[1]), Number(m[2]), 0, 0);
    const time = hm(when);
    if (out && !state.office.in) {
      return c.say(run, "You haven't clocked in today, so there's nothing to clock out of. Want me to clock you in first?");
    }
    if (c.mode === "plan") {
      return planOnly(c, run, [`Write today's ${out ? "clock-out" : "clock-in"} time, ${time}, on the hours sheet.`,
        `Update ~/.printwatch/office.json so print notifications turn ${out ? "off" : "on"}.`]);
    }
    await c.tool(run, "mcp__claude_ai_Google_Sheets__get_values", { range: "Hours!A:D" },
      '[["Date", "In", "Out", "Hours"], ["12/28", "8:35 AM", "5:10 PM", "8.6"]]', 900, "Hours sheet");
    const sheetInput = { range: out ? "Hours!C3:D3" : "Hours!A3:B3", values: [[out ? time : new Date().toLocaleDateString("en-US", { month: "numeric", day: "numeric" }), out ? "" : time]] };
    const sid = c.start("mcp__claude_ai_Google_Sheets__update_values", sheetInput, "Hours sheet: today's row");
    if (c.needsOk("bash")) {
      const d = await c.ask(run, "mcp__claude_ai_Google_Sheets__update_values", sheetInput);
      if (!d.allow) { c.done(sid, d.message, true); return c.say(run, "OK, I left the hours sheet and the print watcher as they were."); }
    }
    await c.wait(run, 1000);
    c.done(sid, "Updated 1 row.");
    const hhmm = `${two(when.getHours())}:${two(when.getMinutes())}`;
    const edit = { file_path: "~/.printwatch/office.json", old_string: out ? '"out": null' : '"in": null', new_string: out ? `"out": "${hhmm}"` : `"in": "${hhmm}"` };
    const eid = c.start("Edit", edit);
    if (c.needsOk("edit")) {
      const d = await c.ask(run, "Edit", edit);
      if (!d.allow) { c.done(eid, d.message, true); return c.say(run, `The hours sheet has ${time}, but I left the print watcher alone, so notifications stay ${out ? "on" : "off"}.`); }
    }
    await c.wait(run, 300);
    c.done(eid, "The file has been updated.");
    if (out) {
      state.office.out = time;
      save();
      const [ih, im] = ((/(\d+):(\d+)\s*([AP]M)/.exec(state.office.in)) || []).slice(1);
      const inD = new Date(); inD.setHours((Number(ih) % 12) + (/PM/.test(state.office.in) ? 12 : 0), Number(im), 0, 0);
      const mins = Math.max(0, Math.round((when - inD) / 60000));
      return c.say(run, `Clocked out at **${time}**: ${Math.floor(mins / 60)}h ${mins % 60}m today. The hours sheet has it, and print notifications are off until you clock in again.`);
    }
    state.office = { in: time, out: null };
    save();
    return c.say(run, `Clocked in at **${time}**. Today's row is on the hours sheet, and print notifications are on until you clock out.`);
  }

  /* ---------------- the hub's HTTP API, answered here */
  function route(method, path, body) {
    let m;
    if (path === "/api/health") {
      if (Date.now() < downUntil) return [503, { error: "restarting" }];
      return { app: "horus-hub", demo: true, boot: restarted ? BOOT + "-new" : BOOT };
    }
    if (path === "/api/restart" && method === "POST") { restarted = true; downUntil = Date.now() + 2200; return { ok: true, boot: BOOT }; }
    if (path === "/api/todos" && method === "GET") return { todos: state.todos };
    if (path === "/api/todos" && method === "POST") {
      const item = todoAdd(body.text, body.target);
      return item || [400, { error: "A to-do needs some text." }];
    }
    if (path === "/api/todos/clear-done" && method === "POST") {
      const before = state.todos.length;
      state.todos = state.todos.filter((t) => !t.done);
      save();
      return { cleared: before - state.todos.length };
    }
    if ((m = /^\/api\/todos\/([^/]+)$/.exec(path))) {
      const id = decodeURIComponent(m[1]);
      if (method === "DELETE") {
        const before = state.todos.length;
        state.todos = state.todos.filter((t) => t.id !== id);
        save();
        return state.todos.length < before ? { ok: true } : [404, { ok: false }];
      }
      const item = todoUpdate(id, body);
      return item || [404, { error: "No such to-do." }];
    }
    if (path === "/api/inbox") return inboxSnapshot();
    if (path === "/api/inbox/refresh" && method === "POST") return inboxRefresh();
    if (path === "/api/inbox/seen" && method === "POST") {
      if (body.all) Object.assign(state.inbox, { cleared: nowS(), dismissed: [] });
      else if (body.id) state.inbox.dismissed.push(String(body.id));
      save();
      return inboxSnapshot();
    }
    if (path === "/api/calendar") return calSnapshot();
    if (path === "/api/calendar/refresh" && method === "POST") {
      if (!calChecking) { calChecking = true; setTimeout(() => { calChecking = false; state.cal.checked = nowS(); save(); }, 1200); }
      return calSnapshot();
    }
    if (path === "/api/chats" && method === "GET") {
      const list = [...chats.values()].sort((a, b) => b.updated - a.updated).map((c) => c.meta());
      return { chats: list, modes: MODES };
    }
    if (path === "/api/chats" && method === "POST") {
      const t = nowS();
      const c = new Chat({ id: uid(), title: "New chat", created: t, updated: t, mode: NEW_MODE, model: MODEL, events: [] });
      chats.set(c.id, c);
      save();
      return c.meta();
    }
    if ((m = /^\/api\/chats\/([^/]+)$/.exec(path)) && method === "DELETE") {
      const c = chats.get(decodeURIComponent(m[1]));
      if (!c) return [404, { ok: false }];
      c.stop();
      for (const s of c.subs) s._close(4404);
      chats.delete(c.id);
      save();
      return { ok: true };
    }
    if (path === "/api/overview") {
      return { name: "", features: { hours: true, printers: true, label: true, bench: true }, office: office(),
        printers: printers(), links: LINKS };
    }
    if (path === "/api/label/preview" && method === "POST") return labelPreview(body);
    if (path === "/api/label/print" && method === "POST") {
      const p = labelPreview(body);
      if (p.empty) return { ok: false, message: "There is no text to print." };
      if (p.error) return { ok: false, message: `Cannot print: ${p.error}` };
      const n = Number(body.copies) || 1;
      return sleep(2400 + 300 * n).then(() => ({ ok: true, message: `Printed ${n} label${n > 1 ? "s" : ""}. (Demo: nothing was sent to a printer.)` }));
    }
    if (path === "/api/bench/sync-test" && method === "POST") {
      return sleep(5200).then(() => ({ code: 0, verdict: "Pass", output: syncOutput() }));
    }
    return [404, { error: "not found" }];
  }

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, opts = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith("/api/")) return realFetch(input, opts);
    let body = {};
    try { body = opts.body ? JSON.parse(opts.body) : {}; } catch { /* not JSON */ }
    await sleep(40 + Math.random() * 120);
    let out = await route((opts.method || "GET").toUpperCase(), url.pathname, body);
    let status = 200;
    if (Array.isArray(out)) [status, out] = out;
    return new Response(JSON.stringify(out), { status, headers: { "Content-Type": "application/json" } });
  };

  /* ---------------- the chat sockets, answered here */
  class DemoSocket {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.onopen = this.onmessage = this.onclose = this.onerror = null;
      const m = /\/ws\/chat\/([^/?#]+)/.exec(String(url));
      this.chat = m ? chats.get(decodeURIComponent(m[1])) : null;
      setTimeout(() => this._open(), 150);
    }
    _open() {
      if (this.readyState !== 0) return;
      const c = this.chat;
      if (!c || !chats.has(c.id)) { this._close(4404); return; }
      this.readyState = 1;
      c.subs.add(this);
      if (this.onopen) this.onopen({ type: "open" });
      this._deliver({ t: "hello", chat: c.meta(), events: [...c.events], live: c.live, pending: [...c.pending.keys()], modes: MODES });
    }
    _deliver(obj) {
      if (this.readyState !== 1) return;
      const data = JSON.stringify(obj);
      setTimeout(() => { if (this.readyState === 1 && this.onmessage) this.onmessage({ data }); }, 0);
    }
    _close(code) {
      if (this.readyState === 3) return;
      this.readyState = 3;
      if (this.chat) this.chat.subs.delete(this);
      setTimeout(() => { if (this.onclose) this.onclose({ code, reason: "", wasClean: true }); }, 0);
    }
    send(text) {
      if (this.readyState !== 1) throw new Error("The socket isn't open.");
      let msg;
      try { msg = JSON.parse(text); } catch { return; }
      const c = this.chat;
      if (!c || !msg) return;
      if (msg.op === "send") c.send(msg.text);
      else if (msg.op === "answer") c.answer(String(msg.id), { allow: !!msg.allow, always: !!msg.always, answers: msg.answers, message: msg.message || "" });
      else if (msg.op === "stop") c.stop();
      else if (msg.op === "mode" && MODES[msg.mode]) c.setMode(msg.mode);
    }
    close() { this._close(1000); }
    addEventListener() { /* app.js uses the on* handlers only */ }
    removeEventListener() {}
  }
  window.WebSocket = DemoSocket;

  /* printer pictures come from <img src="/api/printers/NAME/frame.jpg">, so draw them here instead */
  const srcProp = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
  Object.defineProperty(HTMLImageElement.prototype, "src", {
    ...srcProp,
    set(v) {
      const m = /\/api\/printers\/([^/]+)\/frame\.jpg/.exec(String(v));
      srcProp.set.call(this, m ? camFrame(decodeURIComponent(m[1])) : v);
    },
  });

  // no notification prompts from a demo
  try { delete window.Notification; } catch { /* leave it */ }

  /* ---------------- say on the page that it's a demo, and keep its links from going anywhere */
  const css = document.createElement("style");
  css.textContent = `
    .demo-chip { flex: none; font-size: 11px; letter-spacing: .12em; text-transform: uppercase; color: var(--accent);
      border: 1px solid var(--accent-line); background: var(--accent-soft); border-radius: 999px; padding: 2px 9px; }
    .demo-toast { position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%); z-index: 1000; max-width: 80vw;
      background: var(--surface); color: var(--ink); border: 1px solid var(--accent-line); border-radius: 10px;
      padding: 9px 14px; font-size: 13.5px; box-shadow: 0 8px 30px rgba(0,0,0,.4); transition: opacity .25s; }
    .demo-toast.gone { opacity: 0; }`;
  document.head.append(css);

  if (!VIDEO) {
    const chip = document.createElement("span");
    chip.className = "demo-chip";
    chip.textContent = "Demo";
    chip.title = "A demo of Horus Hub: nothing here is connected to Claude Code, the printers or the bench.";
    document.querySelector(".tools")?.prepend(chip);
    const foot = document.querySelector(".side-foot span");
    if (foot) foot.textContent = "Demo: nothing here is connected. Your chats stay in this browser.";
  }

  let toastTimer = null;
  function toast(text) {
    let t = document.querySelector(".demo-toast");
    if (!t) { t = document.createElement("div"); t.className = "demo-toast"; document.body.append(t); }
    t.textContent = text;
    t.classList.remove("gone");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add("gone"), 2600);
  }
  function inboxKind(a) {   // the group heading above an inbox item says whether it's mail or Slack
    for (let e = a.previousElementSibling; e; e = e.previousElementSibling) {
      if (e.classList.contains("ib-group")) return /^email/i.test(e.textContent.trim()) ? "the email in Gmail" : "the message in the Slack app";
    }
    return "it";
  }
  document.addEventListener("click", (e) => {
    const a = e.target.closest && e.target.closest('a[href="#demo"], a[href$="#demo"], a[href^="https://calendar.google.com"]');
    if (!a) return;
    e.preventDefault();
    const name = a.closest(".printer") ? `the ${a.closest(".printer").dataset.name} camera page`
      : a.classList.contains("cal-join") ? "the video call"
      : a.closest(".cal-ev") || a.href.includes("calendar.google.com") ? "Google Calendar"
      : a.classList.contains("ib-item") ? inboxKind(a)
      : a.textContent.trim();
    toast(`Demo: in the real hub this opens ${name}.`);
  }, true);

  load();
})();
