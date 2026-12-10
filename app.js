/* MAMF Terminal native pages: Today, Search, Building and Owner records, Watchlist (global MT.app).
 *
 * Data: app.worker.js (a Web Worker) loads the cross-site index (tools/INDEX_FORMAT.md), caches it in IndexedDB
 * "mt_cache" per user and file sha, builds the search index and assembles every page as plain data. This file turns
 * that data into DOM. Every string that comes from data is inserted as TEXT (text nodes, textContent, attributes set
 * with setAttribute), never as HTML. No inline event handlers. Outside links get rel="noopener".
 *
 * Looks: design/DESIGN.md and site/app.css (class names are the design system's). Shell contract: SPEC.md "Shell API".
 */
(function () {
"use strict";
var MT = window.MT;
if (!MT || !MT.views) return;
var DRV = MT.drivers || window.MT_DRIVERS;
var NM = window.MTNames || {addr: function (s) { return s; }, shortAddr: function (s) { return s; }, deeds: function (l) { return l; }};
/* a stored label (it may predate the display rules) as the pages print it */
function dispAddr(s) { return NM.shortAddr(s) || s || ""; }

/* ============================================================================================ helpers */
var TOOL_NAME = {loanid: "LoanID", owner360: "Owner 360", topa: "TOPA Tracker", marketiq: "MarketIQ", mamfdeals: "MAMF Deals"};
var MARKET = {dc: "Washington, DC", montgomery: "Montgomery County", princegeorges: "Prince George’s County", baltimore: "Baltimore City", hampton: "Hampton Roads"};
var TIER = {hot: "Hot", warm: "Warm", watch: "Watch tier", cold: "Cold"};
var SCORE_TITLE = "LoanID’s 0-100 score for how soon to call: hot 70 and up, warm 50-69, watch 30-49, cold under 30";
var O360_TITLE = "Owner 360’s 0-100 score for why to call this owner now (loans, contracts and hold period across the portfolio)";
var IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || "");
function $(id) { return document.getElementById(id); }
function now() { return Date.now(); }
function perf() { return performance.now(); }

/* h(tag, attrs, children...): every string child becomes a text node */
/* own keys only (Object.keys): a polluted Object.prototype never becomes an attribute (browser review finding 5) */
function h(tag, a) {
  var el = document.createElement(tag);
  if (a) Object.keys(a).forEach(function (k) {
    var v = a[k];
    if (v == null || v === false) return;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k === "on") Object.keys(v).forEach(function (ev) { el.addEventListener(ev, v[ev]); });
    else if (k === "dataset") Object.keys(v).forEach(function (dk) { if (v[dk] != null) el.dataset[dk] = v[dk]; });
    else if (k === "style") el.setAttribute("style", v);
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, String(v));
  });
  for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);
  return el;
}
function add(el, c) {
  if (c == null || c === false) return;
  if (Array.isArray(c)) { c.forEach(function (x) { add(el, x); }); return; }
  if (typeof c === "string" || typeof c === "number") { el.appendChild(document.createTextNode(String(c))); return; }
  el.appendChild(c);
}
function ico(name, size, extra) { return h("span", {class: "mt-ico" + (size ? " mt-ico--" + size : "") + " mt-ico-" + name + (extra ? " " + extra : ""), "aria-hidden": "true"}); }
function clear(el) { while (el && el.firstChild) el.removeChild(el.firstChild); return el; }
function isDate(s) { return typeof s === "string" && /^\d{4}-\d{2}-\d{2}/.test(s); }
function mdy(s) { if (!isDate(s)) return null; return (+s.slice(5, 7)) + "/" + (+s.slice(8, 10)) + "/" + s.slice(0, 4); }
function money(v) {
  if (v == null || !isFinite(v)) return null;
  var a = Math.abs(v), sg = v < 0 ? "−" : "";
  if (a >= 1e9) return sg + "$" + (a / 1e9).toFixed(2) + "B";
  if (a >= 1e6) return sg + "$" + (a / 1e6).toFixed(1) + "M";
  if (a >= 1e3) return sg + "$" + Math.round(a / 1e3) + "K";
  return sg + "$" + Math.round(a);
}
function pct(v) { return v == null || !isFinite(v) ? null : (+v).toFixed(2) + "%"; }
function int(v) { return v == null || !isFinite(v) ? null : Math.round(v).toLocaleString("en-US"); }
function units(n) { return n == null ? "" : int(n) + (n === 1 ? " unit" : " units"); }
function none(text) { return h("span", {class: "mt-none"}, text || "–"); }
function orNone(v, text) { return v == null || v === "" ? none(text) : v; }
function etToday() {
  if (App.todayOverride) return App.todayOverride;
  try { return new Intl.DateTimeFormat("en-CA", {timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit"}).format(new Date()); }
  catch (e) { return new Date().toISOString().slice(0, 10); }
}
/* the America/New_York calendar day of a timestamp (ms), as YYYY-MM-DD: "Viewed today", "Added", "since" (finding 9) */
function etDateOfTs(ts) {
  var d = new Date(ts); if (isNaN(d)) return null;
  try { return new Intl.DateTimeFormat("en-CA", {timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit"}).format(d); }
  catch (e) { return d.toISOString().slice(0, 10); }
}
function addDaysStr(s, n) { return new Date(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) + n * 864e5).toISOString().slice(0, 10); }
function dayDiff(a, b) { if (!isDate(a) || !isDate(b)) return null; return Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 864e5); }
function inDays(d) {
  if (d == null) return "";
  if (d === 0) return "Today";
  var a = Math.abs(d), w;
  if (a <= 365) w = a + (a === 1 ? " day" : " days");
  else if (a < 730) w = Math.round(a / 30.44) + " months";
  else w = Math.round(a / 365.25) + " years";
  return d > 0 ? "In " + w : w + " ago";
}
function typing(el) { el = el || document.activeElement; return !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable); }
function plainClick(e) { return e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey; }
function href(rt) { return MT.router.href(rt); }
/* an in-app link: a real href (new tab works), plain clicks route in place */
function link(rt, text, cls, extra) {
  var a = h("a", Object.assign({class: cls || null, href: href(rt)}, extra || {}), text);
  a.addEventListener("click", function (e) { if (!plainClick(e)) return; e.preventDefault(); go(rt); });
  return a;
}
function go(rt) { MT.router.go(rt); }
/* per-user keys mt_<what>:<email>. `email` names the owner explicitly (the watchlist keeps the email it was loaded
   for, so nothing of one person is ever saved under another's key); otherwise the signed-in user. */
function me() { return MT.auth.user ? String(MT.auth.user.email || "").trim().toLowerCase() : ""; }
function store(k, email) { var e = email != null ? email : me(); return "mt_" + k + ":" + (e || "anon"); }
function lsGet(k, d, email) { try { var v = localStorage.getItem(store(k, email)); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
function lsSet(k, v, email) { if (email === "") return; try { localStorage.setItem(store(k, email), JSON.stringify(v)); } catch (e) {} }
function toast(t, o) { if (MT.toast) MT.toast(t, o); }

/* matched letters in search rows: <mark> around the start of each word a query word begins (as text, never HTML) */
function marked(text, qwords) {
  var f = document.createDocumentFragment(), s = String(text || ""), re = /[A-Za-z0-9’']+/g, m, last = 0;
  while ((m = re.exec(s))) {
    var w = m[0].toLowerCase().replace(/[’']/g, ""), best = 0;
    for (var i = 0; i < qwords.length; i++) if (qwords[i] && w.indexOf(qwords[i]) === 0 && qwords[i].length > best) best = qwords[i].length;
    if (!best) continue;
    if (m.index > last) f.appendChild(document.createTextNode(s.slice(last, m.index)));
    var len = w.length === m[0].length ? best : m[0].length;
    f.appendChild(h("mark", null, s.slice(m.index, m.index + len)));
    last = m.index + len;
  }
  if (last < s.length) f.appendChild(document.createTextNode(s.slice(last)));
  return f;
}
function qwords(q) { return String(q || "").toLowerCase().replace(/[’']/g, "").split(/[^a-z0-9]+/).filter(Boolean); }

var App = MT.app = {
  ready: false, tools: [], files: {}, manifest: null, empty: false, pendingSwap: false, todayOverride: null,
  stats: {search: [], load: [], swaps: 0, detail: []}, trail: [], scrollMemo: {}, restoreNext: null, worker: null, version: "app-1"
};

/* ============================================================================================ worker client */
var W = {
  w: null, seq: 0, pend: {},
  start: function () {
    if (W.w) return;
    W.w = new Worker("app.worker.js");
    W.w.onmessage = function (e) {
      var m = e.data || {};
      if (m.id && W.pend[m.id]) { var p = W.pend[m.id]; delete W.pend[m.id]; p(m); return; }
      if (m.ev) Data.event(m);
    };
    W.w.onerror = function (e) { console.error("worker", e.message || e); };
  },
  call: function (op, args) {
    W.start();
    var id = ++W.seq;
    return new Promise(function (res) { W.pend[id] = res; W.w.postMessage(Object.assign({op: op, id: id}, args || {})); });
  }
};
App.call = W.call;
App.sync = function () { return Data.sync(false); };
App.swapNow = function () { return Swap.now(); };

/* ============================================================================================ data lifecycle */
var Data = {
  user: null, timer: null, focusAt: 0, waiters: [],
  shelf: function () { var v = +localStorage.getItem("miq_shelf"); return v > 0 ? v : 180; },
  epoch: 0,
  start: function (user) {
    Data.user = user;
    var ep = ++Data.epoch;
    App.ready = false; App.tools = []; App.files = {}; App.empty = false;
    var t0 = perf();
    W.call("init", {email: user.email, api: MT.API, token: MT.auth.token(), shelf: Data.shelf(), today: App.todayOverride}).then(function (r) {
      if (ep !== Data.epoch) return;   /* signed out (or someone else signed in) before the cache answered */
      App.stats.load.push({kind: r.source === "cache" ? "warm-cache" : "cold-start", initMs: Math.round(perf() - t0), readMs: r.readMs, jsonMs: r.jsonMs, buildMs: r.buildMs, perFile: r.perFile, at: now()});
      if (r.source === "cache") { App.ready = true; Data.loaded("cache", t0); }
      return Data.sync(true, t0);
    });
    Watch.load();
    Data.schedule();
  },
  stop: function () {
    Data.epoch++; Data.user = null;
    clearTimeout(Data.timer); Data.timer = null;
    App.ready = false; App.tools = []; App.files = {}; App.manifest = null; App.pendingSwap = false;
    W.call("reset");
    Watch.reset();
    Views.resetAll();
  },
  schedule: function () {
    clearTimeout(Data.timer);
    var ms = 5 * 60e3 + Math.round((Math.random() - 0.5) * 60e3);   /* every 5 minutes, +-30 s jitter */
    Data.timer = setTimeout(function () { Data.sync(false).then(Data.schedule, Data.schedule); }, ms);
  },
  /* nothing goes to the Worker in the last 2 minutes of a sign-in (the shell has paused the tools too) */
  paused: function () { var p = MT.auth.phase && MT.auth.phase(); return p === "hold" || p === "expired"; },
  sync: function (load, t0) {
    t0 = t0 || perf();
    if (Data.paused()) return Promise.resolve({ok: false, paused: true});
    return W.call("sync", {load: !!load}).then(function (r) {
      App.stats.load.push({kind: "manifest", ok: !!r.ok, changed: !!r.changed, at: now(), ms: Math.round(perf() - t0)});
      if (!r.ok) {
        if (r.status === 401) return r;
        if (!App.ready) Views.refresh();
        return r;
      }
      App.manifest = {behind: r.behind || {}};
      if (r.files && !Object.keys(r.files).length && !App.ready) { App.empty = true; Views.refresh(); }
      if (r.changed && r.swapped) { App.ready = true; Data.loaded("network", t0, r); }
      else if (r.changed && r.pending) { App.pendingSwap = true; Swap.try(); }
      return r;
    });
  },
  loaded: function (how, t0, r) {
    var ms = Math.round(perf() - t0);
    App.stats.load.push({kind: how, readyMs: ms, fetchMs: r && r.fetchMs, parseMs: r && r.parseMs, fromNet: r && r.fromNet, fromIdb: r && r.fromIdb, at: now()});
    W.call("state").then(function (s) { App.files = s.files; App.tools = s.tools; App.state = s; Views.refresh(); Data.waiters.splice(0).forEach(function (f) { f(); }); });
  },
  event: function (m) {
    if (m.ev === "progress") { App.tools = m.tools; Views.progress(); Search.refresh(); }
    else if (m.ev === "auth401") { MT.auth.check({tries: 2}); }
    else if (m.ev === "swapped" && !m.progressive) { App.swaps = (App.swaps || 0) + 1; }
  },
  syncNow: function () { return Data.sync(false); },
  whenReady: function () { return App.ready ? Promise.resolve() : new Promise(function (r) { Data.waiters.push(r); }); }
};

/* new index files are swapped in between keystrokes, never while the user is pointing at a search result */
var Swap = {
  t: null,
  busy: function () {
    if (Search.open && (Search.kbd || perf() - Search.lastKey < 900)) return true;
    if (document.querySelector(".mt-menu:not([hidden]).mt-app-menu, .mt-pop:not([hidden])")) return true;
    return false;
  },
  try: function () {
    clearTimeout(Swap.t);
    if (!App.pendingSwap) return Promise.resolve(false);
    if (Swap.busy()) { Swap.t = setTimeout(Swap.try, 700); return Promise.resolve(false); }
    return Swap.now();
  },
  now: function () {
    if (!App.pendingSwap) return Promise.resolve(false);
    App.pendingSwap = false;
    return W.call("swap").then(function (r) {
      if (!r.swapped) return false;
      App.stats.swaps++;
      return W.call("state").then(function (s) {
        App.files = s.files; App.tools = s.tools; App.state = s;
        Views.refresh({keepScroll: true});
        Search.refresh();
        return true;
      });
    });
  }
};

/* ============================================================================================ tool-mode freshness
   The top bar's date in tool mode is the framed tool's own (shell.js Ctx.asOf, read by each driver from what the tool
   loaded). The index's dates belong to the Terminal's own pages and are never shown there as the tool's. */

/* ============================================================================================ watchlist store */
/* The list belongs to ONE person: Watch.email is set when it is loaded and every queued operation carries its owner's
   email. An operation is only ever sent with that person's own token, and only while that person is signed in here,
   so nothing queued by one person can reach another's server list (browser review finding 2). */
var Watch = {
  items: new Map(), loaded: false, queue: [], flushing: false, listeners: [], retryT: null, email: "", epoch: 0,
  key: function () { return "watchq"; },
  reset: function () { Watch.epoch++; Watch.items = new Map(); Watch.loaded = false; Watch.queue = []; Watch.email = ""; Watch.flushing = false; clearTimeout(Watch.retryT); },
  load: function () {
    var email = Watch.email = me(), ep = ++Watch.epoch;
    if (!email) return Promise.resolve();
    /* the saved queue is this person's (its key is theirs); an operation stamped for someone else is dropped */
    Watch.queue = (lsGet("watchq", [], email) || []).filter(function (op) { return op && (!op.email || op.email === email); }).map(function (op) { op.email = email; return op; });
    (lsGet("watch", [], email) || []).forEach(function (it) { Watch.items.set(it.ref, it); });
    Watch.applyQueue();
    Watch.emit();
    return MT.api("/terminal/watch", {headers: {Accept: "application/json"}}).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      if (ep !== Watch.epoch || me() !== email) return;   /* the session ended or someone else signed in meanwhile */
      if (!j || !j.ok) return;
      Watch.items = new Map();
      (j.items || []).forEach(function (it) { if (it && it.ref) Watch.items.set(it.ref, {ref: it.ref, label: it.label || "", kind: it.kind || "", addr: it.addr || "", at: it.at || 0}); });
      Watch.applyQueue();
      Watch.loaded = true;
      Watch.save();
      Watch.emit();
      Watch.flush();
    }).catch(function () { if (ep === Watch.epoch) Watch.retry(); });
  },
  same: function (email) { return !!email && me() === email; },
  applyQueue: function () {
    Watch.queue.forEach(function (op) { if (op.op === "add") Watch.items.set(op.item.ref, op.item); else Watch.items.delete(op.ref); });
  },
  save: function () { if (!Watch.email) return; lsSet("watch", Array.from(Watch.items.values()), Watch.email); lsSet("watchq", Watch.queue, Watch.email); },
  emit: function () { Watch.listeners.forEach(function (f) { try { f(); } catch (e) { console.error(e); } }); Views.watchChanged(); },
  on: function (f) { Watch.listeners.push(f); },
  has: function (ref) { return !!ref && Watch.items.has(ref); },
  any: function (refs) { return (refs || []).some(function (r) { return Watch.items.has(r); }); },
  list: function () { return Array.from(Watch.items.values()).sort(function (a, b) { return (b.at || 0) - (a.at || 0); }); },
  /* only for the person the list was loaded for, while they are the one signed in */
  mine: function () { return !!Watch.email && Watch.same(Watch.email); },
  add: function (item, quiet) {
    if (!item || !item.ref || !Watch.mine()) return;
    var it = {ref: item.ref, label: String(item.label || "").slice(0, 200), kind: item.kind || "building", addr: String(item.addr || "").slice(0, 200), at: item.keepAt && item.at ? item.at : now()};
    Watch.items.set(it.ref, it);
    Watch.queue = Watch.queue.filter(function (q) { return (q.item ? q.item.ref : q.ref) !== it.ref; });
    Watch.queue.push({op: "add", item: it, email: Watch.email});
    Watch.save(); Watch.emit(); Watch.flush();
    if (!quiet) toast("Watching " + (dispAddr(it.label) || "this building") + ".");
  },
  addMany: function (items) {
    if (!Watch.mine()) return;
    items.forEach(function (it) { Watch.items.set(it.ref, Object.assign({at: now()}, it)); Watch.queue.push({op: "add", item: Object.assign({at: now()}, it), email: Watch.email}); });
    Watch.save(); Watch.emit(); Watch.flush();
  },
  remove: function (ref, quiet) {
    var it = Watch.items.get(ref); if (!it || !Watch.mine()) return;
    Watch.items.delete(ref);
    Watch.queue = Watch.queue.filter(function (q) { return (q.item ? q.item.ref : q.ref) !== ref; });
    Watch.queue.push({op: "del", ref: ref, email: Watch.email});
    Watch.save(); Watch.emit(); Watch.flush();
    if (!quiet) toast("Removed " + (dispAddr(it.label) || "the building") + " from your watchlist.", {action: {label: "Undo", run: function () { Watch.add(it, true); }}});
  },
  toggle: function (item) { if (Watch.has(item.ref)) Watch.remove(item.ref); else Watch.add(item); },
  /* the worker found saved items that belong under their building's ref (or repeat a building): store them so, quietly */
  rekey: function (list) {
    var n = 0;
    (list || []).forEach(function (x) {
      if (!Watch.items.has(x.from)) return;
      if (x.to && !Watch.items.has(x.to.ref)) { Watch.add(Object.assign({keepAt: true}, x.to), true); n++; }
      Watch.remove(x.from, true); n++;
    });
    return n;
  },
  retry: function () { clearTimeout(Watch.retryT); Watch.retryT = setTimeout(Watch.flush, 30000); },
  /* one request: the leading run of adds (or of removals) of the queue, as `email` with `token` */
  send: function (ops, token, keepalive) {
    var hd = {"Content-Type": "application/json", Authorization: "Bearer " + token}, body;
    if (ops[0].op === "add") body = JSON.stringify({items: ops.map(function (x) { return {ref: x.item.ref, label: x.item.label, kind: x.item.kind, addr: x.item.addr}; })});
    else body = JSON.stringify({refs: ops.map(function (x) { return x.ref; })});
    return fetch(MT.API + "/terminal/watch", {method: ops[0].op === "add" ? "POST" : "DELETE", headers: hd, body: body, keepalive: !!keepalive, cache: "no-store"});
  },
  run: function (q) { var same = []; for (var i = 0; i < q.length && same.length < 50 && q[i].op === q[0].op; i++) same.push(q[i]); return same; },
  /* the queue survives a reload or a lost connection; it is replayed in order, as its owner only */
  flush: function () {
    var email = Watch.email, tok = MT.auth.token();
    if (Watch.flushing || !Watch.queue.length || !tok || !email || !Watch.same(email) || Data.paused()) { if (Watch.queue.length && Watch.mine()) Watch.retry(); return Promise.resolve(); }
    Watch.queue = Watch.queue.filter(function (op) { return op.email === email; });
    if (!Watch.queue.length) { Watch.save(); return Promise.resolve(); }
    Watch.flushing = true;
    var ep = Watch.epoch, same = Watch.run(Watch.queue);
    return Watch.send(same, tok).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (ep !== Watch.epoch) return;   /* the session ended meanwhile: that person's state is gone from here */
        Watch.flushing = false;
        if (r.status === 401) { MT.auth.check({tries: 2}); return; }
        if (r.ok || r.status === 409 || r.status === 400) {
          Watch.queue = Watch.queue.slice(same.length);
          if (r.status === 409 && j && j.refused) {
            j.refused.forEach(function (ref) { Watch.items.delete(ref); });
            toast("Your watchlist is full (" + (j.max || 500) + " buildings). Remove some to add more.", {tone: "error"});
            Watch.emit();
          }
          Watch.save();
          if (Watch.queue.length) return Watch.flush();
          return;
        }
        Watch.retry();
      });
    }, function () { if (ep !== Watch.epoch) return; Watch.flushing = false; Watch.retry(); });
  },
  /* the session is ending (sign-out, or someone else signing in): last chance to send this person's queue with this
     person's token, without waiting (keepalive); whatever does not go stays in their own saved queue */
  ending: function (email, token) {
    if (!email || email !== Watch.email || !token) return;
    var q = Watch.queue.filter(function (op) { return op.email === email; });
    Watch.save();
    var next = function () {
      if (!q.length) return;
      var same = Watch.run(q); q = q.slice(same.length);
      Watch.send(same, token, true).then(next, function () {});
    };
    try { next(); } catch (e) {}
  }
};
window.addEventListener("online", function () { Watch.flush(); });
App.watch = Watch;

/* ============================================================================================ seen (Today), recent, viewed */
var Seen = {
  map: null, firstVisit: false,
  get: function () { if (!Seen.map) Seen.map = Object.assign(Object.create(null), lsGet("seen", {}) || {}); return Seen.map; },
  /* the first visit ever: everything already there counts as seen, except what happened in the last 7 days, so bold
     means something from the start */
  baseline: function (m) {
    if (lsGet("seenInit", null)) return;
    var keys = [], from = addDaysStr(m.today, -7);
    m.groups.forEach(function (g) { g.items.forEach(function (it) { var recent = isDate(it.date) && it.date >= from && it.date <= m.today && g.kind !== "lid_maturity" && g.kind !== "o360_event"; if (!recent) keys.push(it.key); }); });
    Seen.set(keys, true);
    lsSet("seenInit", now());
    Seen.firstVisit = true;
  },
  is: function (k) { return !!Seen.get()[k]; },
  set: function (keys, on) {
    var m = Seen.get();
    keys.forEach(function (k) { if (on) m[k] = now(); else delete m[k]; });
    var ks = Object.keys(m);
    if (ks.length > 4000) ks.sort(function (a, b) { return m[a] - m[b]; }).slice(0, ks.length - 3000).forEach(function (k) { delete m[k]; });
    lsSet("seen", m);
  },
  reset: function () { Seen.map = null; }
};
var Recent = {
  searches: function () { return lsGet("recent", []) || []; },
  addSearch: function (q) { q = String(q || "").trim(); if (!q) return; var l = Recent.searches().filter(function (x) { return x.toLowerCase() !== q.toLowerCase(); }); l.unshift(q); lsSet("recent", l.slice(0, 8)); },
  dropSearch: function (q) { lsSet("recent", Recent.searches().filter(function (x) { return x !== q; })); },
  viewed: function () { return lsGet("viewed", []) || []; },
  addViewed: function (v) { var l = Recent.viewed().filter(function (x) { return x.ref !== v.ref; }); v.at = now(); l.unshift(v); lsSet("viewed", l.slice(0, 8)); }
};

/* ============================================================================================ popup menus */
var Menu = {
  el: null, owner: null,
  open: function (btn, items) {
    Menu.close();
    var m = h("div", {class: "mt-menu mt-app-menu", role: "menu"});
    items.forEach(function (it) {
      if (it === "-") { m.appendChild(h("div", {class: "mt-menu-sep", role: "separator"})); return; }
      var b = h("button", {class: "mt-menu-item", type: "button", role: "menuitem", tabindex: "-1"}, it.icon ? ico(it.icon) : null, it.label, it.key ? h("span", {class: "mt-menu-item-end"}, it.key) : null);
      b.addEventListener("click", function (e) { e.stopPropagation(); Menu.close(); it.run(); });
      m.appendChild(b);
    });
    document.body.appendChild(m);
    var r = btn.getBoundingClientRect(), mw = 240;
    m.style.position = "fixed";
    m.style.top = Math.min(r.bottom + 4, window.innerHeight - m.offsetHeight - 8) + "px";
    m.style.left = Math.max(8, Math.min(r.right - mw, window.innerWidth - mw - 8)) + "px";
    m.style.minWidth = mw + "px";
    Menu.el = m; Menu.owner = btn;
    btn.setAttribute("aria-expanded", "true");
    var first = m.querySelector(".mt-menu-item"); if (first) first.focus();
    m.addEventListener("keydown", function (e) {
      var its = Array.prototype.slice.call(m.querySelectorAll(".mt-menu-item")), i = its.indexOf(document.activeElement);
      if (e.key === "ArrowDown") { e.preventDefault(); its[(i + 1) % its.length].focus(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); its[(i - 1 + its.length) % its.length].focus(); }
      else if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); e.stopPropagation(); var o = Menu.owner; Menu.close(); if (o) o.focus(); }
    });
  },
  close: function () {
    if (Menu.el) { Menu.el.remove(); Menu.el = null; }
    if (Menu.owner) { Menu.owner.setAttribute("aria-expanded", "false"); Menu.owner = null; }
  }
};
document.addEventListener("mousedown", function (e) { if (Menu.el && !Menu.el.contains(e.target) && e.target !== Menu.owner && !(Menu.owner && Menu.owner.contains(e.target))) Menu.close(); }, true);

/* ============================================================================================ opening tools */
function openInTool(ref, opt) {
  opt = opt || {};
  var pr = DRV.parseRef(ref); if (!pr) return;
  var t = Object.assign({}, pr.target);
  if (opt.addr && pr.tool === "loanid") t.addr = opt.addr;
  var from = opt.fromLabel ? {label: opt.fromLabel, route: MT.router.current(), scroll: $("mt-view") ? $("mt-view").scrollTop : 0} : null;
  var name = TOOL_NAME[pr.tool];
  return MT.frames.open(pr.tool, t, {from: from}).then(function (res) {
    App.lastOpen = res;
    if (!res) return res;
    if (res.ok && pr.target.view === "comps") toast("Opened the Sales Comps list in " + name + ". It has no page for a single comp.");
    else if (res.ok && res.how === "reload") toast(name + " was reloaded to show it.");
    else if (res.ok && res.how === "address") toast("Found by address in " + name + ": this record's id is not in " + name + "'s current data, and one record there has the address.");
    else if (res.how === "busy") toast("Kept your unsaved form in " + name + ". Save it, then open the record again.");
    else if (res.how === "newtab") toast(res.ok ? "Opened " + name + " in a new tab." : "The browser blocked the new tab for " + name + ".", res.ok ? null : {tone: "error"});
    else if (res.how === "off") { /* the shell says so */ }
    else if (!res.ok && res.how !== "superseded") toast("Couldn’t open that record in " + name + "." + (res.note ? " " + res.note.replace(/\.?$/, ".") : ""), {tone: "error"});
    return res;
  });
}
App.openInTool = openInTool;

/* ============================================================================================ roving lists and tables */
/* one tab stop per list: Tab enters at the current row, J/K or the arrows move, Enter opens. Never selected on load. */
function roving(container, rowSel, opt) {
  opt = opt || {};
  var rows = function () { return Array.prototype.slice.call(container.querySelectorAll(rowSel)).filter(function (r) { return r.offsetParent !== null; }); };
  var setCur = function (r, focus, mark) {
    rows().forEach(function (x) {
      x.setAttribute("tabindex", x === r ? "0" : "-1");
      if (mark) x.classList.toggle(opt.activeClass || "is-active", x === r);
      Array.prototype.forEach.call(x.querySelectorAll("a, button"), function (b) { b.setAttribute("tabindex", x === r && opt.innerTab ? "0" : "-1"); });
    });
    if (focus && r) r.focus({preventScroll: false});
  };
  /* (re)number the rows: one tab stop, the first row; called again after the rows are re-rendered */
  var init = function () { Array.prototype.slice.call(container.querySelectorAll(rowSel)).forEach(function (x, i) { x.setAttribute("tabindex", i === 0 ? "0" : "-1"); Array.prototype.forEach.call(x.querySelectorAll("a, button"), function (b) { b.setAttribute("tabindex", "-1"); }); }); };
  init();
  container.addEventListener("keydown", function (e) {
    var r = e.target.closest && e.target.closest(rowSel); if (!r || !container.contains(r) || e.target !== r) return;
    var l = rows(), i = l.indexOf(r), k = e.key;
    if ((k === "ArrowDown" || k === "j" || k === "J") && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      if (i < l.length - 1) setCur(l[i + 1], true, true); else if (opt.onEdge) opt.onEdge(1, r); return;
    }
    if ((k === "ArrowUp" || k === "k" || k === "K") && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      if (i > 0) setCur(l[i - 1], true, true); else if (opt.onEdge) opt.onEdge(-1, r); return;
    }
    if (k === "Home") { e.preventDefault(); setCur(l[0], true, true); return; }
    if (k === "End") { e.preventDefault(); setCur(l[l.length - 1], true, true); return; }
    if (k === "Enter") { e.preventDefault(); if (opt.open) opt.open(r, e); return; }
    if (opt.keys && opt.keys(e, r)) e.preventDefault();
  });
  container.addEventListener("focusin", function (e) { var r = e.target.closest && e.target.closest(rowSel); if (r && e.target === r) rows().forEach(function (x) { x.setAttribute("tabindex", x === r ? "0" : "-1"); }); });
  container.addEventListener("focusout", function (e) { if (!container.contains(e.relatedTarget)) rows().forEach(function (x) { x.classList.remove(opt.activeClass || "is-active"); }); });
  return {init: init, focusFirst: function () { var l = rows(); if (l[0]) setCur(l[0], true, true); }, focusLast: function () { var l = rows(); if (l.length) setCur(l[l.length - 1], true, true); }};
}

/* sortable table: cols [{key, label, num, cls, title, sort (row -> value), cell (row -> node|string)}] */
function table(cols, rows, opt) {
  opt = opt || {};
  var state = {key: opt.sortKey || null, dir: opt.sortDir || "desc"};
  var tb = h("tbody"), thr = h("tr"), wrap = h("div", {class: "mt-table-wrap"}), tbl = h("table", {class: "mt-table" + (opt.cls ? " " + opt.cls : "")});
  if (opt.label) tbl.setAttribute("aria-label", opt.label);
  cols.forEach(function (c) {
    var th = h("th", {class: [c.num ? "is-num" : "", c.cls || ""].join(" ").trim() || null, scope: "col"});
    if (c.sort) {
      var b = h("button", {class: "mt-th-sort", type: "button", title: c.title || null}, c.label);
      b.addEventListener("click", function () {
        if (state.key === c.key) state.dir = state.dir === "asc" ? "desc" : "asc"; else { state.key = c.key; state.dir = c.num ? "desc" : "asc"; if (c.firstDir) state.dir = c.firstDir; }
        render();
      });
      th.appendChild(b);
    } else if (c.sr) th.appendChild(h("span", {class: "mt-sr"}, c.label)); else th.appendChild(document.createTextNode(c.label));
    th.dataset.key = c.key;
    thr.appendChild(th);
  });
  tbl.appendChild(h("thead", null, thr)); tbl.appendChild(tb); wrap.appendChild(tbl);
  /* the keyboard handler goes on the tbody ONCE; a re-render (a sort click) only renumbers the rows (finding 8) */
  var rv = opt.open ? roving(tb, "tr", {activeClass: "is-selected", open: function (tr) { opt.open(tr._row); }, keys: opt.keys ? function (e, tr) { return opt.keys(e, tr._row, tr); } : null}) : null;
  function render() {
    Array.prototype.forEach.call(thr.children, function (th) { if (th.dataset.key === state.key) th.setAttribute("aria-sort", state.dir === "asc" ? "ascending" : "descending"); else th.removeAttribute("aria-sort"); });
    var list = rows.slice();
    var c = cols.filter(function (x) { return x.key === state.key; })[0];
    if (c && c.sort) list.sort(function (a, b) {
      var x = c.sort(a), y = c.sort(b);
      if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1;
      var r = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
      return state.dir === "asc" ? r : -r;
    });
    clear(tb);
    list.forEach(function (r) {
      var tr = h("tr", {class: opt.open ? "is-link" : null});
      tr._row = r;
      cols.forEach(function (c2) {
        var v = c2.cell ? c2.cell(r) : r[c2.key];
        tr.appendChild(h("td", {class: [c2.num ? "is-num" : "", c2.tdCls || c2.cls || ""].join(" ").trim() || null}, (v == null || v === "") && !c2.blank ? none() : v));
      });
      if (opt.open) tr.addEventListener("click", function (e) { if (e.target.closest("button, a[data-own], .mt-note-cell, input")) return; var a = e.target.closest("a"); if (a && !plainClick(e)) return; e.preventDefault(); opt.open(r, e); });
      if (opt.rowHook) opt.rowHook(tr, r);
      tb.appendChild(tr);
    });
    if (rv) rv.init();
  }
  render();
  wrap._render = render;
  return wrap;
}

/* ============================================================================================ SEARCH (top bar) */
var Search = {
  open: false, q: "", res: null, active: -1, kbd: false, lastKey: 0, qid: 0, t0: 0, rows: [], pending: null,
  input: null, panel: null, box: null,
  wire: function () {
    var q = Search.input = $("mt-q"), p = Search.panel = $("mt-search-panel"), box = Search.box = $("mt-search");
    if (!q || !p) return;
    if (IS_MAC && $("mt-kbd")) $("mt-kbd").textContent = "⌘K";
    q.setAttribute("role", "combobox"); q.setAttribute("aria-expanded", "false"); q.setAttribute("aria-autocomplete", "list");
    p.setAttribute("aria-label", "Search results");
    q.addEventListener("input", function (e) {
      Search.lastKey = perf(); Search.t0 = perf(); Search.kbd = false; Search.active = -1;
      var v = q.value;
      if (App.pendingSwap) { Swap.now().then(function () { Search.run(v, Search.t0); }); return; }   /* between keystrokes */
      Search.run(v, Search.t0);
    });
    q.addEventListener("focus", function () { Search.show(); if (!q.value.trim()) Search.renderEmpty(); else if (Search.res) Search.render(Search.res); });
    q.addEventListener("blur", function () { setTimeout(function () { if (document.activeElement !== q && !p.contains(document.activeElement)) Search.hide(); }, 120); });
    q.addEventListener("keydown", Search.key);
    p.addEventListener("mousedown", function (e) { if (!e.target.closest("button")) e.preventDefault(); });
    MT.on("search", function (e) { if (e.type === "clear") { Search.q = ""; Search.res = null; Search.renderEmpty(); } });
  },
  show: function () { if (Search.open) return; Search.open = true; Search.panel.hidden = false; Search.box.classList.add("is-open"); Search.input.setAttribute("aria-expanded", "true"); },
  hide: function () {
    if (!Search.open) return;
    Search.open = false; Search.kbd = false; Search.active = -1;
    Search.panel.hidden = true; Search.box.classList.remove("is-open"); Search.input.setAttribute("aria-expanded", "false"); Search.input.removeAttribute("aria-activedescendant");
  },
  run: function (v, t0) {
    var id = ++Search.qid;
    Search.q = v;
    if (!v.trim()) { Search.res = null; Search.renderEmpty(); return; }
    W.call("search", {q: v}).then(function (r) {
      if (id !== Search.qid) return;   /* a newer keystroke already asked */
      Search.res = r;
      if (document.activeElement === Search.input || Search.open) { Search.show(); Search.render(r); }
      var ms = perf() - (t0 || perf());
      if (t0 && r.groups && !r.loading) App.stats.search.push({q: v, ms: Math.round(ms * 10) / 10, worker: r.ms, n: r.n});
      if (App.stats.search.length > 2000) App.stats.search.splice(0, 1000);
      if (!r.n && !r.loading && App.ready) W.call("suggest", {q: v}).then(function (s) { if (id === Search.qid) Search.renderNone(r, s); });
    });
  },
  refresh: function () { if (Search.q.trim() && Search.open) Search.run(Search.q, 0); },
  key: function (e) {
    var rows = Search.rows, n = rows.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); if (!Search.open) { Search.show(); if (Search.res) Search.render(Search.res); else Search.renderEmpty(); return; }
      if (!n) return;
      Search.kbd = true;
      Search.setActive(e.key === "ArrowDown" ? (Search.active + 1) % n : (Search.active <= 0 ? n - 1 : Search.active - 1));
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (Search.active >= 0 && rows[Search.active]) { rows[Search.active]._open(e); return; }
      var v = Search.input.value.trim();
      if (v) { Recent.addSearch(v); Search.hide(); Search.input.blur(); go({v: "search", q: Search.res && Search.res.corrected && Search.res.q.trim() === v ? Search.res.corrected : v}); }
      return;
    }
    if (e.key === "Escape") {
      if (Search.open && Search.input.value) { e.preventDefault(); e.stopPropagation(); Search.hide(); return; }
      if (Search.open) { Search.hide(); }
      return;
    }
    if ((e.key === "w" || e.key === "W") && Search.kbd && Search.active >= 0 && rows[Search.active] && rows[Search.active]._watch && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault(); rows[Search.active]._watch(); return;
    }
    if (e.key.length === 1) Search.kbd = false;
  },
  setActive: function (i) {
    Search.active = i;
    Search.rows.forEach(function (r, k) { var on = k === i; r.classList.toggle("is-active", on); r.setAttribute("aria-selected", on ? "true" : "false"); });
    var r = Search.rows[i];
    if (r) { Search.input.setAttribute("aria-activedescendant", r.id); r.scrollIntoView({block: "nearest"}); }
    else Search.input.removeAttribute("aria-activedescendant");
  },
  foot: function (watch, end) {
    var k = function (t, lab) { return h("kbd", {class: "mt-kbd", "aria-label": lab || null}, t); };
    return h("div", {class: "mt-sp-foot"},
      h("span", null, h("kbd", {class: "mt-kbd", "aria-label": "Up"}, ico("arrow-up", 12)), h("kbd", {class: "mt-kbd", "aria-label": "Down"}, ico("arrow-down", 12)), " to move"),
      h("span", null, k("Enter"), " to open"),
      watch ? h("span", null, k("W"), " to watch") : null,
      h("span", null, k("Esc"), " to close"),
      end ? h("span", {class: "mt-sp-foot-end"}, end) : null);
  },
  row: function (r, q, i) {
    var icon = {b: "building", o: "owner", p: "phone", l: "marketiq", s: r.tool === "mamfdeals" ? "mamfdeals" : r.tool === "topa" ? "topa" : "marketiq", f: "topa"}[r.kind] || "building";
    var el = h("div", {class: "mt-sp-row", role: "option", id: "mt-opt-" + i, "aria-selected": "false", dataset: {ref: r.ref}},
      ico(icon),
      h("span", {class: "mt-sp-main"}, h("span", {class: "mt-sp-title", title: r.title}, marked(r.title, q)), r.sub ? h("span", {class: "mt-sp-sub"}, marked(r.sub, q)) : null),
      h("span", {class: "mt-sp-units"}, r.unitsWord || ""),
      h("span", {class: "mt-sp-src"}, r.src || ""));
    var wref = r.watchRef || r.ref;
    var item = {ref: wref, label: r.watchLabel || r.title, kind: "building", addr: r.watchAddr || r.title};
    if (r.kind !== "o" && r.kind !== "p") {
      var on = Watch.has(wref);
      var star = h("button", {class: "mt-sp-watch", type: "button", tabindex: "-1", "aria-pressed": on ? "true" : "false", "aria-label": (on ? "Stop watching " : "Watch ") + r.title, title: (on ? "Stop watching" : "Watch") + "  (W)"}, ico(on ? "star-on" : "star", 16));
      el._watch = function () {
        Watch.toggle(item);
        var on2 = Watch.has(wref);
        star.setAttribute("aria-pressed", on2 ? "true" : "false"); star.setAttribute("aria-label", (on2 ? "Stop watching " : "Watch ") + r.title);
        star.title = (on2 ? "Stop watching" : "Watch") + "  (W)"; clear(star).appendChild(ico(on2 ? "star-on" : "star", 16));
      };
      star.addEventListener("click", function (e) { e.stopPropagation(); el._watch(); });
      el.appendChild(star);
    }
    el._open = function (e) {
      var v = Search.input.value;
      Recent.addSearch(v);
      Search.hide(); Search.input.blur();
      App.openedFrom = {q: v, ref: r.ref};
      Search.input.value = ""; Search.q = ""; Search.res = null; var clr = $("mt-search-clear"); if (clr) clr.hidden = true;
      go({v: "rec", r: r.ref});
    };
    el.addEventListener("click", function (e) { if (e.target.closest("button")) return; el._open(e); });
    return el;
  },
  render: function (r) {
    var p = Search.panel, q = qwords(Search.q), scroll = h("div", {class: "mt-search-scroll"}), rows = [], i = 0;
    if (r.loading && !r.groups.length) {
      ["Buildings", "Owners", "People", "Listings", "Sales", "Filings"].forEach(function (g) {
        scroll.appendChild(h("div", {class: "mt-sp-group", role: "group", "aria-label": g}, h("div", {class: "mt-sp-head"}, g), h("div", {class: "mt-sp-loading"}, h("span", {class: "mt-spin", "aria-hidden": "true"}), "Loading the index")));
      });
    }
    if (r.corrected) scroll.appendChild(h("p", {class: "mt-sp-fixed"}, "No matches for “" + Search.q.trim() + "”. Showing results for “", h("strong", null, r.corrected), "”."));
    var anyLoading = !App.ready;
    r.groups.forEach(function (g) {
      if (g.loading && g.loading.length) anyLoading = true;
      var grp = h("div", {class: "mt-sp-group", role: "group", "aria-label": g.label}, h("div", {class: "mt-sp-head"}, g.label, g.total ? h("span", {class: "mt-sp-count"}, int(g.total)) : null));
      g.rows.forEach(function (row) { var el = Search.row(row, q, i++); rows.push(el); grp.appendChild(el); });
      if (g.total > g.rows.length) {
        var more = link({v: "search", q: r.corrected || Search.q, t: g.key}, "Show all " + int(g.total) + " " + g.label.toLowerCase(), "mt-sp-more");
        more.addEventListener("click", function () { Recent.addSearch(Search.input.value); Search.hide(); });
        grp.appendChild(more);
      }
      if (g.loading && g.loading.length) grp.appendChild(h("div", {class: "mt-sp-loading"}, h("span", {class: "mt-spin", "aria-hidden": "true"}), "Searching " + g.loading.join(" and ")));
      scroll.appendChild(grp);
    });
    if (!r.groups.length && !r.loading) { Search.renderNone(r, null); return; }
    Search.rows = rows;
    clear(p).appendChild(scroll);
    p.appendChild(Search.foot(true, !App.ready ? "Loading the index" : anyLoading ? "Still searching some tools" : "Searched all five tools"));
    if (Search.active >= rows.length) Search.active = -1;
    if (Search.active >= 0) Search.setActive(Search.active);
    App.lastRender = {q: r.q, at: perf(), rows: rows.length};
  },
  renderNone: function (r, s) {
    var p = Search.panel, scroll = h("div", {class: "mt-search-scroll"}), v = Search.q.trim();
    var acts = h("div", {class: "mt-sp-empty-acts"});
    if (s && s.only) acts.appendChild(Search.fixBtn(h("span", null, ico("search"), "Search “" + s.only + "” only"), s.only));
    if (s && s.mean) { acts.appendChild(h("span", {class: "mt-muted"}, "Did you mean")); acts.appendChild(Search.fixBtn(s.mean.label, s.mean.q)); }
    scroll.appendChild(h("div", {class: "mt-sp-empty"}, h("p", null, "No matches for “" + v + "”."), h("p", null, "Try part of the street name, an owner or lender name, a person, or the last 4 digits of a phone number."), acts.childNodes.length ? acts : null));
    Search.appendRecent(scroll);
    scroll.appendChild(h("p", {class: "mt-foot-prov mt-sp-cover"}, "Search covers Washington, DC, Montgomery County, Prince George’s County, Baltimore City and Hampton Roads, plus every sale and listing in MAMF Deals and MarketIQ."));
    Search.rows = Array.prototype.slice.call(scroll.querySelectorAll(".mt-sp-row"));
    Search.rows.forEach(function (el, i) { el.id = "mt-opt-" + i; });
    clear(p).appendChild(scroll);
    p.appendChild(Search.foot(false));
    App.lastRender = {q: v, at: perf(), rows: 0, none: true};
  },
  fixBtn: function (label, q) {
    var b = h("button", {class: "mt-btn mt-btn--sm", type: "button"}, label);
    b.addEventListener("click", function () { Search.input.value = q; Search.input.focus(); Search.run(q, perf()); });
    return b;
  },
  renderEmpty: function () {
    var p = Search.panel; if (!p) return;
    var scroll = h("div", {class: "mt-search-scroll"});
    Search.appendRecent(scroll);
    if (!scroll.childNodes.length) scroll.appendChild(h("div", {class: "mt-sp-empty"}, h("p", null, "Search buildings, owners, people, phone numbers, emails, lenders, brokers, listings, sales and TOPA filings across the five tools.")));
    Search.rows = Array.prototype.slice.call(scroll.querySelectorAll(".mt-sp-row"));
    Search.rows.forEach(function (el, i) { el.id = "mt-opt-" + i; });
    clear(p).appendChild(scroll);
    p.appendChild(Search.foot(false, App.ready ? null : "Loading the index"));
  },
  appendRecent: function (scroll) {
    var rs = Recent.searches();
    if (rs.length) {
      var g = h("div", {class: "mt-sp-group", role: "group", "aria-label": "Recent searches"}, h("div", {class: "mt-sp-head"}, "Recent searches"));
      rs.slice(0, 5).forEach(function (s) {
        var x = h("button", {class: "mt-sp-recent-x", type: "button", tabindex: "-1", "aria-label": "Remove “" + s + "” from recent searches"}, ico("close", 16));
        var row = h("div", {class: "mt-sp-row", role: "option"}, ico("search", 16), h("span", {class: "mt-sp-main"}, h("span", {class: "mt-sp-title"}, s)), x);
        row._open = function () { Search.input.value = s; Search.input.focus(); Search.run(s, perf()); };
        row.addEventListener("click", function (e) { if (e.target.closest("button")) return; row._open(); });
        x.addEventListener("click", function (e) { e.stopPropagation(); Recent.dropSearch(s); row.remove(); });
        g.appendChild(row);
      });
      scroll.appendChild(g);
    }
    var vs = Recent.viewed();
    if (vs.length) {
      var g2 = h("div", {class: "mt-sp-group", role: "group", "aria-label": "Recently viewed"}, h("div", {class: "mt-sp-head"}, "Recently viewed"));
      vs.slice(0, 4).forEach(function (v) {
        var vd = etDateOfTs(v.at), dd = dayDiff(vd, etToday());
        var when = dd === 0 ? "Viewed today" : dd === 1 ? "Viewed yesterday" : "Viewed " + mdy(vd);
        var row = h("div", {class: "mt-sp-row", role: "option"}, ico(v.kind === "owner" ? "owner" : "building"),
          h("span", {class: "mt-sp-main"}, h("span", {class: "mt-sp-title"}, v.title || ""), v.sub ? h("span", {class: "mt-sp-sub"}, String(v.sub).replace(/ \d{5}(-\d{4})?$/, "")) : null),
          h("span", {class: "mt-sp-units"}, v.units != null ? units(v.units) : ""), h("span", {class: "mt-sp-src"}, when));
        row._open = function () { Search.hide(); Search.input.blur(); go({v: "rec", r: v.ref}); };
        row.addEventListener("click", row._open);
        g2.appendChild(row);
      });
      scroll.appendChild(g2);
    }
  }
};
App.search = Search;

/* ============================================================================================ VIEWS */
var Views = {
  impl: {}, cur: null, params: null,
  register: function (name, impl) {
    Views.impl[name] = impl;
    MT.views.register(name, {
      mount: function (el) { impl.el = el; if (impl.mount) impl.mount(el); },
      show: function (params) {
        var prev = Views.cur;
        if (prev && prev !== name || (prev === name && JSON.stringify(Views.params) !== JSON.stringify(params))) Views.saveScroll();
        Views.cur = name; Views.params = params;
        App.trail.push({v: name, params: Object.assign({}, params), title: null});
        if (App.trail.length > 30) App.trail.shift();
        impl.show(params || {});
      },
      /* the scroll was saved on "beforeview", while the page was still shown; here #mt-view has already lost it */
      hide: function () { if (impl.hide) impl.hide(); if (Views.cur === name) Views.cur = null; }
    });
  },
  key: function (p) { return JSON.stringify([p && p.v, p && p.r, p && p.q, p && p.t]); },
  saveScroll: function () { var v = $("mt-view"); if (v && Views.params) App.scrollMemo[Views.key(Views.params)] = v.scrollTop; },
  restore: function (params) {
    var v = $("mt-view"); if (!v) return;
    var k = Views.key(params);
    if (App.restoreNext && App.scrollMemo[k] != null) {
      var top = App.scrollMemo[k];
      v.scrollTop = top; App.wantScroll = {k: k, top: top, at: now()};
      /* the record's sticky header turns compact once scrolled, and the browser's scroll anchoring then moves the page by
         the height it lost: set the position again once that has settled */
      var again = function () { if (Views.key(Views.params || {}) === k && Math.abs(v.scrollTop - top) > 2 && v.scrollHeight - v.clientHeight >= top) v.scrollTop = top; };
      requestAnimationFrame(function () { requestAnimationFrame(again); });
      setTimeout(again, 250);
    }
    else { v.scrollTop = 0; App.wantScroll = null; }
    App.restoreNext = null;
  },
  /* content that arrives after the page (live detail) may make room for the remembered scroll only then */
  reRestore: function (params) {
    var w = App.wantScroll, v = $("mt-view");
    if (!w || !v || w.k !== Views.key(params) || now() - w.at > 8000) return;
    if (v.scrollTop < w.top) v.scrollTop = w.top;
    App.wantScroll = null;
  },
  refresh: function (o) {
    o = o || {};
    var i = Views.cur && Views.impl[Views.cur]; if (!i) return;
    var v = $("mt-view"), st = v ? v.scrollTop : 0;
    if (i.refresh) i.refresh(o); else i.show(Views.params || {});
    if (o.keepScroll && v) v.scrollTop = st;
    Rail.count();
  },
  progress: function () { var i = Views.cur && Views.impl[Views.cur]; if (i && i.progress) i.progress(); },
  watchChanged: function () { var i = Views.cur && Views.impl[Views.cur]; if (i && i.watchChanged) i.watchChanged(); Rail.count(); },
  resetAll: function () { Object.keys(Views.impl).forEach(function (k) { var i = Views.impl[k]; if (i.reset) i.reset(); }); }
};
window.addEventListener("popstate", function () { App.restoreNext = true; });
MT.on("back", function (b) { App.restoreNext = true; if (b && b.route && b.scroll != null) App.scrollMemo[Views.key(b.route)] = b.scroll; });
/* the shell is about to hide this page (another page or a tool): remember where it was scrolled */
MT.on("beforeview", function (e) { if (Views.params && Views.cur && e && e.scroll != null) App.scrollMemo[Views.key(Views.params)] = e.scroll; });

/* "previous page" for back links */
function backTo(cur) {
  for (var i = App.trail.length - 2; i >= 0; i--) {
    var t = App.trail[i];
    if (t.v === cur.v && (t.params.r || "") === (cur.r || "")) continue;
    if (t.v === "home") continue;
    return t;
  }
  return null;
}
function backLink(params) {
  var b = backTo(params), label, rt;
  var of = App.openedFrom;
  if (of && of.ref === params.r && of.q) { label = "Results for \u201c" + of.q + "\u201d"; rt = {v: "search", q: of.q}; }
  else if (!b) { label = "Today"; rt = {v: "today"}; }
  else {
    rt = {v: b.v, r: b.params.r, q: b.params.q, t: b.params.t};
    label = b.v === "search" ? "Results for “" + (b.params.q || "") + "”" : b.v === "watch" ? "Watchlist" : b.v === "rec" ? (b.title || "Back") : "Today";
  }
  var a = link(rt, [ico("arrow-left", 14), label], "mt-back");
  a.addEventListener("click", function (e) { if (plainClick(e)) App.restoreNext = true; }, true);
  return a;
}
function setTrailTitle(t) { var l = App.trail[App.trail.length - 1]; if (l) l.title = t; }

/* layout-shaped skeleton after 1 s of waiting, never a page spinner */
function skeleton(el, kind, title, params) {
  clear(el);
  var t = setTimeout(function () {
    if (!el.isConnected || el.dataset.loaded === "1") return;
    clear(el);
    if (kind === "rec") {
      var facts = h("div", {class: "mt-facts"});
      /* the same .mt-facts row as the page, with the facts a LoanID building has, so nothing jumps when it fills */
      ["Units", "LoanID priority", "Loan balance", "Maturity", "Owner", "Last sale"].forEach(function (l, i) { facts.appendChild(h("div", {class: "mt-fact"}, h("span", {class: "mt-fact-label"}, l), h("span", {class: "mt-skel mt-skel--value mt-skel--w" + [1, 2, 2, 2, 4, 2][i]}), h("span", {class: "mt-skel mt-skel--note"}))); });
      var sec = function (name, from, n) {
        var s = h("section", {class: "mt-section" + (name === "Who to call" ? " mt-section--first" : "")}, h("div", {class: "mt-section-head"}, h("h2", {class: "mt-section-title"}, name), h("div", {class: "mt-section-end"}, h("span", {class: "mt-prov"}, "Loading from " + from))));
        for (var i = 0; i < n; i++) s.appendChild(h("div", {class: "mt-skel-row"}, h("span", {class: "mt-skel", style: "width:140px"}), h("span", {class: "mt-skel", style: "width:" + (160 + i * 20) + "px"})));
        return s;
      };
      el.appendChild(h("div", {class: "mt-record", "aria-busy": "true"},
        h("header", {class: "mt-rec-head"}, h("div", {class: "mt-rec-head-main"}, params ? backLink(params) : h("span", {class: "mt-back"}, ico("arrow-left", 14), "Back"), title ? h("h1", {class: "mt-h1"}, title) : h("span", {class: "mt-skel mt-skel--title"}), h("p", {class: "mt-rec-also"}, h("span", {class: "mt-skel mt-skel--line"})))),
        facts, sec("Who to call", "the five tools", 3), sec("Loan and priority", "LoanID", 3), sec("Owner", "Owner 360", 2)));
    } else {
      var p = h("div", {class: "mt-page", "aria-busy": "true"}, h("div", {class: "mt-page-head"}, h("div", {class: "mt-page-head-main"}, h("h1", {class: "mt-h1"}, title || ""), h("span", {class: "mt-skel", style: "width:280px;margin-top:10px"}))));
      for (var g = 0; g < 3; g++) { p.appendChild(h("div", {class: "mt-skel-row"}, h("span", {class: "mt-skel", style: "width:220px"}))); for (var r = 0; r < 4; r++) p.appendChild(h("div", {class: "mt-skel-row"}, h("span", {class: "mt-skel", style: "width:200px"}), h("span", {class: "mt-skel", style: "width:260px"}), h("span", {class: "mt-skel", style: "width:90px"}))); }
      el.appendChild(p);
    }
  }, 1000);
  el.dataset.loaded = "0";
  return t;
}
function emptyIndex(el, what) {
  clear(el).appendChild(h("div", {class: "mt-page"}, h("div", {class: "mt-page-head"}, h("div", {class: "mt-page-head-main"}, h("h1", {class: "mt-h1"}, what))),
    h("div", {class: "mt-empty-page"}, h("h2", {class: "mt-h2"}, "The cross-tool index hasn’t been published yet"),
      h("p", null, "Search, Today and building pages need it. Each tool still works on its own from the left."))));
}

/* ---------------------------------------------------------------------------------------------- Today */
var Today = {
  el: null, model: null, filter: "all", open: {}, showAll: {},
  mount: function (el) { Today.el = el; },
  show: function () {
    if (!App.ready) { if (App.empty) return emptyIndex(Today.el, "Today"); skeleton(Today.el, "page", "Today"); return; }
    W.call("today", {today: etToday()}).then(function (m) { if (m && m.groups) Seen.baseline(m); Today.model = m; Today.render(); Views.restore(Views.params); });
  },
  refresh: function () { Today.show(); },
  progress: function () {},
  watchChanged: function () { if (Today.model) Today.render(true); },
  reset: function () { Today.model = null; Seen.reset(); var c = document.querySelector('#mt-rail [data-view="today"] .mt-rail-count'); if (c) c.remove(); },
  watched: function (it) { return Watch.any(it.watchRefs); },
  counts: function () {
    var m = Today.model, n = {all: 0, unseen: 0, watch: 0};
    if (!m) return n;
    m.groups.forEach(function (g) { g.items.forEach(function (it) { n.all++; if (!Seen.is(it.key)) n.unseen++; if (Today.watched(it)) n.watch++; }); });
    return n;
  },
  render: function (keep) {
    var el = Today.el, m = Today.model; if (!el || !m) return;
    var st = $("mt-view").scrollTop, focusKey = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.key;
    el.dataset.loaded = "1";
    var n = Today.counts();
    var page = h("div", {class: "mt-page"});
    var d = new Date(m.today + "T12:00:00Z");
    var wd = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][d.getUTCDay()];
    page.appendChild(h("div", {class: "mt-page-head"}, h("div", {class: "mt-page-head-main"},
      h("h1", {class: "mt-h1"}, "Today", h("span", {class: "mt-h1-aside"}, wd + ", " + mdy(m.today))),
      h("p", {class: "mt-page-sub", id: "mt-today-sub"}, Today.subText(n)),
      Seen.firstVisit ? h("p", {class: "mt-page-note"}, "Your first visit: only the last 7 days are marked new. From now on, new means new since you last looked.") : null)));
    var seg = h("div", {class: "mt-seg", role: "radiogroup", "aria-label": "Show"});
    var nw = Watch.items.size;
    [["all", "All", n.all], ["unseen", "Not seen", n.unseen], ["watch", "Watched buildings", n.watch, "Updates on the " + int(nw) + (nw === 1 ? " building" : " buildings") + " you watch"]].forEach(function (s) {
      var on = Today.filter === s[0];
      var b = h("button", {class: "mt-seg-item", type: "button", role: "radio", "aria-checked": on ? "true" : "false", tabindex: on ? "0" : "-1", dataset: {f: s[0]}, title: s[3] || null}, s[1], " ", h("span", {class: "mt-seg-n"}, int(s[2])));
      b.addEventListener("click", function () { Today.filter = s[0]; Today.render(); });
      seg.appendChild(b);
    });
    segKeys(seg);
    var markAll = h("button", {class: "mt-btn mt-btn--quiet mt-btn--sm", type: "button", title: "Mark all as seen  (Shift E)", disabled: n.unseen ? null : true}, ico("check"), "Mark all as seen");
    markAll.addEventListener("click", Today.markAll);
    page.appendChild(h("div", {class: "mt-toolbar"}, seg, markAll));
    var shown = 0;
    m.groups.forEach(function (g) {
      var items = g.items.filter(function (it) { return Today.filter === "all" || (Today.filter === "unseen" ? !Seen.is(it.key) : Today.watched(it)); });
      if (Today.filter !== "all" && !items.length) return;
      /* watched buildings first inside each group */
      items = items.filter(Today.watched).concat(items.filter(function (it) { return !Today.watched(it); }));
      shown += items.length;
      var expanded = Today.open[g.kind] !== false;
      var tog = h("button", {class: "mt-feed-toggle", type: "button", "aria-expanded": expanded ? "true" : "false"}, ico("chev-down"), g.title, " ", h("span", {class: "mt-feed-n"}, int(items.length)));
      tog.addEventListener("click", function () { Today.open[g.kind] = !expanded; Today.render(); });
      var sec = h("section", {class: "mt-feed-group", dataset: {kind: g.kind}}, h("div", {class: "mt-feed-head"}, tog, h("span", {class: "mt-feed-prov" + (g.prov.stale || g.prov.behind ? " mt-prov is-stale" : ""), title: TOOL_NAME[g.prov.tool] + " is usually updated within " + g.prov.cadence + " days"}, g.prov.text)));
      if (expanded) {
        var list = h("div", {class: "mt-feed", role: "list", "aria-label": g.title});
        var lim = Today.showAll[g.kind] ? items.length : 12;
        if (!items.length) list.appendChild(h("p", {class: "mt-empty mt-feed-empty"}, Today.emptyText(g)));
        items.slice(0, lim).forEach(function (it) { list.appendChild(Today.row(it)); });
        sec.appendChild(list);
        if (items.length > lim) {
          var more = h("button", {class: "mt-btn mt-btn--link mt-feed-more", type: "button"}, "Show all " + int(items.length));
          more.addEventListener("click", function () { Today.showAll[g.kind] = true; Today.render(); });
          sec.appendChild(more);
        }
        roving(list, ".mt-feed-row", {open: function (r) { r._open(); }, keys: Today.rowKeys, onEdge: function (dir, r) { Today.edge(dir, r); }});
      }
      page.appendChild(sec);
    });
    if (!shown && Today.filter !== "all") page.appendChild(h("div", {class: "mt-empty-page"}, h("h2", {class: "mt-h2"}, Today.filter === "unseen" ? "You’ve seen everything here" : nw ? "No updates on your " + int(nw) + " watched " + (nw === 1 ? "building" : "buildings") : "You’re not watching any buildings yet"),
      h("p", null, Today.filter === "unseen" ? "New filings, listings, sales, loan dates and owner events show here as they arrive." : nw ? "Their new filings, listings, sales, loan dates and owner events show here." : "Choose Watch on a building’s page, or press W on a search result.")));
    page.appendChild(h("p", {class: "mt-foot-prov"}, "Built " + (m.built ? new Date(m.built).toLocaleString("en-US", {month: "numeric", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit"}) : "at an unknown time") + " from the five tools. Each group follows its tool’s own rule for what is new."));
    clear(el).appendChild(page);
    $("mt-view").scrollTop = st;
    if (focusKey) { var f = el.querySelector('.mt-feed-row[data-key="' + CSS.escape(focusKey) + '"]'); if (f) f.focus({preventScroll: true}); }
    Rail.count();
  },
  emptyText: function (g) { return "Nothing in this group for " + mdy(Today.model.today) + "."; },
  subText: function (n) { return int(n.all) + (n.all === 1 ? " update" : " updates") + " across the five tools. " + (n.unseen ? int(n.unseen) + " you haven’t seen." : "You’ve seen them all."); },
  row: function (it) {
    var unseen = !Seen.is(it.key), watched = Today.watched(it);
    var addr = h("a", {class: "mt-feed-addr", href: href({v: "rec", r: it.open}), tabindex: "-1", title: it.full || it.addr || ""}, it.addr || "Unknown address");
    var r = h("div", {class: "mt-feed-row" + (unseen ? " is-unread" : ""), role: "listitem", tabindex: "-1", dataset: {key: it.key, ref: it.ref},
      "aria-label": (unseen ? "Not seen. " : "") + (it.addr || "") + ", " + (it.what || "") + ", " + (it.when || "")},
      h("span", {class: "mt-feed-dot", "aria-hidden": "true"}),
      h("span", {class: "mt-feed-bldg"}, addr, it.place ? h("span", {class: "mt-feed-place"}, it.place) : null,
        watched ? h("span", {class: "mt-tag mt-tag--watch", title: "You watch this building"}, ico("star-on"), "Watching") : null),
      h("span", {class: "mt-feed-what", title: [it.what, it.faint].filter(Boolean).join(", ")}, it.what || "", it.faint ? h("span", {class: "mt-faint"}, it.faint) : null),
      h("span", {class: "mt-feed-fig", title: it.figNote || null}, it.figK ? h("span", {class: "mt-feed-k"}, it.figK) : null, it.fig || (it.figNone ? none(it.figNone) : ""), it.figNote ? h("span", {class: "mt-feed-shared"}, " shared") : null),
      h("span", {class: "mt-feed-when"}, it.when || ""),
      it.call ? Call.iconBtn(it.open, it.addr || "this building", it.call) : h("span", {class: "mt-call-slot", "aria-hidden": "true"}));
    var menu = h("button", {class: "mt-row-menu", type: "button", tabindex: "-1", "aria-label": "Actions for " + (it.addr || "this row"), "aria-haspopup": "menu"}, ico("more", 16));
    r.appendChild(menu);
    r._it = it;
    r._open = function () { Seen.set([it.key], true); go({v: "rec", r: it.open}); };
    r.addEventListener("click", function (e) {
      if (e.target.closest(".mt-row-menu, .mt-call-btn")) return;
      if (e.target.closest("a") && !plainClick(e)) return;
      e.preventDefault(); r._open();
    });
    menu.addEventListener("click", function (e) {
      e.stopPropagation();
      var w = Watch.any(it.watchRefs);
      var pr = DRV.parseRef(it.open);
      Menu.open(menu, [
        {label: "Open", icon: "building", run: r._open},
        pr ? {label: "Open in " + TOOL_NAME[pr.tool], icon: pr.tool, run: function () { Seen.set([it.key], true); openInTool(it.open, {fromLabel: null}); }} : null,
        "-",
        {label: Seen.is(it.key) ? "Mark as not seen" : "Mark as seen", icon: "check", key: "E", run: function () { Seen.set([it.key], !Seen.is(it.key)); Today.render(); }},
        {label: w ? "Stop watching" : "Watch this building", icon: w ? "star-on" : "star", key: "W", run: function () { Today.toggleWatch(it); }}
      ].filter(Boolean));
    });
    return r;
  },
  toggleWatch: function (it) {
    var w = it.watchRefs.filter(function (x) { return Watch.has(x); });
    if (w.length) w.forEach(function (x) { Watch.remove(x); });
    else Watch.add({ref: it.watchRef || it.open, label: it.addr, kind: "building", addr: it.full || it.addr});
  },
  rowKeys: function (e, r) {
    var it = r._it;
    if ((e.key === "e" || e.key === "E") && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.shiftKey) Today.markAll(); else { Seen.set([it.key], !Seen.is(it.key)); r.classList.toggle("is-unread", !Seen.is(it.key)); Today.updateCounts(); }
      return true;
    }
    if ((e.key === "w" || e.key === "W") && !e.ctrlKey && !e.metaKey && !e.altKey) { Today.toggleWatch(it); return true; }
    if ((e.key === "c" || e.key === "C") && !e.ctrlKey && !e.metaKey && !e.altKey) { var cb = r.querySelector(".mt-call-btn"); if (cb) { cb._kbd = true; Call.openPop(cb, cb.dataset.ref, it.addr || "this building"); } return true; }
    return false;
  },
  edge: function (dir, r) {
    var lists = Array.prototype.slice.call(Today.el.querySelectorAll(".mt-feed")), l = r.closest(".mt-feed"), i = lists.indexOf(l);
    var nx = lists[i + dir]; if (!nx) return;
    var rows = nx.querySelectorAll(".mt-feed-row"); var t = dir > 0 ? rows[0] : rows[rows.length - 1];
    if (t) { Array.prototype.forEach.call(Today.el.querySelectorAll(".mt-feed-row.is-active"), function (x) { x.classList.remove("is-active"); }); t.setAttribute("tabindex", "0"); t.classList.add("is-active"); t.focus(); }
  },
  updateCounts: function () {
    var n = Today.counts(), sub = $("mt-today-sub");
    if (sub) sub.textContent = Today.subText(n);
    var segs = Today.el.querySelectorAll(".mt-seg-item .mt-seg-n");
    if (segs.length === 3) { segs[0].textContent = int(n.all); segs[1].textContent = int(n.unseen); segs[2].textContent = int(n.watch); }
    Rail.count();
  },
  markAll: function () {
    var m = Today.model; if (!m) return;
    var keys = []; m.groups.forEach(function (g) { g.items.forEach(function (it) { if (!Seen.is(it.key)) keys.push(it.key); }); });
    if (!keys.length) return;
    Seen.set(keys, true); Seen.firstVisit = false; Today.render();
    toast("Marked " + int(keys.length) + " as seen.", {action: {label: "Undo", run: function () { Seen.set(keys, false); Today.render(); }}});
  }
};
function segKeys(seg) {
  seg.addEventListener("keydown", function (e) {
    var its = Array.prototype.slice.call(seg.querySelectorAll(".mt-seg-item")), i = its.indexOf(document.activeElement);
    if (i < 0) return;
    var n = e.key === "ArrowRight" || e.key === "ArrowDown" ? i + 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? i - 1 : null;
    if (n == null) return;
    e.preventDefault(); n = (n + its.length) % its.length; its[n].click();
    var again = seg.isConnected ? seg : document.querySelector('.mt-seg[aria-label="' + seg.getAttribute("aria-label") + '"]');
    var b = again && again.querySelectorAll(".mt-seg-item")[n]; if (b) b.focus();
  });
}
var Rail = {
  count: function () {
    var it = document.querySelector('#mt-rail [data-view="today"]'); if (!it) return;
    var c = it.querySelector(".mt-rail-count");
    if (!Today.model) return;   /* still loading: keep what it said */
    var n = Today.counts().unseen;
    if (!n) { if (c) c.remove(); return; }
    if (!c) { c = h("span", {class: "mt-rail-count"}); it.appendChild(c); }
    c.textContent = n > 99 ? "99+" : String(n);
    c.setAttribute("aria-label", n + " not seen");
  }
};

/* ---------------------------------------------------------------------------------------------- Search page (show all) */
var SearchPage = {
  el: null, res: null, params: null,
  mount: function (el) { SearchPage.el = el; },
  show: function (p) {
    SearchPage.params = p;
    var q = p.q || "";
    if (Search.input && !Search.input.value && q) Search.input.value = q;
    if (!App.ready) { if (App.empty) return emptyIndex(SearchPage.el, "Search"); skeleton(SearchPage.el, "page", q ? "Results for “" + q + "”" : "Search"); return; }
    if (!q.trim()) { SearchPage.render({groups: []}, p); return; }
    Promise.all([W.call("search", {q: q, group: p.t || null, limit: 500}), p.t ? W.call("search", {q: q}) : null]).then(function (r) { SearchPage.render(r[0], p, r[1] || r[0]); Views.restore(p); });
  },
  refresh: function () { SearchPage.show(SearchPage.params || {}); },
  render: function (r, p, all) {
    var el = SearchPage.el; el.dataset.loaded = "1";
    var q = p.q || "", page = h("div", {class: "mt-page"});
    var counts = {}; (all || r).groups.forEach(function (g) { counts[g.key] = g.total; });
    var parts = (all || r).groups.filter(function (g) { return g.total; }).map(function (g) { return int(g.total) + " " + (g.total === 1 ? g.one : g.label.toLowerCase()); });
    var fixed = (all || r).corrected;
    page.appendChild(h("div", {class: "mt-page-head"}, h("div", {class: "mt-page-head-main"},
      h("h1", {class: "mt-h1"}, q ? "Results for “" + q + "”" : "Search"),
      h("p", {class: "mt-page-sub"}, parts.length ? (fixed ? "No matches for “" + q + "”. Showing " + parts.join(", ") + " for “" + fixed + "”." : parts.join(", ")) : q ? "Nothing matched in the five tools." : "Type in the search box above."))));
    var seg = h("div", {class: "mt-seg", role: "radiogroup", "aria-label": "Show"});
    [["", "All"], ["b", "Buildings"], ["o", "Owners"], ["p", "People"], ["l", "Listings"], ["s", "Sales"], ["f", "Filings"]].forEach(function (s) {
      if (s[0] && !counts[s[0]]) return;
      var on = (p.t || "") === s[0];
      var b = h("button", {class: "mt-seg-item", type: "button", role: "radio", "aria-checked": on ? "true" : "false", tabindex: on ? "0" : "-1"}, s[1], s[0] ? [" ", h("span", {class: "mt-seg-n"}, int(counts[s[0]]))] : null);
      b.addEventListener("click", function () { go({v: "search", q: q, t: s[0] || undefined}); });
      seg.appendChild(b);
    });
    segKeys(seg);
    if (parts.length) page.appendChild(h("div", {class: "mt-toolbar"}, seg));
    r.groups.forEach(function (g) {
      if (!g.rows.length) return;
      var title = p.t ? null : h("h2", {class: "mt-section-title mt-results-h"}, g.label, h("span", {class: "mt-section-n"}, int(g.total)));
      if (title) page.appendChild(title);
      var qw = qwords(fixed || q);
      var t = table([
        {key: "title", label: g.key === "o" ? "Owner" : g.key === "p" ? "Person" : g.key === "s" ? "Sale" : g.key === "f" ? "Filing" : g.key === "l" ? "Listing" : "Building", sort: function (x) { return x.title; }, cell: function (x) { return h("span", null, h("a", {href: href({v: "rec", r: x.ref}), tabindex: "-1"}, marked(x.title, qw))); }},
        {key: "sub", label: "Details", sort: function (x) { return x.sub; }, cell: function (x) { return x.sub ? h("span", {class: "mt-trunc", title: x.sub}, marked(x.sub, qw)) : null; }},
        {key: "units", label: "Units", num: true, sort: function (x) { return x.units; }, cell: function (x) { return x.units != null ? int(x.units) : null; }},
        {key: "src", label: "In", sort: function (x) { return x.src; }, cell: function (x) { return x.src; }}
      ], g.rows, {open: function (x) { go({v: "rec", r: x.ref}); }, label: g.label, cls: "mt-table--results"});
      page.appendChild(t);
      if (!p.t && g.total > g.rows.length) page.appendChild(link({v: "search", q: q, t: g.key}, "Show all " + int(g.total) + " " + g.label.toLowerCase(), "mt-results-more"));
    });
    clear(el).appendChild(page);
  }
};

/* ---------------------------------------------------------------------------------------------- Record (building + owner) */
var Detail = {
  cache: new Map(),
  get: function (refs, addr) {
    refs = (refs || []).slice(0, 10);
    var fresh = refs.filter(function (r) { var c = Detail.cache.get(r); return !c || now() - c.at > 5 * 60e3; });
    if (!fresh.length) return Promise.resolve(Detail.pick(refs));
    if (App.detailFail || Data.paused()) return Promise.resolve({failed: true});
    var t0 = perf();
    return MT.api("/terminal/detail", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({items: fresh.map(function (r) { return addr && addr[r] ? {ref: r, addr: addr[r]} : {ref: r}; })})})
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (j) {
        App.stats.detail.push({ms: Math.round(perf() - t0), n: fresh.length, ok: true});
        (j.items || []).forEach(function (it) { if (it && it.ref) Detail.cache.set(it.ref, {at: now(), v: it}); });
        return Detail.pick(refs);
      }).catch(function (e) { App.stats.detail.push({ms: Math.round(perf() - t0), n: fresh.length, ok: false}); return {failed: true, error: String(e && e.message || e)}; });
  },
  pick: function (refs) { var o = {}; refs.forEach(function (r) { var c = Detail.cache.get(r); if (c) o[r] = c.v; }); return o; }
};
App.detail = Detail;

/* ---------------------------------------------------------------------------------------------- Who to call
   Every contact the tools hold for a building and its owner (app.worker.js contactsModel), one row per person,
   grouped by role. Every string is text. A tel: or mailto: href is set only when names.js validated the value AND the
   finished href passes NM.safeHref again here; anything else is shown as plain text. */
function copyText(t, label) {
  var done = function () { toast("Copied " + (label || t) + "."); };
  var fallback = function () {
    var ta = h("textarea", {class: "mt-offscreen", "aria-hidden": "true", tabindex: "-1"}); ta.value = t; document.body.appendChild(ta); ta.select();
    var ok = false; try { ok = document.execCommand("copy"); } catch (e) {}
    ta.remove();
    if (ok) done(); else toast("Couldn’t copy. Select the text and copy it.", {tone: "error"});
  };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(done, fallback); else fallback();
}
var Call = {
  LIMIT: 6,
  copyBtn: function (value, label) {
    var b = h("button", {class: "mt-copy", type: "button", title: "Copy", "aria-label": "Copy " + label}, ico("copy", 14));
    b.addEventListener("click", function (e) { e.stopPropagation(); copyText(value, label); });
    return b;
  },
  phone: function (p) {
    var href = p.ok ? NM.safeHref(p.tel) : null;
    if (!href) return h("span", {class: "mt-call-line"}, h("span", {class: "mt-call-bad", title: "Not a complete phone number, so it is not a link"}, p.fmt || p.raw || ""));
    return h("span", {class: "mt-call-line"}, h("a", {class: "mt-tel", href: href}, p.fmt), p.note ? h("span", {class: "mt-call-note"}, p.note) : null, Call.copyBtn(p.digits.replace(/^(\d{3})(\d{3})(\d{4})$/, "($1) $2-$3") + (p.ext ? " ext. " + p.ext : ""), p.fmt));
  },
  email: function (e) {
    var href = e.ok ? NM.safeHref(e.href) : null;
    if (!href) return h("span", {class: "mt-call-line"}, h("span", {class: "mt-call-bad", title: "Not a valid email address, so it is not a link"}, e.addr || ""));
    return h("span", {class: "mt-call-line"}, h("a", {class: "mt-mail", href: href, title: e.addr}, e.addr), Call.copyBtn(e.addr, e.addr));
  },
  /* one source per line: "LoanID, Reonomy" then its date */
  from: function (r) {
    return r.sources.map(function (s) {
      return h("span", {class: "mt-call-src", dataset: {tool: s.tool}, title: s.whenTitle || null}, TOOL_NAME[s.tool] || s.tool, s.sub ? ", " + s.sub : "", s.whenTxt ? h("span", {class: "mt-faint"}, " " + s.whenTxt) : null);
    });
  },
  row: function (r) {
    var who = h("td", {class: "mt-call-who"}, h("span", {class: "mt-call-name"}, r.display));
    r.companies.forEach(function (c) { who.appendChild(h("span", {class: "mt-cell-sub"}, c)); });
    if (r.otherNames.length) who.appendChild(h("span", {class: "mt-cell-sub"}, "Also listed as " + r.otherNames.join(", ")));
    r.addresses.forEach(function (a) { who.appendChild(h("span", {class: "mt-cell-sub mt-call-line"}, h("span", {class: "mt-call-addr"}, a), Call.copyBtn(a, "the mailing address"))); });
    r.websites.forEach(function (w) { var href = NM.safeHref(w.href); who.appendChild(h("span", {class: "mt-cell-sub"}, href ? h("a", {href: href, target: "_blank", rel: "noopener noreferrer", class: "mt-link-quiet"}, w.text) : w.text)); });
    r.texts.forEach(function (t) { who.appendChild(h("span", {class: "mt-cell-sub mt-call-text"}, t)); });
    var roles = (r.titles.length ? r.titles : []).concat(r.roles.filter(function (x) { return r.titles.indexOf(x) < 0; }));
    var tr = h("tr", {dataset: {g: r.g}},
      who,
      h("td", {class: "mt-call-role"}, roles.map(function (x, i) { return h("span", {class: i ? "mt-cell-sub" : null}, x); })),
      h("td", {class: "mt-call-ph"}, r.phones.length ? r.phones.map(Call.phone) : none()),
      h("td", {class: "mt-call-em"}, r.emails.length ? r.emails.map(Call.email) : none()),
      h("td", {class: "mt-call-from"}, Call.from(r)));
    return tr;
  },
  table: function (model, key) {
    var tb = h("tbody"), open = Call.open[key] || {};
    model.groups.forEach(function (g) {
      tb.appendChild(h("tr", {class: "mt-call-group", dataset: {g: g.key}}, h("th", {colspan: "5", scope: "colgroup"}, g.label, h("span", {class: "mt-section-n"}, int(g.rows.length)))));
      var lim = open[g.key] ? g.rows.length : Call.LIMIT;
      g.rows.slice(0, lim).forEach(function (r) { tb.appendChild(Call.row(r)); });
      if (g.rows.length > lim) {
        var more = h("button", {class: "mt-btn mt-btn--link", type: "button"}, "Show " + int(g.rows.length - lim) + " more");
        more.addEventListener("click", function () { open[g.key] = true; Call.open[key] = open; var wrap = more.closest(".mt-table-wrap"); if (wrap) wrap.replaceWith(Call.table(model, key)); });
        tb.appendChild(h("tr", {class: "mt-call-more"}, h("td", {colspan: "5"}, more)));
      }
    });
    var thr = h("tr", null, ["Name", "Title or role", "Phone", "Email", "From"].map(function (l) { return h("th", {scope: "col"}, l); }));
    return h("div", {class: "mt-table-wrap"}, h("table", {class: "mt-table mt-table--call", "aria-label": "Who to call"}, h("thead", null, thr), tb));
  },
  open: {},
  /* Owner 360 outreach: status, assignee, next step, the team's notes newest first. The Terminal never writes a note:
     "Add a note in Owner 360" opens the owner there. */
  outreach: function (owners, det, fromLabel) {
    var box = h("div", {class: "mt-outreach-block"});
    if (!owners.length) { box.appendChild(h("p", {class: "mt-call-out-none"}, "Not grouped in Owner 360, so there is no outreach log for this owner.")); return box; }
    owners.slice(0, 3).forEach(function (o) {
      var it = det && det[o.ref], ob = it && it.ok && it.data ? it.data.outreach : undefined;
      var add = h("button", {class: "mt-btn mt-btn--sm", type: "button"}, ico("note"), "Add a note in Owner 360");
      add.addEventListener("click", function () { openInTool(o.ref, {fromLabel: fromLabel}); });
      var head = h("div", {class: "mt-outreach-head"}, h("span", {class: "mt-subhead"}, owners.length > 1 ? "Outreach in Owner 360, " + o.name : "Outreach in Owner 360"), add);
      box.appendChild(head);
      var dl;
      if (det && det.failed) { box.appendChild(h("p", {class: "mt-error"}, ico("alert", 16), h("span", null, "The outreach log couldn’t load. The contacts below are from the index."))); return; }
      if (!det) { box.appendChild(h("p", {class: "mt-faint mt-outreach-wait"}, "Loading the outreach log")); return; }
      if (ob === null) { box.appendChild(h("p", {class: "mt-faint"}, "Owner 360’s outreach log couldn’t be read.")); return; }
      if (!it || !it.ok) { box.appendChild(h("p", {class: "mt-faint"}, "No outreach log for this owner.")); return; }
      ob = ob || {};
      var nNotes = ob.note_count != null ? ob.note_count : (ob.notes || []).length;
      if (!ob.status && !ob.assigned_to && !ob.next_step && !ob.next_step_date && !nNotes) { box.appendChild(h("p", {class: "mt-call-out-none"}, "No outreach recorded in Owner 360 yet.")); return; }
      var st = ob.status ? String(ob.status).charAt(0).toUpperCase() + String(ob.status).slice(1) : null;
      dl = Rec.dl([
        {k: "o-status", label: "Status", value: st ? [st, ob.status_set_by ? h("span", {class: "mt-faint"}, ", set by " + ob.status_set_by) : null] : "None recorded"},
        {k: "o-assigned", label: "Assigned to", value: ob.assigned_to_me ? "You" : ob.assigned_to || "No one"},
        {k: "o-next", label: "Next step", value: ob.next_step || ob.next_step_date ? [ob.next_step_date ? (mdy(ob.next_step_date) || ob.next_step_date) + (ob.next_step ? ": " : "") : "", ob.next_step || ""].join("") : "None set"},
        {k: "o-notes", label: "Team notes", num: true, value: int(ob.note_count != null ? ob.note_count : (ob.notes || []).length)}
      ]);
      dl.classList.add("mt-dl--outreach");
      box.appendChild(dl);
      var notes = (ob.notes || []).slice().sort(function (a, b) { return String(b.at || "").localeCompare(String(a.at || "")); });
      if (notes.length) {
        var ul = h("ul", {class: "mt-notes", "aria-label": "Team notes, newest first"});
        var paint = function (all) {
          clear(ul);
          notes.slice(0, all ? notes.length : 3).forEach(function (n) {
            ul.appendChild(h("li", {class: "mt-note-item"}, h("p", {class: "mt-note-text"}, String(n.text || "")), h("p", {class: "mt-note-meta"}, [n.mine ? "You" : n.by || "A teammate", n.at ? mdy(String(n.at).slice(0, 10)) || String(n.at) : null].filter(Boolean).join(", "))));
          });
          if (notes.length > 3) { var t = h("button", {class: "mt-btn mt-btn--link", type: "button"}, all ? "Show fewer notes" : "Show all " + int(notes.length) + " notes"); t.addEventListener("click", function () { paint(!all); }); ul.appendChild(h("li", {class: "mt-note-more"}, t)); }
        };
        paint(false);
        box.appendChild(ul);
      }
    });
    return box;
  },
  provText: function (model) {
    var tools = {};
    model.groups.forEach(function (g) { g.rows.forEach(function (r) { r.sources.forEach(function (s) { tools[s.tool] = true; }); }); });
    var names = ["loanid", "owner360", "topa", "marketiq", "mamfdeals"].filter(function (t) { return tools[t]; }).map(function (t) { return TOOL_NAME[t]; });
    return names.length ? "From " + (names.length > 1 ? names.slice(0, -1).join(", ") + " and " + names[names.length - 1] : names[0]) : "Checked all five tools";
  },
  /* the whole section; `ctx` = {kind: "building"|"owner", title, ownerRef, lidRef, addr} */
  section: function (model, det, ctx) {
    var s = h("section", {class: "mt-section mt-section--first mt-call", id: "sec-call", "aria-labelledby": "sec-call-t"});
    var n = model && model.n || 0;
    var end = h("div", {class: "mt-section-end"}, model && model.groups && model.n ? h("span", {class: "mt-prov", title: "Each row names the tool it came from and that tool's date. Phones and emails are as each tool holds them."}, Call.provText(model)) : null);
    s.appendChild(h("div", {class: "mt-section-head"}, h("h2", {class: "mt-section-title", id: "sec-call-t"}, "Who to call", n ? h("span", {class: "mt-section-n"}, int(n)) : null), end));
    if (!model || model.loading || !model.groups) { s.appendChild(h("p", {class: "mt-faint"}, h("span", {class: "mt-spin", "aria-hidden": "true"}), " Loading contacts")); return s; }
    if (!n) {
      var acts = h("div", {class: "mt-empty-acts"});
      if (ctx.kind !== "owner" && model.owners && model.owners[0]) acts.appendChild(link({v: "rec", r: model.owners[0].ref}, "Open the owner’s page", "mt-btn mt-btn--sm"));
      if (ctx.kind === "owner") { var o3 = h("button", {class: "mt-btn mt-btn--sm", type: "button"}, "Open in Owner 360"); o3.addEventListener("click", function () { openInTool(ctx.ownerRef, {fromLabel: ctx.title}); }); acts.appendChild(o3); }
      if (model.lid) { var lb = h("button", {class: "mt-btn mt-btn--sm", type: "button"}, "Open in LoanID"); lb.addEventListener("click", function () { openInTool(model.lid, {addr: ctx.addr, fromLabel: ctx.title}); }); acts.appendChild(lb); }
      s.appendChild(h("div", {class: "mt-empty mt-call-empty"}, h("p", null, h("strong", null, "No contact on file in any tool."), " Checked LoanID, Owner 360, TOPA Tracker, MarketIQ and MAMF Deals."), acts.childNodes.length ? acts : null));
      return s;
    }
    s.appendChild(Call.outreach(model.owners || [], det, ctx.title));
    s.appendChild(Call.table(model, ctx.key || model.ref));
    return s;
  },
  /* the live detail arrived: its contacts join the index's (nothing is dropped) and the outreach fills in */
  refresh: function (model, det, ctx) {
    var cur = $("sec-call"); if (!cur) return Promise.resolve();
    var items = det && !det.failed ? Object.keys(det).map(function (k) { return det[k]; }).filter(function (x) { return x && x.ok; }) : [];
    return (items.length ? W.call("contacts", {ref: model.ref, detail: items}) : Promise.resolve(model)).then(function (m2) {
      if (!m2 || !m2.ok) m2 = model;
      var now2 = $("sec-call"); if (!now2 || !now2.isConnected) return;
      var ns = Call.section(m2, det || {}, ctx);
      now2.replaceWith(ns);
      Call.last = m2;
      var navN = document.querySelector('.mt-rec-nav a[href="#sec-call"] .mt-rec-nav-n'); if (navN) navN.textContent = int(m2.n || 0);
    });
  },
  /* the phone icon on Today and watchlist rows: a small popover with the people you can call */
  pop: null,
  closePop: function () { if (Call.pop) { var o = Call.pop._owner; Call.pop.remove(); Call.pop = null; if (o) { o.setAttribute("aria-expanded", "false"); } } },
  iconBtn: function (ref, label, brief) {
    var txt = [brief.phones ? brief.phones + (brief.phones === 1 ? " phone" : " phones") : null, brief.emails ? brief.emails + (brief.emails === 1 ? " email" : " emails") : null].filter(Boolean).join(", ");
    var b = h("button", {class: "mt-call-btn", type: "button", tabindex: "-1", title: "Who to call: " + txt, "aria-label": "Who to call at " + label + ": " + txt, "aria-haspopup": "dialog", "aria-expanded": "false", dataset: {ref: ref}}, ico("phone", 16));
    b.addEventListener("click", function (e) { e.stopPropagation(); e.preventDefault(); b._kbd = e.detail === 0; if (Call.pop && Call.pop._owner === b) { Call.closePop(); return; } Call.openPop(b, ref, label); });
    return b;
  },
  openPop: function (btn, ref, label) {
    Call.closePop(); Menu.close();
    var pop = h("div", {class: "mt-pop mt-pop--call", role: "dialog", "aria-label": "Who to call at " + label, tabindex: "-1"});
    pop._owner = btn; Call.pop = pop;
    pop.appendChild(h("p", {class: "mt-pop-lead"}, "Who to call at " + label));
    pop.appendChild(h("p", {class: "mt-faint"}, "Loading"));
    document.body.appendChild(pop);
    btn.setAttribute("aria-expanded", "true");
    var place = function () {
      var r = btn.getBoundingClientRect(), w = pop.offsetWidth, hh = pop.offsetHeight;
      pop.style.position = "fixed";
      pop.style.left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)) + "px";
      pop.style.top = (r.bottom + 6 + hh > window.innerHeight - 8 ? Math.max(8, r.top - 6 - hh) : r.bottom + 6) + "px";
    };
    place();
    pop.addEventListener("keydown", function (e) { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); Call.closePop(); btn.focus(); } });
    W.call("contacts", {ref: ref}).then(function (m) {
      if (Call.pop !== pop) return;
      clear(pop);
      pop.appendChild(h("p", {class: "mt-pop-lead"}, "Who to call at " + label));
      var rows = []; (m && m.groups || []).forEach(function (g) { g.rows.forEach(function (r) { if (r.callable) rows.push({g: g, r: r}); }); });
      if (!rows.length) pop.appendChild(h("p", {class: "mt-empty"}, "No phone or email on file in any tool."));
      else {
        var tb = h("tbody");
        rows.slice(0, 6).forEach(function (x) {
          var r = x.r;
          tb.appendChild(h("tr", {dataset: {g: x.g.key}},
            h("td", null, h("span", {class: "mt-call-name"}, r.display), h("span", {class: "mt-cell-sub"}, [r.titles[0] || r.roles[0], r.companies[0]].filter(Boolean).join(", "))),
            h("td", null, r.phones.filter(function (p) { return p.ok; }).slice(0, 2).map(Call.phone)),
            h("td", null, r.emails.filter(function (e) { return e.ok; }).slice(0, 1).map(Call.email))));
        });
        pop.appendChild(h("table", {class: "mt-pop-call"}, tb));
      }
      var all = m && m.n ? link({v: "rec", r: ref}, rows.length > 6 || m.n > rows.length ? "See all " + int(m.n) + " on the building page" : "Open the building page", "mt-pop-foot") : null;
      if (all) { all.addEventListener("click", function () { Call.closePop(); }); pop.appendChild(all); }
      place();
      if (btn._kbd) { var f = pop.querySelector("a, button"); if (f) f.focus(); else pop.focus(); } else pop.focus({preventScroll: true});
      btn._kbd = false;
    });
  },
  /* the watchlist's call list (CSV): one line per person you can call or write to, per building */
  exportCsv: function (rows) {
    var items = rows.map(function (r) { return {ref: r.open || r.ref, title: r.title || dispAddr(r.label) || "", owner: r.owner || "", mat: r.mat ? mdy(r.mat) : ""}; });
    return W.call("callList", {items: items}).then(function (res) {
      var esc = csvCell;
      var lines = [["Name", "Company", "Role", "Phone", "Email", "Building", "Owner", "Loan maturity", "From"].join(",")];
      (res.rows || []).forEach(function (x) { lines.push([x.name, x.company, x.role, x.phones.join("; "), x.emails.join("; "), x.building, x.owner, x.mat, x.from].map(esc).join(",")); });
      var blob = new Blob([lines.join("\r\n")], {type: "text/csv"});
      var a = h("a", {href: URL.createObjectURL(blob), download: "call-list-" + etToday() + ".csv"});
      document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      var n = (res.rows || []).length;
      toast(n ? "Exported " + int(n) + (n === 1 ? " contact" : " contacts") + " for " + int(rows.length) + (rows.length === 1 ? " building." : " buildings.") : "None of these buildings has a phone or email on file.");
      App.lastCallCsv = {rows: n};
      return n;
    });
  }
};
document.addEventListener("mousedown", function (e) { if (Call.pop && !Call.pop.contains(e.target) && !(Call.pop._owner && Call.pop._owner.contains(e.target))) Call.closePop(); }, true);
window.addEventListener("resize", function () { Call.closePop(); });
/* spreadsheet formula guard (finding 11): a value a spreadsheet would read as a formula, also after leading spaces, or
   that starts with a tab or carriage return, gets a leading apostrophe; then RFC 4180 quoting */
function csvCell(v) { v = v == null ? "" : String(v); if (/^\s*[=+\-@]|^[\t\r]/.test(v)) v = "'" + v; return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
App.callCsv = function (rows) { return Call.exportCsv(rows); };

var Rec = {
  el: null, m: null, params: null, det: null, obs: null, scrollFn: null, showPossible: false,
  mount: function (el) { Rec.el = el; },
  reset: function () { Rec.m = null; Detail.cache = new Map(); },
  show: function (p) {
    Rec.params = p; Rec.showPossible = false; Rec.det = null;
    if (!p.r) { go({v: "today"}); return; }
    if (!App.ready) { if (App.empty) return emptyIndex(Rec.el, "Building"); skeleton(Rec.el, "rec", Rec.guessTitle(p.r), p); return; }
    var want = p.r;
    W.call("record", {ref: want, today: etToday(), shelf: Data.shelf()}).then(function (m) {
      if (Rec.params !== p) return;
      if (!m.ok) { Rec.missing(p); return; }
      Rec.m = m;
      setTrailTitle(m.title);
      Recent.addViewed({ref: m.ref, kind: m.kind, title: m.title, sub: m.kind === "owner" ? m.hq : m.placeShort, units: m.kind === "owner" ? m.units : m.units && m.units.used ? m.units.used.units : null});
      if (m.kind === "owner") Owner.render(m, p); else Rec.render(m, p);
      Views.restore(p);
      Rec.loadDetail(m, p);
    });
  },
  refresh: function () { if (Rec.params) { var p = Rec.params, st = $("mt-view").scrollTop; Rec.show(p); setTimeout(function () { $("mt-view").scrollTop = st; }, 0); } },
  guessTitle: function (ref) {
    var w = Watch.items.get(ref); if (w && w.label) return dispAddr(w.label);
    var v = Recent.viewed().filter(function (x) { return x.ref === ref; })[0]; return v ? v.title : null;
  },
  missing: function (p) {
    var w = Watch.items.get(p.r);
    clear(Rec.el).appendChild(h("div", {class: "mt-page"}, h("div", {class: "mt-page-head"}, h("div", {class: "mt-page-head-main"}, backLink(p), h("h1", {class: "mt-h1"}, w && w.label || "Not in the index"))),
      h("div", {class: "mt-empty-page"}, h("h2", {class: "mt-h2"}, "This record is not in the current index"),
        h("p", null, "It may have been renamed or removed in its tool since the link was made. Checked LoanID, Owner 360, TOPA Tracker, MarketIQ and MAMF Deals."),
        h("div", {class: "mt-page-actions"}, (function () { var b = h("button", {class: "mt-btn", type: "button"}, "Search for it"); b.addEventListener("click", function () { Search.input.value = w && w.addr || ""; Search.input.focus(); Search.run(Search.input.value, perf()); }); return b; })()))));
  },
  loadDetail: function (m, p) {
    if (!m.detailRefs || !m.detailRefs.length) return;
    Detail.get(m.detailRefs, m.detailAddr).then(function (d) {
      if (Rec.params !== p || Rec.m !== m) return;
      Rec.det = d;
      var st = $("mt-view").scrollTop;
      if (m.kind === "owner") Owner.fill(m, d); else Rec.fill(m, d);
      Call.refresh(m.contacts, d, m.kind === "owner" ? Owner.callCtx(m) : Rec.callCtx(m)).then(function () { Views.reRestore(p); });
      $("mt-view").scrollTop = st;
      Views.reRestore(p);
    });
  },
  /* the compact sticky header and the section in view */
  sticky: function (root, head, nav) {
    if (Rec.obs) { Rec.obs.disconnect(); Rec.obs = null; }
    var view = $("mt-view"), sent = root.querySelector(".mt-rec-sentinel");
    var setH = function () { if (head.classList.contains("is-compact")) document.documentElement.style.setProperty("--mt-rec-head-h", Math.round(head.getBoundingClientRect().height) + "px"); };
    Rec.obs = new IntersectionObserver(function (en) { var c = !en[0].isIntersecting; head.classList.toggle("is-compact", c); setH(); track(); }, {root: view, threshold: 0});
    Rec.obs.observe(sent);
    var links = Array.prototype.slice.call(nav.querySelectorAll("a"));
    var raf = 0;
    function track() {
      raf = 0;
      if (!links.length || !root.isConnected) return;
      var top = view.getBoundingClientRect().top + head.getBoundingClientRect().height + 24, cur = links[0];
      links.forEach(function (a) { var sec = root.querySelector(a.getAttribute("href")); if (sec && sec.getBoundingClientRect().top <= top) cur = a; });
      if (view.scrollTop + view.clientHeight >= view.scrollHeight - 2) cur = links[links.length - 1];
      links.forEach(function (a) { var on = a === cur; a.classList.toggle("is-current", on); if (on) a.setAttribute("aria-current", "true"); else a.removeAttribute("aria-current"); });
    }
    if (Rec.scrollFn) view.removeEventListener("scroll", Rec.scrollFn);
    Rec.scrollFn = function () { if (!raf) raf = requestAnimationFrame(track); };
    view.addEventListener("scroll", Rec.scrollFn, {passive: true});
    links.forEach(function (a) { a.addEventListener("click", function (e) { e.preventDefault(); var s = root.querySelector(a.getAttribute("href")); if (s) { s.scrollIntoView({block: "start"}); var f = s.querySelector("h2"); if (f) { f.setAttribute("tabindex", "-1"); f.focus({preventScroll: true}); } } }); });
    track();
  },
  watchBtn: function (item, label) {
    var b = h("button", {class: "mt-btn", type: "button"});
    var paint = function () {
      var on = Watch.has(item.ref);
      b.setAttribute("aria-pressed", on ? "true" : "false");
      b.title = (on ? "Stop watching" : "Watch") + "  (W)";
      clear(b);
      add(b, [ico(on ? "star-on" : "star"), on ? [h("span", {class: "mt-btn-on"}, "Watching"), h("span", {class: "mt-btn-off"}, "Stop watching")] : (label || "Watch")]);
    };
    paint();
    b.addEventListener("click", function () { Watch.toggle(item); paint(); });
    b._paint = paint;
    return b;
  },
  copyBtn: function (what) {
    var b = h("button", {class: "mt-btn mt-btn--icon", type: "button", title: "Copy link to this " + what, "aria-label": "Copy link"}, ico("link"));
    b.addEventListener("click", function () {
      var u = location.origin + location.pathname + location.search;
      (navigator.clipboard ? navigator.clipboard.writeText(u) : Promise.reject()).then(function () { toast("Link copied."); }, function () { toast("Couldn’t copy. The link is in the address bar.", {tone: "error"}); });
    });
    return b;
  },
  toolMenu: function (m, title) {
    var b = h("button", {class: "mt-btn", type: "button", "aria-haspopup": "menu", "aria-expanded": "false"}, "Open in tool", ico("chev-down"));
    var opts = [];
    var addOpt = function (ref, label, addr) { var pr = DRV.parseRef(ref); if (pr) opts.push({label: label || "Open in " + TOOL_NAME[pr.tool], icon: pr.tool, run: function () { openInTool(ref, {addr: addr, fromLabel: title}); }}); };
    if (m.loan.items[0]) addOpt(m.loan.items[0].ref, null, m.detailAddr[m.loan.items[0].ref]);
    if (m.owner.owners[0]) addOpt(m.owner.owners[0].ref);
    if (m.filings.items[0]) addOpt(m.filings.items[0].ref);
    if (m.listings.items[0]) addOpt(m.listings.items[0].ref);
    var sale = m.sales.items.filter(function (s) { return s.tool !== "loanid"; })[0]; if (sale) addOpt(sale.ref);
    var self = DRV.parseRef(m.ref); if (self && !opts.some(function (o) { return o.icon === self.tool; })) addOpt(m.ref);
    if (!opts.length) b.setAttribute("aria-disabled", "true");
    b.addEventListener("click", function () { if (Menu.owner === b) { Menu.close(); return; } Menu.open(b, opts); });
    return b;
  },
  prov: function (p, title) {
    if (!p) return null;
    return h("span", {class: "mt-prov" + (p.stale || p.behind ? " is-stale" : ""), title: title || (TOOL_NAME[p.tool] + " is usually rebuilt within " + p.cadence + " days" + (p.behind ? ". The tool itself has newer data than this page" : ""))}, p.text);
  },
  section: function (id, title, n, provs, openRef, openLabel, opt) {
    opt = opt || {};
    var end = h("div", {class: "mt-section-end"});
    var ps = (provs || []).filter(Boolean);
    if (ps.length === 1) end.appendChild(Rec.prov(ps[0]));
    else if (ps.length > 1) end.appendChild(Rec.prov({text: ps.map(function (p) { return p.text; }).join("; "), stale: ps.some(function (p) { return p.stale; }), behind: ps.some(function (p) { return p.behind; }), tool: ps[0].tool, cadence: ps[0].cadence},
      ps.map(function (p) { return p.text; }).join(". ")));
    if (openRef) {
      var b = h("button", {class: "mt-btn mt-btn--link", type: "button"}, openLabel);
      b.addEventListener("click", function () { openInTool(openRef, {addr: opt.addr, fromLabel: Rec.m && Rec.m.title}); });
      end.appendChild(b);
    }
    return h("section", {class: "mt-section" + (opt.first ? " mt-section--first" : ""), id: id, "aria-labelledby": id + "-t"},
      h("div", {class: "mt-section-head"}, h("h2", {class: "mt-section-title", id: id + "-t"}, title, n != null ? h("span", {class: "mt-section-n"}, int(n)) : null), end));
  },
  dl: function (pairs) {
    var dl = h("dl", {class: "mt-dl"});
    pairs.forEach(function (p) {
      if (!p) return;
      dl.appendChild(h("div", {class: "mt-dl-item" + (p.wide ? " mt-dl-wide" : ""), dataset: {k: p.k || null}}, h("dt", {title: p.title || null}, p.label), h("dd", {class: p.num ? "is-num" : null}, p.value == null || p.value === "" ? none("Not reported") : p.value)));
    });
    return dl;
  },
  callCtx: function (m) { var L = m.loan && m.loan.items[0]; return {kind: "building", title: m.title, addr: L ? m.detailAddr[L.ref] : m.addr, key: m.ref}; },
  tierNote: function (x) {
    if (x.tier === "partof" && x.bigger) return h("p", {class: "mt-section-sub"}, "From " + TOOL_NAME[DRV.parseRef(x.ref).tool] + "’s record for " + (x.addr || x.name || "a larger property") + ", which includes this building.");
    return null;
  },
  render: function (m, p) {
    var el = Rec.el; el.dataset.loaded = "1";
    var root = h("div", {class: "mt-record", dataset: {ref: m.ref}});
    root.appendChild(h("div", {class: "mt-rec-sentinel", style: "height:1px;margin-bottom:-1px"}));
    /* header */
    var also = Rec.also(m);
    var navs = [["sec-call", "Who to call", m.contacts ? m.contacts.n || 0 : null], ["sec-loan", "Loan", null], ["sec-owner", "Owner", null], ["sec-filings", "TOPA filings", m.filings.items.length], ["sec-listings", "Listings", m.listings.items.length], ["sec-sales", "Sales", m.sales.items.length], ["sec-links", "In other tools", m.links.items.length]];
    var nav = h("nav", {class: "mt-rec-nav", "aria-label": "Sections"});
    navs.forEach(function (n) { nav.appendChild(h("a", {href: "#" + n[0]}, n[1], n[2] != null ? [" ", h("span", {class: "mt-rec-nav-n"}, int(n[2]))] : null)); });
    var watch = Rec.watchBtn(m.watchKey);
    Rec.watchButton = watch;
    var head = h("header", {class: "mt-rec-head"},
      h("div", {class: "mt-rec-head-main"}, backLink(p),
        m.kindLabel && m.kindLabel !== "Building in LoanID" ? h("p", {class: "mt-rec-kind"}, m.kindLabel) : null,
        h("h1", {class: "mt-h1", title: m.fullTitle && m.fullTitle !== m.title ? m.fullTitle : null}, m.title),
        h("p", {class: "mt-rec-sub"}, [m.name, m.place].filter(Boolean).join(", ")),
        also),
      nav,
      h("div", {class: "mt-rec-actions"}, watch, Rec.copyBtn("building"), Rec.toolMenu(m, m.title)));
    root.appendChild(head);
    var fx = Rec.facts(m); if (fx) root.appendChild(fx);
    root.appendChild(Call.section(m.contacts, Rec.det, Rec.callCtx(m)));
    root.appendChild(Rec.loanSec(m));
    root.appendChild(Rec.ownerSec(m));
    root.appendChild(Rec.filingSec(m));
    root.appendChild(Rec.listingSec(m));
    root.appendChild(Rec.saleSec(m));
    root.appendChild(Rec.linkSec(m));
    clear(el).appendChild(root);
    Rec.sticky(root, head, nav);
  },
  also: function (m) {
    var same = [], part = [], incl = [];
    var seenTool = {}, TO = {loanid: 0, owner360: 1, topa: 2, marketiq: 3, mamfdeals: 4};
    m.links.items.forEach(function (l) {
      if (l.tier === "same" && l.tool !== m.tool && !seenTool[l.tool]) { seenTool[l.tool] = 1; same.push(l); }
      if (l.tier === "partof" && (l.tool === "owner360" || l.tool === "loanid")) (l.bigger ? part : incl).push(l);
    });
    if (!same.length && !part.length && !incl.length) return null;
    same.sort(function (a, b) { return TO[a.tool] - TO[b.tool]; });
    var p = h("p", {class: "mt-rec-also"});
    var jump = function (text) { var a = h("a", {href: "#sec-links"}, text); a.addEventListener("click", function (e) { e.preventDefault(); var s = $("sec-links"); if (s) s.scrollIntoView({block: "start"}); }); return a; };
    if (same.length) {
      add(p, "Also in ");
      same.forEach(function (l, i) { if (i) add(p, i === same.length - 1 ? " and " : ", "); add(p, jump(TOOL_NAME[l.tool])); });
      add(p, ". ");
    }
    if (part.length) {
      var l = part[0];
      add(p, "Part of "); add(p, jump(l.title)); add(p, " in " + TOOL_NAME[l.tool] + (part.length > 1 ? " and " + (part.length - 1) + " more" : "") + ". ");
    }
    var il = incl.filter(function (x) { return x.tool === "loanid"; });
    if (il.length) { add(p, "Includes "); add(p, jump(il.length + (il.length === 1 ? " LoanID parcel" : " LoanID parcels"))); add(p, "."); }
    return p;
  },
  facts: function (m) {
    var f = h("div", {class: "mt-facts"});
    /* only facts that have a value: a record from another tool does not open on a row of "Not reported" */
    var fact = function (label, value, note, title, k) { return h("div", {class: "mt-fact", title: title || null, dataset: {k: k || null}}, h("span", {class: "mt-fact-label"}, label), h("span", {class: "mt-fact-value"}, value), note ? h("span", {class: "mt-fact-note"}, note) : null); };
    /* units: the owning tool's count, the others behind a toggle only when they differ; never added up */
    var u = m.units.used;
    if (u) {
      var uf = fact("Units", int(u.units), null, null, "units");
      if (m.units.flag) uf.appendChild(h("span", {class: "mt-fact-note"}, h("span", {class: "mt-flag", title: "LoanID's own count for this parcel is " + int(m.units.flag.raw) + ", far more than any other tool"}, "LoanID count looks wrong (" + int(m.units.flag.raw) + ")")));
      if (m.units.all.length > 1 && m.units.differ) {
        var others = m.units.all.filter(function (x) { return x.units !== u.units; }).length;
        var tg = h("button", {class: "mt-disagree", type: "button", "aria-expanded": "false", "aria-controls": "mt-units-pop"}, others + (others === 1 ? " other count" : " other counts"));
        var pop = h("div", {class: "mt-pop", id: "mt-units-pop", role: "dialog", "aria-label": "Unit counts by tool", hidden: true});
        var lead = {parcel: "the apartments on this parcel", "loan property": "the units in the loan property", complex: "the units in the complex", "sale comp": "the units in the sale comp",
          property: "the units in the Owner 360 property", filing: "the units as filed", listing: "the units in the listing", land: "the units in the listing", sale: "the units at the sale"};
        pop.appendChild(h("p", {class: "mt-pop-lead"}, "This page uses " + int(u.units) + ": " + (lead[u.grain] || "the units") + ", from " + TOOL_NAME[u.tool] + "."));
        var tb = h("tbody");
        var what = function (x) {
          if (x.grain === "parcel") return "Apartments on the parcel";
          if (x.grain === "loan property") return "Units in the loan property";
          if (x.grain === "complex") return "Units in the complex";
          if (x.grain === "sale comp") return "Units in the sale comp";
          if (x.grain === "property") return "Units in the property" + (x.label && x.label !== m.title ? ", " + x.label : "");
          if (x.grain === "filing") return "Units as filed" + (x.date ? " on " + mdy(x.date) : "");
          if (x.grain === "listing" || x.grain === "land") return "Units in the listing";
          if (x.grain === "sale") return "Units at the sale" + (x.date ? " on " + mdy(x.date) : "");
          return "Units";
        };
        m.units.all.forEach(function (x) {
          var used = x === u || (x.ref === u.ref);
          tb.appendChild(h("tr", {class: used ? "is-used" : null, dataset: {ref: x.ref, also: x.also && x.also.length ? x.also.join(" ") : null}}, h("td", null, (x.tools || [x.tool]).map(function (t) { return TOOL_NAME[t]; }).join(", ")), h("td", {class: "is-num"}, int(x.units)),
            h("td", null, what(x) + (x.tier === "partof" && x.bigger ? ", covering more than this building" : "")), h("td", {class: "is-used-mark"}, used ? "Used on this page" : "")));
        });
        pop.appendChild(h("table", null, tb));
        tg.addEventListener("click", function (e) { e.stopPropagation(); var o = tg.getAttribute("aria-expanded") !== "true"; tg.setAttribute("aria-expanded", o ? "true" : "false"); pop.hidden = !o; });
        document.addEventListener("click", function cl(e) { if (!pop.isConnected) { document.removeEventListener("click", cl); return; } if (!pop.contains(e.target) && e.target !== tg) { pop.hidden = true; tg.setAttribute("aria-expanded", "false"); } });
        pop.addEventListener("keydown", function (e) { if (e.key === "Escape") { pop.hidden = true; tg.setAttribute("aria-expanded", "false"); tg.focus(); } });
        uf.appendChild(tg); uf.appendChild(pop);
      } else if (m.units.all.length > 1) uf.appendChild(h("span", {class: "mt-fact-note", title: m.units.all.map(function (x) { return TOOL_NAME[x.tool]; }).filter(function (t, i, a) { return a.indexOf(t) === i; }).join(", ")}, "All tools: " + int(u.units)));
      else uf.appendChild(h("span", {class: "mt-fact-note"}, TOOL_NAME[u.tool]));
      f.appendChild(uf);
    }
    var L = m.loan.items[0];
    if (L && L.score != null) f.appendChild(fact("LoanID priority", [h("span", {class: "mt-score"}, String(L.score))], L.tier2 ? h("span", {class: "mt-status mt-status--" + L.tier2}, TIER[L.tier2] || L.tier2) : null, SCORE_TITLE, "score"));
    if (L && L.balance != null) f.appendChild(fact("Loan balance", money(L.balance), L.blanket ? L.blanket.note : L.trepp ? "Trepp" : "Recorded mortgage", L.blanket ? "The same mortgage (lender, amount and maturity) is recorded on " + L.blanket.n + " LoanID parcels. Counted once in any total." : null, "balance"));
    if (L && L.mat) f.appendChild(fact("Maturity", L.matDays != null && L.matDays < 0 ? h("span", {class: "mt-matured"}, "Matured " + mdy(L.mat)) : mdy(L.mat), inDays(L.matDays), null, "mat"));
    var O = m.owner.owners[0];
    if (O) f.appendChild(fact("Owner", h("span", {class: "mt-trunc mt-fact-owner"}, link({v: "rec", r: O.ref}, O.name, null, {title: O.name})), "Owner 360 group", null, "owner"));
    else if (m.owner.deed[0]) f.appendChild(fact("Owner", h("span", {class: "mt-trunc mt-fact-owner", title: m.owner.deed[0]}, m.owner.deed[0]), "On the deed, LoanID", null, "owner"));
    var S0 = m.sales.items.filter(function (s) { return s.date; })[0];
    if (S0) f.appendChild(fact("Last sale", money(S0.price) || "Price not reported",
      [mdy(S0.date), S0.portfolio ? (S0.portfolioNote || "portfolio sale").replace(/^Part of/, "part of").replace(/^Covers/, "covers") : S0.ppu && S0.units ? money(S0.ppu) + " per unit (" + int(S0.units) + " units in the sale)" : null].filter(Boolean).join(", "),
      S0.portfolio ? "One price for several buildings: a per-unit figure for this building would be wrong" : null, "sale"));
    var A0 = m.listings.items.filter(function (l) { return l.status === "Active"; })[0];
    if (A0) f.appendChild(fact("Asking", money(A0.ask) || "Not given", "Listed " + mdy(A0.on_market), null, "ask"));
    return f.childNodes.length ? f : null;
  },
  loanSec: function (m) {
    var L = m.loan.items, first = L[0];
    var s = Rec.section("sec-loan", "Loan and priority", L.length > 1 ? L.length : null, [m.loan.prov], first ? first.ref : null, "Open in LoanID", {addr: first ? m.detailAddr[first.ref] : null});
    if (!L.length) {
      var acts = null;
      if (m.loan.search) {
        var sb = h("button", {class: "mt-btn mt-btn--sm", type: "button"}, ico("search"), "Search for “" + m.loan.search + "”");
        sb.addEventListener("click", function () { Search.input.value = m.loan.search; Search.input.focus(); Search.run(m.loan.search, perf()); });
        acts = h("div", {class: "mt-empty-acts"}, sb);
      }
      s.appendChild(h("div", {class: "mt-empty"}, h("p", null, h("strong", null, "No LoanID parcel matched this address."),
        m.loan.possible ? " " + m.loan.possible + (m.loan.possible === 1 ? " possibly related LoanID parcel is" : " possibly related LoanID parcels are") + " listed under In other tools." : ""), acts));
      return s;
    }
    L.forEach(function (x, i) {
      var blk = h("div", {class: "mt-loan", dataset: {ref: x.ref}});
      if (L.length > 1) blk.appendChild(h("p", {class: "mt-subhead"}, x.name ? x.name + ", " + (x.addr || "") : x.addr || ""));
      var tn = Rec.tierNote(x); if (tn) blk.appendChild(tn);
      blk.appendChild(Rec.dl([
        {k: "lender", label: "Lender", value: x.lender},
        {k: "score", label: "LoanID priority", title: SCORE_TITLE, value: x.score != null ? [h("span", {class: "mt-score"}, String(x.score)), x.tier2 ? h("span", {class: "mt-status mt-status--" + x.tier2}, TIER[x.tier2] || x.tier2) : null] : null},
        {k: "balance", label: "Balance", num: true, value: x.balance != null ? [money(x.balance), h("span", {class: "mt-src"}, x.blanket ? x.blanket.note : x.trepp ? "Trepp" : "Recorded mortgage")] : null},
        {k: "mat", label: "Maturity", num: true, value: x.mat ? [x.matDays != null && x.matDays < 0 ? h("span", {class: "mt-matured"}, mdy(x.mat)) : mdy(x.mat), " ", h("span", {class: "mt-faint"}, "(" + (x.matDays != null && x.matDays < 0 ? "matured " : "") + inDays(x.matDays).toLowerCase() + ")")] : null},
        {k: "units", label: "Units", num: true, value: x.units != null ? [int(x.units), h("span", {class: "mt-src"}, ({parcel: "on the parcel", "loan property": "in the loan property", complex: "in the complex", "sale comp": "in the sale comp"})[x.grain] || ""), x.unitsFlag ? h("span", {class: "mt-flag mt-flag--inline"}, "Looks wrong") : null] : null},
        {k: "distressed", label: "Distressed", value: x.distressed == null ? null : x.distressed ? "Yes" : "No"},
        {k: "sources", label: "Sources", value: ({reonomy: "Reonomy", both: "Reonomy and Trepp", trepp: "Trepp", costar: "CoStar", yardi: "Yardi", rod: "DC recorder"})[x.src] || x.src},
        x.recorder ? {k: "recorder", label: "DC recorder", value: x.recorder} : null,
        x.apn ? {k: "apn", label: "Parcel", value: h("span", {class: "mt-id"}, x.apn)} : null
      ]));
      blk.appendChild(h("div", {class: "mt-detail-slot", dataset: {ref: x.ref}}, h("p", {class: "mt-prov", style: "margin-top:8px"}, h("span", {class: "mt-spin", "aria-hidden": "true"}), "Loading loan details from LoanID")));
      s.appendChild(blk);
    });
    return s;
  },
  ownerSec: function (m) {
    var O = m.owner.owners[0];
    var s = Rec.section("sec-owner", "Owner", m.owner.owners.length > 1 ? m.owner.owners.length : null, [m.owner.prov], O ? O.ref : null, "Open in Owner 360");
    if (!O && !m.owner.deed.length) { s.appendChild(h("p", {class: "mt-empty"}, h("strong", null, "No owner group in Owner 360 for this building."))); return s; }
    m.owner.owners.forEach(function (o, i) {
      var prop = m.owner.props.filter(function (p) { return p.ref === o.viaProp; })[0];
      var blk = h("div", {class: "mt-owner", dataset: {ref: o.ref}});
      if (prop && prop.tier === "partof" && prop.bigger) blk.appendChild(h("p", {class: "mt-section-sub"}, "Owner 360 groups this building in " + (prop.name || prop.addr) + ", which includes it."));
      var nx = o.nextEvent;
      blk.appendChild(Rec.dl([
        {k: "group", label: "Owner group", value: link({v: "rec", r: o.ref}, o.name)},
        {k: "outreach", label: "Outreach", value: h("span", {class: "mt-outreach", dataset: {ref: o.ref}}, h("span", {class: "mt-faint"}, "Loading"))},
        i === 0 ? {k: "deed", label: "Owner on the deed", value: m.owner.deed.length ? m.owner.deed.join("; ") : null} : null,
        {k: "o360score", label: "Owner 360 call score", title: O360_TITLE, num: true, value: o.score != null ? [h("span", {class: "mt-score"}, String(o.score)), h("span", {class: "mt-faint"}, "out of 100")] : null},
        {k: "hq", label: "Based in", value: o.hq || null},
        {k: "portfolio", label: "Portfolio", value: o.n_props != null ? int(o.n_props) + (o.n_props === 1 ? " building, " : " buildings, ") + units(o.units) + " in LoanID markets" : null},
        o.debt != null ? {k: "debt", label: "Debt on record", num: true, value: [money(o.debt), h("span", {class: "mt-src"}, "Owner 360, whole portfolio")]} : null,
        {k: "next", label: "Next owner event", value: nx ? [nx.event + " " + mdy(nx.date), nx.property || nx.addr ? " at " + (nx.property || nx.addr) : ""].join("") : null}
      ]));
      s.appendChild(blk);
    });
    if (!O) s.appendChild(Rec.dl([{k: "deed", label: "Owner on the deed", value: m.owner.deed.join("; ")}, {k: "group", label: "Owner group", value: "Not grouped in Owner 360"}]));
    return s;
  },
  filingSec: function (m) {
    var F = m.filings.items;
    var s = Rec.section("sec-filings", "TOPA filings", F.length || null, [m.filings.prov], F[0] ? F[0].ref : null, "Open in TOPA Tracker");
    if (!F.length) {
      var dc = m.market === "dc" || /, DC\b/.test(m.place || "");
      s.appendChild(h("p", {class: "mt-empty"}, h("strong", null, dc ? "No TOPA filings for this building." : "TOPA covers Washington, DC only."),
        m.filings.possible ? " " + m.filings.possible + (m.filings.possible === 1 ? " possibly related filing is" : " possibly related filings are") + " listed under In other tools." : ""));
      return s;
    }
    s.appendChild(table([
      {key: "date", label: "Filed", num: true, sort: function (x) { return x.date; }, cell: function (x) { return mdy(x.date); }},
      {key: "tab", label: "Filing", sort: function (x) { return x.tabTitle; }, cell: function (x) { return h("span", null, link({v: "rec", r: x.ref}, x.tabTitle), x.type ? h("span", {class: "mt-cell-sub"}, x.type) : null); }},
      {key: "status", label: "Status", sort: function (x) { return x.state.status; }, cell: function (x) { return x.state.status ? h("span", {title: x.state.status === "Past 420 days" ? "More than 420 days since the offer of sale: the tenants' TOPA rights have run their course" : null}, x.state.label || x.state.status, x.state.stage ? h("span", {class: "mt-cell-sub"}, x.state.stage + ", day " + x.state.days) : x.state.toClose != null ? h("span", {class: "mt-cell-sub"}, "Closed in " + x.state.toClose + " days") : null) : null; }},
      {key: "units", label: "Units", num: true, sort: function (x) { return x.units; }, cell: function (x) { return x.units != null ? int(x.units) : null; }},
      {key: "price", label: "Price", num: true, sort: function (x) { return x.price; }, cell: function (x) { return money(x.price); }},
      {key: "buyer", label: "Buyer", sort: function (x) { return x.buyer; }, cell: function (x) { return x.buyer ? h("span", {class: "mt-trunc", title: x.buyer}, x.buyer) : null; }},
      {key: "seller", label: "Seller", cls: "mt-col-opt", sort: function (x) { return x.seller; }, cell: function (x) { return x.seller ? h("span", {class: "mt-trunc", title: x.seller}, x.seller) : null; }}
    ], F, {sortKey: "date", sortDir: "desc", open: function (x) { go({v: "rec", r: x.ref}); }, label: "TOPA filings",
      rowHook: function (tr, x) { tr.dataset.ref = x.ref; if (x.tier === "partof" && x.bigger) tr.title = "Filed for a larger address that includes this building"; }}));
    return s;
  },
  listingSec: function (m) {
    var Ls = m.listings.items;
    var s = Rec.section("sec-listings", "Listings", Ls.length || null, [m.listings.prov], Ls[0] ? Ls[0].ref : null, "Open in MarketIQ");
    if (!Ls.length) { s.appendChild(h("p", {class: "mt-empty"}, h("strong", null, "No MarketIQ listings for this building."))); return s; }
    s.appendChild(table([
      {key: "status", label: "Status", sort: function (x) { return x.status; }, cell: function (x) { return h("span", {class: x.status === "Active" ? "mt-status mt-status--active" : null, title: x.status === "Dead" ? "No longer active: listed more than " + Data.shelf() + " days ago, or taken off the market" : null}, x.statusText || x.status || "–"); }},
      {key: "on", label: "Listed", num: true, sort: function (x) { return x.on_market; }, cell: function (x) { return mdy(x.on_market); }},
      {key: "ask", label: "Asking", num: true, sort: function (x) { return x.ask; }, cell: function (x) { return x.ask != null ? money(x.ask) : none("not given"); }},
      {key: "ppu", label: "Per unit", num: true, sort: function (x) { return x.ppu; }, cell: function (x) { return money(x.ppu); }},
      {key: "cap", label: "Cap rate", num: true, sort: function (x) { return x.cap; }, cell: function (x) { return pct(x.cap); }},
      {key: "units", label: "Units", num: true, sort: function (x) { return x.units; }, cell: function (x) { return x.units != null ? int(x.units) : null; }},
      {key: "firm", label: "Broker", sort: function (x) { return x.firm; }, cell: function (x) { return x.firm ? h("span", {class: "mt-trunc", title: x.firm}, x.firm) : null; }},
      {key: "dom", label: "Days on market", num: true, sort: function (x) { return x.dom; }, cell: function (x) { return x.dom != null ? int(x.dom) : null; }},
      {key: "closed", label: "Closed", num: true, cls: "mt-col-opt", sort: function (x) { return x.sold; }, cell: function (x) { return x.sold ? [mdy(x.sold), x.price ? h("span", {class: "mt-cell-sub"}, money(x.price)) : null] : null; }}
    ], Ls, {sortKey: "on", sortDir: "desc", open: function (x) { go({v: "rec", r: x.ref}); }, label: "Listings", rowHook: function (tr, x) { tr.dataset.ref = x.ref; }}));
    s.appendChild(h("div", {class: "mt-detail-slot", dataset: {ref: Ls[0].ref, kind: "miq"}}));
    return s;
  },
  saleSec: function (m) {
    var Ss = m.sales.items, first = Ss.filter(function (x) { return x.tool !== "loanid"; })[0];
    var s = Rec.section("sec-sales", "Sales", Ss.length || null, m.sales.provs.slice(0, 1), first ? first.ref : null, first ? "Open in " + TOOL_NAME[first.tool] : "");
    if (!Ss.length) { s.appendChild(h("p", {class: "mt-empty"}, h("strong", null, "No recorded sales for this building."), " Checked MAMF Deals, MarketIQ, LoanID and TOPA Tracker comps.")); return s; }
    s.appendChild(table([
      {key: "date", label: "Sold", num: true, sort: function (x) { return x.date; }, cell: function (x) { return x.date ? mdy(x.date) : x.pending ? "Under contract" : null; }},
      {key: "price", label: "Price", num: true, sort: function (x) { return x.price; }, cell: function (x) { return money(x.price); }},
      {key: "units", label: "Units", num: true, title: "Units in the sale, as the sale records them", sort: function (x) { return x.units; }, cell: function (x) { return x.units != null ? int(x.units) : x.parcels > 1 ? h("span", {class: "mt-none", title: "LoanID records this sale on " + x.parcels + " parcels and has no unit count for the whole sale"}, x.parcels + " parcels") : null; }},
      {key: "ppu", label: "Per unit", num: true, sort: function (x) { return x.portfolio ? null : x.ppu; }, cell: function (x) { return x.portfolio ? h("span", {class: "mt-none", title: x.portfolioNote || "A portfolio sale"}, "Portfolio") : money(x.ppu); }},
      {key: "buyer", label: "Buyer", sort: function (x) { return x.buyer; }, cell: function (x) { return x.buyer ? h("span", {class: "mt-trunc", title: x.buyer}, x.buyer) : null; }},
      {key: "seller", label: "Seller", sort: function (x) { return x.seller; }, cell: function (x) { return x.seller ? h("span", {class: "mt-trunc", title: x.seller}, x.seller) : null; }},
      {key: "from", label: "From", sort: function (x) { return TOOL_NAME[x.tool]; }, cell: function (x) {
        var others = x.chips.filter(function (t) { return t !== x.tool; }).map(function (t) { return TOOL_NAME[t]; });
        return h("span", {class: "mt-sale-src", dataset: {chips: x.chips.join(" ")}}, TOOL_NAME[x.tool], x.tool === "loanid" ? h("span", {class: "mt-faint"}, " (CoStar)") : null, others.length ? h("span", {class: "mt-faint"}, " (also " + others.join(", ") + ")") : null, x.nm ? h("span", {class: "mt-cell-sub"}, x.nm) : null);
      }}
    ], Ss, {sortKey: "date", sortDir: "desc", open: function (x) { if (x.tool === "loanid") openInTool(x.ref, {addr: m.detailAddr[x.ref], fromLabel: m.title}); else go({v: "rec", r: x.ref}); }, label: "Sales",
      rowHook: function (tr, x) { tr.dataset.ref = x.ref; }}));
    return s;
  },
  linkSec: function (m) {
    var items = m.links.items;
    var s = Rec.section("sec-links", "In other tools", items.length || null, [{text: "Matched " + (m.links.built && etDateOfTs(m.links.built) ? mdy(etDateOfTs(m.links.built)) : "at an unknown date"), tool: "links", cadence: 1}], null, null);
    s.querySelector(".mt-prov").title = "Matches are rebuilt once a day from all five tools. Only direct matches to this record are shown.";
    if (!items.length) { s.appendChild(h("p", {class: "mt-empty"}, h("strong", null, "No matches in the other tools."), " Checked LoanID, Owner 360, TOPA Tracker, MarketIQ and MAMF Deals by address, parcel and CoStar property.")); return s; }
    [["same", "Same building"], ["partof", "Part of"], ["possible", "Possibly related"]].forEach(function (T) {
      var l = items.filter(function (x) { return x.tier === T[0]; });
      if (!l.length) return;
      var box = h("div", {class: "mt-links-items"});
      var row = h("div", {class: "mt-links-row", dataset: {tier: T[0]}}, h("span", {class: "mt-tier"}, T[1]), box);
      var shown = T[0] !== "possible" || Rec.showPossible;
      if (shown) l.forEach(function (x) {
        box.appendChild(h("div", {class: "mt-ref", dataset: {ref: x.ref, tier: x.tier}}, h("span", {class: "mt-ref-tool"}, TOOL_NAME[x.tool]),
          h("span", {class: "mt-ref-line"}, link({v: "rec", r: x.ref}, x.title, "mt-ref-name", {title: x.title}), x.unitsText ? h("span", {class: "mt-ref-units"}, x.unitsText) : null),
          h("span", {class: "mt-ref-why"}, x.why + (x.apn ? ". Parcel " + x.apn : ""))));
      });
      if (T[0] === "possible") {
        var b = h("button", {class: "mt-btn mt-btn--link mt-links-more", type: "button", "aria-expanded": shown ? "true" : "false"}, shown ? "Hide possibly related" : "Show " + l.length + " possibly related");
        b.addEventListener("click", function () { Rec.showPossible = !Rec.showPossible; var st = $("mt-view").scrollTop; var ns = Rec.linkSec(m); s.replaceWith(ns); $("mt-view").scrollTop = st; var nb = ns.querySelector(".mt-links-more"); if (nb) nb.focus(); });
        box.appendChild(b);
      }
      s.appendChild(row);
    });
    return s;
  },
  /* live detail, one POST per record open; on failure the index figures stay and the section says so */
  fill: function (m, d) {
    var root = Rec.el.querySelector(".mt-record"); if (!root) return;
    var failed = d && d.failed;
    Array.prototype.forEach.call(root.querySelectorAll(".mt-detail-slot"), function (slot) {
      var ref = slot.dataset.ref, it = d && d[ref];
      clear(slot);
      if (failed || !it || !it.ok) {
        if (slot.dataset.kind === "miq") return;
        var msg = failed ? "Live loan details from LoanID couldn’t load. The figures above are from the index, as dated in this section."
          : "LoanID has no live detail for this record" + (it && it.error ? " (" + it.error + ")" : "") + ". The figures above are from the index.";
        var retry = h("button", {class: "mt-btn mt-btn--sm", type: "button"}, "Try again");
        retry.addEventListener("click", function () { App.detailFail = false; Detail.cache.delete(ref); Rec.loadDetail(m, Rec.params); });
        slot.appendChild(h("div", {class: "mt-error", role: failed ? "alert" : null}, ico("alert", 16), h("span", null, msg), failed ? retry : null));
        return;
      }
      var x = it.data || {};
      if (it.tool === "loanid") Rec.fillLoan(slot, x, it);
      if (it.tool === "marketiq") Rec.fillListing(slot, x, it);
    });
    Array.prototype.forEach.call(root.querySelectorAll(".mt-outreach"), function (o) {
      var it = d && d[o.dataset.ref];
      clear(o);
      if (failed || !it || !it.ok) { o.appendChild(h("span", {class: "mt-faint"}, failed ? "Couldn’t load the live status" : "Not available")); return; }
      add(o, outreachText(it.data && it.data.outreach));
    });
  },
  fillLoan: function (slot, x, it) {
    var tl = x.trepp_loan || {};
    var pairs = [
      tl.rate_pct != null ? {k: "rate", label: "Rate", num: true, value: pct(tl.rate_pct) + (tl.rate_type ? " " + String(tl.rate_type).toLowerCase() : "")} : null,
      tl.originated ? {k: "originated", label: "Originated", num: true, value: mdy(tl.originated) || tl.originated} : null,
      tl.original_balance != null ? {k: "orig", label: "Original balance", num: true, value: money(tl.original_balance)} : null,
      tl.source || tl.loan_name ? {k: "loantype", label: "Loan", value: [tl.source, tl.loan_name].filter(Boolean).join(", ")} : null,
      tl.in_special_servicing != null ? {k: "ss", label: "Special servicing", value: tl.in_special_servicing ? "Yes" + (tl.special_servicer ? ", " + tl.special_servicer : "") : "No"} : null,
      tl.dscr != null ? {k: "dscr", label: "DSCR", num: true, value: (+tl.dscr).toFixed(2)} : null,
      tl.occupancy_pct != null ? {k: "occ", label: "Occupancy", num: true, value: Math.round(tl.occupancy_pct) + "%"} : null,
      x.year_built ? {k: "yb", label: "Year built", num: true, value: String(x.year_built)} : null,
      x.assessed_value && x.assessed_value.total != null ? {k: "assessed", label: "Assessed value", num: true, value: money(x.assessed_value.total) + (x.assessed_value.year ? " (" + x.assessed_value.year + ")" : "")} : null,
      x.last_sale && (x.last_sale.buyer || x.last_sale.seller) ? {k: "lastsale", label: "Last sale parties", value: [x.last_sale.buyer ? "Bought by " + x.last_sale.buyer : null, x.last_sale.seller ? "sold by " + x.last_sale.seller : null].filter(Boolean).join(", ")} : null,
      x.recorder_summary ? {k: "recsum", label: "Recorder summary", value: x.recorder_summary, wide: true} : null
    ].filter(Boolean);
    if (pairs.length) slot.appendChild(Rec.dl(pairs));
    var sc = x.score || {};
    if (sc.reasons && sc.reasons.length) {
      slot.appendChild(h("p", {class: "mt-subhead"}, "Why the score is " + (sc.total != null ? sc.total : "what it is")));
      var ul = h("ul", {class: "mt-reasons"}); sc.reasons.slice(0, 8).forEach(function (r) { ul.appendChild(h("li", null, String(r))); }); slot.appendChild(ul);
    }
    var rm = x.recorded_mortgages || {}, morts = [rm.latest, rm.earlier].filter(Boolean);
    if (morts.length) {
      slot.appendChild(h("p", {class: "mt-subhead"}, "Recorded mortgages"));
      slot.appendChild(table([
        {key: "recorded", label: "Recorded", num: true, sort: function (r) { return r.recorded; }, cell: function (r) { return mdy(r.recorded) || r.recorded; }},
        {key: "lender", label: "Lender", sort: function (r) { return r.lender; }, cell: function (r) { return r.lender; }},
        {key: "amount", label: "Amount", num: true, sort: function (r) { return r.amount; }, cell: function (r) { return money(r.amount); }},
        {key: "matures", label: "Matures", num: true, sort: function (r) { return r.matures; }, cell: function (r) { return mdy(r.matures) || r.matures; }}
      ], morts, {sortKey: "recorded", sortDir: "desc", label: "Recorded mortgages"}));
      if (rm.why) slot.appendChild(h("p", {class: "mt-foot-prov"}, String(rm.why)));
    }
    if (x.link && /^https:\/\//.test(x.link)) slot.appendChild(h("p", {class: "mt-foot-prov"}, h("a", {href: x.link, target: "_blank", rel: "noopener noreferrer"}, "LoanID source record")));
    var liveDate = it.as_of ? mdy(String(it.as_of).slice(0, 10)) : null, secDate = Rec.m && Rec.m.loan && Rec.m.loan.prov ? mdy(Rec.m.loan.prov.date) : null;
    /* one provenance line per section: the live details say their date only when it differs from the section's */
    if (liveDate && liveDate !== secDate) slot.appendChild(h("p", {class: "mt-foot-prov"}, "Loan details live from LoanID's snapshot of " + liveDate + "."));
  },
  fillListing: function (slot, x, it) {
    var pr = x.property_record || {};
    var pairs = [
      x.t12_noi != null ? {k: "noi", label: "T-12 NOI", num: true, value: money(x.t12_noi)} : null,
      pr.occupancy_pct != null ? {k: "occ", label: "Occupancy", num: true, value: Math.round(pr.occupancy_pct) + "%"} : null,
      pr.avg_in_place_rent != null ? {k: "rent", label: "Average rent", num: true, value: "$" + int(pr.avg_in_place_rent)} : null,
      x.broker_company ? {k: "brokerco", label: "Broker", value: x.broker_company} : null
    ].filter(Boolean);
    if (!pairs.length && !x.om_link) return;
    slot.appendChild(h("p", {class: "mt-subhead"}, "Listing details"));
    if (pairs.length) slot.appendChild(Rec.dl(pairs));
    if (x.om_link && /^https:\/\//.test(x.om_link)) slot.appendChild(h("p", {class: "mt-foot-prov"}, h("a", {href: x.om_link, target: "_blank", rel: "noopener noreferrer"}, "Offering memorandum")));
  }
};
/* Owner 360's live outreach in one line (worker/CONTRACT.md: status, assigned_to, next_step, notes, note_count) */
function lastNoteAt(o) { var a = (o && o.notes || []).map(function (n) { return String(n.at || ""); }).sort(); return a.length ? a[a.length - 1] : null; }
function outreachText(o) {
  if (o === null) return h("span", {class: "mt-faint"}, "Couldn’t read the outreach log");
  var nn = o ? (o.note_count != null ? o.note_count : (o.notes || []).length) : 0;
  if (!o || (!o.status && !nn && !o.assigned_to && !o.next_step)) return "No outreach recorded";
  var s = o.status ? String(o.status) : "No status";
  var parts = [s.charAt(0).toUpperCase() + s.slice(1)];
  if (o.next_step || o.next_step_date) parts.push("next step " + [o.next_step_date ? mdy(o.next_step_date) || o.next_step_date : null, o.next_step].filter(Boolean).join(", "));
  if (o.assigned_to_me) parts.push("assigned to you"); else if (o.assigned_to) parts.push("assigned to " + o.assigned_to);
  if (nn) { var la = lastNoteAt(o); parts.push(nn + (nn === 1 ? " note" : " notes") + (la ? ", last " + (mdy(la.slice(0, 10)) || "") : "")); }
  return parts.join(", ");
}

/* maturity cells: a past date reads "Matured 11/1/2024" and sorts after every date still ahead */
function matSort(x) { return x.mat ? (x.matDays != null && x.matDays < 0 ? "2" + String(99999999 - +x.mat.replace(/-/g, "")) : "1" + x.mat) : null; }
function matCell(x) { return x.mat ? x.matDays != null && x.matDays < 0 ? h("span", {class: "mt-matured", title: "This loan's maturity date has passed; it may have been extended or refinanced without a new recording"}, "Matured " + mdy(x.mat)) : mdy(x.mat) : null; }
var Owner = {
  deeds: [],
  callCtx: function (m) { return {kind: "owner", title: m.title, ownerRef: m.ref, key: m.ref}; },
  render: function (m, p) {
    var el = Rec.el; el.dataset.loaded = "1";
    /* Owner 360's entity (LLC) names from the index join the deed names now; the live ones when they arrive */
    if (m.entities && m.entities.length && !m._entMerged) { m.deeds = NM.deeds(m.deeds.concat(m.entities), m.title); m._entMerged = true; }
    var root = h("div", {class: "mt-record mt-record--owner", dataset: {ref: m.ref}});
    root.appendChild(h("div", {class: "mt-rec-sentinel", style: "height:1px;margin-bottom:-1px"}));
    var nav = h("nav", {class: "mt-rec-nav", "aria-label": "Sections"},
      h("a", {href: "#sec-call"}, "Who to call ", h("span", {class: "mt-rec-nav-n"}, int(m.contacts && m.contacts.n || 0))),
      h("a", {href: "#o-bldg"}, "Buildings ", h("span", {class: "mt-rec-nav-n"}, int(m.buildings.length))),
      h("a", {href: "#o-next"}, "Coming up ", h("span", {class: "mt-rec-nav-n"}, int(m.events.length))),
      h("a", {href: "#o-llc"}, "Owners on deeds ", h("span", {class: "mt-rec-nav-n"}, int(m.deeds.length))));
    var all = m.watchItems, n = all.length;
    var wall = h("button", {class: "mt-btn", type: "button"});
    var paint = function () {
      var on = n && all.every(function (it) { return Watch.has(it.ref); });
      wall.setAttribute("aria-pressed", on ? "true" : "false");
      wall.title = on ? "Stop watching all " + n : "Adds the owner’s " + n + " buildings to your watchlist";
      clear(wall); add(wall, [ico(on ? "star-on" : "star"), on ? [h("span", {class: "mt-btn-on"}, "Watching all " + n), h("span", {class: "mt-btn-off"}, "Stop watching all")] : "Watch all " + int(n) + (n === 1 ? " building" : " buildings")]);
      if (!n) wall.setAttribute("aria-disabled", "true");
    };
    paint(); Owner.paint = paint;
    wall.addEventListener("click", function () {
      if (all.every(function (it) { return Watch.has(it.ref); })) { all.forEach(function (it) { Watch.remove(it.ref, true); }); toast("Stopped watching " + n + " buildings."); }
      else { Watch.addMany(all.filter(function (it) { return !Watch.has(it.ref); })); toast("Watching " + n + " buildings of " + m.title + "."); }
      paint();
    });
    var open = h("button", {class: "mt-btn", type: "button"}, "Open in Owner 360");
    open.addEventListener("click", function () { openInTool(m.ref, {fromLabel: m.title}); });
    var head = h("header", {class: "mt-rec-head"},
      h("div", {class: "mt-rec-head-main"}, backLink(p), h("h1", {class: "mt-h1"}, m.title),
        h("p", {class: "mt-rec-sub"}, (m.okind && m.okind !== "Individual" ? m.okind + " owner group" : "Owner group") + (m.hq ? " based in " + m.hq : ""))),
      nav, h("div", {class: "mt-rec-actions"}, wall, Rec.copyBtn("owner"), open));
    root.appendChild(head);
    var fact = function (label, value, note, title, k) { if (value == null || value === "") return null; return h("div", {class: "mt-fact", title: title || null, dataset: {k: k}}, h("span", {class: "mt-fact-label"}, label), h("span", {class: "mt-fact-value"}, value), note ? h("span", {class: "mt-fact-note"}, note) : null); };
    /* known debt: Owner 360's own figure when it has one; else LoanID's balances on these buildings, one loan counted once */
    var debt = m.debt != null ? money(m.debt) : money(m.loanDebt);
    var debtNote = m.debt != null ? "Owner 360" : m.loanDebt != null ? "On " + m.withDebt + " of " + m.buildings.length + " buildings, LoanID" : null;
    var debtTitle = m.debt == null && m.shared ? m.loanCount + " loans; a mortgage recorded on several parcels is counted once" : null;
    root.appendChild(h("div", {class: "mt-facts"},
      fact("Buildings", int(m.n_props), "In LoanID markets", null, "nprops"),
      fact("Units", int(m.units), "Owner 360 count", null, "units"),
      fact("Known debt", debt, debtNote, debtTitle, "debt"),
      fact("Next maturity", m.nextMat ? mdy(m.nextMat.date) : null, m.nextMat ? m.nextMat.where : null, null, "nextmat"),
      fact("Owner 360 call score", m.score != null ? String(m.score) : null, m.score != null ? "Out of 100" : null, O360_TITLE, "score"),
      fact("Outreach", h("span", {class: "mt-outreach-v"}, h("span", {class: "mt-faint"}, "Loading")), null, null, "outreach")));
    /* buildings */
    var s1 = Rec.section("o-bldg", "Buildings", m.buildings.length, [m.prov, m.loanProv ? Object.assign({}, m.loanProv, {text: "loans from " + m.loanProv.text.replace(/ data as of /, " as of ")}) : null], null, null);
    if (!m.buildings.length) s1.appendChild(h("p", {class: "mt-empty"}, h("strong", null, "No buildings for this owner in the LoanID markets.")));
    else s1.appendChild(table([
      {key: "addr", label: "Building", sort: function (x) { return x.addr; }, cell: function (x) { return h("span", null, h("a", {href: href({v: "rec", r: x.lidRef || x.ref}), tabindex: "-1", class: "mt-trunc", title: x.addr || x.name || ""}, x.addr || x.name || "Unknown address"), x.name && x.addr ? h("span", {class: "mt-cell-sub mt-trunc", title: x.name}, x.name) : null); }},
      {key: "market", label: "Market", sort: function (x) { return x.marketName; }, cell: function (x) { return x.marketName; }},
      {key: "units", label: "Units", num: true, sort: function (x) { return x.units; }, cell: function (x) { return x.units != null ? int(x.units) : null; }},
      {key: "balance", label: "Loan balance", num: true, sort: function (x) { return x.balance; }, cell: function (x) { return x.balance == null ? null : h("span", null, money(x.balance), x.blanket ? h("span", {class: "mt-cell-sub", title: "The same mortgage is recorded on " + x.blanket.n + " LoanID parcels; the known debt above counts it once"}, "1 loan, " + x.blanket.n + " parcels") : null); }},
      {key: "mat", label: "Maturity", num: true, firstDir: "asc", sort: matSort, cell: matCell},
      {key: "score", label: "LoanID priority", title: SCORE_TITLE, sort: function (x) { return x.score; }, cell: function (x) { return x.score != null ? [h("span", {class: "mt-score"}, String(x.score)), x.tier ? h("span", {class: "mt-status mt-status--" + x.tier}, TIER[x.tier]) : null] : null; }},
      {key: "sale", label: "Last sale", num: true, cls: "mt-col-opt", sort: function (x) { return x.sale_date; }, cell: function (x) { return mdy(x.sale_date); }},
      {key: "act", label: "Actions", sr: true, cls: "is-act", cell: function (x) { return Owner.rowMenu(x, m); }}
    ], m.buildings, {sortKey: m.hasMat ? "mat" : "score", sortDir: m.hasMat ? "asc" : "desc", open: function (x) { go({v: "rec", r: x.lidRef || x.ref}); }, label: "Buildings",
      rowHook: function (tr, x) { tr.dataset.ref = x.ref; }, keys: function (e, x) { if ((e.key === "w" || e.key === "W") && !e.ctrlKey && !e.metaKey) { Watch.toggle({ref: x.watchRef || x.ref, label: x.addr, kind: "building", addr: x.addr}); return true; } return false; }}));
    root.appendChild(Call.section(m.contacts, null, Owner.callCtx(m)));
    root.appendChild(s1);
    var s2 = Rec.section("o-next", "Coming up", m.events.length || null, [m.prov]);
    if (!m.events.length) s2.appendChild(h("p", {class: "mt-empty"}, h("strong", null, "No dated events ahead for this owner."), " Owner 360 tracks loan maturities, HAP contracts, offers of sale and distress filings."));
    else s2.appendChild(table([
      {key: "date", label: "Date", num: true, sort: function (x) { return x.date; }, cell: function (x) { return mdy(x.date); }},
      {key: "event", label: "What happens", sort: function (x) { return x.event; }, cell: function (x) { return x.event; }},
      {key: "where", label: "Building", sort: function (x) { return x.property || x.addr; }, cell: function (x) { return x.lidRef || x.prop_ref ? h("a", {href: href({v: "rec", r: x.lidRef || x.prop_ref}), tabindex: "-1"}, x.property || x.addr || "") : x.property || x.addr; }},
      {key: "units", label: "Units", num: true, sort: function (x) { return x.units; }, cell: function (x) { return x.units != null ? int(x.units) : null; }}
    ], m.events, {sortKey: "date", sortDir: "asc", open: function (x) { if (x.lidRef || x.prop_ref) go({v: "rec", r: x.lidRef || x.prop_ref}); }, label: "Coming up"}));
    root.appendChild(s2);
    var s3 = Rec.section("o-llc", "Owners on deeds", m.deeds.length || null, [{text: "Grouped by Owner 360, names from LoanID", tool: "owner360", cadence: 14}]);
    Owner.deeds = m.deeds.slice();
    var ul = h("ul", {class: "mt-cols", id: "o-llc-list"});
    m.deeds.forEach(function (d) { ul.appendChild(h("li", {title: d}, d)); });
    if (!m.deeds.length) s3.appendChild(h("p", {class: "mt-empty"}, h("strong", null, "No deed owners in LoanID for these buildings.")));
    else s3.appendChild(ul);
    root.appendChild(s3);
    clear(el).appendChild(root);
    Rec.sticky(root, head, nav);
  },
  rowMenu: function (x, m) {
    var b = h("button", {class: "mt-row-menu", type: "button", "aria-label": "Actions for " + (x.addr || "this building"), "aria-haspopup": "menu"}, ico("more", 16));
    b.addEventListener("click", function (e) {
      e.stopPropagation();
      var ref = x.watchRef || x.ref, w = Watch.has(ref);
      Menu.open(b, [
        {label: "Open", icon: "building", run: function () { go({v: "rec", r: x.lidRef || x.ref}); }},
        x.lidRef ? {label: "Open in LoanID", icon: "loanid", run: function () { openInTool(x.lidRef, {fromLabel: m.title}); }} : null,
        {label: "Open in Owner 360", icon: "owner360", run: function () { openInTool(x.ref, {fromLabel: m.title}); }},
        "-",
        {label: w ? "Stop watching" : "Watch this building", icon: w ? "star-on" : "star", key: "W", run: function () { Watch.toggle({ref: ref, label: x.addr, kind: "building", addr: x.addr}); }}
      ].filter(Boolean));
    });
    return b;
  },
  fill: function (m, d) {
    var it = d && d[m.ref], v = Rec.el.querySelector(".mt-outreach-v");
    if (v) { clear(v); if (d && d.failed) add(v, h("span", {class: "mt-faint", title: "The live outreach status couldn’t load"}, "Unavailable")); else if (!it || !it.ok) add(v, none("Not reported")); else { var o = it.data && it.data.outreach, la = lastNoteAt(o); add(v, o === null ? "Unavailable" : o && o.status ? String(o.status).charAt(0).toUpperCase() + String(o.status).slice(1) : "None recorded"); if (o && (o.next_step_date || la)) v.parentNode.appendChild(h("span", {class: "mt-fact-note"}, o.next_step_date ? "Next step " + (mdy(o.next_step_date) || "") : "Last note " + (mdy(la.slice(0, 10)) || ""))); } }
    if (it && it.ok && it.data && it.data.entity_names && it.data.entity_names.length) Owner.setDeeds(m, Owner.deeds.concat(it.data.entity_names.map(function (e) { return e && e.name; }).filter(Boolean)));
  },
  /* the deed list, merged with Owner 360's live entity names: one normaliser, one sort, and the counts follow the list */
  setDeeds: function (m, names) {
    var list = NM.deeds(names, m.title), ul = $("o-llc-list"), sec = $("o-llc");
    if (!sec) return;
    if (!ul) { var e = sec.querySelector(".mt-empty"); if (e) e.remove(); ul = h("ul", {class: "mt-cols", id: "o-llc-list"}); sec.appendChild(ul); }
    clear(ul);
    list.forEach(function (d) { ul.appendChild(h("li", {title: d}, d)); });
    var n = sec.querySelector(".mt-section-n");
    if (n) n.textContent = int(list.length); else if (list.length) sec.querySelector(".mt-section-title").appendChild(h("span", {class: "mt-section-n"}, int(list.length)));
    var navN = Rec.el.querySelector('.mt-rec-nav a[href="#o-llc"] .mt-rec-nav-n'); if (navN) navN.textContent = int(list.length);
  }
};

/* ---------------------------------------------------------------------------------------------- Watchlist */
var WatchPage = {
  el: null, rows: null, filter: "all", snap: null, seq: 0,
  mount: function (el) { WatchPage.el = el; },
  show: function () {
    var list = Watch.list();
    if (!list.length) { WatchPage.empty(); return; }
    if (!App.ready) { if (App.empty) return emptyIndex(WatchPage.el, "Watchlist"); skeleton(WatchPage.el, "page", "Watchlist"); return; }
    var seq = ++WatchPage.seq;
    WatchPage.snap = lsGet("wsnap", null);
    W.call("watch", {items: list, today: etToday()}).then(function (r) {
      if (seq !== WatchPage.seq || !r.ok) return;
      /* items saved under a filing or listing, or found again by address, are kept under their building from now on */
      if (r.rekey && r.rekey.length && Watch.rekey(r.rekey)) return;   /* the change re-renders this page */
      WatchPage.rows = r.rows; WatchPage.render(); Views.restore(Views.params);
    });
  },
  hide: function () { WatchPage.saveSnap(); },
  refresh: function () { WatchPage.show(); },
  watchChanged: function () { WatchPage.show(); },
  reset: function () { WatchPage.rows = null; },
  saveSnap: function () {
    if (!WatchPage.rows) return;
    var s = {at: now(), day: etToday(), items: {}};
    WatchPage.rows.forEach(function (r) { s.items[r.ref] = {owner: r.owner || null, latest: r.latest ? r.latest.text : null, balance: r.balance, mat: r.mat}; });
    lsSet("wsnap", s);
  },
  changes: function (r) {
    var s = WatchPage.snap && WatchPage.snap.items && WatchPage.snap.items[r.ref];
    if (!s) return null;
    var c = {};
    if ((s.owner || null) !== (r.owner || null) && s.owner) c.owner = s.owner;
    var lt = r.latest ? r.latest.text : null;
    if (lt && s.latest !== lt && !(r.latest && r.latest.sticky)) c.latest = s.latest || "new";
    if (s.balance !== r.balance && s.balance != null) c.balance = s.balance;
    if (s.mat !== r.mat && s.mat) c.mat = s.mat;
    return Object.keys(c).length ? c : null;
  },
  empty: function () {
    var b = h("button", {class: "mt-btn mt-btn--primary", type: "button"}, "Find a building", h("kbd", {class: "mt-kbd"}, IS_MAC ? "⌘K" : "Ctrl K"));
    b.addEventListener("click", function () { MT.keys.run("search"); });
    clear(WatchPage.el).appendChild(h("div", {class: "mt-page"}, h("div", {class: "mt-page-head"}, h("div", {class: "mt-page-head-main"}, h("h1", {class: "mt-h1"}, "Watchlist"))),
      h("div", {class: "mt-empty-page"}, h("h2", {class: "mt-h2"}, "You’re not watching any buildings yet"),
        h("p", null, "Watched buildings show their new filings, listings, sales and loan dates here and first on Today. To watch one, choose Watch on its page, or press W on a search result."),
        h("div", {class: "mt-page-actions"}, b))));
    WatchPage.el.dataset.loaded = "1";
  },
  render: function () {
    var el = WatchPage.el, rows = WatchPage.rows || [];
    el.dataset.loaded = "1";
    var notes = lsGet("notes", {}) || {};
    var today = etToday();
    var ch = 0, m12 = 0, tp = 0;
    rows.forEach(function (r) { r._ch = WatchPage.changes(r); if (r._ch) ch++; if (r.matDays != null && r.matDays <= 365) m12++; if (r.filings) tp++; });
    var F = {all: function () { return true; }, changed: function (r) { return !!r._ch; }, mat: function (r) { return r.matDays != null && r.matDays <= 365; }, topa: function (r) { return r.filings > 0; }};
    var shown = rows.filter(F[WatchPage.filter] || F.all);
    var page = h("div", {class: "mt-page"});
    page.appendChild(h("div", {class: "mt-page-head"}, h("div", {class: "mt-page-head-main"}, h("h1", {class: "mt-h1"}, "Watchlist", h("span", {class: "mt-h1-aside"}, int(rows.length) + (rows.length === 1 ? " building" : " buildings"))))));
    var seg = h("div", {class: "mt-seg", role: "radiogroup", "aria-label": "Show"});
    var since = WatchPage.snap ? mdy(etDateOfTs(WatchPage.snap.at)) : null;
    [["all", "All", rows.length], ["changed", "Changed since you looked", ch, since ? "Bold values changed since you last opened the watchlist (" + since + ")" : "Nothing to compare yet: this is your first visit"], ["mat", "Matured or maturing within 12 months", m12], ["topa", "Has a TOPA filing", tp]].forEach(function (s) {
      var on = WatchPage.filter === s[0];
      var b = h("button", {class: "mt-seg-item", type: "button", role: "radio", "aria-checked": on ? "true" : "false", tabindex: on ? "0" : "-1", title: s[3] || null}, s[1], " ", h("span", {class: "mt-seg-n"}, int(s[2])));
      b.addEventListener("click", function () { WatchPage.filter = s[0]; WatchPage.render(); });
      seg.appendChild(b);
    });
    segKeys(seg);
    var dens = lsGet("density", "default");
    var rh = h("button", {class: "mt-btn mt-btn--quiet mt-btn--sm", type: "button", "aria-haspopup": "menu", "aria-expanded": "false"}, ico("density"), "Row height");
    rh.addEventListener("click", function () { Menu.open(rh, [["compact", "Compact"], ["default", "Default"], ["comfortable", "Comfortable"]].map(function (d) { return {label: d[1] + (dens === d[0] ? " (current)" : ""), icon: dens === d[0] ? "check" : null, run: function () { lsSet("density", d[0]); WatchPage.render(); }}; })); });
    var exp = h("button", {class: "mt-btn mt-btn--sm", type: "button"}, ico("download"), "Export " + int(shown.length) + (shown.length === 1 ? " row" : " rows"));
    exp.addEventListener("click", function () { WatchPage.exportCsv(shown); });
    var withCall = shown.filter(function (r) { return r.call; }).length;
    var cl = h("button", {class: "mt-btn mt-btn--sm", type: "button", title: "One line per person with a phone or email on the " + int(shown.length) + " buildings shown: name, role, phone, email, building, owner and loan maturity", disabled: withCall ? null : true}, ico("phone"), "Export call list");
    cl.addEventListener("click", function () { Call.exportCsv(shown); });
    page.appendChild(h("div", {class: "mt-toolbar"}, seg, h("div", {class: "mt-toolbar-end"}, rh, exp, cl)));
    var t = table([
      {key: "title", label: "Building", sort: function (r) { return r.title; }, cell: function (r) {
        var note = notes[r.ref];
        return h("span", null, h("a", {href: href({v: "rec", r: r.open || r.ref}), tabindex: "-1"}, r.title || dispAddr(r.label) || ""),
          note ? h("span", {class: "mt-ico mt-ico--14 mt-ico-note mt-note-flag", title: "Note: " + note, "aria-label": "Has a note"}) : null,
          r.how === "missing" ? h("span", {class: "mt-cell-sub"}, h("span", {class: "mt-flag"}, "Not in the current index")) : r.place ? h("span", {class: "mt-cell-sub"}, r.place) : null);
      }},
      {key: "owner", label: "Owner", sort: function (r) { return r.owner; }, cell: function (r) { return r.owner ? h("span", null, h("span", {class: "mt-trunc" + (r._ch && r._ch.owner ? " mt-changed" : ""), title: r.owner}, r.owner), r._ch && r._ch.owner ? h("span", {class: "mt-was"}, "was " + r._ch.owner) : null) : null; }},
      {key: "units", label: "Units", num: true, sort: function (r) { return r.units; }, cell: function (r) { return r.units != null ? int(r.units) : null; }},
      {key: "balance", label: "Loan balance", num: true, sort: function (r) { return r.balance; }, cell: function (r) { return r.balance != null ? h("span", null, h("span", {class: r._ch && r._ch.balance != null ? "mt-changed" : null}, money(r.balance)), r._ch && r._ch.balance != null ? h("span", {class: "mt-was"}, "was " + money(r._ch.balance)) : r.blanket ? h("span", {class: "mt-cell-sub", title: r.blanket.note}, "1 loan, " + r.blanket.n + " parcels") : null) : null; }},
      {key: "mat", label: "Maturity", num: true, firstDir: "asc", sort: matSort, cell: function (r) { return r.mat ? h("span", null, h("span", {class: r._ch && r._ch.mat ? "mt-changed" : null}, matCell(r)), r._ch && r._ch.mat ? h("span", {class: "mt-was"}, "was " + mdy(r._ch.mat)) : null) : null; }},
      {key: "score", label: "LoanID priority", title: SCORE_TITLE, sort: function (r) { return r.score; }, cell: function (r) { return r.score != null ? [h("span", {class: "mt-score"}, String(r.score)), r.tier ? h("span", {class: "mt-status mt-status--" + r.tier}, TIER[r.tier]) : null] : null; }},
      {key: "latest", label: "Latest event", title: "The newest dated event in any tool: a filing, listing, sale, recorder filing or past maturity", cls: "is-wrap", sort: function (r) { return r.latest ? r.latest.date : null; }, cell: function (r) {
        if (!r.latest) return h("span", {class: "mt-faint"}, "No dated events");
        var c = r._ch && r._ch.latest;
        return h("span", null, h("span", {class: c ? "mt-changed" : r.latest.before ? "mt-faint" : null, title: r.latest.before ? "Before you added this building" : null}, r.latest.text), c ? h("span", {class: "mt-was"}, c === "new" ? "New since " + since : "was " + c) : null);
      }},
      {key: "at", label: "Added", num: true, cls: "mt-col-wide", sort: function (r) { return r.at; }, cell: function (r) { return r.at ? mdy(etDateOfTs(r.at)) : null; }},
      {key: "note", label: "Note", cls: "mt-col-opt", tdCls: "mt-note-cell mt-col-opt", blank: true, cell: function (r) { return notes[r.ref] ? h("span", {class: "mt-note", title: notes[r.ref]}, notes[r.ref]) : ""; }},
      {key: "call", label: "Who to call", sr: true, cls: "is-act mt-col-call", blank: true, cell: function (r) { return r.call ? Call.iconBtn(r.open || r.ref, r.title || dispAddr(r.label) || "this building", r.call) : ""; }},
      {key: "act", label: "Actions", sr: true, cls: "is-act", cell: function (r) { return WatchPage.rowMenu(r); }}
    ], shown, {sortKey: "mat", sortDir: "asc", cls: dens !== "default" ? "mt-table--" + dens : null, open: function (r) { go({v: "rec", r: r.open || r.ref}); }, label: "Watchlist",
      rowHook: function (tr, r) {
        tr.dataset.ref = r.ref;
        var nc = tr.querySelector(".mt-note-cell");
        if (nc) { nc.setAttribute("title", notes[r.ref] ? "Edit note" : "Add note"); nc.addEventListener("click", function (e) { e.stopPropagation(); WatchPage.editNote(nc, r); }); }
      },
      keys: function (e, r) {
        if ((e.key === "w" || e.key === "W" || e.key === "Delete") && !e.ctrlKey && !e.metaKey && !e.altKey) { Watch.remove(r.ref); return true; }
        if (e.key === "n" && !e.ctrlKey && !e.metaKey) { var nc = e.target.querySelector(".mt-note-cell"); if (nc) WatchPage.editNote(nc, r); return true; }
        if ((e.key === "c" || e.key === "C") && !e.ctrlKey && !e.metaKey && !e.altKey) { var cb = e.target.querySelector(".mt-call-btn"); if (cb) { cb._kbd = true; Call.openPop(cb, cb.dataset.ref, r.title || "this building"); } return true; }
        return false;
      }});
    page.appendChild(t);
    if (!shown.length) page.appendChild(h("p", {class: "mt-empty", style: "padding:12px 0"}, WatchPage.filter === "changed" ? "Nothing changed since you last looked" + (since ? " on " + since : "") + "." : "None of your watched buildings match this view."));
    var lp = App.state && App.state.prov && App.state.prov.loanid;
    page.appendChild(h("p", {class: "mt-foot-prov"}, "Units, loans and priority from LoanID" + (lp && lp.date ? " as of " + mdy(lp.date) : "") + ". Owners from Owner 360, else the deed. Changes compare with your last visit."));
    var st = $("mt-view").scrollTop, ae = document.activeElement, fref = ae && ae.tagName === "TR" && el.contains(ae) ? ae.dataset.ref : null;
    clear(el).appendChild(page);
    $("mt-view").scrollTop = st;
    if (fref) { var tr = el.querySelector("tbody tr[data-ref=\"" + CSS.escape(fref) + "\"]"); if (tr) { el.querySelectorAll("tbody tr").forEach(function (x) { x.setAttribute("tabindex", x === tr ? "0" : "-1"); }); tr.focus({preventScroll: true}); } }
  },
  rowMenu: function (r) {
    var b = h("button", {class: "mt-row-menu", type: "button", "aria-label": "Actions for " + (r.title || r.label || "this building"), "aria-haspopup": "menu"}, ico("more", 16));
    b.addEventListener("click", function (e) {
      e.stopPropagation();
      var td = b.closest("tr") && b.closest("tr").querySelector(".mt-note-cell");
      Menu.open(b, [
        {label: "Open", icon: "building", run: function () { go({v: "rec", r: r.open || r.ref}); }},
        r.lidRef ? {label: "Open in LoanID", icon: "loanid", run: function () { openInTool(r.lidRef, {fromLabel: "Watchlist"}); }} : null,
        {label: "Edit note", icon: "note", key: "N", run: function () { if (td) WatchPage.editNote(td, r); }},
        "-",
        {label: "Stop watching", icon: "star-on", key: "W", run: function () { Watch.remove(r.ref); }}
      ].filter(Boolean));
    });
    return b;
  },
  editNote: function (td, r) {
    if (td.querySelector("input")) return;
    var notes = lsGet("notes", {}) || {};
    var inp = h("input", {type: "text", class: "mt-search-input", value: notes[r.ref] || "", "aria-label": "Note for " + (r.title || ""), maxlength: "300", style: "width:100%;height:28px;border:1px solid var(--mt-line-strong);border-radius:4px;padding:0 6px;font:inherit"});
    clear(td).appendChild(inp);
    td.classList.remove("mt-col-opt");
    inp.focus(); inp.select();
    var done = function (save) {
      if (save) { var v = inp.value.trim(); if (v) notes[r.ref] = v; else delete notes[r.ref]; lsSet("notes", notes); }
      WatchPage.render();
    };
    inp.addEventListener("keydown", function (e) { e.stopPropagation(); if (e.key === "Enter") done(true); if (e.key === "Escape") done(false); });
    inp.addEventListener("blur", function () { done(true); });
  },
  exportCsv: function (rows) {
    var notes = lsGet("notes", {}) || {};
    /* spreadsheet formula guard (finding 11): a value that a spreadsheet would read as a formula, also after leading
       spaces, or that starts with a tab or carriage return, gets a leading apostrophe; then RFC 4180 quoting */
    var esc = csvCell;
    var lines = [["Building", "Place", "Owner", "Units", "Loan balance", "Maturity", "LoanID priority", "Tier", "Latest event", "Note", "Terminal link"].join(",")];
    rows.forEach(function (r) { lines.push([r.title, r.place, r.owner, r.units, r.balance, r.mat, r.score, r.tier, r.latest ? r.latest.text : "", notes[r.ref] || "", location.origin + location.pathname + href({v: "rec", r: r.open || r.ref})].map(esc).join(",")); });
    var blob = new Blob([lines.join("\r\n")], {type: "text/csv"});
    var a = h("a", {href: URL.createObjectURL(blob), download: "watchlist-" + etToday() + ".csv"});
    document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    toast("Exported " + rows.length + (rows.length === 1 ? " row." : " rows."));
  }
};

/* ============================================================================================ keys */
var gAt = 0;
window.addEventListener("keydown", function (e) {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || typing()) return;
  if (document.getElementById("mt-gate") && !$("mt-gate").hidden) return;
  if (e.key === "g" || e.key === "G") { gAt = now(); return; }
  if (now() - gAt < 1200) {
    if (e.key === "t" || e.key === "T") { e.preventDefault(); gAt = 0; go({v: "today"}); return; }
    if (e.key === "w" || e.key === "W") { e.preventDefault(); gAt = 0; go({v: "watch"}); return; }
  }
  if (e.target && e.target.closest && e.target.closest(".mt-feed-row, tr, .mt-menu")) return;
  if ((e.key === "w" || e.key === "W") && Views.cur === "rec" && Rec.watchButton && Rec.watchButton.isConnected && !e.shiftKey) { e.preventDefault(); Rec.watchButton.click(); return; }
  if (e.key === "E" && e.shiftKey && Views.cur === "today") { e.preventDefault(); Today.markAll(); }
});
/* rows for the shortcuts sheet; a row whose name the shell already lists ("Today  Alt 1") is merged into it: "Alt 1 or G then T" */
MT.keys.extra = (MT.keys.extra || []).concat([["Today", "or", "G", "then", "T"], ["Watchlist", "Alt 7", "or", "G", "then", "W"], ["Move in a list", "J", "K"], ["Open the row", "Enter"], ["Watch or stop watching", "W"], ["Who to call on the row", "C"], ["Mark as seen", "E"], ["Mark all as seen", "Shift E"]]);

/* ============================================================================================ wiring */
Views.register("today", Today);
Views.register("search", SearchPage);
Views.register("rec", Rec);
Views.register("watch", WatchPage);
Search.wire();

MT.on("auth", function (e) {
  if (e.type === "signin") { Seen.reset(); Data.start(MT.auth.user); }
  else if (e.type === "renew") {
    /* the shell never sends a renew for another person; if it ever did, start over as that person */
    if (Data.user && String(Data.user.email || "").toLowerCase() !== me()) { App.forget(); Data.start(MT.auth.user); return; }
    W.call("token", {token: MT.auth.token()}); Watch.flush(); Data.sync(false);
  }
  /* the session is ending: this person's queued watchlist changes go now, as this person, with this person's token */
  else if (e.type === "ending") { Watch.ending(String(e.user && e.user.email || "").toLowerCase(), e.token); }
  else if ((e.type === "signout" || e.type === "401") && !e.expiry) App.forget();
});
/* nothing of the last person stays in memory or on screen: index state, watchlist, seen marks, the trail of pages,
   remembered scrolls, live detail, the open search (the shell clears #mt-view, #mt-q and the user's mt_ keys) */
App.forget = function () {
  Data.stop(); Seen.reset(); Detail.cache = new Map();
  App.trail = []; App.scrollMemo = {}; App.openedFrom = null; App.restoreNext = null; App.wantScroll = null; App.lastOpen = null; App.state = null;
  Views.cur = null; Views.params = null;
  Search.q = ""; Search.res = null; Search.rows = []; Search.active = -1; Search.qid++; if (Search.open) Search.hide();
  if (Rec.obs) { Rec.obs.disconnect(); Rec.obs = null; }
  if (Rec.scrollFn && $("mt-view")) { $("mt-view").removeEventListener("scroll", Rec.scrollFn); Rec.scrollFn = null; }
  Rec.params = null; Rec.det = null; Rec.watchButton = null;
  Menu.close();
  Call.closePop(); Call.open = {}; Call.last = null; App.lastCallCsv = null;
  var c = document.querySelector('#mt-rail [data-view="today"] .mt-rail-count'); if (c) c.remove();
};
/* a deliberate sign-out removes this person's data from this browser; private notes live only here, so say so first */
MT.auth.beforeSignOut = function () {
  var n = Object.keys(lsGet("notes", {}) || {}).length;
  return n ? "Your " + (n === 1 ? "note" : n + " notes") + " on watched buildings " + (n === 1 ? "is" : "are") + " kept only in this browser. Signing out removes " + (n === 1 ? "it" : "them") + " from here, along with your recent searches and Today's seen marks." : null;
};
window.addEventListener("focus", function () {
  if (!MT.auth.token() || now() - Data.focusAt < 60e3) return;
  Data.focusAt = now(); Data.sync(false); Watch.flush();
});
setInterval(function () { if (App.pendingSwap) Swap.try(); }, 1500);
/* the shell signed in before this script ran (cannot happen with defer ordering, but be safe) */
if (MT.auth && MT.auth.user && MT.auth.state && MT.auth.state() === "signed-in") Data.start(MT.auth.user);
})();
