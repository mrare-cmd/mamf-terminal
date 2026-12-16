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
var MARKET = {dc: "Washington, DC", montgomery: "Montgomery County", princegeorges: "Prince George’s County", baltimore: "Baltimore City", hampton: "Hampton Roads", nova: "Northern Virginia"};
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
/* only a date that exists is printed: "2026-13-45" is not shown as 13/45/2026 (review nit) */
function mdy(s) { if (!isDate(s)) return null; var mo = +s.slice(5, 7), d = +s.slice(8, 10), y = +s.slice(0, 4), t = new Date(Date.UTC(y, mo - 1, d)); return t.getUTCMonth() === mo - 1 && t.getUTCDate() === d ? mo + "/" + d + "/" + y : null; }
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
/* a phone number or an email typed into search replaces the current history entry instead of adding one, so it does not
   stay in the browser's history after sign-out (the shell also strips q from the address bar then; review nit) */
function contactQ(q) { q = String(q || "").trim(); return /@/.test(q) || (/^[\d\s().+\-\/]+$/.test(q) && q.replace(/\D/g, "").length >= 4); }
function go(rt) { MT.router.go(rt, rt && rt.v === "search" && contactQ(rt.q) ? {replace: true} : undefined); }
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
      var m = e.data || {}; W.up = true;
      if (m.id && W.pend[m.id]) { var p = W.pend[m.id]; delete W.pend[m.id]; p(m); return; }
      if (m.ev) Data.event(m);
    };
    W.w.onerror = function (e) { console.error("worker", e.message || e); if (!W.up) toast("The Terminal’s data part couldn’t start. Reload the page.", {tone: "error"}); };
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
  /* adds the items not watched yet; returns the refs it added (so Undo and "Stop watching all" touch only those) */
  addMany: function (items) {
    if (!Watch.mine()) return [];
    var added = [];
    items.forEach(function (it) {
      if (Watch.items.has(it.ref)) return;
      var x = Object.assign({at: now(), kind: "building"}, it);
      Watch.items.set(x.ref, x); added.push(x.ref);
      Watch.queue = Watch.queue.filter(function (q) { return (q.item ? q.item.ref : q.ref) !== x.ref; });
      Watch.queue.push({op: "add", item: x, email: Watch.email});
    });
    Watch.save(); Watch.emit(); Watch.flush();
    return added;
  },
  /* removes several; returns the removed items as they were (Added date kept), for Undo */
  removeMany: function (refs) {
    if (!Watch.mine()) return [];
    var gone = [];
    refs.forEach(function (ref) {
      var it = Watch.items.get(ref); if (!it) return;
      gone.push(it); Watch.items.delete(ref);
      Watch.queue = Watch.queue.filter(function (q) { return (q.item ? q.item.ref : q.ref) !== ref; });
      Watch.queue.push({op: "del", ref: ref, email: Watch.email});
    });
    Watch.save(); Watch.emit(); Watch.flush();
    return gone;
  },
  restore: function (items) { Watch.addMany(items.map(function (it) { return {ref: it.ref, label: it.label, kind: it.kind || "building", addr: it.addr, at: it.at}; })); },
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
    if (!lsGet("seenSold", null) && m.groups.some(function (g) { return g.kind === "sold"; })) {   /* older sales joined "Just sold" on 2026-12-16: they are not news to anybody */
      var ex = []; m.groups.forEach(function (g) { if (g.kind === "sold") g.items.forEach(function (it) { if (it.extra) ex.push(it.key); }); });
      Seen.set(ex, true); lsSet("seenSold", now());
    }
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
    if (Menu.el) { if (MT.motion) MT.motion.leave(Menu.el); Menu.el.remove(); Menu.el = null; }
    if (Menu.owner) { Menu.owner.setAttribute("aria-expanded", "false"); Menu.owner = null; }
  }
};
document.addEventListener("mousedown", function (e) { if (Menu.el && !Menu.el.contains(e.target) && e.target !== Menu.owner && !(Menu.owner && Menu.owner.contains(e.target))) Menu.close(); }, true);

/* ============================================================================================ opening tools */
/* opt: {addr (LoanID's own address, the fallback when an id was re-keyed), fromLabel (the back link's words), focus
   (Owner 360: "notes"), anchor (the data-open / data-ref of the row or button this came from: focused again on return),
   search (words for "Search the Terminal" when the tool cannot show it)} */
function openInTool(ref, opt) {
  opt = opt || {};
  var pr = DRV.parseRef(ref); if (!pr) return Promise.resolve(null);
  var t = Object.assign({}, pr.target);
  if (opt.addr && pr.tool === "loanid") t.addr = opt.addr;
  if (opt.focus) t.focus = opt.focus;
  var from = opt.fromLabel ? {label: opt.fromLabel, route: MT.router.current(), scroll: $("mt-view") ? $("mt-view").scrollTop : 0, anchor: opt.anchor || null} : null;
  var name = TOOL_NAME[pr.tool];
  return MT.frames.open(pr.tool, t, {from: from}).then(function (res) {
    App.lastOpen = res;
    if (!res) return res;
    if (res.ok && res.how === "reload") toast(name + " was reloaded to show it.");
    else if (res.ok && res.how === "address") toast("Found by address in " + name + ": this record's id is not in " + name + "'s current data, and one record there has the address.");
    else if (res.how === "busy") toast("Kept your unsaved form in " + name + ". Save it, then open the record again.");
    else if (res.how === "newtab") toast(res.ok ? "Opened " + name + " in a new tab." : "The browser blocked the new tab for " + name + ".", res.ok ? null : {tone: "error"});
    else if (res.how === "off") { /* the shell says so */ }
    else if (!res.ok && res.how !== "superseded") {
      var q = opt.search || null;
      toast("Couldn’t open that record in " + name + "." + (res.note ? " " + res.note.replace(/\.?$/, ".") : ""), {tone: "error", action: q ? {label: "Search the Terminal", run: function () { MT.frames.back(); setTimeout(function () { Search.input.value = q; Search.input.focus(); Search.run(q, perf()); }, 50); }} : null});
    }
    return res;
  });
}
App.openInTool = openInTool;

/* ============================================================================================ "Open in <tool>" controls
   DESIGN.md section 15. One per item, in the tool's colour with its icon (site/color.css, .mt-btn--tool[data-tool]);
   each opens the exact item in that tool's frame inside the Terminal, with the back link to this page. A tool that
   config.json turns off gets no button (never offer a control that cannot land). */
var TOOL_SHORT = {loanid: "LoanID", owner360: "Owner 360", topa: "TOPA", marketiq: "MarketIQ", mamfdeals: "MAMF Deals"};
function toolMode(tool) { var c = MT.config && MT.config.tools; return c && c[tool] || "embed"; }
/* the words of the page the user is on, for the tool bar's back link */
function pageLabel() {
  var v = Views.cur, p = Views.params || {};
  if (v === "rec") return Rec.m && Rec.m.title || "Back";
  if (v === "watch") return "Watchlist";
  if (v === "near") return "Owners nearby";
  if (v === "search") return p.q ? "Results for “" + p.q + "”" : "Search";
  return "Today";
}
/* o: {lead (the words before the tool's name: "Open in ", "Open property in " where the tool lands near the item,
   "Open owner in "), short (the tool's name only, in a table under an "Open in" header), shortLabel, what (the item,
   for screen readers), title, addr, focus, from, search, cls, quiet (a text button), before (runs first)}.
   Below 1280 px a row button keeps only the tool's name (.mt-open-lead is hidden there); its aria-label is always whole. */
function toolBtn(ref, o) {
  o = o || {};
  var pr = DRV.parseRef(ref); if (!pr || toolMode(pr.tool) === "off") return null;
  var name = TOOL_NAME[pr.tool], lead = o.lead != null ? o.lead : "Open in ", full = lead + name;
  if (toolMode(pr.tool) === "newtab") full += ", in a new tab";
  /* one text box inside the button (its flex gap is for the icon): "Open in " and the name side by side */
  var vis = o.short ? (o.shortLabel || TOOL_SHORT[pr.tool]) : o.quiet ? (o.shortLabel || name) : h("span", {class: "mt-open-label"}, h("span", {class: "mt-open-lead"}, lead), name);
  var b = h("button", {class: (o.quiet ? "mt-tool-name mt-tool-link" : "mt-btn mt-btn--sm mt-btn--tool") + (o.cls ? " " + o.cls : ""), type: "button", dataset: {tool: pr.tool, open: ref},
    title: o.title || (o.short || o.quiet ? full : null), "aria-label": full + (o.what ? ": " + o.what : "")}, vis);
  b.addEventListener("click", function (e) { e.stopPropagation(); e.preventDefault(); if (o.before) o.before(); openBtn(b, ref, o); });
  return b;
}
function openBtn(el, ref, o) {
  o = o || {};
  var row = el.closest && el.closest("tr[data-ref], .mt-feed-row[data-key], .mt-sp-row[data-ref], .mt-ref[data-ref], .mt-loan[data-ref], .mt-owner[data-ref]");
  var anchor = {open: ref, row: row && row.matches("tr, .mt-feed-row") ? (row.dataset.key ? "key:" + row.dataset.key : "ref:" + row.dataset.ref) : null};
  /* which of the page's buttons for this record it was (the page is drawn the same way on return) */
  var view = $("mt-view"); anchor.nth = view && view.contains(el) ? Array.prototype.indexOf.call(view.querySelectorAll('[data-open="' + CSS.escape(ref) + '"]'), el) : -1;
  return openInTool(ref, {addr: o.addr, fromLabel: o.from || pageLabel(), focus: o.focus, anchor: anchor, search: o.search || (Rec.m && Views.cur === "rec" ? Rec.m.title : null)});
}
/* a source named in words: its tool's name with the tool's colour and icon (DESIGN.md section 3) */
function toolName(tool, text) { return TOOL_NAME[tool] ? h("span", {class: "mt-tool-name", dataset: {tool: tool}}, text || TOOL_NAME[tool]) : h("span", null, text || ""); }
/* the "O" key on a row: its first "Open in" button */
function openKey(e, el) {
  if ((e.key !== "o" && e.key !== "O") || e.ctrlKey || e.metaKey || e.altKey) return false;
  var b = el && el.querySelector(".mt-btn--tool[data-open], .mt-tool-link[data-open]"); if (!b) return false;
  b.click(); return true;
}
/* back from a tool: the row or button the user came from has the focus again (links.md 12e) */
MT.on("back", function (b) { refocus.tries = 0; App.refocus = b && b.anchor ? {anchor: b.anchor, k: Views.key(b.route), at: now()} : null; });
function refocus(params) {
  var f = App.refocus; if (!f || f.k !== Views.key(params) || now() - f.at > 8000) return;
  var view = $("mt-view"); if (!view) return;
  var el = null, a = f.anchor, shown = function (e) { return e.offsetParent !== null; };
  /* the row it came from (a table row or a Today row that takes the keyboard), else the button itself */
  if (a.row) { var kv = a.row.slice(4); el = Array.prototype.filter.call(view.querySelectorAll(a.row.indexOf("key:") === 0 ? '[data-key="' + CSS.escape(kv) + '"]' : 'tbody tr[data-ref="' + CSS.escape(kv) + '"], .mt-feed-row[data-ref="' + CSS.escape(kv) + '"]'), function (e) { return shown(e) && e.hasAttribute("tabindex"); })[0] || null; }
  if (!el) { var bl = view.querySelectorAll('[data-open="' + CSS.escape(a.open) + '"]'); el = (a.nth >= 0 && bl[a.nth] && shown(bl[a.nth]) ? bl[a.nth] : null) || Array.prototype.filter.call(bl, shown)[0] || null; }
  /* critic P6: a section drawn after the page (Who to call waits for the contacts) is looked for again, frame by frame,
     for up to 2 s */
  if (!el) { var n = (refocus.tries = (refocus.tries || 0) + 1); if (n <= 120) requestAnimationFrame(function () { if (App.refocus === f) refocus(params); }); return; }
  refocus.tries = 0;
  App.refocus = null;
  App.refocused = {anchor: a, at: now()};
  try { if (el.tagName === "TR" || el.classList.contains("mt-feed-row")) el.setAttribute("tabindex", "0"); el.focus({preventScroll: true}); } catch (e) {}
}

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
  var init = function () { var all = Array.prototype.slice.call(container.querySelectorAll(rowSel)), at = Math.max(0, all.findIndex(function (x) { return x.getAttribute("aria-current") === "true"; })); all.forEach(function (x, i) { x.setAttribute("tabindex", i === at ? "0" : "-1"); Array.prototype.forEach.call(x.querySelectorAll("a, button"), function (b) { b.setAttribute("tabindex", "-1"); }); }); };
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
  /* O on a row opens its "Open in <tool>" button (the row's own keys first) */
  var rv = opt.open ? roving(tb, "tr", {activeClass: "is-selected", open: function (tr) { if (!opt.linkable || opt.linkable(tr._row)) opt.open(tr._row); }, keys: function (e, tr) { return (opt.keys && opt.keys(e, tr._row, tr)) || openKey(e, tr); }}) : null;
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
      var lk = opt.open && (!opt.linkable || opt.linkable(r));
      var tr = h("tr", {class: lk ? "is-link" : null});
      tr._row = r;
      cols.forEach(function (c2) {
        var v = c2.cell ? c2.cell(r) : r[c2.key];
        tr.appendChild(h("td", {class: [c2.num ? "is-num" : "", c2.tdCls || c2.cls || ""].join(" ").trim() || null}, (v == null || v === "") && !c2.blank ? none() : v));
      });
      if (lk) tr.addEventListener("click", function (e) { if (e.target.closest("button, a[data-own], a.mt-tel, a.mt-mail, .mt-note-cell, input")) return; var a = e.target.closest("a"); if (a && !plainClick(e)) return; e.preventDefault(); opt.open(r, e); });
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
      if (Search.active >= 0 && rows[Search.active]) { if (e.shiftKey && rows[Search.active]._tool) rows[Search.active]._tool(); else rows[Search.active]._open(e); return; }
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
  /* the tools a row is in, each named with its colour and icon; all five stay "All five tools" in plain words */
  src: function (r) {
    var s = h("span", {class: "mt-sp-src"});
    var tl = (r.tools || []).filter(function (t) { return TOOL_NAME[t]; });
    if (!tl.length || tl.length >= 5) { s.textContent = r.src || ""; return s; }
    tl.forEach(function (t, k) { if (k) s.appendChild(document.createTextNode(", ")); s.appendChild(toolName(t, t === "topa" && tl.length > 2 ? "TOPA" : TOOL_NAME[t])); });
    return s;
  },
  /* the results page's "In, open in" cell: the row's own tool first, then every other tool with this building or sale;
     each name opens that tool's record (x.toolRefs from app.worker.js fmtHit), else it is plain text */
  inOpen: function (x) {
    var tl = (x.tools || []).filter(function (t) { return TOOL_NAME[t]; }), own = DRV.parseRef(x.ref);
    if (own && tl.indexOf(own.tool) > 0) { tl.splice(tl.indexOf(own.tool), 1); tl.unshift(own.tool); }
    if (!tl.length && own) tl = [own.tool];
    var refs = x.toolRefs || {}, out = h("span", {class: "mt-in-open"});
    tl.forEach(function (t, k) {
      if (k) out.appendChild(document.createTextNode(", "));
      var r = own && t === own.tool ? x.ref : refs[t];
      var b = r ? toolBtn(r, {quiet: true, shortLabel: TOOL_NAME[t], what: x.title, addr: t === "loanid" ? (r === x.ref ? x.lidAddr : (x.toolAddr || {})[t]) : null}) : null;
      out.appendChild(b || toolName(t));
    });
    return out;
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
      watch ? h("span", null, k("Shift Enter", "Shift Enter"), " in its tool") : null,
      h("span", null, k("Esc"), " to close"),
      end ? h("span", {class: "mt-sp-foot-end"}, end) : null);
  },
  row: function (r, q, i) {
    var icon = {b: "building", o: "owner", p: "phone", l: "marketiq", s: "sale", f: "topa"}[r.kind] || "building";   /* a sale is one glyph, tinted by its tool (critic P11) */
    var el = h("div", {class: "mt-sp-row", role: "option", id: "mt-opt-" + i, "aria-selected": "false", dataset: {ref: r.ref}},
      ico(icon),
      h("span", {class: "mt-sp-main"}, h("span", {class: "mt-sp-title", title: r.title}, marked(r.title, q)), r.sub ? h("span", {class: "mt-sp-sub"}, marked(r.sub, q)) : null),
      h("span", {class: "mt-sp-units"}, r.unitsWord || ""),
      Search.src(r));
    /* "Open in <tool>": shows on the pointed or keyboard row (Shift+Enter there); opens the row's own record in its tool */
    var ob = toolBtn(r.ref, {what: r.title, addr: r.lidAddr, cls: "mt-sp-open", before: function () { Recent.addSearch(Search.input.value); Search.hide(); Search.input.blur(); }});
    if (ob) { ob.setAttribute("tabindex", "-1"); el.appendChild(ob); el._tool = function () { ob.click(); }; }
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
      go({v: "rec", r: r.ref, p: r.kind === "p" && r.pkey ? r.pkey : undefined});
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
    /* the footer names the keys; the end note only says something when not every tool has answered yet */
    p.appendChild(Search.foot(true, !App.ready ? "Loading the index" : anyLoading ? "Still searching some tools" : null));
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
        var row = h("div", {class: "mt-sp-row", role: "option", dataset: {ref: v.ref}}, ico(v.kind === "owner" ? "owner" : "building"),
          h("span", {class: "mt-sp-main"}, h("span", {class: "mt-sp-title"}, v.title || ""), v.sub ? h("span", {class: "mt-sp-sub"}, String(v.sub).replace(/ \d{5}(-\d{4})?$/, "")) : null),
          h("span", {class: "mt-sp-units"}, v.units != null ? units(v.units) : ""), h("span", {class: "mt-sp-src"}, when));
        row._open = function () { Search.hide(); Search.input.blur(); go({v: "rec", r: v.ref}); };
        var ob = toolBtn(v.ref, {what: v.title, cls: "mt-sp-open", before: function () { Search.hide(); Search.input.blur(); }});
        if (ob) { ob.setAttribute("tabindex", "-1"); row.appendChild(ob); row._tool = (function (b) { return function () { b.click(); }; })(ob); }
        row.addEventListener("click", function (e) { if (e.target.closest("button")) return; row._open(); });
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
    if (App.refocus) requestAnimationFrame(function () { refocus(params); });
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
    label = b.v === "search" ? "Results for “" + (b.params.q || "") + "”" : b.v === "watch" ? "Watchlist" : b.v === "rec" || b.v === "near" ? (b.title || "Back") : "Today";
  }
  if (params && params.v === "near" && NearPage.tool && NearPage.tool.ref === params.r) { label = TOOL_NAME[NearPage.tool.tool]; rt = {v: "tool", t: NearPage.tool.tool, r: NearPage.tool.open}; }
  var a = link(rt, [ico("arrow-left", 14), label], "mt-back");
  a.addEventListener("click", function (e) { if (plainClick(e)) { App.restoreNext = true; if (MT.motion) MT.motion.back(); } }, true);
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
      /* the same .mt-facts row as the page, but no fact is named: a building has only the facts it has a value for, so
         a named "Maturity" here would vanish when the page fills (critic C3). Labels and values are both placeholders. */
      [1, 2, 2, 4, 2].forEach(function (w) { facts.appendChild(h("div", {class: "mt-fact"}, h("span", {class: "mt-skel mt-skel--label"}), h("span", {class: "mt-skel mt-skel--value mt-skel--w" + w}), h("span", {class: "mt-skel mt-skel--note"}))); });
      /* the three sections every building page has, with the page's own ids, so their bands are already in colour */
      var sec = function (id, name, from, n, tool) {
        var s = h("section", {class: "mt-section" + (id === "sec-call" ? " mt-section--first" : ""), id: id, dataset: {tool: tool || null}}, h("div", {class: "mt-section-head"}, h("h2", {class: "mt-section-title"}, name), h("div", {class: "mt-section-end"}, h("span", {class: "mt-prov"}, "Loading from " + from))));
        for (var i = 0; i < n; i++) s.appendChild(h("div", {class: "mt-skel-row"}, h("span", {class: "mt-skel", style: "width:140px"}), h("span", {class: "mt-skel", style: "width:" + (160 + i * 20) + "px"})));
        return s;
      };
      el.appendChild(h("div", {class: "mt-record", "aria-busy": "true"},
        h("header", {class: "mt-rec-head"}, h("div", {class: "mt-rec-head-main"}, params ? backLink(params) : h("span", {class: "mt-back"}, ico("arrow-left", 14), "Back"), title ? h("h1", {class: "mt-h1"}, title) : h("span", {class: "mt-skel mt-skel--title"}), h("p", {class: "mt-rec-also"}, h("span", {class: "mt-skel mt-skel--line"})))),
        facts, sec("sec-call", "Who to call", "the five tools", 3), sec("sec-loan", "Loan and priority", "LoanID", 3, "loanid"), sec("sec-owner", "Owner", "Owner 360", 2, "owner360")));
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
    var who = me();
    W.call("today", {today: etToday()}).then(function (m) { if (me() !== who) return; if (m && m.groups) Seen.baseline(m); Today.model = m; Today.render(); Views.restore(Views.params); });
  },
  refresh: function () { Today.show(); },
  progress: function () {},
  watchChanged: function () { if (Today.model) Today.render(true); },
  reset: function () { Today.model = null; Today.near = {}; Today.nearOf = null; Today.nearBusy = false; Seen.reset(); var c = document.querySelector('#mt-rail [data-view="today"] .mt-rail-count'); if (c) c.remove(); },
  watched: function (it) { return Watch.any(it.watchRefs); },
  /* the region the page shows (owner, 2026-12-16): remembered per person. A group with nothing in the region is not shown
     at all: TOPA filings and the DC recorder are only ever the DMV's. The worker says each item's region (regionOf). */
  REGIONS: [["all", "All regions"], ["dmv", "DMV", "DC, Northern Virginia, Montgomery County and Prince George’s County"], ["baltimore", "Baltimore", "Baltimore City and Baltimore County"],
    ["evirginia", "Eastern Virginia", "Richmond, Hampton Roads and the rest of eastern Virginia"], ["wv", "West Virginia"], ["pa", "Pennsylvania"], ["outlying", "Outlying areas", "Delaware, and the rest of Maryland and Virginia"]],
  region: function () { var r = lsGet("region", "all"); return Today.REGIONS.some(function (x) { return x[0] === r; }) ? r : "all"; },
  here: function (it) { var r = Today.region(); return r === "all" || it.region === r; },
  regionBar: function () {
    var cur = Today.region(), n = {all: 0}, bar = h("div", {class: "mt-regions", role: "radiogroup", "aria-label": "Region"});
    Today.model.groups.forEach(function (g) { g.items.forEach(function (it) { n.all++; n[it.region] = (n[it.region] || 0) + 1; }); });
    Today.REGIONS.forEach(function (r) {
      var on = r[0] === cur, b = h("button", {class: "mt-region", type: "button", role: "radio", "aria-checked": on ? "true" : "false", tabindex: on ? "0" : "-1", dataset: {region: r[0]}, title: r[2] || null}, r[1], " ", h("span", {class: "mt-seg-n"}, int(n[r[0]] || 0)));
      b.addEventListener("click", function () {
        lsSet("region", r[0]); $("mt-view").scrollTop = 0; Today.render();
        var f = Today.el.querySelector('.mt-region[data-region="' + r[0] + '"]'); if (f) f.focus({preventScroll: true});
      });
      bar.appendChild(b);
    });
    segKeys(bar);
    return bar;
  },
  counts: function () {
    var m = Today.model, n = {all: 0, unseen: 0, watch: 0};
    if (!m) return n;
    m.groups.forEach(function (g) { g.items.forEach(function (it) { if (!Today.here(it)) return; n.all++; if (!Seen.is(it.key)) n.unseen++; if (Today.watched(it)) n.watch++; }); });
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
    page.appendChild(Today.regionBar());
    page.appendChild(h("div", {class: "mt-toolbar"}, seg, markAll));
    var shown = 0, inAll = Today.region() === "all";
    m.groups.forEach(function (g) {
      var items = g.items.filter(function (it) { return Today.here(it); }).filter(function (it) { return Today.filter === "all" || (Today.filter === "unseen" ? !Seen.is(it.key) : Today.watched(it)); });
      if ((Today.filter !== "all" || !inAll) && !items.length) return;
      /* watched buildings first inside each group */
      items = items.filter(Today.watched).concat(items.filter(function (it) { return !Today.watched(it); }));
      shown += items.length;
      var expanded = Today.open[g.kind] !== false;
      /* a region without LoanID buildings has only the second group of sales: there they are simply what just sold */
      var title = g.kind === "sales" && !inAll && !m.groups.some(function (y) { return y.kind === "sold" && y.items.some(Today.here); }) ? "Just sold" : g.title;
      var tog = h("button", {class: "mt-feed-toggle", type: "button", "aria-expanded": expanded ? "true" : "false"}, ico("chev-down"), title, " ", h("span", {class: "mt-feed-n"}, int(items.length)));
      tog.addEventListener("click", function () { Today.open[g.kind] = !expanded; if (MT.motion) MT.motion.regroup(Today.el, g.kind, Today.render); else Today.render(); });
      var sec = h("section", {class: "mt-feed-group", dataset: {kind: g.kind, tool: TOOL_NAME[g.prov.tool] ? g.prov.tool : null}}, h("div", {class: "mt-feed-head"}, tog, h("span", {class: "mt-feed-prov" + (g.prov.stale || g.prov.behind ? " mt-prov is-stale" : ""), title: TOOL_NAME[g.prov.tool] + " is usually updated within " + g.prov.cadence + " days"}, g.prov.text)));
      if (expanded) {
        var list = h("div", {class: "mt-feed", role: "list", "aria-label": title});
        var lim = Today.showAll[g.kind] ? items.length : 12;
        if (!items.length) list.appendChild(h("p", {class: "mt-empty mt-feed-empty"}, Today.emptyText(g)));
        items.slice(0, lim).forEach(function (it) { list.appendChild(Today.row(it)); });
        sec.appendChild(list);
        if (items.length > lim) {
          var more = h("button", {class: "mt-btn mt-btn--link mt-feed-more", type: "button"}, "Show all " + int(items.length));
          more.addEventListener("click", function () { Today.showAll[g.kind] = true; if (MT.motion) MT.motion.regroup(Today.el, g.kind, Today.render); else Today.render(); });
          sec.appendChild(more);
        }
        roving(list, ".mt-feed-row", {open: function (r) { r._open(); }, keys: Today.rowKeys, onEdge: function (dir, r) { Today.edge(dir, r); }});
      }
      page.appendChild(sec);
    });
    if (!shown && Today.filter === "all" && !inAll) page.appendChild(h("div", {class: "mt-empty-page"}, h("h2", {class: "mt-h2"}, "Nothing new in " + Today.REGIONS.filter(function (r) { return r[0] === Today.region(); })[0][1]), h("p", null, "New sales, listings and loan dates show here as they arrive.")));
    if (!shown && Today.filter !== "all") page.appendChild(h("div", {class: "mt-empty-page"}, h("h2", {class: "mt-h2"}, Today.filter === "unseen" ? "You’ve seen everything here" : nw ? "No updates on your " + int(nw) + " watched " + (nw === 1 ? "building" : "buildings") : "You’re not watching any buildings yet"),
      h("p", null, Today.filter === "unseen" ? "New filings, listings, sales, loan dates and owner events show here as they arrive." : nw ? "Their new filings, listings, sales, loan dates and owner events show here." : "Choose Watch on a building’s page, or press W on a search result.")));
    page.appendChild(h("p", {class: "mt-foot-prov"}, "Built " + (m.built ? new Date(m.built).toLocaleString("en-US", {month: "numeric", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit"}) : "at an unknown time") + " from the five tools. Each group follows its tool’s own rule for what is new."));
    clear(el).appendChild(page);
    $("mt-view").scrollTop = st;
    if (focusKey) { var f = el.querySelector('.mt-feed-row[data-key="' + CSS.escape(focusKey) + '"]'); if (f) f.focus({preventScroll: true}); }
    Rail.count();
    Today.fillNear();
  },
  /* "25 owners nearby": counted for the sales on screen only, three at a time, after the page is drawn */
  near: {}, nearOf: null, nearBusy: false,
  nearText: function (n) { return n == null ? "Owners nearby" : int(n) + (n === 1 ? " owner nearby" : " owners nearby"); },
  nearBtn: function (it) {
    var n = Today.nearOf === Today.model ? Today.near[it.ref] : null;
    if (n === 0) return h("span", {class: "mt-near-none"}, "No owners nearby");
    var b = h("button", {class: "mt-btn mt-btn--sm mt-near-btn", type: "button", tabindex: "-1", dataset: {near: it.ref}, title: "Private owners of similar buildings within a mile, with a phone number", "aria-label": Today.nearText(n) + ": " + (it.addr || "")}, Today.nearText(n));
    b.addEventListener("click", function (e) { e.stopPropagation(); Seen.set([it.key], true); go({v: "near", r: it.ref}); });
    return b;
  },
  fillNear: function () {
    var m = Today.model; if (!m) return; if (Today.nearOf !== m) { Today.near = {}; Today.nearOf = m; }
    if (Today.nearBusy || Views.cur !== "today") return;
    var want = []; Array.prototype.forEach.call(Today.el.querySelectorAll(".mt-near-btn"), function (b) { var r = b.dataset.near; if (!(r in Today.near) && want.indexOf(r) < 0 && want.length < 3) want.push(r); });
    if (!want.length) return;
    Today.nearBusy = true;
    W.call("nearCounts", {refs: want, today: m.today}).then(function (x) {
      Today.nearBusy = false; if (Today.model !== m) { Today.fillNear(); return; }
      if (x && x.loading) { if ((Today.nearTries = (Today.nearTries || 0) + 1) < 20) setTimeout(Today.fillNear, 500); return; }
      Today.nearTries = 0;   /* the contacts file is still on its way */
      var got = x && x.counts || {};
      want.forEach(function (r) {
        if (!(r in got)) { if (!x || !x.more) Today.near[r] = null; return; }
        var n = got[r]; Today.near[r] = n;
        Array.prototype.forEach.call(Today.el.querySelectorAll('.mt-near-btn[data-near="' + CSS.escape(r) + '"]'), function (b) {
          if (n === 0) { b.replaceWith(h("span", {class: "mt-near-none"}, "No owners nearby")); return; }
          var row = b.closest(".mt-feed-row"); b.textContent = Today.nearText(n);
          if (row && row._it) b.setAttribute("aria-label", b.textContent + ": " + (row._it.addr || ""));   /* none: the fading copy of a group being closed */
        });
      });
      setTimeout(Today.fillNear, 12);
    }, function () { Today.nearBusy = false; });
  },
  emptyText: function (g) { return "Nothing in this group for " + mdy(Today.model.today) + "."; },
  subText: function (n) { return int(n.all) + (n.all === 1 ? " update" : " updates") + " across the five tools. " + (n.unseen ? int(n.unseen) + " you haven’t seen." : "You’ve seen them all."); },
  row: function (it) {
    var unseen = !Seen.is(it.key), watched = Today.watched(it);
    var to = it.near ? {v: "near", r: it.ref} : {v: "rec", r: it.open};   /* a sale opens the owners near it */
    var addr = h("a", {class: "mt-feed-addr", href: href(to), tabindex: "-1", title: it.full || it.addr || ""}, it.addr || "Unknown address");
    var r = h("div", {class: "mt-feed-row" + (unseen ? " is-unread" : ""), role: "listitem", tabindex: "-1", dataset: {key: it.key, ref: it.ref},
      "aria-label": (unseen ? "Not seen. " : "") + (it.addr || "") + ", " + (it.what || "") + ", " + (it.when || "")},
      h("span", {class: "mt-feed-dot", "aria-hidden": "true"}),
      h("span", {class: "mt-feed-bldg"}, addr, it.place ? h("span", {class: "mt-feed-place"}, it.place) : null,
        watched ? h("span", {class: "mt-tag mt-tag--watch", title: "You watch this building"}, ico("star-on"), "Watching") : null),
      h("span", {class: "mt-feed-what", title: [it.what, it.faint].filter(Boolean).join(", ")}, it.what || "", it.faint ? h("span", {class: "mt-faint"}, it.faint) : null),
      h("span", {class: "mt-feed-fig", title: it.figNote || null}, it.figK ? h("span", {class: "mt-feed-k"}, it.figK) : null, it.fig || (it.figNone ? none(it.figNone) : ""), it.figNote ? h("span", {class: "mt-feed-shared"}, " shared") : null),
      h("span", {class: "mt-feed-when" + (it.kind === "lid_maturity" && it.dueDays != null ? (it.dueDays < 0 ? " mt-matured" : it.dueDays <= 90 ? " mt-due-soon" : "") : "")}, it.when || ""),   /* critic P3: a matured loan is never quieter than one due soon */
      (it.near ? Today.nearBtn(it) : Today.openBtn(it)) || h("span", {class: "mt-open-slot", "aria-hidden": "true"}),
      it.call ? Call.iconBtn(it.open, it.addr || "this building", it.call) : h("span", {class: "mt-call-slot", "aria-hidden": "true"}));
    var menu = h("button", {class: "mt-row-menu", type: "button", tabindex: "-1", "aria-label": "Actions for " + (it.addr || "this row"), "aria-haspopup": "menu"}, ico("more", 16));
    r.appendChild(menu);
    r._it = it;
    r._open = function () { Seen.set([it.key], true); go(to); };
    r.addEventListener("click", function (e) {
      if (e.target.closest(".mt-row-menu, .mt-call-btn, .mt-btn--tool")) return;
      if (e.target.closest("a") && !plainClick(e)) return;
      e.preventDefault(); r._open();
    });
    menu.addEventListener("click", function (e) {
      e.stopPropagation();
      var w = Watch.any(it.watchRefs);
      var own = DRV.parseRef(it.ref), pr = DRV.parseRef(it.open);
      var toTool = function (ref, lead) { var p = DRV.parseRef(ref); return p && toolMode(p.tool) !== "off" ? {label: (lead || "Open in ") + TOOL_NAME[p.tool], icon: p.tool, run: function () { Seen.set([it.key], true); openInTool(ref, {addr: (it.lidAddr || {})[ref], fromLabel: "Today", anchor: {open: ref, row: "key:" + it.key}, search: it.full || it.addr}); }} : null; };
      Menu.open(menu, [
        it.near ? {label: "Owners nearby", icon: "phone", run: r._open} : null,
        {label: it.near ? "Open the building" : "Open", icon: "building", run: function () { Seen.set([it.key], true); go({v: "rec", r: it.open}); }},
        own ? toTool(it.ref, Today.lead(it)) : null,
        /* the row opens the building's LoanID page; the LoanID parcel itself, when that is another tool than the item's */
        pr && own && pr.tool !== own.tool ? toTool(it.open, pr.tool === "loanid" ? "Open property in " : null) : null,
        /* an owner event: the owner too, in Owner 360 and on the Terminal's owner page (links.md 3) */
        it.ownerRef ? toTool(it.ownerRef, "Open owner in ") : null,
        it.ownerRef ? {label: "Open the owner’s page", icon: "owner", run: function () { Seen.set([it.key], true); go({v: "rec", r: it.ownerRef}); }} : null,
        "-",
        {label: Seen.is(it.key) ? "Mark as not seen" : "Mark as seen", icon: "check", key: "E", run: function () { Seen.set([it.key], !Seen.is(it.key)); Today.render(); }},
        {label: w ? "Stop watching" : "Watch this building", icon: w ? "star-on" : "star", key: "W", run: function () { Today.toggleWatch(it); }}
      ].filter(Boolean));
    });
    return r;
  },
  /* the row's own record in its tool, worded for what the tool can show (links.md 3): a DC recorder filing is listed in
     LoanID's property panel, an owner event's building is an Owner 360 property */
  lead: function (it) {
    if (it.kind === "lid_recorder") return "Open property in ";
    if (it.kind === "o360_event" && /^o360p:/.test(it.ref)) return "Open building in ";
    return "Open in ";
  },
  openBtn: function (it) {
    var b = toolBtn(it.ref, {lead: Today.lead(it), what: (it.addr || "") + ", " + (it.what || ""), addr: (it.lidAddr || {})[it.ref], from: "Today", search: it.full || it.addr, cls: "mt-feed-open"});
    if (b) { b.setAttribute("tabindex", "-1"); b.addEventListener("click", function () { Seen.set([it.key], true); }, true); }
    return b;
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
    if (it.near && (e.key === "o" || e.key === "O") && !e.ctrlKey && !e.metaKey && !e.altKey) { Seen.set([it.key], true); openInTool(it.ref, {fromLabel: "Today", anchor: {open: it.ref, row: "key:" + it.key}, search: it.full || it.addr}); return true; }
    return openKey(e, r);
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
    var keys = []; m.groups.forEach(function (g) { g.items.forEach(function (it) { if (Today.here(it) && !Seen.is(it.key)) keys.push(it.key); }); });   /* only the region on screen */
    if (!keys.length) return;
    Seen.set(keys, true); Seen.firstVisit = false; Today.render();
    toast("Marked " + int(keys.length) + " as seen.", {action: {label: "Undo", run: function () { Seen.set(keys, false); Today.render(); }}});
  }
};
function segKeys(seg) {
  seg.addEventListener("keydown", function (e) {
    var its = Array.prototype.slice.call(seg.querySelectorAll('[role="radio"]')), i = its.indexOf(document.activeElement);
    if (i < 0) return;
    var n = e.key === "ArrowRight" || e.key === "ArrowDown" ? i + 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? i - 1 : null;
    if (n == null) return;
    e.preventDefault(); n = (n + its.length) % its.length; its[n].click();
    var again = seg.isConnected ? seg : document.querySelector('[role="radiogroup"][aria-label="' + seg.getAttribute("aria-label") + '"]');
    var b = again && again.querySelectorAll('[role="radio"]')[n]; if (b) b.focus();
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
    Promise.all([W.call("search", {q: q, group: p.t || null, limit: 500}), p.t ? W.call("search", {q: q}) : null]).then(function (r) { if (SearchPage.params !== p || Views.cur !== "search") return; SearchPage.render(r[0], p, r[1] || r[0]); Views.restore(p); if (MT.motion) MT.motion.content(SearchPage.el); });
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
        /* critic P4: one column. Each tool that has the row is named once, and its name opens that tool's own record
           (the row's own tool first, so O opens it); a tool whose record the index does not name stays plain text */
        {key: "src", label: "In, open in", cls: "mt-col-in", sort: function (x) { return x.src; }, cell: function (x) { return Search.inOpen(x); }}
      ], g.rows, {open: function (x) { go({v: "rec", r: x.ref, p: x.kind === "p" && x.pkey ? x.pkey : undefined}); }, label: g.label, cls: "mt-table--results",
        rowHook: function (tr, x) { tr.dataset.ref = x.ref; }});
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
        (Array.isArray(j && j.items) ? j.items : []).forEach(function (it) { it = Detail.norm(it); if (it && it.ref) Detail.cache.set(it.ref, {at: now(), v: it}); });
        return Detail.pick(refs);
      }).catch(function (e) { App.stats.detail.push({ms: Math.round(perf() - t0), n: fresh.length, ok: false}); return {failed: true, error: String(e && e.message || e)}; });
  },
  pick: function (refs) { var o = {}; refs.forEach(function (r) { var c = Detail.cache.get(r); if (c) o[r] = c.v; }); return o; },
  /* every value of a live answer is type-checked once, here, before anything reads it (second browser review N7): text
     fields are strings (a number becomes its digits), anything else of the wrong shape is dropped, lists hold only
     what they should; a note that is not an object is dropped. Nothing of the answer reaches the page unchecked. */
  norm: function (it) {
    if (!it || typeof it !== "object" || Array.isArray(it) || typeof it.ref !== "string") return null;
    var isObj = function (v) { return !!v && typeof v === "object" && !Array.isArray(v); };
    var s = function (v) { return typeof v === "string" ? v : typeof v === "number" && isFinite(v) ? String(v) : null; };
    var num = function (v) { return typeof v === "number" && isFinite(v) ? v : null; };
    var list = function (v) { return (Array.isArray(v) ? v : v == null ? [] : [v]).map(s).filter(function (x) { return x != null && x !== ""; }); };
    var objs = function (v, f) { return (Array.isArray(v) ? v : []).filter(isObj).map(f); };
    /* one level of plain values (strings, numbers, booleans); lists of text */
    var flat = function (o) {
      if (!isObj(o)) return undefined;
      var out = {};
      Object.keys(o).forEach(function (k) { var v = o[k]; if (typeof v === "string" || typeof v === "boolean" || v === null) out[k] = v; else if (typeof v === "number" && isFinite(v)) out[k] = v; else if (Array.isArray(v)) out[k] = list(v); });
      return out;
    };
    var who = function (c) { return c ? {company: s(c.company), contact: s(c.contact), phone: list(c.phone), email: list(c.email), website: s(c.website)} : undefined; };
    var out = {ref: it.ref, ok: it.ok === true, tool: s(it.tool), as_of: s(it.as_of), match: s(it.match), error: s(it.error)};
    if (!out.ok) return out;
    var d = isObj(it.data) ? it.data : {}, x = {};
    Object.keys(d).forEach(function (k) { var v = d[k]; if (typeof v === "string" || typeof v === "boolean" || v === null || (typeof v === "number" && isFinite(v))) x[k] = v; });
    ["trepp_loan", "last_sale", "assessed_value", "property_record", "headquarters", "closed", "loan_maturity", "sources"].forEach(function (k) { if (isObj(d[k])) x[k] = flat(d[k]); });
    if (isObj(d.score)) { x.score = flat(d.score); x.score.reasons = list(d.score.reasons); }
    if (isObj(d.recorded_mortgages)) x.recorded_mortgages = {latest: flat(d.recorded_mortgages.latest), earlier: flat(d.recorded_mortgages.earlier), why: s(d.recorded_mortgages.why)};
    if (isObj(d.deed_owner)) x.deed_owner = {name: s(d.deed_owner.name), mailing_address: s(d.deed_owner.mailing_address)};
    if (d.reonomy_contacts != null) x.reonomy_contacts = objs(d.reonomy_contacts, function (c) { return {name: s(c.name), company: s(c.company), title: s(c.title), phone: list(c.phone), email: list(c.email)}; });
    if (isObj(d.salesforce)) x.salesforce = {ownership_entity: s(d.salesforce.ownership_entity), contacts: objs(d.salesforce.contacts, function (c) { return {name: s(c.name), phones: list(c.phones), emails: list(c.emails)}; })};
    if (d.yardi != null) x.yardi = objs(d.yardi, function (y) { return {name: s(y.name), property_phone: list(y.property_phone), owner: isObj(y.owner) ? who(y.owner) : undefined, manager: isObj(y.manager) ? who(y.manager) : undefined, special_servicer: s(y.special_servicer)}; });
    if (d.recorder_filings != null) x.recorder_filings = objs(d.recorder_filings, function (f) { return {substitute_trustees: list(f.substitute_trustees)}; });
    if (d.contacts != null) x.contacts = objs(d.contacts, function (c) { return {name: s(c.name), title: s(c.title), company: s(c.company), phones: list(c.phones), emails: list(c.emails), sources: list(c.sources)}; });
    ["office_phones", "emails", "mailing_addresses", "markets"].forEach(function (k) { if (d[k] != null) x[k] = list(d[k]); });
    if (d.entity_names != null) x.entity_names = objs(d.entity_names, function (e) { return {name: s(e.name)}; }).filter(function (e) { return e.name; });
    out.data = x;
    return out;
  }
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
  /* one source per line, on ONE line (critic C1): the tool's name, which opens the record the contact is from in that
     tool (links.md 7), and the source inside it ("LoanID, Reonomy"); the date is the line's title */
  from: function (r) {
    return r.sources.map(function (s) {
      var name = toolBtn(s.ref, {quiet: true, what: "the record " + r.display + " is listed on", addr: Call.addr && Call.addr[s.ref], title: "Open in " + (TOOL_NAME[s.tool] || s.tool) + ": the record this contact is from" + (s.whenTitle ? ". " + s.whenTitle : "")}) || toolName(s.tool);
      return h("span", {class: "mt-call-src", dataset: {tool: s.tool}, title: [TOOL_NAME[s.tool] || s.tool, s.sub].filter(Boolean).join(", ") + (s.whenTitle ? ". " + s.whenTitle : "")}, name, s.sub ? ", " + s.sub : "");
    });
  },
  /* mailing addresses: the first, the rest behind "N more" (critic C2) */
  addrs: function (who, list) {
    var line = function (a) { return h("span", {class: "mt-cell-sub mt-call-line"}, h("span", {class: "mt-call-addr"}, a), Call.copyBtn(a, "the mailing address")); };
    if (!list.length) return;
    who.appendChild(line(list[0]));
    if (list.length < 2) return;
    var more = h("button", {class: "mt-btn mt-btn--link mt-call-addr-more", type: "button", "aria-expanded": "false"}, int(list.length - 1) + (list.length === 2 ? " more address" : " more addresses"));
    more.addEventListener("click", function (e) {
      e.stopPropagation();
      var wrap = more.parentNode, first = null;
      list.slice(1).forEach(function (a) { var l = line(a); if (!first) first = l; who.insertBefore(l, wrap); });
      wrap.remove();
      var f = first && first.querySelector(".mt-copy"); if (f) f.focus();
    });
    who.appendChild(h("span", {class: "mt-cell-sub"}, more));
  },
  row: function (r) {
    var who = h("td", {class: "mt-call-who"}, h("span", {class: "mt-call-name"}, r.display));
    r.companies.forEach(function (c) { who.appendChild(h("span", {class: "mt-cell-sub"}, c)); });
    if (r.otherNames.length) who.appendChild(h("span", {class: "mt-cell-sub"}, "Also listed as " + r.otherNames.join(", ")));
    Call.addrs(who, r.addresses);
    r.websites.forEach(function (w) { var href = NM.safeHref(w.href); who.appendChild(h("span", {class: "mt-cell-sub"}, href ? h("a", {href: href, target: "_blank", rel: "noopener noreferrer", class: "mt-link-quiet"}, w.text) : w.text)); });
    r.texts.forEach(function (t) { who.appendChild(h("span", {class: "mt-cell-sub mt-call-text"}, t)); });
    /* critic B11: titles first, then roles; each once (case ignored); the generic "Contact" only when nothing else says
       who they are; two at most, the rest behind "+N" (the full list is its title) */
    var roles = [];
    r.titles.concat(r.roles).forEach(function (x) { if (x && !roles.some(function (y) { return y.toLowerCase() === String(x).toLowerCase(); })) roles.push(String(x)); });
    if (roles.length > 1) roles = roles.filter(function (x) { return !/^contact$/i.test(x); });
    var shownR = roles.slice(0, 2), moreR = roles.slice(2);
    var tr = h("tr", {class: r.pointed ? "is-pointed" : null, dataset: {g: r.g, cards: (r.cards || []).join(" ") || null}},
      who,
      h("td", {class: "mt-call-role"}, shownR.map(function (x, i) { return h("span", {class: i ? "mt-cell-sub" : null}, x); }), moreR.length ? h("span", {class: "mt-cell-sub mt-faint", title: moreR.join(", ")}, "+" + moreR.length + " more") : null),
      h("td", {class: "mt-call-ph"}, r.phones.length ? r.phones.map(Call.phone) : none()),
      h("td", {class: "mt-call-em"}, r.emails.length ? r.emails.map(Call.email) : none()),
      h("td", {class: "mt-call-from"}, Call.from(r)));
    return tr;
  },
  table: function (model, key) {
    var tb = h("tbody"), open = Call.open[key] || {};
    model.groups.forEach(function (g) {
      tb.appendChild(h("tr", {class: "mt-call-group", dataset: {g: g.key}}, h("th", {colspan: "5", scope: "colgroup"}, g.label, h("span", {class: "mt-section-n"}, int(g.rows.length)))));
      var lim = open[g.key] || g.rows.some(function (r) { return r.pointed; }) ? g.rows.length : Call.LIMIT;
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
  provText: function (model) {
    var tools = {};
    model.groups.forEach(function (g) { g.rows.forEach(function (r) { r.sources.forEach(function (s) { tools[s.tool] = true; }); }); });
    var names = ["loanid", "owner360", "topa", "marketiq", "mamfdeals"].filter(function (t) { return tools[t]; }).map(function (t) { return TOOL_NAME[t]; });
    return names.length ? "From " + (names.length > 1 ? names.slice(0, -1).join(", ") + " and " + names[names.length - 1] : names[0]) : "Checked all five tools";
  },
  /* the whole section; `ctx` = {kind: "building"|"owner", title, ownerRef, lidRef, addr} */
  section: function (model, det, ctx) {
    Call.addr = ctx.lidAddr || null;
    var s = h("section", {class: "mt-section mt-section--first mt-call", id: "sec-call", "aria-labelledby": "sec-call-t"});
    var n = model && model.n || 0;
    var end = h("div", {class: "mt-section-end"}, model && model.groups && model.n ? h("span", {class: "mt-prov", title: "Each row names the tool it came from and that tool's date. Phones and emails are as each tool holds them."}, Call.provText(model)) : null);
    s.appendChild(h("div", {class: "mt-section-head"}, h("h2", {class: "mt-section-title", id: "sec-call-t"}, "Who to call", n ? h("span", {class: "mt-section-n"}, int(n)) : null), end));
    if (!model || model.loading || !model.groups) { s.appendChild(h("p", {class: "mt-faint"}, h("span", {class: "mt-spin", "aria-hidden": "true"}), " Loading contacts")); return s; }
    if (!n) {
      var acts = h("div", {class: "mt-empty-acts"});
      if (ctx.kind !== "owner" && model.owners && model.owners[0]) acts.appendChild(link({v: "rec", r: model.owners[0].ref}, "Open the owner’s page", "mt-btn mt-btn--sm"));
      if (ctx.kind === "owner") add(acts, toolBtn(ctx.ownerRef, {lead: "Open owner in ", from: ctx.title}));
      if (model.lid) add(acts, toolBtn(model.lid, {addr: ctx.addr, from: ctx.title, lead: "Open property in "}));
      s.appendChild(h("div", {class: "mt-empty mt-call-empty"}, h("p", null, h("strong", null, "No contact on file in any tool."), " Checked LoanID, Owner 360, TOPA Tracker, MarketIQ and MAMF Deals."), acts.childNodes.length ? acts : null));
      return s;
    }
    s.appendChild(Call.table(model, ctx.key || model.ref));
    return s;
  },
  /* the live detail arrived: its contacts join the index's (nothing is dropped) */
  refresh: function (model, det, ctx) {
    var cur = $("sec-call"); if (!cur) return Promise.resolve();
    var items = det && !det.failed ? Object.keys(det).map(function (k) { return det[k]; }).filter(function (x) { return x && x.ok; }) : [];
    return (items.length ? W.call("contacts", {ref: model.ref, detail: items, point: ctx.point || null}) : Promise.resolve(model)).then(function (m2) {
      if (!m2 || !m2.ok) m2 = model;
      var now2 = $("sec-call"); if (!now2 || !now2.isConnected) return;
      var hadFocus = now2.contains(document.activeElement);
      /* the control that had the focus (a tool name, "Add a note") has it again in the new section (critic P6) */
      var fo = hadFocus ? document.activeElement : null, foKey = fo && fo.dataset && fo.dataset.open ? fo.dataset.open : null;
      var foNth = foKey ? Array.prototype.indexOf.call(now2.querySelectorAll('[data-open="' + CSS.escape(foKey) + '"]'), fo) : -1;
      var ns = Call.section(m2, det || {}, ctx);
      now2.replaceWith(ns);
      if (foKey) { var fl = ns.querySelectorAll('[data-open="' + CSS.escape(foKey) + '"]'), fe = fl[foNth] || fl[0]; if (fe) try { fe.focus({preventScroll: true}); } catch (e) {} }
      /* the live contacts can bring the person in (or rebuild the row): point at them once, or keep the focus there */
      if (ctx.point && Rec.params && Rec.params.p === ctx.point && (!Rec.pointDone || hadFocus)) Rec.pointDone = Rec.point(!Rec.pointDone) || Rec.pointDone;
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
          /* critic B12: each person says which group they are in ("Owner's contact"), so another LLC's name reads right */
          var role = r.titles.concat(r.roles).filter(function (y) { return !/^contact$/i.test(y); })[0];
          tb.appendChild(h("tr", {dataset: {g: x.g.key}},
            h("td", null, h("span", {class: "mt-call-name"}, r.display), h("span", {class: "mt-cell-sub"}, [x.g.label, role, r.companies[0]].filter(Boolean).filter(function (y, i, a) { return a.findIndex(function (z) { return z.toLowerCase() === y.toLowerCase(); }) === i; }).join(", "))),
            h("td", null, r.phones.filter(function (p) { return p.ok; }).slice(0, 2).map(Call.phone)),
            h("td", null, r.emails.filter(function (e) { return e.ok; }).slice(0, 1).map(Call.email))));
        });
        pop.appendChild(h("table", {class: "mt-pop-call"}, tb));
      }
      var all = m && m.n ? link({v: "rec", r: ref}, rows.length > 6 || m.n > rows.length ? "See all " + int(m.n) + " on the building page" : "Open the building page", "mt-pop-foot") : null;
      if (all) all.addEventListener("click", function () { Call.closePop(); });
      /* the building's LoanID property, inside the Terminal (links.md 7) */
      var lb = m && m.lid ? toolBtn(m.lid, {lead: "Open property in ", what: label, before: function () { Call.closePop(); }}) : null;
      if (all || lb) pop.appendChild(h("div", {class: "mt-pop-acts"}, all, lb));
      place();
      if (btn._kbd) { var f = pop.querySelector("a, button"); if (f) f.focus(); else pop.focus(); } else pop.focus({preventScroll: true});
      btn._kbd = false;
    });
  },
  /* the watchlist's call list (CSV, critic A2): ONE line per person with every building of the list they are on, the
     role group, mailing address, the buildings' LoanID priority, units and next maturity. People of past sales are left
     out unless asked for. */
  CSV_HEAD: ["Name", "Company", "Role", "Group", "Phone", "Email", "Mailing address", "Buildings", "Building count", "Owner", "Units", "LoanID priority", "Next loan maturity", "From"],
  exportCsv: function (rows, opt) {
    opt = opt || {};
    var items = rows.map(function (r) { return {ref: r.open || r.ref, title: r.title || dispAddr(r.label) || "", owner: r.owner || "", mat: r.mat || null, score: r.score != null ? r.score : null, units: r.units != null ? r.units : null}; });
    return W.call(opt.near ? "nearExport" : "callList", {items: items, parties: !!opt.parties, today: etToday()}).then(function (res) {
      var people = res.rows || [], lines = [Call.CSV_HEAD.join(",")];
      people.forEach(function (p) {
        lines.push([p.name, p.companies.join("; "), p.roles.join("; "), p.group, p.phones.join("; "), p.emails.join("; "), p.addresses.join("; "),
          p.bld.map(function (b) { return b.title; }).join("; "), p.bld.length, p.owners.join("; "), p.bld.map(function (b) { return b.units != null ? b.units : "–"; }).join("; "),
          p.top != null ? p.top : "", p.mat ? mdy(p.mat) : "", p.sources.join("; ")].map(csvCell).join(","));
      });
      var blob = new Blob([lines.join("\r\n")], {type: "text/csv"});
      var a = h("a", {href: URL.createObjectURL(blob), download: (opt.name || "call-list") + "-" + etToday() + ".csv"});
      document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      var n = people.length, nb = res.buildings || rows.length, miss = res.missing || [];
      var msg = n ? "Exported " + int(n) + (n === 1 ? " person" : " people") + " for " + (res.withContacts < nb ? int(res.withContacts) + " of " + int(nb) : int(nb)) + (nb === 1 ? " building." : " buildings.") +
        (miss.length === 1 ? " " + dispAddr(miss[0]) + " has no contact on file." : miss.length > 1 ? " " + int(miss.length) + " have no contact on file." : "")
        : "None of these buildings has a phone or email on file.";
      toast(msg);
      App.lastCallCsv = {rows: n, buildings: nb, withContacts: res.withContacts, missing: miss.length, parties: !!opt.parties, message: msg};
      return n;
    });
  },
  /* the toolbar's "Export call list": who goes in */
  exportMenu: function (btn, rows) {
    Menu.open(btn, [
      {label: "Owners, their contacts and managers", icon: "phone", run: function () { Call.exportCsv(rows, {parties: false}); }},
      {label: "Also past buyers and sellers", icon: "phone", run: function () { Call.exportCsv(rows, {parties: true}); }}
    ]);
  }
};
document.addEventListener("mousedown", function (e) { if (Call.pop && !Call.pop.contains(e.target) && !(Call.pop._owner && Call.pop._owner.contains(e.target))) Call.closePop(); }, true);
/* the units popover closes on a click outside it: ONE listener for every record page (a listener per page piled up
   and kept each old page alive, second browser review N8) */
document.addEventListener("click", function (e) {
  var pop = document.getElementById("mt-units-pop"); if (!pop || pop.hidden) return;
  var tg = document.querySelector('[aria-controls="mt-units-pop"]');
  if (!pop.contains(e.target) && !(tg && tg.contains(e.target))) { pop.hidden = true; if (tg) tg.setAttribute("aria-expanded", "false"); }
});
window.addEventListener("resize", function () { Call.closePop(); });
/* spreadsheet formula guard (finding 11): a value a spreadsheet would read as a formula, also after leading spaces, or
   that starts with a tab or carriage return, gets a leading apostrophe; then RFC 4180 quoting */
/* bidirectional-text controls (U+202A-U+202E, U+2066-U+2069) reverse text on screen and in a spreadsheet (review nit) */
var BIDI = /[‪-‮⁦-⁩]/g;
function csvCell(v) { v = v == null ? "" : String(v).replace(BIDI, ""); if (/^\s*[=+\-@]|^[\t\r]/.test(v)) v = "'" + v; return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
App.callCsv = function (rows) { return Call.exportCsv(rows); };

/* to a section of this page: gliding after a click, at once after a key. Live detail that lands while it glides changes
   the page under it (loadDetail): the glide is then started again, two frames later (a glide started in the same moment
   the scroll position is written is cancelled with it). A turn of the wheel or a touch takes over for good. */
var jumping = null;
function jumpTo(s) {
  var v = $("mt-view"), b = MT.motion ? MT.motion.scroll() : "auto"; if (!s || !v) return;
  s.scrollIntoView({block: "start", behavior: b});
  if (b !== "smooth") { jumping = null; return; }
  var j = jumping = {s: s}, end = function () { if (jumping === j) jumping = null; };
  v.addEventListener("scrollend", end, {once: true}); setTimeout(end, 1200);
  v.addEventListener("wheel", end, {once: true, passive: true}); v.addEventListener("touchstart", end, {once: true, passive: true});
}

var Rec = {
  el: null, m: null, params: null, det: null, obs: null, scrollFn: null, showPossible: false,
  mount: function (el) { Rec.el = el; },
  reset: function () { Rec.m = null; Detail.cache = new Map(); },
  show: function (p) {
    Rec.params = p; Rec.showPossible = false; Rec.det = null;
    if (!p.r) { go({v: "today"}); return; }
    if (!App.ready) { if (App.empty) return emptyIndex(Rec.el, "Building"); skeleton(Rec.el, "rec", Rec.guessTitle(p.r), p); return; }
    var want = p.r;
    W.call("record", {ref: want, today: etToday(), shelf: Data.shelf(), point: p.p || null}).then(function (m) {
      if (Rec.params !== p) return;
      if (!m.ok) { Rec.missing(p); if (MT.motion) MT.motion.content(Rec.el); return; }
      Rec.m = m;
      setTrailTitle(m.title);
      Recent.addViewed({ref: m.ref, kind: m.kind, title: m.title, sub: m.kind === "owner" ? m.hq : m.placeShort, units: m.kind === "owner" ? m.units : m.units && m.units.used ? m.units.used.units : null});
      if (m.kind === "owner") Owner.render(m, p); else Rec.render(m, p);
      Views.restore(p);
      if (MT.motion) MT.motion.content(Rec.el);
      /* opened to show one of its sections (an Owner 360 property's several TOPA filings) */
      var js = App.jumpSection; App.jumpSection = null;
      if (js && js.ref === m.ref && now() - js.at < 10000) { var sec = $(js.id); if (sec) sec.scrollIntoView({block: "start"}); }
      Rec.pointDone = p.p ? Rec.point(true) : true;
      Rec.loadDetail(m, p);
    });
  },
  refresh: function () { if (Rec.params) { var p = Rec.params, st = $("mt-view").scrollTop; Rec.show(p); setTimeout(function () { $("mt-view").scrollTop = st; }, 0); } },
  /* critic A3: a record opened from a person or phone search scrolls to Who to call, tints that person's row and puts the
     focus on their first number (or the row) */
  point: function (scroll) {
    var tr = document.querySelector("#sec-call tr.is-pointed"); if (!tr) return false;
    if (scroll) tr.scrollIntoView({block: "center"});
    var f = tr.querySelector("a.mt-tel, a.mt-mail");
    if (!f) { tr.setAttribute("tabindex", "-1"); f = tr; }
    try { f.focus({preventScroll: true}); } catch (e) {}
    return true;
  },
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
    Detail.get(m.detailRefs, m.detailAddr).then(function (d) { return Rec.rekeyed(m, d); }).then(function (d) {
      if (Rec.params !== p || Rec.m !== m) return;
      Rec.det = d;
      var st = $("mt-view").scrollTop;
      if (m.kind === "owner") Owner.fill(m, d); else Rec.fill(m, d);
      Call.refresh(m.contacts, d, m.kind === "owner" ? Owner.callCtx(m) : Rec.callCtx(m)).then(function () { Views.reRestore(p); });
      var j = jumping;
      if (Math.abs($("mt-view").scrollTop - st) > 1) $("mt-view").scrollTop = st;
      Views.reRestore(p);
      if (j) requestAnimationFrame(function () { requestAnimationFrame(function () { if (jumping === j && j.s.isConnected) jumpTo(j.s); }); });
    });
  },
  /* JOB 3: a LoanID id the live snapshot no longer has ("not in the current snapshot": LoanID re-keyed the property).
     Ask ONCE more with the current id for the building from rec_loanid (app.worker.js lidCurrent). Exactly one current
     record answering: its detail is used and says so; none, or several at the address: the page says so plainly. */
  rekeyed: function (m, d) {
    if (!d || d.failed) return d;
    var gone = m.detailRefs.filter(function (r) { var it = d[r]; return /^lid:/.test(r) && it && !it.ok && /not in the current snapshot/i.test(it.error || ""); });
    if (!gone.length) return d;
    return Promise.all(gone.map(function (r) { return W.call("lidCurrent", {ref: r}).then(function (x) { return {ref: r, cands: x && x.ok ? x.refs || [] : []}; }); })).then(function (list) {
      var ask = []; list.forEach(function (x) { x.cands.forEach(function (c) { if (ask.indexOf(c) < 0 && ask.length < 10) ask.push(c); }); });
      var mark = function (d2) {
        list.forEach(function (x) {
          var ok = x.cands.filter(function (c) { return d2 && !d2.failed && d2[c] && d2[c].ok; });
          var it0 = d[x.ref], old = String(x.ref).split(":").slice(2).join(":");
          if (ok.length === 1) d[x.ref] = Object.assign({}, d2[ok[0]], {ref: x.ref, rekeyed: {from: old, to: String(ok[0]).split(":").slice(2).join(":"), ref: ok[0]}});
          else d[x.ref] = Object.assign({}, it0, {gone: true, candidates: ok.length});
        });
        return d;
      };
      if (!ask.length) return mark({});
      App.stats.rekey = (App.stats.rekey || 0) + 1;
      return Detail.get(ask).then(mark, function () { return mark({}); });
    });
  },
  /* the compact sticky header and the section in view.
     The header must never change how tall it is IN THE PAGE: until 2026-12-16 it shrank by about 106 px the moment the
     page moved, which pulled everything below it up, put the scroll back to 0, grew it again, and so on: a gentle
     (trackpad) scroll flickered and never got past 30 px. Now the full header scrolls away by itself until only its
     last --mt-rec-head-h pixels are left (sticky top: minus the difference), and exactly there the compact one takes
     over with a margin of the same difference above it. Same space before and after, so nothing below moves. */
  sticky: function (root, head, nav) {
    if (Rec.obs) { Rec.obs.disconnect(); Rec.obs = null; }
    var view = $("mt-view"), sent = root.querySelector(".mt-rec-sentinel");
    var measure = function () {   /* both heights, read in one go and put back before anything is painted */
      if (!root.isConnected || !head.offsetParent) return;
      var was = head.classList.contains("is-compact");
      head.classList.add("is-measuring");
      /* unrounded: at 125% or 150% display scaling the heights are fractions, and a rounded one would move the page by
         part of a pixel at the switch, enough for the two states to chase each other again */
      head.classList.remove("is-compact"); var full = head.getBoundingClientRect().height;
      head.classList.add("is-compact"); var small = head.getBoundingClientRect().height;
      head.classList.toggle("is-compact", was);
      void head.offsetHeight; head.classList.remove("is-measuring");
      document.documentElement.style.setProperty("--mt-rec-head-h", small + "px");
      root.style.setProperty("--mt-rec-shift", Math.max(0, full - small) + "px");
    };
    measure();
    var io = new IntersectionObserver(function (en) { var c = !en[en.length - 1].isIntersecting; if (c !== head.classList.contains("is-compact")) head.classList.toggle("is-compact", c); track(); }, {root: view, threshold: 0});
    io.observe(sent);
    /* a new width (window) or late text (the web font) changes the heights */
    var seenW = 0, seenH = 0, ro = new ResizeObserver(function () {
      var w = view.clientWidth + "|" + head.offsetWidth, hh = head.offsetHeight; if (w === seenW && hh === seenH) return;   /* the head too: the call brief beside it makes it narrower */
      measure(); seenW = w; seenH = head.offsetHeight; track();
    });
    ro.observe(view); ro.observe(head);
    Rec.obs = {disconnect: function () { io.disconnect(); ro.disconnect(); }};
    var links = Array.prototype.slice.call(nav.querySelectorAll("a"));
    var raf = 0;
    function track() {
      raf = 0;
      if (!links.length || !root.isConnected) return;
      /* the link underlined is the section whose band is pinned under the header: its top has passed the band's middle.
         No "bottom of the page = last link" rule (critic P5: it underlined In other tools under the Sales band). */
      var band = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--mt-sec-band-h")) || 48;
      var top = Math.max(view.getBoundingClientRect().top, head.getBoundingClientRect().bottom) + band / 2, cur = links[0];
      links.forEach(function (a) { var sec = root.querySelector(a.getAttribute("href")); if (sec && sec.getBoundingClientRect().top <= top) cur = a; });
      links.forEach(function (a) { var on = a === cur; a.classList.toggle("is-current", on); if (on) a.setAttribute("aria-current", "true"); else a.removeAttribute("aria-current"); });
      if (MT.motion) MT.motion.under(nav, cur);
    }
    if (Rec.scrollFn) view.removeEventListener("scroll", Rec.scrollFn);
    Rec.scrollFn = function () { if (!raf) raf = requestAnimationFrame(track); };
    view.addEventListener("scroll", Rec.scrollFn, {passive: true});
    links.forEach(function (a) { a.addEventListener("click", function (e) { e.preventDefault(); var s = root.querySelector(a.getAttribute("href")); if (s) { jumpTo(s); var f = s.querySelector("h2"); if (f) { f.setAttribute("tabindex", "-1"); f.focus({preventScroll: true}); } } }); });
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
  /* "Open in": this building in each tool that has it, one visible button per tool, under the title (links.md 1, the
     header menu made visible). LoanID: its parcel (the first of several); Owner 360: the building (its property, not
     the owner); TOPA: the newest filing; MarketIQ: the active listing, else the newest; MAMF Deals: the newest sale.
     The record's own tool always has its button. */
  toolRow: function (m) {
    var row = h("div", {class: "mt-rec-tools", role: "group", "aria-label": "Open this building in a tool"}, h("span", {class: "mt-rec-tools-lab", "aria-hidden": "true"}, "Open in"));
    var seen = {}, n = 0;
    var put = function (ref, title, lead, addr) {
      var pr = DRV.parseRef(ref); if (!pr || seen[pr.tool]) return;
      /* a record that covers more than this building says so on its button (DESIGN.md section 15, honest words; critic P4) */
      var big = m.links.items.filter(function (x) { return x.ref === ref && x.tier === "partof" && x.bigger; })[0];
      var lab = TOOL_NAME[pr.tool] + (big ? ", larger property" : "");
      if (big) title = "Open in " + TOOL_NAME[pr.tool] + ": its record for " + (big.title || "a larger property") + ", which includes this building";
      var b = toolBtn(ref, {short: true, shortLabel: lab, lead: lead, addr: addr, title: title, what: m.title}); if (!b) return;
      if (big) b.dataset.covers = "more";
      seen[pr.tool] = true; n++; row.appendChild(b);
    };
    var L = m.loan.items;
    if (L[0]) put(L[0].ref, L.length > 1 ? "Open in LoanID: parcel " + (L[0].addr || L[0].name || "") + " (1 of " + L.length + ", each parcel has its own button under Loan)" : "Open in LoanID", null, m.detailAddr[L[0].ref]);
    var P = m.owner.props[0]; if (P) put(P.ref, "Open the building in Owner 360", "Open building in ");
    var F = m.filings.items[0]; if (F) put(F.ref, "Open in TOPA Tracker: " + (m.filings.items.length > 1 ? "the newest filing, " : "") + (F.tabTitle || "filing") + (F.date ? " of " + mdy(F.date) : ""));
    var A = m.listings.items.filter(function (l) { return l.status === "Active"; })[0] || m.listings.items[0];
    if (A) put(A.ref, "Open in MarketIQ: " + (A.status === "Active" ? "the active listing" : "the newest listing") + (A.on_market ? " of " + mdy(A.on_market) : ""));
    var md = null; m.sales.items.some(function (s) { md = (s.members || [s.ref]).filter(function (r) { return /^md:/.test(r); })[0] || null; return !!md; });
    if (md) put(md, "Open in MAMF Deals: the newest sale it has");
    var self = DRV.parseRef(m.ref); if (self && !seen[self.tool]) put(m.ref, "Open in " + TOOL_NAME[self.tool] + ": this record", null, m.lidAddr && m.lidAddr[m.ref]);
    return n ? row : null;
  },
  prov: function (p, title) {
    if (!p) return null;
    return h("span", {class: "mt-prov" + (p.stale || p.behind ? " is-stale" : ""), title: title || (TOOL_NAME[p.tool] + " is usually rebuilt within " + p.cadence + " days" + (p.behind ? ". The tool itself has newer data than this page; the Terminal picks it up by itself at its next update (every 30 minutes on weekdays, and right after the tool's data changes)" : ""))}, p.text);
  },
  /* a record section: its band names it, counts it and says where its rows come from; data-tool is the tool its rows
     come from (the Sales section's is the tool of its newest row, as its provenance says), which colours the band.
     openRef: the section's one item, opened in its tool from the band (openLead: "Open in ", "Open owner in "...);
     opt.btns: more buttons for the band. A section of several items puts one button on each item instead. */
  section: function (id, title, n, provs, openRef, openLead, opt) {
    opt = opt || {};
    var end = h("div", {class: "mt-section-end"});
    var ps = (provs || []).filter(Boolean);
    if (ps.length === 1) end.appendChild(Rec.prov(ps[0]));
    else if (ps.length > 1) end.appendChild(Rec.prov({text: ps.map(function (p) { return p.text; }).join("; "), stale: ps.some(function (p) { return p.stale; }), behind: ps.some(function (p) { return p.behind; }), tool: ps[0].tool, cadence: ps[0].cadence},
      ps.map(function (p) { return p.text; }).join(". ")));
    if (openRef) add(end, toolBtn(openRef, {lead: openLead || "Open in ", addr: opt.addr, what: opt.what || (Rec.m && Rec.m.title)}));
    (opt.btns || []).forEach(function (b) { add(end, b); });
    var tool = opt.tool || (ps[0] && TOOL_NAME[ps[0].tool] ? ps[0].tool : null);
    return h("section", {class: "mt-section" + (opt.first ? " mt-section--first" : ""), id: id, "aria-labelledby": id + "-t", dataset: {tool: tool}},
      h("div", {class: "mt-section-head"}, h("h2", {class: "mt-section-title", id: id + "-t"}, title, n != null ? h("span", {class: "mt-section-n"}, int(n)) : null), end));
  },
  /* the head of one item in a section of several (a parcel, an owner): its name and its own "Open in" buttons */
  blockHead: function (text, btns) {
    var acts = h("span", {class: "mt-block-acts"}); (btns || []).forEach(function (b) { add(acts, b); });
    return h("div", {class: "mt-block-head"}, h("p", {class: "mt-subhead"}, text), acts.childNodes.length ? acts : null);
  },
  /* the "Open in" column of a record table (its header says "Open in"; each button names its tool) */
  openCol: function (fn) { return {key: "open", label: "Open in", cls: "is-open", blank: true, cell: function (x) { var c = fn(x); return c && c.length !== undefined && !c.nodeType ? h("span", {class: "mt-open-cell"}, c.filter(Boolean)) : c || ""; }}; },
  dl: function (pairs) {
    var dl = h("dl", {class: "mt-dl"});
    pairs.forEach(function (p) {
      if (!p) return;
      dl.appendChild(h("div", {class: "mt-dl-item" + (p.wide ? " mt-dl-wide" : ""), dataset: {k: p.k || null}}, h("dt", {title: p.title || null}, p.label), h("dd", {class: p.num ? "is-num" : null}, p.value == null || p.value === "" ? none("Not reported") : p.value)));
    });
    return dl;
  },
  /* critic B6: the distress signal for the key facts: LoanID's live score reasons (a preforeclosure, a substitute
     trustee), else an open foreclosure at the DC recorder, else LoanID's Distressed filter */
  DISTRESS_RX: /foreclos|lis pendens|substitute trustee|trustee'?s? (sale|deed)|notice of default|in default|bankrupt|tax sale|receiver/i,
  distress: function (m, det) {
    var L = m.loan && m.loan.items[0]; if (!L) return null;
    var it = det && !det.failed ? det[L.ref] : null, sc = it && it.ok && it.data ? it.data.score : null;
    var rs = sc && sc.reasons ? sc.reasons.filter(function (r) { return Rec.DISTRESS_RX.test(r); }) : [];
    var rec = /^active/.test(String(L.recorderRaw || "")) ? "Foreclosure under way" + ((/sale (\d{4}-\d{2}-\d{2})/.exec(L.recorderRaw) || [])[1] ? ", sale set for " + mdy(/sale (\d{4}-\d{2}-\d{2})/.exec(L.recorderRaw)[1]) : "") : null;
    /* a reason LoanID itself marks as old history ("history only, not scored") never outranks a current one or an open
       foreclosure at the recorder. The fact shows the short name of the event; the date and LoanID's own caveat go in
       the note under it, so a long score sentence is never the 18 px headline. */
    var old = function (r) { return /history only|not scored/i.test(r); };
    var cur = rs.filter(function (r) { return !old(r); }), pick = cur[0] || (rec ? null : rs[0]);
    if (pick) {
      var t = String(pick).replace(/^\s*distress\s*:\s*/i, ""), cut = t.search(/\s[—–-]\s/);
      var head = (cut > 0 ? t.slice(0, cut) : t).trim(), tail = cut > 0 ? t.slice(cut).replace(/^\s[—–-]\s*/, "").trim() : "";
      return {text: head.charAt(0).toUpperCase() + head.slice(1), note: (tail ? tail.charAt(0).toUpperCase() + tail.slice(1) + ". " : "") + "LoanID score reason", title: rs.concat(rec ? [rec + " (DC recorder)"] : []).join("; ")};
    }
    if (rec) return {text: rec, note: "DC recorder, in LoanID", title: "The DC recorder lot status LoanID holds: " + (L.recorder || "")};
    if (L.distressed) return {text: "Flagged as distressed", note: "LoanID filter", title: "LoanID's Distressed filter is on for this building"};
    return null;
  },
  callCtx: function (m) { var L = m.loan && m.loan.items[0]; return {kind: "building", title: m.title, addr: L ? m.detailAddr[L.ref] : m.addr, key: m.ref, point: Rec.params && Rec.params.p || null, lidAddr: m.lidAddr || null}; },
  tierNote: function (x) {
    if (x.tier === "partof" && x.bigger) return h("p", {class: "mt-section-sub"}, "From " + TOOL_NAME[DRV.parseRef(x.ref).tool] + "’s record for " + (x.addr || x.name || "a larger property") + ", which includes this building.");
    return null;
  },
  render: function (m, p) {
    var el = Rec.el; el.dataset.loaded = "1";
    var root = h("div", {class: "mt-record", dataset: {ref: m.ref}});
    root.appendChild(h("div", {class: "mt-rec-sentinel"}));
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
        also, Rec.toolRow(m)),
      nav,
      h("div", {class: "mt-rec-actions"}, m.near ? NearPage.link(m.near, m.title, "mt-btn mt-near-go") : null, Brief.button(m), watch, Rec.copyBtn("building")));
    root.appendChild(head);
    var fx = Rec.facts(m); if (fx) root.appendChild(fx);
    root.appendChild(Call.section(m.contacts, Rec.det, Rec.callCtx(m)));
    root.appendChild(Rec.loanSec(m));
    root.appendChild(Rec.ownerSec(m));
    root.appendChild(Rec.filingSec(m));
    root.appendChild(Rec.listingSec(m));
    root.appendChild(Rec.saleSec(m));
    root.appendChild(Rec.linkSec(m));
    clear(el).appendChild(h("div", {class: "mt-rec-wrap" + (Brief.on ? " has-brief" : "")}, root));
    Rec.sticky(root, head, nav);
    Brief.dock(m);
  },
  /* "Part of ..." and "Includes ..." under the title. The tools that have this same building are the "Open in" buttons
     right below; they are not named again in a sentence (critic P4). */
  also: function (m) {
    var part = [], incl = [];
    m.links.items.forEach(function (l) {
      if (l.tier === "partof" && (l.tool === "owner360" || l.tool === "loanid")) (l.bigger ? part : incl).push(l);
    });
    if (!part.length && !incl.length) return null;
    var p = h("p", {class: "mt-rec-also"});
    var jump = function (text) { var a = h("a", {href: "#sec-links"}, text); a.addEventListener("click", function (e) { e.preventDefault(); jumpTo($("sec-links")); }); return a; };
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
    /* data-tool: the tool that owns the value (its label takes that tool's colour and icon, site/color.css) */
    var fact = function (label, value, note, title, k, tool) { return h("div", {class: "mt-fact", title: title || null, dataset: {k: k || null, tool: tool || null}}, h("span", {class: "mt-fact-label"}, label), h("span", {class: "mt-fact-value"}, value), note ? h("span", {class: "mt-fact-note"}, note) : null); };
    /* units: the owning tool's count, the others behind a toggle only when they differ; never added up. The note always
       names the source and what was counted ("LoanID, on the parcel"); the toggle sits on its own line (critic C5). */
    var u = m.units.used;
    if (u) {
      var GRAIN = {parcel: "on the parcel", "loan property": "in the loan property", complex: "in the complex", "sale comp": "in the sale comp", property: "in the property", filing: "as filed", listing: "in the listing", land: "in the listing", sale: "at the sale"};
      var uf = fact("Units", int(u.units), [TOOL_NAME[u.tool], GRAIN[u.grain]].filter(Boolean).join(", "), null, "units", u.tool);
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
          /* each tool's name opens that tool's record (links.md 1, units popover) */
          var refs = [x.ref].concat(x.also || []), names = [];
          refs.forEach(function (r2, k) { if (k) names.push(", "); names.push(toolBtn(r2, {quiet: true, what: what(x), addr: m.lidAddr && m.lidAddr[r2]}) || TOOL_NAME[DRV.parseRef(r2) ? DRV.parseRef(r2).tool : x.tool]); });
          tb.appendChild(h("tr", {class: used ? "is-used" : null, dataset: {ref: x.ref, also: x.also && x.also.length ? x.also.join(" ") : null}}, h("td", null, names), h("td", {class: "is-num"}, int(x.units)),
            h("td", null, what(x) + (x.tier === "partof" && x.bigger ? ", covering more than this building" : "")), h("td", {class: "is-used-mark"}, used ? "Used on this page" : "")));
        });
        pop.appendChild(h("table", null, tb));
        tg.addEventListener("click", function (e) { e.stopPropagation(); var o = tg.getAttribute("aria-expanded") !== "true"; tg.setAttribute("aria-expanded", o ? "true" : "false"); pop.hidden = !o; });
        pop.addEventListener("keydown", function (e) { if (e.key === "Escape") { pop.hidden = true; tg.setAttribute("aria-expanded", "false"); tg.focus(); } });
        uf.appendChild(h("span", {class: "mt-fact-note"}, tg)); uf.appendChild(pop);
      } else if (m.units.all.length > 1) uf.appendChild(h("span", {class: "mt-fact-note", title: m.units.all.map(function (x) { return TOOL_NAME[x.tool]; }).filter(function (t, i, a) { return a.indexOf(t) === i; }).join(", ")}, "The other tools agree"));
      f.appendChild(uf);
    }
    var L = m.loan.items[0];
    if (L && L.score != null) f.appendChild(fact("LoanID priority", [h("span", {class: "mt-score"}, String(L.score))], L.tier2 ? h("span", {class: "mt-status mt-status--" + L.tier2}, TIER[L.tier2] || L.tier2) : null, SCORE_TITLE, "score", "loanid"));
    if (L && L.balance != null) f.appendChild(fact("Loan balance", money(L.balance), L.blanket ? L.blanket.note : L.trepp ? "Trepp" : "Recorded mortgage", L.blanket ? "The same mortgage (lender, amount and maturity) is recorded on " + L.blanket.n + " LoanID parcels. Counted once in any total." : null, "balance", "loanid"));
    /* a maturity 0-365 days ahead is due soon: red, 600 (with its "In N days" in words) */
    if (L && L.mat) f.appendChild(fact("Maturity", L.matDays != null && L.matDays < 0 ? h("span", {class: "mt-matured"}, "Matured " + mdy(L.mat)) : h("span", {class: L.matDays != null && L.matDays <= 365 ? "mt-due-soon" : null}, mdy(L.mat)), inDays(L.matDays), null, "mat", "loanid"));
    var O = m.owner.owners[0], SA = m.soldAfter;
    /* critic B2: when the newest sale's seller is the owner named here, say who bought it */
    var soldNote = SA ? h("span", {title: "The newest recorded sale (" + TOOL_NAME[SA.tool] + ") is later than this owner record"}, "Sold " + mdy(SA.date) + (SA.buyer ? " to " + SA.buyer : ", buyer not reported")) : null;   /* news, not a data problem: no warning triangle (critic P3) */
    if (O) f.appendChild(fact("Owner", h("span", {class: "mt-trunc mt-fact-owner"}, link({v: "rec", r: O.ref}, O.name, null, {title: O.name})), soldNote || "Owner 360 group", null, "owner", "owner360"));
    else if (m.owner.deed[0]) f.appendChild(fact("Owner", h("span", {class: "mt-trunc mt-fact-owner", title: m.owner.deed[0]}, m.owner.deed[0]), soldNote || (m.owner.deedFrom === "deed" ? "On the deed, LoanID" : "Owner in LoanID"), null, "owner", "loanid"));
    var S0 = m.sales.items.filter(function (s) { return s.date; })[0];
    if (S0) f.appendChild(fact("Last sale", money(S0.price) || "Price not reported",
      S0.partial ? [mdy(S0.date) + ", ", h("span", {class: "mt-flag", title: "Under 35% of the price per unit of the sale before it: most likely a part interest or a share of a portfolio"}, S0.partial.note)]
        : [mdy(S0.date), S0.portfolio ? (S0.portfolioNote || "portfolio sale").replace(/^Part of/, "part of").replace(/^Covers/, "covers") : S0.ppu && S0.units ? money(S0.ppu) + " per unit (" + int(S0.units) + " units in the sale)" : null].filter(Boolean).join(", "),
      S0.portfolio ? "One price for several buildings: a per-unit figure for this building would be wrong" : null, "sale", S0.tool));
    /* critic B6: a distress signal is the reason to call; it is a key fact. The live score reasons replace it when they arrive. */
    var dz = Rec.distress(m, null);
    if (dz) f.appendChild(fact("Distress", h("span", {class: "mt-distress"}, dz.text), dz.note, dz.title, "distress", "loanid"));   /* a reason to call, not a data problem (critic P3) */
    var A0 = m.listings.items.filter(function (l) { return l.status === "Active"; })[0];
    if (A0) f.appendChild(fact("Asking", money(A0.ask) || "Not given", "Listed " + mdy(A0.on_market), null, "ask", "marketiq"));
    return f.childNodes.length ? f : null;
  },
  loanSec: function (m) {
    var L = m.loan.items, first = L[0];
    /* one parcel: its "Open in LoanID" sits in the band; several: each parcel has its own */
    var s = Rec.section("sec-loan", "Loan and priority", L.length > 1 ? L.length : null, [m.loan.prov], L.length === 1 ? first.ref : null, "Open in ", {addr: first ? m.detailAddr[first.ref] : null, tool: "loanid"});
    if (!L.length) {
      var acts = h("div", {class: "mt-empty-acts"});
      if (m.loan.search) {
        var sb = h("button", {class: "mt-btn mt-btn--sm", type: "button"}, ico("search"), "Search for “" + m.loan.search + "”");
        sb.addEventListener("click", function () { Search.input.value = m.loan.search; Search.input.focus(); Search.run(m.loan.search, perf()); });
        acts.appendChild(sb);
      }
      /* LoanID can only land NEAR this building: its market's map (links.md 11), worded so */
      var mk = m.market && DRV.tools.loanid.markets.indexOf(m.market) >= 0 ? m.market : null;
      if (mk && toolMode("loanid") !== "off") {
        var mb = h("button", {class: "mt-btn mt-btn--sm mt-btn--tool", type: "button", dataset: {tool: "loanid", open: "lid:" + mk}, title: "LoanID has no parcel for this building: this opens its " + MARKET[mk] + " map, where you can look around it"}, "Open LoanID’s " + MARKET[mk] + " map");
        mb.addEventListener("click", function () { MT.frames.open("loanid", {market: mk}, {from: {label: m.title, route: MT.router.current(), scroll: $("mt-view").scrollTop}}); });
        acts.appendChild(mb);
      }
      s.appendChild(h("div", {class: "mt-empty"}, h("p", null, h("strong", null, "No LoanID parcel matched this address."),
        m.loan.possible ? " " + m.loan.possible + (m.loan.possible === 1 ? " possibly related LoanID parcel is" : " possibly related LoanID parcels are") + " listed under In other tools." : ""), acts.childNodes.length ? acts : null));
      return s;
    }
    L.forEach(function (x, i) {
      var blk = h("div", {class: "mt-loan", dataset: {ref: x.ref}});
      if (L.length > 1) blk.appendChild(Rec.blockHead(x.name ? x.name + ", " + (x.addr || "") : x.addr || "", [toolBtn(x.ref, {addr: m.detailAddr[x.ref], what: x.addr || x.name})]));
      var tn = Rec.tierNote(x); if (tn) blk.appendChild(tn);
      blk.appendChild(Rec.dl([
        {k: "lender", label: "Lender", value: x.lender},
        {k: "score", label: "LoanID priority", title: SCORE_TITLE, value: x.score != null ? [h("span", {class: "mt-score"}, String(x.score)), x.tier2 ? h("span", {class: "mt-status mt-status--" + x.tier2}, TIER[x.tier2] || x.tier2) : null] : null},
        {k: "balance", label: "Balance", num: true, value: x.balance != null ? [money(x.balance), h("span", {class: "mt-src"}, x.blanket ? x.blanket.note : x.trepp ? "Trepp" : "Recorded mortgage")] : null},
        {k: "mat", label: "Maturity", num: true, value: x.mat ? [x.matDays != null && x.matDays < 0 ? h("span", {class: "mt-matured"}, mdy(x.mat)) : h("span", {class: x.matDays != null && x.matDays <= 365 ? "mt-due-soon" : null}, mdy(x.mat)), " ", h("span", {class: "mt-faint"}, "(" + (x.matDays != null && x.matDays < 0 ? "matured " : "") + inDays(x.matDays).toLowerCase() + ")")] : null},
        {k: "units", label: "Units", num: true, value: x.units != null ? [int(x.units), h("span", {class: "mt-src"}, ({parcel: "on the parcel", "loan property": "in the loan property", complex: "in the complex", "sale comp": "in the sale comp"})[x.grain] || ""), x.unitsFlag ? h("span", {class: "mt-flag mt-flag--inline"}, "Looks wrong") : null] : null},
        {k: "distressed", label: "Distressed (LoanID filter)", title: "LoanID's own Distressed filter. A filing such as a preforeclosure can still be among the score reasons below.", value: x.distressed == null ? null : x.distressed ? "Yes" : "No"},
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
    var O = m.owner.owners[0], several = m.owner.owners.length > 1;
    /* each owner: the owner in Owner 360, and this building there (its property: openProp, in place) */
    var btns = function (o) { return [toolBtn(o.ref, {lead: "Open owner in ", what: o.name}), o.viaProp ? toolBtn(o.viaProp, {lead: "Open building in ", what: m.title}) : null]; };
    var s = Rec.section("sec-owner", "Owner", several ? m.owner.owners.length : null, [m.owner.prov], null, null, {tool: "owner360", btns: O && !several ? btns(O) : []});
    if (!O && !m.owner.deed.length) { s.appendChild(h("p", {class: "mt-empty"}, h("strong", null, "No owner group in Owner 360 for this building."))); return s; }
    m.owner.owners.forEach(function (o, i) {
      var prop = m.owner.props.filter(function (p) { return p.ref === o.viaProp; })[0];
      var blk = h("div", {class: "mt-owner", dataset: {ref: o.ref}});
      if (several) blk.appendChild(Rec.blockHead(o.name, btns(o)));
      if (prop && prop.tier === "partof" && prop.bigger) blk.appendChild(h("p", {class: "mt-section-sub"}, "Owner 360 groups this building in " + (prop.name || prop.addr) + ", which includes it."));
      var nx = o.nextEvent;
      blk.appendChild(Rec.dl([
        {k: "group", label: "Owner group", value: link({v: "rec", r: o.ref}, o.name)},
        i === 0 ? {k: "deed", label: m.owner.deedFrom === "deed" ? "Owner on the deed" : "Owner in LoanID", value: m.owner.deed.length ? m.owner.deed.join("; ") : null} : null,
        {k: "o360score", label: "Owner 360 call score", title: O360_TITLE, num: true, value: o.score != null ? [h("span", {class: "mt-score"}, String(o.score)), h("span", {class: "mt-faint"}, "out of 100")] : null},
        {k: "hq", label: "Based in", value: o.hq || null},
        {k: "portfolio", label: "Portfolio", value: o.n_props != null ? int(o.n_props) + (o.n_props === 1 ? " building, " : " buildings, ") + units(o.units) + " in LoanID markets" : null},
        o.debt != null ? {k: "debt", label: "Debt on record", num: true, value: [money(o.debt), h("span", {class: "mt-src"}, "Owner 360, whole portfolio")]} : null,
        {k: "next", label: "Next owner event", value: nx ? [nx.event + " " + mdy(nx.date), nx.property || nx.addr ? " at " + (nx.property || nx.addr) : ""].join("") : null}
      ]));
      s.appendChild(blk);
    });
    if (!O) s.appendChild(Rec.dl([{k: "deed", label: m.owner.deedFrom === "deed" ? "Owner on the deed" : "Owner in LoanID", value: m.owner.deed.join("; ")}, {k: "group", label: "Owner group", value: "Not grouped in Owner 360"}]));
    return s;
  },
  filingSec: function (m) {
    var F = m.filings.items;
    var s = Rec.section("sec-filings", "TOPA filings", F.length || null, [m.filings.prov], null, null, {tool: "topa"});
    if (!F.length) {
      var dc = m.market === "dc" || /, DC\b/.test(m.place || "");
      s.appendChild(h("p", {class: "mt-empty"}, h("strong", null, dc ? "No TOPA filings for this building." : "TOPA covers Washington, DC only."),
        m.filings.possible ? " " + m.filings.possible + (m.filings.possible === 1 ? " possibly related filing is" : " possibly related filings are") + " listed under In other tools." : ""));
      return s;
    }
    s.appendChild(table([
      {key: "date", label: "Filed", num: true, sort: function (x) { return x.date; }, cell: function (x) { return mdy(x.date); }},
      {key: "tab", label: "Filing", sort: function (x) { return x.tabTitle; }, cell: function (x) { return h("span", null, link({v: "rec", r: x.ref}, x.tabTitle), x.type || x.twins ? h("span", {class: "mt-cell-sub", title: x.twins ? "TOPA Tracker has this filing " + (x.twins.length + 1) + " times, with the same date, units, price and parties" : null}, [x.type, x.twins ? (x.twins.length === 1 ? "listed twice in TOPA Tracker" : "listed " + (x.twins.length + 1) + " times in TOPA Tracker") : null].filter(Boolean).join(", ")) : null); }},
      {key: "status", label: "Status", sort: function (x) { return x.state.status; }, cell: function (x) { return x.state.status ? h("span", {title: x.state.status === "Past 420 days" ? "More than 420 days since the offer of sale: the tenants' TOPA rights have run their course" : null}, x.state.label || x.state.status, x.state.stage ? h("span", {class: "mt-cell-sub"}, x.state.stage + ", day " + x.state.days) : x.state.toClose != null ? h("span", {class: "mt-cell-sub"}, "Closed in " + x.state.toClose + " days") : null) : null; }},
      {key: "units", label: "Units", num: true, sort: function (x) { return x.units; }, cell: function (x) { return x.units != null ? int(x.units) : null; }},
      {key: "price", label: "Price", num: true, sort: function (x) { return x.price; }, cell: function (x) { return money(x.price); }},
      {key: "buyer", label: "Buyer", sort: function (x) { return x.buyer; }, cell: function (x) { return x.buyer ? h("span", {class: "mt-trunc", title: x.buyer}, x.buyer) : null; }},
      {key: "seller", label: "Seller", cls: "mt-col-opt", sort: function (x) { return x.seller; }, cell: function (x) { return x.seller ? h("span", {class: "mt-trunc", title: x.seller}, x.seller) : null; }},
      /* the filing in TOPA Tracker; its closing comp too when TOPA links one (openComp, links.md 10) */
      Rec.openCol(function (x) { return [toolBtn(x.ref, {short: true, what: (x.tabTitle || "filing") + (x.date ? " of " + mdy(x.date) : "")}),
        x.close_ref ? toolBtn(x.close_ref, {short: true, shortLabel: "Closing", lead: "Open the closing comp in ", what: x.addr || m.title, cls: "mt-open-2"}) : null]; })
    ], F, {sortKey: "date", sortDir: "desc", open: function (x) { go({v: "rec", r: x.ref}); }, label: "TOPA filings",
      rowHook: function (tr, x) { tr.dataset.ref = x.ref; if (x.twins) tr.dataset.also = x.twins.join(" "); if (x.tier === "partof" && x.bigger) tr.title = "Filed for a larger address that includes this building"; }}));
    return s;
  },
  listingSec: function (m) {
    var Ls = m.listings.items;
    var s = Rec.section("sec-listings", "Listings", Ls.length || null, [m.listings.prov], null, null, {tool: "marketiq"});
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
      {key: "closed", label: "Closed", num: true, cls: "mt-col-opt", sort: function (x) { return x.sold; }, cell: function (x) { return x.sold ? [mdy(x.sold), x.price ? h("span", {class: "mt-cell-sub"}, money(x.price)) : null] : null; }},
      /* the listing in MarketIQ; its closed sale too when MarketIQ has one */
      Rec.openCol(function (x) { return [toolBtn(x.ref, {short: true, what: "the listing" + (x.on_market ? " of " + mdy(x.on_market) : "")}),
        x.sale_ref ? toolBtn(x.sale_ref, {short: true, shortLabel: "Sale", lead: "Open the sale in ", what: x.sold ? "sold " + mdy(x.sold) : m.title, cls: "mt-open-2"}) : null]; })
    ], Ls, {sortKey: "on", sortDir: "desc", open: function (x) { go({v: "rec", r: x.ref}); }, label: "Listings", rowHook: function (tr, x) { tr.dataset.ref = x.ref; }}));
    s.appendChild(h("div", {class: "mt-detail-slot", dataset: {ref: Ls[0].ref, kind: "miq"}}));
    return s;
  },
  saleSec: function (m) {
    var Ss = m.sales.items;
    /* the band's colour is the tool its provenance names (the newest row's); empty: MAMF Deals, which owns sales */
    var s = Rec.section("sec-sales", "Sales", Ss.length || null, m.sales.provs.slice(0, 1), null, null, {tool: Ss.length ? m.sales.tool : "mamfdeals"});
    if (!Ss.length) { s.appendChild(h("p", {class: "mt-empty"}, h("strong", null, "No recorded sales for this building."), " Checked MAMF Deals, MarketIQ, LoanID and TOPA Tracker comps.")); return s; }
    s.appendChild(table([
      {key: "date", label: "Sold", num: true, sort: function (x) { return x.date; }, cell: function (x) { return x.date ? mdy(x.date) : x.pending ? "Under contract" : null; }},
      {key: "price", label: "Price", num: true, sort: function (x) { return x.price; }, cell: function (x) {
        /* critic B3: the same sale in two tools with slightly different prices: the owning tool's price, the other as a second source */
        if (!x.sources || x.sources.length < 2) return money(x.price);
        return h("span", {title: x.sources.map(function (s) { return money(s.price) + " in " + TOOL_NAME[s.tool]; }).join("; ")}, money(x.price), h("span", {class: "mt-cell-sub"}, x.sources.length + " sources"));
      }},
      {key: "units", label: "Units", num: true, title: "Units in the sale, as the sale records them", sort: function (x) { return x.units; }, cell: function (x) { return x.units != null ? int(x.units) : x.parcels > 1 ? h("span", {class: "mt-none", title: "LoanID records this sale on " + x.parcels + " parcels and has no unit count for the whole sale"}, x.parcels + " parcels") : null; }},
      {key: "ppu", label: "Per unit", num: true, sort: function (x) { return x.portfolio || x.partial ? null : x.ppu; }, cell: function (x) { return x.portfolio ? h("span", {class: "mt-none", title: x.portfolioNote || "A portfolio sale"}, "Portfolio") : x.partial ? h("span", {class: "mt-flag", title: x.partial.note}, "Looks partial") : money(x.ppu); }},
      {key: "buyer", label: "Buyer", sort: function (x) { return x.buyer; }, cell: function (x) { return x.buyer ? h("span", {class: "mt-trunc", title: x.buyer}, x.buyer) : null; }},
      {key: "seller", label: "Seller", sort: function (x) { return x.seller; }, cell: function (x) { return x.seller ? h("span", {class: "mt-trunc", title: x.seller}, x.seller) : null; }},
      {key: "near", label: "Owners nearby", sr: true, cls: "mt-col-near", blank: true, cell: function (x) { return x.near ? NearPage.link(x.near, m.title + (x.date ? ", sale of " + mdy(x.date) : ""), "mt-btn mt-btn--sm") : null; }},
      /* where the figures come from, and the way into each tool that has this sale: the owning tool first (its button),
         then every other tool that has the same sale, each opening its own record of it (links.md 1, sales) */
      {key: "from", label: "From, open in", cls: "mt-col-from", sort: function (x) { return TOOL_NAME[x.tool]; }, cell: function (x) {
        var memberOf = function (t) {
          var ms = (x.members || [x.ref]).filter(function (r) { var p = DRV.parseRef(r); return p && p.tool === t; });
          if (t === x.tool && ms.indexOf(x.ref) >= 0) return x.ref;
          return ms.filter(function (r) { return m.detailAddr[r]; })[0] || ms[0] || null;   /* LoanID: this building's own parcel first */
        };
        var tools = [x.tool].concat(x.chips.filter(function (t) { return t !== x.tool; }));
        var btns = tools.map(function (t, k) {
          var r = memberOf(t); if (!r) return null;
          return toolBtn(r, {short: true, shortLabel: TOOL_NAME[t], what: "the sale" + (x.date ? " of " + mdy(x.date) : ""), addr: m.lidAddr && m.lidAddr[r], cls: k ? "mt-open-also" : null,
            title: "Open in " + TOOL_NAME[t] + (k ? ": the same sale, as " + TOOL_NAME[t] + " has it" : ": the figures in this row are " + TOOL_NAME[t] + "’s" + (t === "loanid" ? " (CoStar)" : ""))});
        }).filter(Boolean);
        return h("span", {class: "mt-sale-src", dataset: {chips: x.chips.join(" ")}}, h("span", {class: "mt-open-cell"}, btns.length ? btns : toolName(x.tool)), x.nm ? h("span", {class: "mt-cell-sub"}, x.nm) : null);
      }}
    ], Ss, {sortKey: "date", sortDir: "desc", label: "Sales",
      /* a row opens the sale's own page in the Terminal; a LoanID sale is this building's own parcel, which is this page */
      open: function (x) { go({v: "rec", r: x.ref}); }, linkable: function (x) { return x.ref !== m.ref && !(x.tool === "loanid" && m.detailAddr[x.ref]); },
      rowHook: function (tr, x) { tr.dataset.ref = x.ref; }}));
    return s;
  },
  linkSec: function (m) {
    var items = m.links.items;
    var s = Rec.section("sec-links", "In other tools", items.length || null, [{text: "Matched " + (m.links.built && etDateOfTs(m.links.built) ? mdy(etDateOfTs(m.links.built)) : "at an unknown date"), tool: "links", cadence: 1}], null, null);
    s.querySelector(".mt-prov").title = "Matches are rebuilt from all five tools with each update of the Terminal (every 30 minutes on weekdays). Only direct matches to this record are shown.";
    if (!items.length) { s.appendChild(h("p", {class: "mt-empty"}, h("strong", null, "No matches in the other tools."), " Checked LoanID, Owner 360, TOPA Tracker, MarketIQ and MAMF Deals by address, parcel and CoStar property.")); return s; }
    [["same", "Same building"], ["partof", "Part of"], ["possible", "Possibly related"]].forEach(function (T) {
      var l = items.filter(function (x) { return x.tier === T[0]; });
      if (!l.length) return;
      var box = h("div", {class: "mt-links-items"});
      var row = h("div", {class: "mt-links-row", dataset: {tier: T[0]}}, h("span", {class: "mt-tier"}, T[1]), box);
      var shown = T[0] !== "possible" || Rec.showPossible;
      /* the reason every line of this tier shares is said once, above them (critic P4: one sentence printed 7 times) */
      var oneWhy = l.length > 1 && l.every(function (x) { return x.why === l[0].why; }) ? l[0].why : null;
      if (shown && oneWhy) box.appendChild(h("p", {class: "mt-links-why"}, oneWhy + (/[.!?]$/.test(oneWhy) ? "" : ".")));
      /* each match: its page in the Terminal (the name), and the record itself in its tool; an Owner 360 property also
         its owner there (links.md 1, "In other tools") */
      if (shown) l.forEach(function (x) {
        var acts = h("span", {class: "mt-ref-acts"});
        add(acts, toolBtn(x.ref, {lead: x.tool === "owner360" ? "Open building in " : "Open in ", what: x.title, addr: m.lidAddr && m.lidAddr[x.ref]}));
        if (x.ownerRef) add(acts, toolBtn(x.ownerRef, {lead: "Open owner in ", what: x.title}));
        box.appendChild(h("div", {class: "mt-ref", dataset: {ref: x.ref, tier: x.tier, tool: x.tool}}, h("span", {class: "mt-ref-tool"}, TOOL_NAME[x.tool]),
          h("span", {class: "mt-ref-line"}, link({v: "rec", r: x.ref}, x.title, "mt-ref-name", {title: x.title}), x.unitsText ? h("span", {class: "mt-ref-units"}, x.unitsText) : null, acts.childNodes.length ? acts : null),
          oneWhy ? (x.apn ? h("span", {class: "mt-ref-why"}, "Parcel " + x.apn) : null) : h("span", {class: "mt-ref-why"}, x.why + (x.apn ? ". Parcel " + x.apn : ""))));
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
        var lp = m.loan && m.loan.prov && m.loan.prov.date ? mdy(m.loan.prov.date) : null;
        var msg = failed ? "Live loan details from LoanID couldn’t load. The figures above are from the index, as dated in this section."
          : it && it.gone ? (it.candidates > 1 ? "LoanID’s current snapshot no longer has this record, and " + it.candidates + " current LoanID records share its address, so none is shown here. The figures above are from the index" + (lp ? " of " + lp : "") + "."
            : "LoanID’s current snapshot has no record for this building any more. The figures above are from the index" + (lp ? " of " + lp : "") + ", when LoanID still had it.")
          : "LoanID has no live detail for this record" + (it && it.error ? " (" + it.error + ")" : "") + ". The figures above are from the index.";
        var retry = h("button", {class: "mt-btn mt-btn--sm", type: "button"}, "Try again");
        retry.addEventListener("click", function () { App.detailFail = false; Detail.cache.delete(ref); Rec.loadDetail(m, Rec.params); });
        slot.appendChild(h("div", {class: "mt-error", role: failed ? "alert" : null}, ico("alert", 16), h("span", null, msg), failed ? retry : null));
        return;
      }
      var x = it.data || {};
      if (it.rekeyed) slot.appendChild(h("p", {class: "mt-prov mt-rekeyed", style: "margin-top:8px"}, "LoanID now keeps this building under another record (id " + it.rekeyed.to + ", at the same address). The live details below are from that record."));
      if (it.tool === "loanid") Rec.fillLoan(slot, x, it);
      if (it.tool === "marketiq") Rec.fillListing(slot, x, it);
    });
    /* the live score reasons can name a preforeclosure or a substitute trustee: the key facts' Distress follows them */
    var dz = Rec.distress(m, d), fx = root.querySelector('.mt-fact[data-k="distress"]');
    if (dz) {
      var nf = h("div", {class: "mt-fact", title: dz.title || null, dataset: {k: "distress", tool: "loanid"}}, h("span", {class: "mt-fact-label"}, "Distress"), h("span", {class: "mt-fact-value"}, h("span", {class: "mt-distress"}, dz.text)), h("span", {class: "mt-fact-note"}, dz.note));
      if (fx) fx.replaceWith(nf); else { var facts = root.querySelector(".mt-facts"); if (facts) facts.appendChild(nf); }
    }
  },
  fillLoan: function (slot, x, it) {
    var tl = x.trepp_loan || {};
    var pairs = [
      tl.rate_pct != null ? {k: "rate", label: "Rate", num: true, value: pct(tl.rate_pct) + (tl.rate_type ? " " + String(tl.rate_type).toLowerCase() : "")} : null,
      mdy(tl.originated) ? {k: "originated", label: "Originated", num: true, value: mdy(tl.originated)} : null,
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
        {key: "recorded", label: "Recorded", num: true, sort: function (r) { return r.recorded; }, cell: function (r) { return mdy(r.recorded); }},
        {key: "lender", label: "Lender", sort: function (r) { return r.lender; }, cell: function (r) { return r.lender; }},
        {key: "amount", label: "Amount", num: true, sort: function (r) { return r.amount; }, cell: function (r) { return money(r.amount); }},
        {key: "matures", label: "Matures", num: true, sort: function (r) { return r.matures; }, cell: function (r) { return mdy(r.matures); }},
        /* LoanID cannot open one mortgage: it lands on the property, whose panel lists them (links.md 1, honest wording) */
        Rec.openCol(function (r) { var ref = slot.dataset.ref; return toolBtn(ref, {short: true, lead: "Open property in ", what: "the mortgage recorded " + (mdy(r.recorded) || ""), title: "Open the property in LoanID: its panel lists this mortgage", addr: Rec.m && Rec.m.detailAddr[ref]}); })
      ], morts, {sortKey: "recorded", sortDir: "desc", label: "Recorded mortgages", rowHook: function (tr) { tr.dataset.ref = slot.dataset.ref; }}));
      if (rm.why) slot.appendChild(h("p", {class: "mt-foot-prov"}, String(rm.why)));
    }
    /* LoanID's own page for this record opens INSIDE the Terminal (the band's or the parcel's "Open in LoanID"); the
       standalone link the detail carries (x.link) is never shown: it left the Terminal for a new tab (links.md 2) */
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
    if (x.om_link && /^https:\/\/[^\s"<>]+$/.test(x.om_link) && !NM.ownLink(x.om_link)) slot.appendChild(   /* never one of the firm's own sites or an auth= link (S3) */h("p", {class: "mt-foot-prov"}, h("a", {href: x.om_link, target: "_blank", rel: "noopener noreferrer"}, "Offering memorandum")));
  }
};
/* maturity cells: a past date reads "Matured 11/1/2024" in the warn colour and comes FIRST in the ascending order (the
   most recently matured first), before every date still ahead: it is the most urgent, not a date after 2054 (critic C6) */
function matSort(x) { return x.mat ? (x.matDays != null && x.matDays < 0 ? "0" + String(99999999 - +x.mat.replace(/-/g, "")) : "1" + x.mat) : null; }
function matCell(x) { return x.mat ? x.matDays != null && x.matDays < 0 ? h("span", {class: "mt-matured", title: "This loan's maturity date has passed; it may have been extended or refinanced without a new recording"}, "Matured " + mdy(x.mat)) : mdy(x.mat) : null; }
var Owner = {
  deeds: [], added: {},
  callCtx: function (m) { var la = {}; (m.buildings || []).forEach(function (b) { if (b.lidRef && b.lidAddr) la[b.lidRef] = b.lidAddr; }); return {kind: "owner", title: m.title, ownerRef: m.ref, key: m.ref, point: Rec.params && Rec.params.p || null, lidAddr: la}; },
  render: function (m, p) {
    var el = Rec.el; el.dataset.loaded = "1";
    /* Owner 360's entity (LLC) names from the index join the deed names now; the live ones when they arrive */
    if (m.entities && m.entities.length && !m._entMerged) { m.deeds = NM.deeds(m.deeds.concat(m.entities), m.title); m._entMerged = true; }
    var root = h("div", {class: "mt-record mt-record--owner", dataset: {ref: m.ref}});
    root.appendChild(h("div", {class: "mt-rec-sentinel"}));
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
      wall.title = on ? (n === 1 ? "Stop watching this building" : "Stop watching all " + n) : n === 1 ? "Adds the owner’s building to your watchlist" : "Adds the owner’s " + n + " buildings to your watchlist";
      clear(wall); add(wall, [ico(on ? "star-on" : "star"), on ? [h("span", {class: "mt-btn-on"}, n === 1 ? "Watching" : "Watching all " + n), h("span", {class: "mt-btn-off"}, n === 1 ? "Stop watching" : "Stop watching all")] : n === 1 ? "Watch this building" : "Watch all " + int(n) + " buildings"]);
      if (!n) wall.setAttribute("aria-disabled", "true");
    };
    paint(); Owner.paint = paint;
    /* critic A4: both have Undo; "Stop watching all" removes only what "Watch all" added here, and asks before it also
       removes buildings watched one by one before (their Added date and change baseline would go) */
    wall.addEventListener("click", function () {
      var mine = Owner.added[m.ref] || [];
      if (all.every(function (it) { return Watch.has(it.ref); })) {
        var earlier = all.filter(function (it) { return mine.indexOf(it.ref) < 0; });
        var stop = function (refs) {
          var gone = Watch.removeMany(refs); Owner.added[m.ref] = [];
          paint();
          toast("Stopped watching " + (gone.length === 1 ? "1 building" : gone.length + " buildings") + " of " + m.title + ".", {action: {label: "Undo", run: function () { Watch.restore(gone); paint(); }}});
        };
        if (!earlier.length) { stop(all.map(function (it) { return it.ref; })); return; }
        MT.confirm({title: "Stop watching all " + n + "?", text: (earlier.length < n ? earlier.length + " of them were on your watchlist before you chose Watch all here. " : "") + "Their Added dates and change history on the watchlist go too.",
          ok: "Stop watching all", cancel: "Keep watching"}).then(function (ok) { if (ok) stop(all.map(function (it) { return it.ref; })); });
        return;
      }
      var added = Watch.addMany(all);
      Owner.added[m.ref] = mine.concat(added);
      paint();
      toast("Watching " + (added.length === 1 ? "1 more building" : added.length + " more buildings") + " of " + m.title + ".", {action: {label: "Undo", run: function () { Watch.removeMany(added); Owner.added[m.ref] = (Owner.added[m.ref] || []).filter(function (r) { return added.indexOf(r) < 0; }); paint(); }}});
    });
    var open = toolBtn(m.ref, {lead: "Open in ", what: m.title, cls: "mt-btn--head"});
    var head = h("header", {class: "mt-rec-head"},
      h("div", {class: "mt-rec-head-main"}, backLink(p), h("h1", {class: "mt-h1"}, m.title),
        h("p", {class: "mt-rec-sub"}, (m.okind && m.okind !== "Individual" ? m.okind + " owner group" : "Owner group") + (m.hq ? " based in " + m.hq : ""))),
      nav, h("div", {class: "mt-rec-actions"}, wall, Rec.copyBtn("owner"), open));
    root.appendChild(head);
    var fact = function (label, value, note, title, k, tool) { if (value == null || value === "") return null; return h("div", {class: "mt-fact", title: title || null, dataset: {k: k, tool: tool || "owner360"}}, h("span", {class: "mt-fact-label"}, label), h("span", {class: "mt-fact-value"}, value), note ? h("span", {class: "mt-fact-note"}, note) : null); };
    /* known debt: Owner 360's own figure when it has one; else LoanID's balances on these buildings, one loan counted once */
    var debt = m.debt != null ? money(m.debt) : money(m.loanDebt);
    var debtNote = m.debt != null ? "Owner 360" : m.loanDebt != null ? "On " + m.withDebt + " of " + m.buildings.length + " buildings, LoanID" : null;
    var debtTitle = m.debt == null && m.shared ? m.loanCount + " loans; a mortgage recorded on several parcels is counted once" : null;
    root.appendChild(h("div", {class: "mt-facts"},
      fact("Buildings", int(m.n_props), "In LoanID markets", null, "nprops"),
      fact("Units", int(m.units), "Owner 360 count", null, "units"),
      fact("Known debt", debt, debtNote, debtTitle, "debt", m.debt != null ? "owner360" : "loanid"),
      fact("Next maturity", m.nextMat ? mdy(m.nextMat.date) : null, m.nextMat ? m.nextMat.where : null, null, "nextmat"),
      fact("Owner 360 call score", m.score != null ? String(m.score) : null, m.score != null ? "Out of 100" : null, O360_TITLE, "score")));
    /* buildings */
    var s1 = Rec.section("o-bldg", "Buildings", m.buildings.length, [m.prov, m.loanProv ? Object.assign({}, m.loanProv, {text: m.loanProv.text.replace(/^From /, "loans from ")}) : null], null, null);
    if (!m.buildings.length) s1.appendChild(h("p", {class: "mt-empty"}, h("strong", null, "No buildings for this owner in the LoanID markets.")));
    else s1.appendChild(table([
      {key: "addr", label: "Building", sort: function (x) { return x.addr; }, cell: function (x) { return h("span", null, h("a", {href: href({v: "rec", r: x.lidRef || x.ref}), tabindex: "-1", class: "mt-trunc", title: x.addr || x.name || ""}, x.addr || x.name || "Unknown address"), x.name && x.addr ? h("span", {class: "mt-cell-sub mt-trunc", title: x.name}, x.name) : null); }},
      {key: "market", label: "Market", sort: function (x) { return x.marketName; }, cell: function (x) { return x.marketName; }},
      {key: "units", label: "Units", num: true, sort: function (x) { return x.units; }, cell: function (x) { return x.units != null ? int(x.units) : null; }},
      {key: "balance", label: "Loan balance", num: true, sort: function (x) { return x.balance; }, cell: function (x) { return x.balance == null ? null : h("span", null, money(x.balance), x.blanket ? h("span", {class: "mt-cell-sub", title: "The same mortgage is recorded on " + x.blanket.n + " LoanID parcels; the known debt above counts it once"}, "1 loan, " + x.blanket.n + " parcels") : null); }},
      {key: "mat", label: "Maturity", num: true, firstDir: "asc", sort: matSort, cell: matCell},
      {key: "score", label: "LoanID priority", title: SCORE_TITLE, firstDir: "desc", sort: function (x) { return x.score; }, cell: function (x) { return x.score != null ? [h("span", {class: "mt-score"}, String(x.score)), x.tier ? h("span", {class: "mt-status mt-status--" + x.tier}, TIER[x.tier]) : null] : null; }},
      {key: "sale", label: "Last sale", num: true, cls: "mt-col-opt", sort: function (x) { return x.sale_date; }, cell: function (x) { return mdy(x.sale_date); }},
      /* the loan figures here are LoanID's: the building's LoanID property; no LoanID parcel: the building in Owner 360 */
      Rec.openCol(function (x) { return x.lidRef ? toolBtn(x.lidRef, {short: true, what: x.addr || x.name, addr: x.lidAddr}) : toolBtn(x.ref, {short: true, lead: "Open building in ", what: x.addr || x.name}); }),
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
      {key: "units", label: "Units", num: true, sort: function (x) { return x.units; }, cell: function (x) { return x.units != null ? int(x.units) : null; }},
      /* the building's LoanID property, else the building in Owner 360; an event with no building gets nothing */
      Rec.openCol(function (x) { return x.lidRef ? toolBtn(x.lidRef, {short: true, what: x.property || x.addr, addr: x.lidAddr}) : x.prop_ref ? toolBtn(x.prop_ref, {short: true, lead: "Open building in ", what: x.property || x.addr}) : null; })
    ], m.events, {sortKey: "date", sortDir: "asc", open: function (x) { if (x.lidRef || x.prop_ref) go({v: "rec", r: x.lidRef || x.prop_ref}); }, linkable: function (x) { return !!(x.lidRef || x.prop_ref); }, label: "Coming up",
      rowHook: function (tr, x) { if (x.lidRef || x.prop_ref) tr.dataset.ref = x.lidRef || x.prop_ref; }}));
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
        x.lidRef ? {label: "Open in LoanID", icon: "loanid", run: function () { openInTool(x.lidRef, {addr: x.lidAddr, fromLabel: m.title, anchor: {open: x.lidRef, row: "ref:" + x.ref}, search: x.addr}); }} : null,
        {label: "Open building in Owner 360", icon: "owner360", run: function () { openInTool(x.ref, {fromLabel: m.title, anchor: {open: x.ref, row: "ref:" + x.ref}}); }},
        "-",
        {label: w ? "Stop watching" : "Watch this building", icon: w ? "star-on" : "star", key: "W", run: function () { Watch.toggle({ref: ref, label: x.addr, kind: "building", addr: x.addr}); }}
      ].filter(Boolean));
    });
    return b;
  },
  fill: function (m, d) {
    var it = d && d[m.ref];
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
/* ============================================================================================ the call brief */
/* What a broker needs in the 20 seconds before a call, and nothing more (owner, 2026-12-16): what they own and since
   when, when the loan is due, what sold near them. No notes, no call log, no script: those live in the CRM. */
var Brief = {
  miles: function (d) { return d < 0.1 ? "under 0.1 mi" : d.toFixed(1) + " mi"; },
  years: function (d) { var y = Math.floor(dayDiff(d, etToday()) / 365.25); return y < 1 ? "under a year" : y + (y === 1 ? " year" : " years"); },
  due: function (b) {
    if (b.mat) return b.matDays != null && b.matDays < 0 ? h("span", {class: "mt-matured", title: "This date has passed; the loan may have been extended or refinanced without a new recording"}, "Was due " + mdy(b.mat)) : h("span", {class: b.matDays != null && b.matDays <= 365 ? "mt-due-soon" : null}, "Due " + mdy(b.mat));
    return none(b.balance != null ? "Due date not on record" : "No loan on record");
  },
  phone: function (p, who, big) {
    return h("div", {class: "mt-brief-ph" + (big ? " is-first" : "")}, Call.phone(p), who ? h("span", {class: "mt-brief-who", title: who.role || null}, who.name) : null);
  },
  /* o: an owner from the worker (near.js brief); opt: {page: "near"|"rec", close} */
  el: function (o, opt) {
    var box = h("aside", {class: "mt-brief", "aria-label": "Call brief, " + o.name});
    var head = h("header", {class: "mt-brief-head"}, h("h2", {class: "mt-brief-name"}, o.name), o.also ? h("p", {class: "mt-brief-sub"}, (o.alsoOwn ? "Also owns as " : "Same contact for ") + o.also.slice(0, 3).join(", ") + (o.also.length > 3 ? " and " + int(o.also.length - 3) + " more names" : "")) : null, o.hq ? h("p", {class: "mt-brief-sub"}, o.hq) : null, o.note ? h("p", {class: "mt-brief-note"}, o.note) : null);
    /* three people at most, one number each; a single person shows up to three of theirs */
    var P = o.people, shown = 0;
    if (P.length === 1) P[0].phones.slice(0, 3).forEach(function (q, i) { head.appendChild(Brief.phone(q, P[0], i === 0)); shown++; });
    else P.slice(0, 3).forEach(function (p, i) { head.appendChild(Brief.phone(p.phones[0], p, i === 0)); shown++; });
    if (!P.length) head.appendChild(h("p", {class: "mt-brief-sub"}, "No phone number on file for the owner."));
    var more = o.nPhones - shown, b0 = o.lines[0];
    if (more > 0) {
      var mt = int(more) + (more === 1 ? " more number" : " more numbers");
      if (opt.page === "rec") { var a = h("a", {href: "#sec-call", class: "mt-brief-more"}, mt + " in Who to call"); a.addEventListener("click", function (e) { e.preventDefault(); jumpTo($("sec-call")); }); head.appendChild(a); }
      else head.appendChild(o.ref ? link({v: "rec", r: o.ref}, mt + " on the owner’s page", "mt-brief-more") : link({v: "rec", r: b0.ref}, mt + " on the building page", "mt-brief-more"));
    }
    if (opt.close) { var x = h("button", {class: "mt-btn mt-btn--quiet mt-btn--icon mt-brief-x", type: "button", "aria-label": "Close the call brief", title: "Close"}, ico("close")); x.addEventListener("click", opt.close); head.appendChild(x); }
    box.appendChild(head);
    var sec = function (tool, title, kids) { box.appendChild(h("section", {class: "mt-brief-sec", dataset: {tool: tool}}, h("h3", null, title), kids)); };
    var grid = function (rows) {
      var g = h("div", {class: "mt-brief-grid"});
      rows.forEach(function (r) { g.appendChild(h("div", {class: "mt-brief-row"}, h("span", {class: "mt-brief-a"}, r[0]), h("span", {class: "mt-brief-b"}, r[1]), h("span", {class: "mt-brief-s"}, r[2] || ""), h("span", {class: "mt-brief-s mt-brief-b"}, r[3] || ""))); });
      return g;
    };
    var L = o.lines.slice(0, 4), rest = o.lines.length - L.length;
    var name = function (b) { return opt.page === "rec" && b === b0 ? b.title : link({v: "rec", r: b.ref}, b.title, null, {title: b.full || b.title}); };
    sec("owner360", "Owns", [
      o.n_props ? h("p", {class: "mt-brief-lead"}, int(o.n_props) + (o.n_props === 1 ? " building, " : " buildings, ") + units(o.pUnits) + (o.lines.length > 1 ? ". " + int(o.lines.length) + " near here:" : "")) : null,
      grid(L.map(function (b) {
        return [name(b), b.since ? h("span", {title: "The last recorded sale, " + mdy(b.since) + ", in " + TOOL_NAME[b.sinceTool] + ". A transfer between related companies counts as one"}, "Since " + b.since.slice(0, 4)) : b.last ? h("span", {title: "That sale names another buyer, so it may not be when this owner bought"}, "Last sold " + b.last.slice(0, 4)) : none("Not on record"), units(b.units), b.since ? Brief.years(b.since) : ""];
      })),
      rest > 0 ? h("p", {class: "mt-brief-sub"}, "and " + int(rest) + " more near here") : null]);
    sec("loanid", "Loan", grid(L.map(function (b) {
      return [b.title, Brief.due(b), b.lender || "", b.balance != null ? h("span", {title: b.blanket || null}, money(b.balance) + (b.blanket ? " shared loan" : " loan")) : ""];
    })));
    sec("mamfdeals", "Sold nearby", o.sold.length ? grid(o.sold.map(function (s) {
      return [link({v: "rec", r: s.ref}, s.title), h("b", null, money(s.ppu) + " a unit"), units(s.units) + ", " + Brief.miles(s.miles) + " away", h("span", {title: "From " + TOOL_NAME[s.tool]}, mdy(s.date))];
    })) : h("p", {class: "mt-brief-lead mt-faint"}, "No similar building with a reported price sold within a mile in the last 18 months."));
    var acts = [opt.page === "near" ? link({v: "rec", r: b0.ref}, "Open building", "mt-btn mt-btn--sm") : null, o.ref ? toolBtn(o.ref, {short: true, lead: "Open owner in ", what: o.name}) : null].filter(Boolean);
    if (acts.length) box.appendChild(h("div", {class: "mt-brief-foot"}, acts));
    return box;
  },
  /* the building page: a button in the header; open or closed is remembered */
  stays: function () { return window.innerWidth >= 1440 && !!lsGet("brief", false); },
  button: function (m) {
    var cur = Rec.el.querySelector(".mt-rec-wrap"), same = cur && cur.querySelector(".mt-brief") && (cur.querySelector(".mt-record") || {dataset: {}}).dataset.ref === m.ref;
    Brief.on = !!same || Brief.stays();
    var b = h("button", {class: "mt-btn mt-brief-btn", type: "button", "aria-pressed": Brief.on ? "true" : "false", title: "What they own, when the loan is due, what sold nearby"}, ico("phone"), "Call brief");
    b.addEventListener("click", function () { var on = b.getAttribute("aria-pressed") !== "true"; b.setAttribute("aria-pressed", on ? "true" : "false"); lsSet("brief", on); Brief.dock(m, true); });
    return b;
  },
  dock: function (m, clicked) {
    var wrap = Rec.el.querySelector(".mt-rec-wrap"), btn = Rec.el.querySelector(".mt-brief-btn"); if (!wrap || !btn) return;
    var on = btn.getAttribute("aria-pressed") === "true", old = wrap.querySelector(".mt-brief");
    if (!on) { if (old) { if (MT.motion) MT.motion.leave(old); old.remove(); } wrap.classList.remove("has-brief"); return; }
    W.call("brief", {ref: m.ref, today: etToday()}).then(function (o) {
      if (!wrap.isConnected || Rec.m !== m || btn.getAttribute("aria-pressed") !== "true") return;
      if (o && o.loading && (m._briefTries = (m._briefTries || 0) + 1) < 25) { setTimeout(function () { Brief.dock(m, clicked); }, 400); return; }
      if (!o || !o.ok) { wrap.classList.remove("has-brief"); if (clicked) toast("The call brief couldn’t be put together for this building.", {tone: "error"}); return; }
      var cur = wrap.querySelector(".mt-brief"), el = Brief.el(o, {page: "rec", close: function () { btn.setAttribute("aria-pressed", "false"); lsSet("brief", false); Brief.dock(m, true); btn.focus(); }});
      if (cur) cur.replaceWith(el); else wrap.appendChild(el);
      wrap.classList.add("has-brief");
    });
  }
};

/* ============================================================================================ owners near a sale */
/* "Just sold near you" (owner, 2026-12-16): one sale, the private owners of similar buildings within a mile that have a
   phone number, nearest first, and the call brief of the one selected beside the list. Who is left out, and why, is
   counted on the page (near.js has the rules). */
var NearPage = {
  el: null, m: null, params: null, st: {},
  RANGES: [["sim", null], ["5", "Any size, 5 or more units"], ["20", "20 or more units"], ["50", "50 or more units"], ["100", "100 or more units"]],
  /* the one way in, used by every sale in the Terminal; data-own: the link is its own target inside a clickable row */
  link: function (ref, what, cls) {
    var a = link({v: "near", r: ref}, [ico("owner"), h("span", {class: "mt-near-lab"}, "Owners nearby")], cls, {title: "Private owners of similar buildings within a mile of this sale", "aria-label": "Owners nearby: " + (what || ""), "data-own": "1"});
    a.addEventListener("click", function () { NearPage.tool = null; });
    return a;
  },
  /* a sale open inside MAMF Deals, MarketIQ or TOPA Tracker: "25 owners nearby" in the bar above the tool. The tools do not
     know the Terminal, so the bar looks at what is open (the same read-out "Open on its own" uses) while one is shown. */
  tool: null, bar: {ref: null, sale: null, n: null},
  watchTool: function () {
    var B = NearPage.bar, t = MT.frames.active && MT.frames.active(), btn = $("mt-ctx-near"), cur = t && t !== "loanid" && t !== "owner360" && App.ready ? MT.frames.current(t) : null, ref = cur && cur.ref || null;
    if (ref === B.ref) return;
    B.ref = ref; B.sale = null; if (btn) btn.hidden = true;
    if (!ref || !/^(md:|miq:|topa:comps\/)/.test(ref)) return;
    W.call("nearRef", {ref: ref}).then(function (x) {
      if (B.ref !== ref) return; if (x && x.loading) { B.ref = null; return; }
      if (!x || !x.ref) return;
      B.sale = x.ref;
      if (!btn) {
        btn = h("button", {class: "mt-btn mt-btn--sm mt-ctx-near", id: "mt-ctx-near", type: "button", title: "Private owners of similar buildings within a mile of this sale"}, ico("owner"), h("span", {class: "mt-btn-label"}));
        btn.addEventListener("click", function () {
          var c = MT.frames.current(MT.frames.active()); if (!c || c.ref !== B.ref) { NearPage.watchTool(); return; }   /* another sale was opened in the tool a moment ago: the button follows first */
          if (!B.sale) return; NearPage.tool = {ref: B.sale, tool: MT.frames.active(), open: B.ref}; go({v: "near", r: B.sale}); });
        var ctx = $("mt-top-ctx"); ctx.insertBefore(btn, $("mt-fresh"));
      }
      var say = function (n) { btn.querySelector(".mt-btn-label").textContent = Today.nearText(n); btn.hidden = n === 0; };
      say(null);
      var ask = function (k) { W.call("nearCounts", {refs: [x.ref], today: etToday()}).then(function (c) { if (B.ref !== ref) return; var n = c && c.counts ? c.counts[x.ref] : null; if (n != null) say(n); else if (k < 400) setTimeout(function () { ask(k + 1); }, c && c.loading ? 500 : 12); }); };
      ask(0);
    });
  },
  DIST: [["c12", "Closest 12"], ["0.25", "¼ mile"], ["0.5", "½ mile"], ["1", "1 mile"]],
  mount: function (el) { NearPage.el = el; },
  reset: function () { NearPage.tool = null; NearPage.bar = {ref: null, sale: null, n: null}; var bb = $("mt-ctx-near"); if (bb) bb.remove(); NearPage.m = null; NearPage.st = {}; NearPage.params = null; NearPage.tries = 0; if (NearPage.el) clear(NearPage.el); },
  state: function () { var r = NearPage.params.r; return NearPage.st[r] || (NearPage.st[r] = {d: "c12", range: "sim", sel: null}); },
  show: function (p) {
    NearPage.params = p;
    if (!p.r) { go({v: "today"}); return; }
    if (NearPage.m && !(NearPage.m.sale && NearPage.m.sale.ref === p.r)) { NearPage.m = null; clear(NearPage.el); }
    if (!NearPage.m) NearPage.waiting();   /* the last sale's owners never stand under another sale's address */
    if (!App.ready) { if (App.empty) return emptyIndex(NearPage.el, "Owners nearby"); skeleton(NearPage.el, "page", "Owners nearby"); return; }
    NearPage.load(p);
  },
  /* the frame of the page at once; the owners when the worker answers (under a second) */
  waiting: function () {
    var sk = function (w) { return h("span", {class: "mt-skel", style: "width:" + w + "px"}); }, main = h("div", {class: "mt-near-main", "aria-busy": "true"}, h("div", {class: "mt-page-head"}, h("div", {class: "mt-page-head-main"}, backLink(NearPage.params), h("h1", {class: "mt-h1"}, "Owners nearby"))));
    for (var i = 0; i < 8; i++) main.appendChild(h("div", {class: "mt-skel-row"}, sk(150 + i % 3 * 30), sk(180)));
    NearPage.el.dataset.loaded = "0";
    clear(NearPage.el).appendChild(h("div", {class: "mt-near"}, main, h("div", {class: "mt-near-side"})));
  },
  load: function (p, keep) {
    var st = NearPage.state();
    W.call("near", {ref: p.r, today: etToday(), range: st.range}).then(function (m) {
      if (NearPage.params !== p || Views.cur !== "near") return;
      /* the contacts or the owners are still on their way from the first load */
      if (m && m.loading) {
        if (!NearPage.el.querySelector(".mt-near, [aria-busy]")) skeleton(NearPage.el, "page", "Owners nearby");
        if ((NearPage.tries = (NearPage.tries || 0) + 1) < 25) setTimeout(function () { if (NearPage.params === p && Views.cur === "near") NearPage.load(p, keep); }, 400);
        else { NearPage.missing(p, "The contacts could not be loaded", "Reload the page to try again."); if (MT.motion) MT.motion.content(NearPage.el); }
        return;
      }
      NearPage.tries = 0;
      NearPage.m = m;
      if (!m || !m.ok) { NearPage.missing(p); if (MT.motion) MT.motion.content(NearPage.el); return; }
      setTrailTitle("Owners near " + m.sale.title);
      NearPage.render();
      if (!keep) Views.restore(p);
      if (MT.motion) MT.motion.content(NearPage.el);
    });
  },
  refresh: function () { if (NearPage.params) NearPage.load(NearPage.params, true); },
  missing: function (p, title, text) {
    NearPage.el.dataset.loaded = "1";
    clear(NearPage.el).appendChild(h("div", {class: "mt-page"}, h("div", {class: "mt-page-head"}, h("div", {class: "mt-page-head-main"}, backLink(p), h("h1", {class: "mt-h1"}, title || "This sale is not in the current index"))),
      h("p", {class: "mt-empty"}, text || "It may have been corrected or removed in its tool since the link was made.")));
  },
  list: function () { var d = NearPage.state().d, L = NearPage.m.owners; return d === "c12" ? L.slice(0, 12) : L.filter(function (o) { return o.lines[0].miles <= +d; }); },
  hiddenText: function (x) {
    var l = [x.parties ? int(x.parties) + " of the buyer or seller" : null, x.notPrivate ? int(x.notPrivate) + " public, nonprofit or co-op" : null,
      x.changed ? int(x.changed) + " with the owner not confirmed" : null, x.noPhone ? int(x.noPhone) + " with no owner phone on file" : null].filter(Boolean);
    return l.length ? "Buildings left out: " + (l.length > 1 ? l.slice(0, -1).join(", ") + ", and " + l[l.length - 1] : l[0]) + "." : "";
  },
  render: function () {
    var m = NearPage.m, S = m.sale, st = NearPage.state(), el = NearPage.el; el.dataset.loaded = "1";
    var af = document.activeElement, fk = af && el.contains(af) ? (af.closest("tr[data-key]") ? {row: af.closest("tr").dataset.key} : af.classList.contains("mt-near-range") ? {range: true} : null) : NearPage.backTo || null; NearPage.backTo = null;
    var sh = el.querySelector("th[aria-sort]"), sort = sh ? {k: sh.dataset.key, d: sh.getAttribute("aria-sort") === "ascending" ? "asc" : "desc"} : {k: "d", d: "asc"};
    var L = NearPage.list(), within = function (r) { return m.owners.filter(function (o) { return o.lines[0].miles <= r; }).length; };
    var fact = function (label, value, note) { return h("div", {class: "mt-fact", dataset: {k: "near", tool: S.tool}}, h("span", {class: "mt-fact-label"}, label), h("span", {class: "mt-fact-value"}, value), note ? h("span", {class: "mt-fact-note"}, note) : null); };
    var first = function (v) { var l = String(v || "").split(/\s*[|]\s*/).filter(Boolean).map(function (x) { return NM.name(x) || x; }); return l.length > 1 ? l[0] + " and " + (l.length - 1) + " more" : l[0] || null; };
    var main = h("div", {class: "mt-near-main"},
      h("div", {class: "mt-page-head mt-near-head"}, h("div", {class: "mt-page-head-main"}, backLink(NearPage.params), h("h1", {class: "mt-h1"}, "Owners near " + S.title), h("p", {class: "mt-rec-sub"}, S.place)),
        h("div", {class: "mt-near-acts"}, link({v: "rec", r: S.open}, "Open the building", "mt-btn mt-btn--sm"), toolBtn(S.ref, {lead: "Open sale in ", what: S.title}))),
      h("div", {class: "mt-facts"}, fact("Sold for", money(S.price) || "Not reported", S.ppu ? money(S.ppu) + " a unit" : S.note || null), fact("Sold on", mdy(S.date) || "Not closed yet"),
        S.units ? fact("Units", int(S.units), S.yb ? "Built " + S.yb : null) : null,
        fact("Buyer", h("span", {class: "mt-trunc", title: String(S.buyer || "")}, first(S.buyer) || "Not reported"), S.seller ? "Sold by " + first(S.seller) : null)));
    if (m.noPin || !m.owners.length) {
      main.appendChild(h("div", {class: "mt-empty-page"}, h("h2", {class: "mt-h2"}, m.noPin ? "This sale has no map location" : "No owners to call near this sale"),
        h("p", null, m.noPin ? "Without one, the owners near it can’t be found." : NearPage.hiddenText(m.hidden) || "LoanID has no similar building within a mile.")));
      if (!m.noPin) main.appendChild(h("div", {class: "mt-near-tools"}, NearPage.rangeBtn()));
      clear(el).appendChild(h("div", {class: "mt-near is-empty"}, main)); return;
    }
    var seg = h("div", {class: "mt-seg", role: "radiogroup", "aria-label": "Distance"});
    NearPage.DIST.forEach(function (d) {
      var on = st.d === d[0], b = h("button", {class: "mt-seg-item", type: "button", role: "radio", "aria-checked": on ? "true" : "false", tabindex: on ? "0" : "-1", dataset: {d: d[0]}}, d[1], d[0] === "c12" ? null : [" ", h("span", {class: "mt-seg-n"}, int(within(+d[0])))]);
      b.addEventListener("click", function () { st.d = d[0]; NearPage.render(); var f = el.querySelector('.mt-seg-item[data-d="' + d[0] + '"]'); if (f) f.focus({preventScroll: true}); });
      seg.appendChild(b);
    });
    segKeys(seg);
    var exp = h("button", {class: "mt-btn mt-btn--sm mt-near-exp", type: "button", disabled: L.length ? null : true, title: "One line per person with a phone or email: the owners shown and their contacts"}, ico("download"), "Export " + int(L.length) + (L.length === 1 ? " owner" : " owners"));
    exp.addEventListener("click", function () {
      var rows = []; L.forEach(function (o) { o.lines.forEach(function (b) { rows.push({ref: b.ref, title: b.title, owner: o.name, mat: b.mat, score: b.score, units: b.units}); }); });
      Call.exportCsv(rows, {near: true, name: "owners-near-" + S.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")});
    });
    main.appendChild(h("div", {class: "mt-near-tools"}, seg, NearPage.rangeBtn(), exp));
    var hid = NearPage.hiddenText(m.hidden); if (hid) main.appendChild(h("p", {class: "mt-near-note"}, hid));
    var side = h("div", {class: "mt-near-side"});
    if (!L.length) main.appendChild(h("p", {class: "mt-empty"}, "None within this distance. The closest is " + Brief.miles(m.owners[0].lines[0].miles) + " away."));
    else {
      var cur = L.filter(function (o) { return o.key === st.sel; })[0] || L[0]; st.sel = cur.key;
      var mark = function (tr) { tr.classList.add("is-on"); tr.setAttribute("aria-current", "true"); };
      var select = function (o, tr) {
        st.sel = o.key;
        Array.prototype.forEach.call(main.querySelectorAll("tr.is-on"), function (x) { x.classList.remove("is-on"); x.removeAttribute("aria-current"); });
        mark(tr);
        clear(side).appendChild(Brief.el(o, {page: "near"}));
      };
      var b0 = function (o) { return o.lines[0]; };
      var t = table([
        {key: "name", label: "Owner", sort: function (o) { return o.name; }, cell: function (o) { return h("span", null, h("span", {class: "mt-trunc mt-near-own", title: o.name}, o.name), h("span", {class: "mt-cell-sub"}, o.also ? int(o.also.length + 1) + " owner names" : o.n_props ? int(o.n_props) + (o.n_props === 1 ? " building" : " buildings") : "")); }},
        {key: "bld", label: "Closest building", cell: function (o) { var b = b0(o); return h("span", null, h("span", {class: "mt-trunc", title: b.full || b.title}, b.title), h("span", {class: "mt-cell-sub"}, units(b.units) + (o.lines.length > 1 ? ", " + int(o.lines.length - 1) + " more nearby" : ""))); }},
        {key: "d", label: "Distance", num: true, firstDir: "asc", sort: function (o) { return b0(o).miles; }, cell: function (o) { return Brief.miles(b0(o).miles); }},
        {key: "since", label: "Owned since", num: true, firstDir: "asc", title: "The last recorded sale of the closest building", sort: function (o) { return b0(o).since; }, cell: function (o) { return b0(o).since ? b0(o).since.slice(0, 4) : null; }},
        {key: "mat", label: "Loan due", num: true, firstDir: "asc", cls: "mt-near-mat", sort: function (o) { return matSort(b0(o)); }, cell: function (o) { return matCell(b0(o)); }},
        {key: "ph", label: "Phone", cell: function (o) { var p = o.people[0]; return h("span", null, Call.phone(p.phones[0]), h("span", {class: "mt-cell-sub mt-trunc"}, p.name)); }}
      ], L, {sortKey: sort.k, sortDir: sort.d, cls: "mt-table--near", label: "Owners near " + S.title,
        /* a click selects; Enter opens the building; the arrow keys move the selection and the brief follows */
        open: function (o, e) { if (!e) { go({v: "rec", r: b0(o).ref}); return; } var tr = e.target.closest("tr"); select(o, tr); tr.focus({preventScroll: true}); },
        rowHook: function (tr, o) { tr.dataset.key = o.key; tr.dataset.ref = b0(o).ref; if (o.key === st.sel) mark(tr); }});
      t.addEventListener("focusin", function (e) { var tr = e.target.closest("tr"); if (tr && tr._row && e.target === tr && tr._row.key !== st.sel) select(tr._row, tr); });
      main.appendChild(t);
      side.appendChild(Brief.el(cur, {page: "near"}));
    }
    if (m.prov) main.appendChild(h("p", {class: "mt-foot-prov"}, m.prov.join(". ") + ". Distances are straight lines."));
    var top = $("mt-view").scrollTop;
    clear(el).appendChild(h("div", {class: "mt-near"}, main, side));
    $("mt-view").scrollTop = top;
    var f = fk && (fk.range ? el.querySelector(".mt-near-range") : el.querySelector('tr[data-key="' + CSS.escape(fk.row) + '"]')); if (f) f.focus({preventScroll: true});
  },
  rangeText: function (k) {
    var u = NearPage.m.sale.units;
    if (k !== "sim") return NearPage.RANGES.filter(function (r) { return r[0] === k; })[0][1];
    return u ? "Similar size, " + int(Math.max(5, Math.ceil(u / 2))) + " to " + int(Math.max(5, u * 2)) + " units" : NearPage.RANGES[1][1];
  },
  rangeBtn: function () {
    var st = NearPage.state(), b = h("button", {class: "mt-btn mt-btn--sm mt-near-range", type: "button", "aria-haspopup": "menu", "aria-expanded": "false"}, NearPage.rangeText(st.range), ico("chev-down", 14));
    b.addEventListener("click", function () {
      if (Menu.owner === b) { Menu.close(); return; }
      Menu.open(b, NearPage.RANGES.map(function (r) { return {label: NearPage.rangeText(r[0]), icon: st.range === r[0] ? "check" : null, run: function () { st.range = r[0]; NearPage.backTo = {range: true}; NearPage.load(NearPage.params, true); }}; }));
    });
    return b;
  }
};


/* ---------------------------------------------------------------------------------------------- Watchlist */
var WatchPage = {
  el: null, rows: null, filter: "all", snap: null, seq: 0,
  mount: function (el) { WatchPage.el = el; },
  show: function (p) {
    if (p && p.preset && /^(all|changed|mat|topa)$/.test(p.preset)) WatchPage.filter = p.preset; else if (p) WatchPage.filter = "all";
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
    var page = h("div", {class: "mt-page mt-page--wide"});
    page.appendChild(h("div", {class: "mt-page-head"}, h("div", {class: "mt-page-head-main"}, h("h1", {class: "mt-h1"}, "Watchlist", h("span", {class: "mt-h1-aside"}, int(rows.length) + (rows.length === 1 ? " building" : " buildings"))))));
    var seg = h("div", {class: "mt-seg", role: "radiogroup", "aria-label": "Show"});
    var since = WatchPage.snap ? mdy(etDateOfTs(WatchPage.snap.at)) : null;
    [["all", "All", rows.length], ["changed", "Changed since you looked", ch, since ? "Bold values changed since you last opened the watchlist (" + since + ")" : "Nothing to compare yet: this is your first visit"], ["mat", "Matured or maturing within 12 months", m12], ["topa", "Has a TOPA filing", tp]].forEach(function (s) {
      var on = WatchPage.filter === s[0];
      var b = h("button", {class: "mt-seg-item", type: "button", role: "radio", "aria-checked": on ? "true" : "false", tabindex: on ? "0" : "-1", title: s[3] || null}, s[1], " ", h("span", {class: "mt-seg-n"}, int(s[2])));
      /* the view is in the address (critic A8): a link or a reload keeps it */
      b.addEventListener("click", function () { WatchPage.filter = s[0]; MT.router.go({v: "watch", preset: s[0] === "all" ? undefined : s[0]}, {replace: true}); WatchPage.render(); });
      seg.appendChild(b);
    });
    segKeys(seg);
    var dens = lsGet("density", "default");
    var rh = h("button", {class: "mt-btn mt-btn--quiet mt-btn--sm", type: "button", "aria-haspopup": "menu", "aria-expanded": "false"}, ico("density"), "Row height");
    rh.addEventListener("click", function () { Menu.open(rh, [["compact", "Compact"], ["default", "Default"], ["comfortable", "Comfortable"]].map(function (d) { return {label: d[1] + (dens === d[0] ? " (current)" : ""), icon: dens === d[0] ? "check" : null, run: function () { lsSet("density", d[0]); WatchPage.render(); }}; })); });
    var exp = h("button", {class: "mt-btn mt-btn--sm", type: "button"}, ico("download"), "Export " + int(shown.length) + (shown.length === 1 ? " row" : " rows"));
    exp.addEventListener("click", function () { WatchPage.exportCsv(shown); });
    var withCall = shown.filter(function (r) { return r.call; }).length;
    var cl = h("button", {class: "mt-btn mt-btn--sm", type: "button", "aria-haspopup": "menu", "aria-expanded": "false", title: "One line per person with a phone or email, with every building of the " + int(shown.length) + " shown they are on, their role and mailing address", disabled: withCall ? null : true}, ico("phone"), "Export call list");
    cl.addEventListener("click", function () { if (Menu.owner === cl) { Menu.close(); return; } Call.exportMenu(cl, shown); });
    page.appendChild(h("div", {class: "mt-toolbar"}, seg, h("div", {class: "mt-toolbar-end"}, rh, exp, cl)));
    var t = table([
      {key: "title", label: "Building", sort: function (r) { return r.title; }, cell: function (r) {
        var note = notes[r.ref], t = r.title || dispAddr(r.label) || "";
        return h("span", null, h("span", {class: "mt-trunc", title: t}, h("a", {href: href({v: "rec", r: r.open || r.ref}), tabindex: "-1"}, t),
          note ? h("span", {class: "mt-ico mt-ico--14 mt-ico-note mt-note-flag", title: "Note: " + note, "aria-label": "Has a note"}) : null),
          r.how === "missing" ? h("span", {class: "mt-cell-sub"}, h("span", {class: "mt-flag"}, "Not in the current index")) : r.place ? h("span", {class: "mt-cell-sub mt-trunc", title: r.place}, r.place) : null,
          /* below 1280 px the latest event sits under the building (the column is hidden there) */
          r.latest ? h("span", {class: "mt-cell-sub mt-trunc mt-narrow-only", title: r.latest.text}, r.latest.text) : null);
      }},
      /* the owner group's page in the Terminal (links.md 5); a deed name with no Owner 360 group stays text */
      {key: "owner", label: "Owner", sort: function (r) { return r.owner; }, cell: function (r) { return r.owner ? h("span", null, h("span", {class: "mt-trunc" + (r._ch && r._ch.owner ? " mt-changed" : ""), title: r.owner}, r.ownerRef ? link({v: "rec", r: r.ownerRef}, r.owner, "mt-link-quiet", {tabindex: "-1"}) : r.owner), r._ch && r._ch.owner ? h("span", {class: "mt-was", title: "was " + r._ch.owner}, "was " + r._ch.owner) : r.sold ? h("span", {class: "mt-cell-sub mt-trunc", title: "Sold " + mdy(r.sold.date) + (r.sold.buyer ? " to " + r.sold.buyer : "")}, "Sold " + mdy(r.sold.date) + (r.sold.buyer ? " to " + r.sold.buyer : "")) : null) : null; }},
      {key: "units", label: "Units", num: true, sort: function (r) { return r.units; }, cell: function (r) { return r.units != null ? int(r.units) : null; }},
      {key: "balance", label: "Loan balance", num: true, sort: function (r) { return r.balance; }, cell: function (r) { return r.balance != null ? h("span", null, h("span", {class: r._ch && r._ch.balance != null ? "mt-changed" : null}, money(r.balance)), r._ch && r._ch.balance != null ? h("span", {class: "mt-was"}, "was " + money(r._ch.balance)) : r.blanket ? h("span", {class: "mt-cell-sub", title: r.blanket.note}, "1 loan, " + r.blanket.n + " parcels") : null) : null; }},
      {key: "mat", label: "Maturity", num: true, firstDir: "asc", sort: matSort, cell: function (r) { return r.mat ? h("span", null, h("span", {class: r._ch && r._ch.mat ? "mt-changed" : null}, matCell(r)), r._ch && r._ch.mat ? h("span", {class: "mt-was"}, "was " + mdy(r._ch.mat)) : null) : null; }},
      {key: "score", label: "LoanID priority", title: SCORE_TITLE, firstDir: "desc", sort: function (r) { return r.score; }, cell: function (r) { return r.score != null ? [h("span", {class: "mt-score"}, String(r.score)), r.tier ? h("span", {class: "mt-status mt-status--" + r.tier}, TIER[r.tier]) : null] : null; }},
      {key: "latest", label: "Latest event", title: "The newest dated event in any tool: a filing, listing, sale, recorder filing or past maturity", cls: "is-wrap mt-col-opt", sort: function (r) { return r.latest ? r.latest.date : null; }, cell: function (r) {
        if (!r.latest) return h("span", {class: "mt-faint"}, "No dated events");
        var c = r._ch && r._ch.latest;
        /* the event's own record in its tool, after the words (links.md 5); "near": the tool lists it on the property */
        /* critic P4: not when the row's own "Open in" button opens that same record */
        var eb = r.latest.ref && r.latest.ref !== (r.lidRef || r.open) ? toolBtn(r.latest.ref, {quiet: true, shortLabel: TOOL_SHORT[(DRV.parseRef(r.latest.ref) || {}).tool], lead: r.latest.near ? "Open property in " : "Open in ", what: r.latest.text, addr: r.latest.addr, cls: "mt-ev-open"}) : null;
        return h("span", null, h("span", {class: "mt-ev", dataset: {ref: r.latest.ref || null}}, h("span", {class: "mt-ev-text" + (c ? " mt-changed" : r.latest.before ? " mt-faint" : ""), title: r.latest.before ? "Before you added this building" : r.latest.text}, r.latest.text), eb), c ? h("span", {class: "mt-was"}, c === "new" ? "New since " + since : "was " + c) : null);
      }},
      {key: "at", label: "Added", num: true, cls: "mt-col-wide", sort: function (r) { return r.at; }, cell: function (r) { return r.at ? mdy(etDateOfTs(r.at)) : null; }},
      {key: "note", label: "Note", cls: "mt-col-opt", tdCls: "mt-note-cell mt-col-opt", blank: true, cell: function (r) { return notes[r.ref] ? h("span", {class: "mt-note", title: notes[r.ref]}, notes[r.ref]) : ""; }},
      /* the watchlist's figures are LoanID's: the building's LoanID property; no LoanID parcel: the record it is kept under */
      Rec.openCol(function (r) { return r.lidRef ? toolBtn(r.lidRef, {short: true, what: r.title, addr: r.lidAddr}) : r.open ? toolBtn(r.open, {short: true, what: r.title, lead: /^o360p:/.test(r.open) ? "Open building in " : "Open in "}) : null; }),
      {key: "call", label: "Who to call", sr: true, cls: "is-act mt-col-call", blank: true, cell: function (r) { return r.call ? Call.iconBtn(r.open || r.ref, r.title || dispAddr(r.label) || "this building", r.call) : ""; }},
      {key: "act", label: "Actions", sr: true, cls: "is-act", cell: function (r) { return WatchPage.rowMenu(r); }}
    ], shown, {sortKey: "mat", sortDir: "asc", cls: "mt-table--watch" + (dens !== "default" ? " mt-table--" + dens : ""), open: function (r) { go({v: "rec", r: r.open || r.ref}); }, label: "Watchlist",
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
        r.lidRef ? {label: "Open in LoanID", icon: "loanid", run: function () { openInTool(r.lidRef, {addr: r.lidAddr, fromLabel: "Watchlist", anchor: {open: r.lidRef, row: "ref:" + r.ref}, search: r.title}); }} : null,
        r.ownerRef ? {label: "Open owner in Owner 360", icon: "owner360", run: function () { openInTool(r.ownerRef, {fromLabel: "Watchlist", anchor: {open: r.ownerRef, row: "ref:" + r.ref}}); }} : null,
        r.ownerRef ? {label: "Open the owner’s page", icon: "owner", run: function () { go({v: "rec", r: r.ownerRef}); }} : null,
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
    td.classList.remove("mt-col-opt"); td.classList.add("is-editing");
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
    rows.forEach(function (r) { lines.push([r.title, r.place, r.owner, r.units, r.balance, r.mat, r.score, r.tier, r.latest ? r.latest.text : "", notes[r.ref] || "", location.origin + href({v: "rec", r: r.open || r.ref})].map(esc).join(",")); });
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
  if (e.target && e.target.closest && e.target.closest("#mt-ask")) return;   /* the Ask window (site/ask.js) is not the page behind it */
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
MT.keys.extra = (MT.keys.extra || []).concat([["Today", "or", "G", "then", "T"], ["Watchlist", "Alt 7", "or", "G", "then", "W"], ["Move in a list", "J", "K"], ["Open the row", "Enter"], ["Watch or stop watching", "W"], ["Who to call on the row", "C"], ["Open the row in its tool", "O"], ["Open a search result in its tool", "Shift Enter"], ["Back from a tool", "Esc"], ["Mark as seen", "E"], ["Mark all as seen", "Shift E"]]);

/* ============================================================================================ links between the tools
   A link inside one framed tool to another of the five opens in the Terminal (shell.js sibling). Owner 360's property
   drawer has two that cannot land on the building by themselves (links.md 9): "TOPA Tracker" opens TOPA's home page,
   and "LoanID" carries only an address, which fails when several LoanID records share it. For the property open
   there, the index names the building's own records: one LoanID parcel at the SAME tier opens by its id; one TOPA
   filing opens in TOPA; several filings open the building's page in the Terminal at its TOPA filings. */
MT.frames.resolveLink = function (from, cur, hit) {
  if (from !== "owner360" || !cur || !cur.prop || !App.ready || !hit) return null;
  if (hit.tool === "topa" && (hit.target.slug || hit.target.comp)) return null;   /* a link to one TOPA record: as it is */
  if (hit.tool !== "topa" && !(hit.tool === "loanid" && hit.target.id == null)) return null;
  return W.call("toolLinks", {ref: "o360p:" + cur.prop}).then(function (r) {
    App.lastLinkResolve = {from: from, prop: cur.prop, to: hit.tool, r: r};
    if (!r || !r.ok) return null;
    if (hit.tool === "loanid") {
      var mk = hit.target.market, l = (r.lid || []).filter(function (x) { return !mk || x.ref.indexOf("lid:" + mk + ":") === 0; });
      if (l.length !== 1) return null;
      var p = DRV.parseRef(l[0].ref); if (!p) return null;
      return {tool: "loanid", target: Object.assign(p.target, {addr: l[0].addr || hit.target.addr})};
    }
    if (r.topa.length === 1) { var p2 = DRV.parseRef(r.topa[0]); return p2 ? {tool: "topa", target: p2.target} : null; }
    if (r.topa.length > 1 && r.rec) { App.jumpSection = {id: "sec-filings", ref: r.rec, at: now()}; return {route: {v: "rec", r: r.rec}}; }
    return null;
  });
};

/* ============================================================================================ wiring */
Views.register("today", Today);
Views.register("search", SearchPage);
Views.register("rec", Rec);
Views.register("near", NearPage);
setInterval(NearPage.watchTool, 700);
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
