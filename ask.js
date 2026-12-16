/* MAMF Terminal: Ask (owner, 2026-12-11).
   A small window, bottom right, on every page and over every tool: type a question, get an answer the Worker's
   /terminal/ask route assembles from the five tools' own lookups (worker/terminal_block.js, the Ask block).
   Rules this file keeps:
   - The answer is model output over third-party data: it is rendered as TEXT only (textContent, never innerHTML).
     A [[ref]] token becomes a link only when the ref parses (MT.drivers.parseRef) AND the search index knows the
     record; anything else is dropped. No web address in an answer is ever made clickable.
   - Links open the record inside the Terminal (MT.router.go); the window stays open.
   - Nothing is stored: the conversation lives in memory and is wiped when the session ends or the person changes.
   - It does not exist until the Worker says Ask is on (GET /terminal/ask), and it is hidden and inert under the
     sign-in gate and the "someone else signed in" question (shell.js adds #mt-ask to the gate's inert list). */
(function () {
"use strict";
var MT = window.MT; if (!MT || !MT.drivers) return;
var DRV = MT.drivers;
var TOOL = {loanid: "LoanID", owner360: "Owner 360", topa: "TOPA Tracker", marketiq: "MarketIQ", mamfdeals: "MAMF Deals"};
var LOOKUP = {search_properties: "loanid", get_property: "loanid", owner360_search: "owner360", owner360_owner: "owner360", owner360_events: "owner360",
  topa_search: "topa", marketiq_search_listings: "marketiq", marketiq_sales: "marketiq", mamfdeals_search_sales: "mamfdeals"};
var EXAMPLES = ["Which DC buildings over 50 units have loans maturing in the next 12 months?",
  "Any TOPA offers of sale for 20 or more units in the last 60 days?",
  "Which owners have loans maturing in Montgomery County in the next 6 months?",
  "What is on the market in Baltimore under $3 million?"];
var MAXQ = 600;
/* bidi and zero-width controls never reach the screen (the Worker strips them from answers; this covers every other string) */
var BIDI = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
function plain(v, n) { return (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "").replace(BIDI, "").slice(0, n || 4000); }
var S = {on: false, open: false, busy: false, items: [], left: null, team: "ok", resets: null, seq: 0, who: "", resetT: 0};
var el = {};

function h(tag, attrs) {
  var e = document.createElement(tag), k;
  if (attrs) for (k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k) && attrs[k] != null) {
    if (k === "class") e.className = attrs[k]; else if (k === "text") e.textContent = attrs[k]; else if (k === "on") { for (var ev in attrs.on) e.addEventListener(ev, attrs.on[ev]); }
    else if (k === "dataset") { for (var d in attrs.dataset) if (attrs.dataset[d] != null) e.dataset[d] = attrs.dataset[d]; }
    else e.setAttribute(k, attrs[k]);
  }
  for (var i = 2; i < arguments.length; i++) { var c = arguments[i]; if (c == null || c === false) continue; e.appendChild(typeof c === "string" ? document.createTextNode(c) : c); }
  return e;
}
function ico(name, size) { return h("span", {class: "mt-ico mt-ico-" + name + (size ? " mt-ico--" + size : ""), "aria-hidden": "true"}); }
function me() { var u = MT.auth && MT.auth.user; return String(u && u.email || "").toLowerCase(); }
function timeOf(iso) { var d = new Date(iso); return isNaN(d) ? "" : d.toLocaleTimeString([], {hour: "numeric", minute: "2-digit"}); }

/* ---------------------------------------------------------------------------------------------- build */
function build() {
  if (el.root) return;
  el.btn = h("button", {class: "mt-ask-btn", type: "button", id: "mt-ask-btn", "aria-expanded": "false", "aria-controls": "mt-ask-panel", on: {click: toggle}}, ico("ask", 16), h("span", {text: "Ask"}));
  el.left = h("span", {class: "mt-ask-left"});
  el.clear = h("button", {class: "mt-btn mt-btn--quiet mt-btn--sm", type: "button", text: "Clear", on: {click: clearAll}});
  el.close = h("button", {class: "mt-btn mt-btn--quiet mt-btn--icon mt-btn--sm", type: "button", "aria-label": "Close Ask", title: "Close (Esc)", on: {click: function () { show(false, true); }}}, ico("close", 16));
  el.log = h("div", {class: "mt-ask-log", role: "log", "aria-live": "polite", "aria-relevant": "additions", "aria-label": "Questions and answers"});
  el.q = h("textarea", {class: "mt-ask-q", id: "mt-ask-q", rows: "2", maxlength: String(MAXQ), placeholder: "Ask about a building, an owner, a loan, a filing or a sale", "aria-label": "Your question"});
  el.send = h("button", {class: "mt-btn mt-btn--primary", type: "submit", text: "Ask"});
  el.form = h("form", {class: "mt-ask-form", on: {submit: function (e) { e.preventDefault(); ask(el.q.value); }}}, el.q, el.send);
  el.note = h("p", {class: "mt-ask-note", text: "An AI reads the five tools to answer, and it can be wrong. Open the record before you call."});
  el.panel = h("section", {class: "mt-ask-panel", id: "mt-ask-panel", role: "dialog", "aria-label": "Ask a question", tabindex: "-1", hidden: ""},
    h("header", {class: "mt-ask-head"}, h("h2", {class: "mt-ask-title", text: "Ask"}), el.left, el.clear, el.close), el.log, el.form, el.note);
  el.root = h("div", {id: "mt-ask", class: "mt-ask", hidden: ""}, el.panel, el.btn);
  el.q.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); ask(el.q.value); }   /* 229: an IME is still composing */
  });
  document.body.appendChild(el.root);
  /* Escape anywhere in Ask (the button included) closes the window; it never reaches the shell, which would go Back */
  el.root.addEventListener("keydown", function (e) { if (e.key === "Escape" && S.open) { e.stopPropagation(); e.preventDefault(); show(false, true); } });
  render();
}

/* ---------------------------------------------------------------------------------------------- state */
function available(on) {
  S.on = !!on;
  if (!el.root) { if (!S.on) return; build(); }
  el.root.hidden = !S.on;
  if (!S.on) show(false);
}
function reset() {   /* the session ended or the person changed: nothing of the last person stays */
  clearTimeout(S.resetT);
  S.seq++; S.items = []; S.busy = false; S.left = null; S.team = "ok"; S.resets = null; S.who = "";
  if (el.root) { el.q.value = ""; render(); available(false); }
}
function check() {
  var who = me(), seq = S.seq;
  if (!who) return;
  if (S.who && S.who !== who) reset();
  S.who = who; seq = S.seq;
  MT.api("/terminal/ask").then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }).then(function (j) {
    if (seq !== S.seq || me() !== who) return;
    if (j && j.on) { meter(j); available(true); } else available(false);
  });
}
function meter(j) {
  if (j && typeof j.you_left === "number") S.left = j.you_left;
  if (j && typeof j.team === "string") S.team = j.team;
  if (j && j.resets) S.resets = j.resets;
  if (!el.left) return;
  var out = S.left === 0 || S.team === "out", a = document.activeElement;
  el.left.textContent = S.left == null ? "" : S.left + " left today";
  if (out && (a === el.q || a === el.send)) try { el.panel.focus({preventScroll: true}); } catch (e) {}   /* a disabled control drops the focus to the page */
  el.q.disabled = out; el.send.disabled = out || S.busy;
  clearTimeout(S.resetT);
  if (out && S.resets) { var ms = Date.parse(S.resets) - Date.now(); if (ms > 0 && ms < 864e5) S.resetT = setTimeout(check, ms + 5000 + Math.random() * 60000); }   /* the questions are back: ask the Worker (free) */
  el.q.placeholder = out ? (S.team === "out" ? "The team's questions for today are used up" : "You have used today's questions") + (S.resets ? ". Back at " + timeOf(S.resets) : "")
    : "Ask about a building, an owner, a loan, a filing or a sale";
}
function show(open, refocus) {
  if (!el.root) return;
  S.open = !!open && S.on;
  el.panel.hidden = !S.open;
  el.btn.setAttribute("aria-expanded", S.open ? "true" : "false");
  el.root.classList.toggle("is-open", S.open);
  if (S.open) {
    render(); try { (el.q.disabled ? el.panel : el.q).focus({preventScroll: true}); } catch (e) {}
    if (el.q.disabled && S.resets && Date.now() >= Date.parse(S.resets)) check();
  }
  else if (refocus) try { el.btn.focus({preventScroll: true}); } catch (e) {}
}
function toggle() { show(!S.open, true); }
/* back to the question box, but only if the cursor is still inside Ask or nowhere: an answer that arrives while the
   person types in a tool, in the search box or in a dialog must not pull the cursor (and their typing) in here */
function focusBox() {
  var a = document.activeElement;
  if (!S.open || el.q.disabled || document.querySelector(".mt-dialog-backdrop")) return;
  if (a && a !== document.body && !el.root.contains(a)) return;
  try { el.q.focus({preventScroll: true}); } catch (e) {}
}
function clearAll() { S.seq++; S.items = []; S.busy = false; render(); focusBox(); }

/* ---------------------------------------------------------------------------------------------- asking */
function ask(text) {
  var q = String(text || "").replace(/\s+/g, " ").trim().slice(0, MAXQ);
  if (!q || S.busy || !S.on || el.q.disabled) return;
  var hist = [];
  S.items.filter(function (x) { return x.a && !x.error; }).slice(-2).forEach(function (x) { hist.push({role: "user", text: x.q}, {role: "assistant", text: x.a}); });
  var item = {q: q, pending: true}, seq = S.seq, who = me();
  S.items.push(item); S.busy = true; el.q.value = ""; render(); focusBox();   /* the clicked example or the Ask button may be gone or off by now */
  MT.api("/terminal/ask", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({q: q, history: hist})})
    .then(function (r) { return r.json().catch(function () { return null; }).then(function (j) { return {st: r.status, j: j, wait: r.headers.get("Retry-After")}; }); })
    .catch(function () { return {st: 0, j: null}; })
    .then(function (x) {
      if (seq !== S.seq || me() !== who) return;   /* cleared, signed out or someone else by now */
      var j = x.j || {};
      item.pending = false;
      if (x.st === 200 && j.ok && typeof j.answer === "string") { item.a = plain(j.answer, 4000); item.steps = Array.isArray(j.steps) ? j.steps : []; }
      else {
        item.error = true;
        if (x.st === 429 && j.scope === "you") item.a = "You have used today's questions." + (j.resets ? " They come back at " + timeOf(j.resets) + "." : "");
        else if (x.st === 429 && j.scope === "team") item.a = "The team's questions for today are used up." + (j.resets ? " They come back at " + timeOf(j.resets) + "." : "");
        else if (x.st === 429) item.a = "That was too many questions at once. Try again in a minute.";
        else if (x.st === 401) item.a = "Your sign-in ended before the answer came back.";
        else if (x.st === 0) item.a = "The question did not reach the server. Check the connection and try again.";
        else item.a = "Ask could not answer just now. Try again in a moment.";
      }
      meter(j);
      S.busy = false;
      known(item).then(function () { if (seq === S.seq) { render(); focusBox(); } });
    });
}
/* which of the answer's refs the index knows (and what it calls them): only those become links */
function refsIn(text) {
  var out = [], m, rx = /\[\[([^\]\s]{1,160})\]\]/g;
  while ((m = rx.exec(String(text || "")))) if (out.indexOf(m[1]) < 0 && DRV.parseRef(m[1])) out.push(m[1]);
  return out.slice(0, 40);
}
function known(item) {
  item.refs = {};
  var refs = item.error ? [] : refsIn(item.a);
  if (!refs.length || !MT.app || typeof MT.app.call !== "function") return Promise.resolve();
  return Promise.race([MT.app.call("label", {refs: refs}), new Promise(function (res) { setTimeout(function () { res(null); }, 4000); })]).then(function (r) {
    /* the index answers {ref, missing: true} for a record it does not hold: that one stays plain text */
    /* answers come in the order asked: a renamed Owner 360 id answers under its new ref, and its token is still the old one */
    ((r && r.ok && r.items) || []).forEach(function (it, i) { var want = refs[i]; if (it && !it.missing && typeof want === "string") item.refs[want] = plain(it.title, 200); });
  }).catch(function () {});
}

/* ---------------------------------------------------------------------------------------------- drawing */
function refLink(ref, title) {
  var p = DRV.parseRef(ref), rt = {v: "rec", r: ref};
  var a = h("a", {class: "mt-ask-ref", href: MT.router.href(rt), title: title ? "Open " + title : "Open the record", "aria-label": "Open " + (title || "the record") + ", from " + (TOOL[p.tool] || "the tool"), dataset: {tool: p.tool, ref: ref}}, "Open");
  a.addEventListener("click", function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault(); MT.router.go(rt);
  });
  return a;
}
/* one line of an answer: text, with each known [[ref]] as a link and every other token removed */
function inline(parent, text, refs) {
  var rx = /\[\[([^\]]{0,160})\]\]/g, last = 0, m;
  while ((m = rx.exec(text))) {
    var before = text.slice(last, m.index);
    last = rx.lastIndex;
    if (Object.prototype.hasOwnProperty.call(refs, m[1])) { parent.appendChild(document.createTextNode(before.trimEnd() + " ")); parent.appendChild(refLink(m[1], refs[m[1]])); }
    else parent.appendChild(document.createTextNode(before.trimEnd()));
  }
  parent.appendChild(document.createTextNode(text.slice(last)));
}
function stepsLine(steps) {
  var parts = [];
  (steps || []).slice(0, 6).forEach(function (s) {
    var tool = TOOL[LOOKUP[s && s.tool]]; if (!tool) return;
    var a = (s && s.args) || {}, bits = [];
    Object.keys(a).slice(0, 8).forEach(function (k) {
      if (k === "limit" || k === "properties_limit" || k === "sort") return;
      var v = a[k], name = plain(k, 40).replace(/_/g, " ");
      if (Array.isArray(v)) v = v.filter(function (x) { return typeof x === "string"; }).map(function (x) { return plain(x, 40); }).join(" / ");
      if (v === true) bits.push(name); else if (v !== false && plain(v, 40) !== "") bits.push(name + " " + plain(v, 40));
    });
    parts.push(tool + (bits.length ? " (" + bits.join(", ") + ")" : ""));
  });
  return parts.length ? "Looked in " + parts.join("; ") + "." : "";
}
function drawItem(item) {
  var box = h("div", {class: "mt-ask-item" + (item.error ? " is-error" : "")}, h("p", {class: "mt-ask-question", text: item.q}));
  if (item.pending) { box.appendChild(h("p", {class: "mt-ask-wait"}, h("span", {class: "mt-spin", "aria-hidden": "true"}), "Looking it up in the tools")); return box; }
  var ans = h("div", {class: "mt-ask-answer"}), ul = null;
  String(item.a || "").split("\n").forEach(function (raw) {
    var line = raw.trimEnd();
    if (!line.trim()) { ul = null; return; }
    var bullet = /^\s*[-•*]\s+/.exec(line);
    if (bullet) { if (!ul) { ul = h("ul", {class: "mt-ask-list"}); ans.appendChild(ul); } var li = h("li"); inline(li, line.slice(bullet[0].length), item.refs || {}); ul.appendChild(li); }
    else { ul = null; var p = h("p"); inline(p, line, item.refs || {}); ans.appendChild(p); }
  });
  box.appendChild(ans);
  var sl = item.error ? "" : stepsLine(item.steps);
  if (sl) box.appendChild(h("p", {class: "mt-ask-steps", text: sl}));
  return box;
}
function render() {
  if (!el.log) return;
  while (el.log.firstChild) el.log.removeChild(el.log.firstChild);
  if (!S.items.length) {
    var empty = h("div", {class: "mt-ask-empty"}, h("p", {text: "Ask in plain words. The answer comes from LoanID, Owner 360, TOPA Tracker, MarketIQ and MAMF Deals, with a link to each record it names."}), h("p", {class: "mt-ask-eg", text: "For example"}));
    EXAMPLES.forEach(function (q) { empty.appendChild(h("button", {class: "mt-ask-example", type: "button", text: q, on: {click: function () { ask(q); }}})); });
    el.log.appendChild(empty);
  } else S.items.forEach(function (it, i) { var n = drawItem(it); if (i < S.items.length - 1) n.setAttribute("aria-live", "off"); var st = it.pending ? "asked" : "answered"; if (it.drawn !== st) { it.drawn = st; n.classList.add("is-fresh"); } el.log.appendChild(n); });   /* only the newest is read out */
  el.clear.hidden = !S.items.length;
  meter(null);
  el.log.scrollTop = el.log.scrollHeight;
}

/* ---------------------------------------------------------------------------------------------- wiring */
MT.on("auth", function (e) {
  if (!e) return;
  if (e.type === "signin" || e.type === "renew") check();
  else if (e.type === "ending" || e.type === "signout" || (e.type === "401" && !e.expiry)) reset();
});
if (MT.auth && MT.auth.state && MT.auth.state() === "signed-in") check();
MT.ask = {open: function () { show(true); }, close: function () { show(false); }, _state: function () { return {on: S.on, open: S.open, busy: S.busy, items: S.items.length, left: S.left, team: S.team}; }};
})();
