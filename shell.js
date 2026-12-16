/* MAMF Terminal shell (global MT).
 *
 * Owns sign-in, history, the tool frames and the native views. Tool specifics (paths, selectors, globals, recipes)
 * live in drivers.js; the look lives in app.css; the native pages (Today, Search, Record, Watchlist) live in app.js,
 * which registers them with MT.views.register and may be absent: the shell then boots with a plain home page.
 *
 * Contract: MAMFTerminal/SPEC.md, decision 1 and "Shell API".
 *   MT.auth    user, token(), ensure(), renew(), signOut(), signOutAsk(), on(fn)  (events: signin, renew, ending,
 *              signout, 401, phase; a token for a different person is never a "renew": the gate asks)
 *   MT.api     authenticated fetch to the Worker
 *   MT.confirm {title, text, ok, cancel, danger} -> Promise<boolean>
 *   MT.frames  open(tool, target) -> {ok, how, note}; active(); show(tool); hideAll(); status(tool); asOf(tool)
 *   MT.router  query-string routes (?v=&t=&r=&q=) with pushState
 *   MT.views   register(name, {mount(el), show(params), hide()})
 */
(function () {
"use strict";

var DRV = window.MT_DRIVERS;
var API = "https://hap-update.mrareshide.workers.dev";   /* the dev server rewrites this constant in memory */
var TKEY = DRV.TOKEN_KEY;
var BC_NAME = "mt_auth";
/* sign-in bookkeeping in localStorage (no user data): a deliberate sign-out (every Terminal tab ends its session), the
   renewal popup's one-time nonce and its hand-off of the new token (auth.html). The redirect sign-in's nonce is in
   sessionStorage (same tab). */
var SIGNOUT_KEY = "mt_signout", RENEW_KEY = "mt_renew", HANDOFF_KEY = "mt_handoff", NONCE_KEY = "mt_signin_nonce";
var NONCE_TTL = 30 * 60e3;    /* a sign-in started more than 30 min ago is not finished by a late #auth */
var RENEW_AT = 30 * 60e3;     /* offer renewal 30 min before the token ends */
var HOLD_AT = 2 * 60e3;       /* freeze every frame 2 min before, so no poll meets a 401 and reloads itself */
var STALE_AFTER = 10 * 60e3;  /* re-check a frame's data version when it is shown after this long hidden (MT.config.staleAfterMs) */
var GATE_GRACE = 3000;        /* a tool gate must stay up this long before the shell steps in */
var IDLE = 5 * 60e3;          /* presence: same rules as the tools */
/* Worker routes (hap-update-worker.js router). Only needed to tell Worker calls from page files when the Worker and
   the pages share one origin, which happens only under tools/devserver.js. */
var WORKER_PATH = /^\/(me|login|callback|presence|usage|track|loanid|owner360|topa|marketiq|mamfdeals|terminal|dc-lender-distress|pbs8)(\/|$)/;

var MT = window.MT = window.MT || {};
MT.API = API;
MT.drivers = DRV;
MT.version = "shell-1";

/* ------------------------------------------------------------------------------------------ small helpers */
function now() { return Date.now(); }
function $(id) { return document.getElementById(id); }
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function frames2() { return new Promise(function (r) { requestAnimationFrame(function () { requestAnimationFrame(r); }); }); }
function tokenGet() { try { return localStorage.getItem(TKEY); } catch (e) { return null; } }
function tokenPut(t) { try { if (t) localStorage.setItem(TKEY, t); else localStorage.removeItem(TKEY); } catch (e) {} }
function toolName(tool) { var d = DRV.tool(tool); return d ? d.name : tool; }
function own(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
function lsJSON(k) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : null; } catch (e) { return null; } }
function lsPut(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v)); } catch (e) {} }
function nonce() {
  var a = new Uint8Array(16);
  try { crypto.getRandomValues(a); } catch (e) { for (var i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256); }
  return Array.prototype.map.call(a, function (b) { return (b < 16 ? "0" : "") + b.toString(16); }).join("");
}
function emailOf(u) { return String((u && u.email) || "").trim().toLowerCase(); }
function who(u) { return (u && (u.name || u.email)) || "another account"; }
function mdy(s) { return s && /^\d{4}-\d{2}-\d{2}/.test(s) ? (+s.slice(5, 7)) + "/" + (+s.slice(8, 10)) + "/" + s.slice(0, 4) : ""; }

var bus = Object.create(null);
MT.on = function (ev, fn) { (bus[ev] = bus[ev] || []).push(fn); return function () { bus[ev] = (bus[ev] || []).filter(function (f) { return f !== fn; }); }; };
MT.emit = function (ev, data) { (bus[ev] || []).slice().forEach(function (f) { try { f(data); } catch (e) { console.error(e); } }); };

/* -------------------------------------------------------------------------------------------- config */
var CFG = {tools: Object.create(null)};
DRV.order.forEach(function (t) { CFG.tools[t] = "embed"; });
function loadConfig() {
  return fetch("config.json", {cache: "no-cache"}).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
    if (j && j.motion === false) CFG.motion = false;   /* site/motion.js */
    if (j && j.tools && typeof j.tools === "object") Object.keys(j.tools).forEach(function (k) { if (DRV.tool(k) && /^(embed|newtab|off)$/.test(j.tools[k])) CFG.tools[k] = j.tools[k]; });
  }).catch(function () {});
}
MT.config = CFG;

/* -------------------------------------------------------------------------------------------- toast */
/* one toast at a time, bottom left beside the rail: #mt-toast > .mt-toast (.mt-toast-msg, .mt-toast-act, .mt-toast-x) */
var toastT = null;
MT.toast = function (text, opt) {
  opt = opt || {};
  var host = $("mt-toast"); if (!host) return;
  host.textContent = "";
  var t = document.createElement("div"); t.className = "mt-toast" + (opt.tone === "error" ? " is-error" : ""); t.setAttribute("role", "status");
  var close = function () { clearTimeout(toastT); if (MT.motion) MT.motion.leave(t, 8); if (t.parentNode) t.parentNode.removeChild(t); };
  var m = document.createElement("span"); m.className = "mt-toast-msg"; m.textContent = text; t.appendChild(m);
  if (opt.action) {
    var b = document.createElement("button"); b.type = "button"; b.className = "mt-toast-act"; b.textContent = opt.action.label;
    b.onclick = function () { close(); opt.action.run(); };
    t.appendChild(b);
  }
  var x = document.createElement("button"); x.type = "button"; x.className = "mt-toast-x"; x.setAttribute("aria-label", "Dismiss");
  x.innerHTML = '<span class="mt-ico mt-ico--16 mt-ico-close" aria-hidden="true"></span>'; x.onclick = close;
  t.appendChild(x);
  host.appendChild(t);
  clearTimeout(toastT);
  toastT = setTimeout(close, opt.ms || (opt.action ? 9000 : 4500));
};

/* a two-button question (.mt-dialog): resolves true for `ok`, false for `cancel`, Esc or a click outside. The safe
   choice (cancel) has the focus, so Enter never discards anything by accident. #mt-confirm, #mt-confirm-ok/-cancel. */
var confirmOpen = null;
MT.confirm = function (o) {
  if (confirmOpen) confirmOpen(false);
  return new Promise(function (res) {
    var opener = document.activeElement;
    var bd = document.createElement("div"); bd.className = "mt-dialog-backdrop" + (gateMode ? " is-over-gate" : ""); bd.id = "mt-confirm";   /* a question about the gate's own choice sits above it */
    var dlg = document.createElement("div"); dlg.className = "mt-dialog mt-dialog--confirm"; dlg.setAttribute("role", "alertdialog"); dlg.setAttribute("aria-modal", "true");
    dlg.setAttribute("aria-labelledby", "mt-confirm-title"); dlg.setAttribute("aria-describedby", "mt-confirm-text");
    var t = document.createElement("h2"); t.className = "mt-dialog-title"; t.id = "mt-confirm-title"; t.textContent = o.title || "";
    var p = document.createElement("p"); p.className = "mt-confirm-text"; p.id = "mt-confirm-text"; p.textContent = o.text || "";
    var acts = document.createElement("div"); acts.className = "mt-confirm-acts";
    var ok = document.createElement("button"); ok.type = "button"; ok.className = "mt-btn" + (o.danger ? " mt-btn--danger" : " mt-btn--primary"); ok.id = "mt-confirm-ok"; ok.textContent = o.ok || "OK";
    var no = document.createElement("button"); no.type = "button"; no.className = "mt-btn"; no.id = "mt-confirm-cancel"; no.textContent = o.cancel || "Cancel";
    acts.appendChild(no); acts.appendChild(ok);
    dlg.appendChild(t); dlg.appendChild(p); dlg.appendChild(acts); bd.appendChild(dlg);
    /* the renewal panel sits under the question's backdrop and takes no clicks or focus while it is open (critic C6) */
    var rp = document.getElementById("mt-renew"); if (rp) rp.setAttribute("inert", "");
    var done = function (v) {
      if (confirmOpen !== done) return;
      confirmOpen = null; bd.remove(); if (MT.motion && !gateMode) MT.motion.scrim();
      if (rp && !document.querySelector(".mt-dialog-backdrop")) rp.removeAttribute("inert");
      try { if (opener && opener.focus && document.contains(opener)) opener.focus(); } catch (e) {}
      res(v);
    };
    confirmOpen = done;
    ok.addEventListener("click", function () { done(true); });
    no.addEventListener("click", function () { done(false); });
    bd.addEventListener("click", function (e) { if (e.target === bd) done(false); });
    bd.addEventListener("keydown", function (e) {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(false); }
      else if (e.key === "Tab") { e.preventDefault(); (document.activeElement === ok ? no : ok).focus(); }
    });
    document.body.appendChild(bd);
    no.focus();
  });
};

/* ============================================================================================ AUTH */
/* epoch: moves on every end of a session (sign-out here or in another tab, a 401, someone else continuing). Every
   asynchronous /me captures it first and its answer is dropped when it moved, so a late /me can never sign back in a
   session that has ended (second browser review N1). pendingSwitch: the "someone else signed in" question is open; no
   token is adopted while it is (N2). */
var A = {user: null, token: null, exp: 0, state: "unknown", phase: "ok", checking: null, lastCheck: 0, restores: 0, refusedPresence: null, epoch: 0, pendingSwitch: null};
/* this page's own id, in memory only: a renewal hand-off is taken only by the page that opened the popup (N4). Not in
   sessionStorage, which a duplicated tab copies. */
var TAB_ID = nonce().slice(0, 16);

function normExp(x) { x = +x || 0; return x && x < 1e12 ? x * 1000 : x; }   /* the Worker sends ms (W:692) */

/* one /me call: ok | 401 | error (network or 5xx). Never clears anything by itself. */
function me(token) {
  if (!token) return Promise.resolve({status: "401"});
  return fetch(API + "/me", {headers: {Authorization: "Bearer " + token}, cache: "no-store"}).then(function (r) {
    if (r.status === 401) return {status: "401"};
    if (!r.ok) return {status: "error", code: r.status};
    return r.json().then(function (j) { return j && j.ok ? {status: "ok", me: j} : {status: "401"}; }, function () { return {status: "error"}; });
  }, function () { return {status: "error"}; });
}
function meRetry(token, tries) {
  tries = tries || 3;
  var gaps = [0, 1500, 4000, 8000];
  var i = 0;
  function go() {
    return sleep(gaps[Math.min(i, gaps.length - 1)]).then(function () { return me(token); }).then(function (r) {
      i++;
      if (r.status === "error" && i < tries) return go();
      return r;
    });
  }
  return go();
}

/* Take a token /me accepted. Only ever for the person already signed in here (a renewal) or when nobody is: a token
   for a DIFFERENT email never becomes a "renew" (arrive() asks first, and the old session is reset in full).
   src says where the token came from. Only a token this tab was just handed (its own #auth, its own renewal popup, the
   person's "Continue as") is written to storage; a token read FROM storage (boot, a re-check, another tab) never is:
   storage may have been emptied by a sign-out while its /me was in flight, and writing it back would sign every tab
   in again (security check S1). */
var WRITES = {hash: 1, renew: 1, "switch": 1};
function adopt(token, j, src) {
  if (A.state === "signed-in" && A.user && emailOf(j) !== emailOf(A.user)) { askSwitch({t: token, j: j}, null, "storage"); return; }
  var first = A.state !== "signed-in", changed = A.token !== token;
  A.token = token;
  A.user = {email: j.email || "", name: j.name || "", given: j.given || ""};
  A.exp = normExp(j.exp);
  A.forcedExpiry = false;
  A.state = "signed-in";
  A.lastCheck = now();
  A.pendingSwitch = null;
  Frames.setSwitchHold(false, true);
  if (WRITES[src] === 1 && tokenGet() !== token) tokenPut(token);
  MT.auth.user = A.user;
  renderUser();
  setPhase(true);
  hideGate();
  document.body.classList.add("mt-signed-in");
  document.body.classList.remove("mt-signed-out");
  if (first || changed) MT.emit("auth", {type: first ? "signin" : "renew", user: A.user});
  if (bootGo) { var g = bootGo; bootGo = null; g(); }   /* the first sign-in of this page applies its route */
}

/* a token from somewhere else that /me accepted: the same person renews; nobody signed in here signs in; a different
   person is never adopted silently */
function arrive(t, j, src) {
  /* the "someone else signed in" question is open: nothing is adopted until the person answers, whatever asks (a
     re-check, a storage event, a hand-off: N2). Another new token is asked about instead. */
  var ps = A.pendingSwitch;
  if (ps) {
    /* a signed-out tab that was asking: the person who signed out here signed in again elsewhere; follow them */
    if (!A.user && src === "storage" && A.lastEmail && emailOf(j) === A.lastEmail) { A.pendingSwitch = null; adopt(t, j, src); return true; }
    if (t !== ps.next.t && !(A.user && t === A.token)) {
      if (ps.src === "renew" && src !== "renew") popupDone(false);
      askSwitch({t: t, j: j}, src === "renew" ? ps.prev : null, src);
    }
    return false;
  }
  if (A.state === "signed-in" && A.user && emailOf(j) !== emailOf(A.user)) {
    askSwitch({t: t, j: j}, src === "renew" ? {t: A.token, j: A.user} : null, src);
    return false;
  }
  /* a tab that was signed out never signs itself in with a token someone else stored (another tab, or a standalone
     tool that took a link's #auth=): it asks first */
  if (src === "storage" && A.state === "signed-out" && !(A.lastEmail && emailOf(j) === A.lastEmail)) {
    askSwitch({t: t, j: j}, null, src);
    return false;
  }
  adopt(t, j, src);
  return true;
}

function clearUserCaches() {
  try { if (window.indexedDB) indexedDB.deleteDatabase("mt_cache"); } catch (e) {}
  try { Object.keys(sessionStorage).forEach(function (k) { if (k.indexOf("mt_") === 0 && k !== NONCE_KEY) sessionStorage.removeItem(k); }); } catch (e) {}
}
/* a user's own keys (mt_<what>:<email>, app.js store()): watchlist copy and queue, seen, recent searches, viewed
   records, snapshots, notes. keepPending leaves what exists only here and is still theirs to keep, when the person did
   not choose to sign out (someone else signed in): the private notes and the unsent watchlist queue, which goes out as
   them, and only them, the next time they sign in. */
function clearUserKeys(email, keepPending) {
  var tail = ":" + String(email || "").toLowerCase(), out = [];
  try {
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (!k || k.indexOf("mt_") !== 0) continue;
      if (k.slice(-tail.length) !== tail && k.slice(-5) !== ":anon") continue;
      if (keepPending && (k.indexOf("mt_notes:") === 0 || k.indexOf("mt_watchq:") === 0)) continue;
      out.push(k);
    }
    out.forEach(function (k) { localStorage.removeItem(k); });
  } catch (e) {}
  return out.length;
}

/* The shell clears the token only here: its own 401, or its own sign-out. */
function own401(token) {
  /* a 401 at (or just before) the token's end is expiry, not a sign-out: keep the frames paused and the token in place
     (it is dead server-side anyway) and show the expired gate, whose renewal resumes everything without reloads */
  if (A.state === "signed-in" && token === A.token && A.exp && now() >= A.exp - HOLD_AT) {
    A.forcedExpiry = true;
    setPhase(true);
    MT.emit("auth", {type: "401", expiry: true});
    return;
  }
  if (token && tokenGet() === token) tokenPut(null);
  endSession("401", "Your sign-in has ended. Sign in again to continue.");
}
/* The one way a session ends here (sign-out here or in another tab, a 401, someone else signing in): this person's
   queued writes get their last chance AS THIS PERSON ("ending", with the token), then the token, caches, frames and
   the page are dropped. opt.clearKeys removes the person's mt_ keys too; opt.gate / opt.info shape the gate. */
function endSession(why, msg, opt) {
  opt = opt || {};
  A.epoch++;   /* every /me still in flight is now stale (N1) */
  var u = A.user, tok = A.token;
  if (u) A.lastEmail = emailOf(u);   /* the same person signing in again in another tab is followed without a question */
  if (u && tok) MT.emit("auth", {type: "ending", why: why, user: u, token: tok});
  A.token = null; A.user = null; A.exp = 0; A.state = "signed-out"; A.phase = "ok"; A.forcedExpiry = false;
  if (A.pendingSwitch && A.pendingSwitch.src === "renew") popupDone(false);
  A.pendingSwitch = null;
  Frames.setSwitchHold(false, false);
  MT.auth.user = null;
  clearUserCaches();
  Frames.destroyAll();
  renderUser();
  renewPanel("ok");
  document.body.classList.remove("mt-signed-in", "mt-expiring", "mt-expired");
  document.body.classList.add("mt-signed-out");
  MT.emit("auth", {type: why === "401" ? "401" : "signout", why: why, user: u});
  if (u && opt.clearKeys) clearUserKeys(u.email, opt.keepPending);
  clearPage();
  if (opt.gate !== false) showGate(opt.gate || "signin", msg, opt.info);
}
function dropSession(msg) { endSession("drop", msg); }
/* nothing of the last person stays on screen behind the gate: the pages, the search box and its panel, the toast */
function clearPage() {
  if (MT.motion) MT.motion.wipe();
  Views.resetAll();
  Ctx.back = null; Ctx.fresh = Object.create(null);
  var q = $("mt-q"); if (q) { q.value = ""; q.blur(); }
  var clr = $("mt-search-clear"); if (clr) clr.hidden = true;
  var p = $("mt-search-panel"); if (p) { p.textContent = ""; p.hidden = true; }
  var sb = $("mt-search"); if (sb) sb.classList.remove("is-open");
  /* a search in the address bar (a phone, an email, a name) does not stay there for the next person (review nit) */
  try { var rq = new URLSearchParams(location.search); if (rq.has("q") || rq.has("p")) { rq.delete("q"); rq.delete("p"); var rs = rq.toString(); history.replaceState(history.state, "", location.pathname + (rs ? "?" + rs : "")); } } catch (e) {}
  var t = $("mt-toast"); if (t) t.textContent = "";
  Keys.closeSheet();
  if (confirmOpen) confirmOpen(false);
}

/* coalesced re-check of the shell's own token; resolves the /me result */
function check(opt) {
  opt = opt || {};
  if (A.pendingSwitch) return Promise.resolve({status: "asking"});   /* the question decides, not a re-check (N2) */
  if (A.checking) return A.checking;
  var t = A.token || tokenGet(), ep = A.epoch;
  var p = A.checking = (opt.retry === false ? me(t) : meRetry(t, opt.tries || 3)).then(function (r) {
    if (A.checking === p) A.checking = null;
    if (ep !== A.epoch || A.pendingSwitch) return {status: "stale"};   /* the session ended (or a question opened) meanwhile (N1) */
    var booting = A.state === "checking" || A.state === "offline-wait";
    if (r.status === "ok") {
      /* only this session's own token is confirmed here; a stored token is adopted only while this page boots */
      if ((t === A.token && A.state === "signed-in") || (booting && tokenGet() === t)) arrive(t, r.me, "check");
    }
    else if (r.status === "401") { if (t && (t === A.token || booting)) own401(t); else if (A.state !== "signed-in") showGate("signin"); }
    return r;
  });
  return p;
}
var checkSoonT = null;
function checkSoon() {
  if (checkSoonT || now() - A.lastCheck < 5000) return;
  checkSoonT = setTimeout(function () { checkSoonT = null; check(); }, 300);
}

/* route in the QUERY (the Worker overwrites the hash with #auth=); `mtn` carries this tab's one-time nonce, so only a
   sign-in this tab started can hand it a token */
function returnUrl(n) {
  var p = new URLSearchParams(location.search); p.delete("mtn"); p.set("mtn", n);
  return location.origin + location.pathname + "?" + p.toString();
}
function signIn() {
  var n = nonce();
  try { sessionStorage.setItem(NONCE_KEY, JSON.stringify({n: n, at: now()})); } catch (e) {}
  showGate("redirect");
  location.assign(API + "/login?return=" + encodeURIComponent(returnUrl(n)));
}

/* renewal in a popup: auth.html checks the nonce, leaves the token in mt_handoff (never in hap_session), tells us by
   BroadcastChannel and closes; takeHandoff() decides. Must run from a click. */
var popupWait = null;
function renew() {
  var n = nonce();
  lsPut(RENEW_KEY, {n: n, at: now(), tab: TAB_ID});   /* only this page takes the hand-off (N4) */
  var url = API + "/login?return=" + encodeURIComponent(location.origin + location.pathname.replace(/[^/]*$/, "") + "auth.html?n=" + n);
  var p = null;
  try { p = window.open(url, "mt_auth", "popup,width=520,height=680"); } catch (e) { p = null; }
  if (!p) { lsPut(RENEW_KEY, null); signIn(); return Promise.resolve(false); }   /* blocked: top-level sign-in that keeps the route */
  if (popupWait) return popupWait.promise;
  var done, pr = new Promise(function (r) { done = r; });
  popupWait = {promise: pr, done: done, win: p};
  var iv = setInterval(function () {
    if (!popupWait) { clearInterval(iv); return; }
    var closed = true; try { closed = popupWait.win.closed; } catch (e) {}
    if (closed) { clearInterval(iv); setTimeout(function () { if (popupWait && popupWait.promise === pr) { popupWait = null; done(A.state === "signed-in" && A.phase !== "expired"); } }, 800); }
  }, 500);
  return pr;
}
function popupDone(ok) { if (popupWait) { var p = popupWait; popupWait = null; p.done(ok); } }
/* the popup's token, only with the nonce this browser created for it (one use, 30 minutes) */
/* Only the page that opened the popup takes it (mt_renew.tab); every other Terminal tab follows through the storage
   event once that page has stored the token (N4). A sign-out after the renewal started drops it (N1). */
function signedOutSince(t) { var so = lsJSON(SIGNOUT_KEY); return !!(so && so.at >= t); }
function takeHandoff() {
  var h = lsJSON(HANDOFF_KEY), want = lsJSON(RENEW_KEY);
  if (!h || !h.t || !want || !want.n || h.n !== want.n || now() - (want.at || 0) > NONCE_TTL) return false;
  if (want.tab !== TAB_ID) return false;
  lsPut(HANDOFF_KEY, null); lsPut(RENEW_KEY, null);
  if (A.state !== "signed-in" || signedOutSince(want.at || 0)) { popupDone(false); return false; }
  if (h.t === A.token) { popupDone(true); return true; }
  var ep = A.epoch, at = h.at || want.at || 0;
  meRetry(h.t, 2).then(function (r) {
    if (ep !== A.epoch || signedOutSince(at)) { popupDone(false); return; }   /* signed out while /me was in flight */
    if (r.status !== "ok") { popupDone(false); MT.toast("The renewal did not complete. Try Renew sign-in again.", {tone: "error"}); return; }
    if (arrive(h.t, r.me, "renew")) { Frames.authRestored(); popupDone(true); }
  });
  return true;
}

/* a token written by someone else: another Terminal tab or a standalone tool that signed in. Tokens from this tab's own
   frames never get here (the frame Storage patch refuses them). */
function consider(t) {
  /* A.ended: the token of the session this tab last saw signed out. A lagging tab can write it back for a moment (it
     restores "its" token when another page's junk token is removed, before it hears the sign-out); the Worker still
     accepts it, so without this the signed-out tabs followed it back in (re-test 2026-12-11, item A) */
  if (!t || t === A.token || t === A.considering || t === A.ended) return;
  A.considering = t;
  var ep = A.epoch;
  meRetry(t, 2).then(function (r) {
    if (A.considering === t) A.considering = null;
    if (ep !== A.epoch) return;      /* a session ended meanwhile: this answer is stale (N1) */
    if (tokenGet() !== t) return;   /* already replaced again */
    if (r.status === "ok") { if (arrive(t, r.me, "storage")) { Frames.authRestored(); popupDone(true); } }
    else if (r.status === "401" && A.token && A.state === "signed-in" && A.exp > now()) tokenPut(A.token);   /* a dead token over ours: keep ours */
  });
}

/* someone else signed in: never a silent "renew". With `prev` (the renewal popup, or #auth at load, while the old
   token is still the stored one) the person picks either; without it (another tab already replaced the stored token)
   the old session here is reset in full first, then the gate offers the new person or a fresh sign-in. */
/* Nothing ends before the person answers (N3): when another tab or a standalone tool stored someone else's token, the
   person signed in here keeps their token in memory, the tools are paused (frozen, their Worker calls held), and the
   main, focused choice is "Stay signed in as <them>". "Continue as <other>" is the only path that ends this session. */
function askSwitch(next, prev, src) {
  var nextU = {email: next.j.email || "", name: next.j.name || ""};
  var cur = prev ? prev.j : A.state === "signed-in" && A.user ? A.user : null;
  A.pendingSwitch = {next: next, prev: prev, src: src, cur: cur ? {email: cur.email || "", name: cur.name || ""} : null};
  if (A.user && A.state === "signed-in") Frames.setSwitchHold(true);
  var text = src === "renew" ? "The sign-in window signed in " + emailOf(nextU) + ". You are signed in here as " + emailOf(cur) + "."
    : prev ? "This sign-in is for " + emailOf(nextU) + ". " + emailOf(cur) + " is still signed in on this browser."
    : cur ? emailOf(nextU) + " signed in to the Greysteel tools in another tab or window. You are still signed in here as " + emailOf(cur) + ", and the tools here are paused until you choose."
    : emailOf(nextU) + " signed in to the Greysteel tools in another tab or window.";
  showGate("switch", "", false, {
    title: prev ? "You signed in as someone else" : cur ? "Someone else signed in" : "Signed in in another tab",
    text: text,
    btn: cur ? "Stay signed in as " + who(cur) : "Continue as " + who(nextU),
    alt: cur ? "Continue as " + who(nextU) : "Sign in with another account"
  });
}
/* the gate's buttons: the main one stays (when someone is signed in here), the other continues as the new person */
function switchMain() { var ps = A.pendingSwitch; if (!ps) return; if (ps.cur) switchStay(); else switchContinue(); }
function switchAlt() { var ps = A.pendingSwitch; if (!ps) return; if (ps.cur) switchContinue(); else { A.pendingSwitch = null; signIn(); } }
function switchContinue(confirmed) {
  var ps = A.pendingSwitch; if (!ps) return;
  if (ps.src === "storage" && tokenGet() !== ps.next.t) {   /* replaced again (or removed) meanwhile */
    if (A.user && A.state === "signed-in" && (!tokenGet() || tokenGet() === A.token)) { switchStay(); return; }
    A.pendingSwitch = null; Frames.setSwitchHold(false, false); hideGate(); showGate("checking"); bootAuth(); return;
  }
  /* ending this session closes every tool: unsaved typing in one is named and asked about first (security check S4) */
  if (A.user && !confirmed) {
    var lost = Frames.busyTexts();
    if (lost.length) {
      MT.confirm({title: "Discard what you typed?", text: lost.join(" ") + " Continuing as " + who(ps.next.j) + " closes the tools here and it is lost.",
        ok: "Discard and continue", cancel: "Go back", danger: true}).then(function (ok) { if (ok && A.pendingSwitch === ps) switchContinue(true); });
      return;
    }
  }
  A.pendingSwitch = null;
  if (A.user) endSession("switch", "", {clearKeys: true, keepPending: true, gate: false});
  tokenPut(ps.next.t);
  adopt(ps.next.t, ps.next.j, "switch");
  if (ps.src === "renew") popupDone(true);
}
function switchStay(quiet) {
  var ps = A.pendingSwitch; if (!ps) return;
  A.pendingSwitch = null;
  if (ps.src === "renew" || (ps.src === "storage" && A.user && A.token)) {
    /* a renewal popup's token never reached hap_session; a token another tab stored is replaced by ours again */
    if (ps.src === "storage" && tokenGet() !== A.token) tokenPut(A.token);
    Frames.setSwitchHold(false, true);
    hideGate(); setPhase(true);
    if (ps.src === "renew") popupDone(false);
    else if (!quiet) MT.emit("auth", {type: "renew", user: A.user, stay: true});
    return;
  }
  /* #auth at load: the session already on this browser, if it is still the stored one (never written back, S1) */
  if (ps.prev && tokenGet() === ps.prev.t) { adopt(ps.prev.t, ps.prev.j, "stay"); return; }
  hideGate(); showGate("signin");
}
function switchChoose(useNext) { if (useNext) switchContinue(); else switchStay(); }

/* Guardian, part 2 (part 1 is the per-frame Storage patch in Frames.install). A removal that reaches us as a storage
   event was not stopped by a patch: a frame document of THIS tab that had not been patched yet (put back after /me
   says the token is still good), or another tab. A removal from another tab is never written back: a deliberate
   sign-out (SIGNOUT_KEY / BroadcastChannel) ends the session here at once; any other removal ends it unless the token
   comes back within 2.5 s (another Terminal tab putting back what its own unpatched frame removed). */
/* Security check S2: a removal is a sign-out only when it removed OUR token and nobody else's token was seen just
   before. A tool in another tab that took a bad #auth= from a link writes that token, fails its /me, and removes the
   key: by then the key may hold ours again (consider() put it back), so a stranger's token seen in the last 15 s means
   ours goes back instead. The deliberate sign-out (SIGNOUT_KEY / BroadcastChannel) is unchanged. */
var STRANGER_MS = 15000;
function onStorage(e) {
  if (e.storageArea !== localStorage) return;
  if (e.key === HANDOFF_KEY) { if (e.newValue) takeHandoff(); return; }
  if (e.key === SIGNOUT_KEY) { if (e.newValue) otherTabSignedOut(); return; }
  if (e.key !== TKEY && e.key !== null) return;
  var nv = e.key === null ? null : e.newValue, ov = e.key === null ? null : e.oldValue;
  if (nv && nv !== A.token) A.stranger = {t: nv, at: now(), from: pathOf(e.url)};
  /* our own token is back in storage while we were asking about someone else's: that question has answered itself */
  if (nv && A.pendingSwitch && A.pendingSwitch.src === "storage" && A.user && nv === A.token) { switchStay(true); return; }
  if (nv) { consider(nv); return; }
  /* the token we were asked about (with nobody signed in here) is gone again: back to the plain sign-in gate */
  if (A.pendingSwitch && !A.user && A.pendingSwitch.src === "storage") { A.pendingSwitch = null; showGate("signin"); return; }
  if (!A.token || A.state !== "signed-in") return;
  var t = A.token, ep = A.epoch;
  /* someone else's token (or a dead one) was removed, not ours: ours goes back; a question about it is answered Stay */
  if (ov && ov !== t) { putOursBack(ov); return; }
  if (!Frames.ownRemoval(e.url)) {
    if (strangerCleanup(e.url)) { putOursBack(null); return; }
    removedElsewhere(t, e.url); return;
  }
  meRetry(t, 3).then(function (r) {
    if (ep !== A.epoch) return;   /* the session ended while /me was in flight: never write the token back (N1) */
    if (r.status === "401") { own401(t); return; }
    if (A.token !== t || A.exp <= now()) return;   /* ok, or unreachable with an unexpired token: no evidence it is bad */
    if (tokenGet() === null) tokenPut(t);
    A.restores++;
    MT.emit("guard", {kind: "restore", fromFrame: true, url: e.url});
  });
}
function putOursBack(ov) {
  if (A.state !== "signed-in" || !A.token) return;
  if (tokenGet() === null) tokenPut(A.token);   /* another token stored meanwhile is handled by its own storage event */
  A.restores++;
  MT.emit("guard", {kind: "restore", otherTab: true});
  var ps = A.pendingSwitch;
  if (ov && ps && ps.src === "storage" && A.user && ps.next.t === ov) switchStay(true);
}
/* our token was removed within 15 s of a stranger token appearing AND by the same page that wrote it: that page is
   clearing up after a bad sign-in link, not signing anyone out. A removal by any other page in that time is a real
   sign-out (re-test 2026-12-11: a standalone tool's sign-out inside the window did not hold). */
function pathOf(u) { try { var x = new URL(u); return x.origin + x.pathname; } catch (e) { return ""; } }
function strangerCleanup(u) { return !!(A.stranger && now() - A.stranger.at < STRANGER_MS && A.stranger.from && A.stranger.from === pathOf(u)); }
function removedElsewhere(t, url) {
  var t0 = now();
  (function look() {
    if (A.token !== t || A.state !== "signed-in") return;
    var cur = tokenGet();
    if (cur === t) return;                         /* put back by the tab whose frame removed it */
    if (cur) { consider(cur); return; }            /* replaced: that is a sign-in, handled there */
    if (strangerCleanup(url)) { putOursBack(null); return; }
    if (now() - t0 < 2500) { setTimeout(look, 250); return; }
    otherTabSignedOut(true);
  })();
}
/* bare: our token was removed by another tab without the deliberate sign-out signal (a standalone tool's own sign-out):
   the session ends here too, but what exists only in this browser (private notes, unsent watchlist changes) is kept */
function otherTabSignedOut(bare) {
  A.epoch++;   /* also in a tab that is still starting: its /me in flight must not sign anyone in after this (S1) */
  var msg = bare ? "You were signed out in another tab or window." : "You signed out in another tab.";
  if (!A.user) {
    var wasAsking = !!A.pendingSwitch, booting = A.state === "checking" || A.state === "offline-wait";
    A.pendingSwitch = null;
    if (booting) { A.state = "signed-out"; document.body.classList.add("mt-signed-out"); }
    if (wasAsking || booting) showGate("signin", msg, true);
    return;
  }
  if (!bare) A.ended = A.token;
  endSession("other", msg, {clearKeys: true, keepPending: !!bare, info: true});
  /* this tab may have put the token back a moment ago (see consider): a signed-out token never stays in storage */
  if (!bare && A.ended && tokenGet() === A.ended) tokenPut(null);
}

/* a deliberate sign-out: every Terminal tab ends its session (the signal goes out BEFORE the token is removed, so no
   tab mistakes the removal for a frame's), this person's data leaves this browser, and the token is removed */
function signOut() {
  A.ended = A.token || A.ended;
  try { if (MT._bc) MT._bc.postMessage({type: "signout"}); } catch (e) {}
  lsPut(SIGNOUT_KEY, {at: now(), n: nonce()});
  lsPut(RENEW_KEY, null); lsPut(HANDOFF_KEY, null);   /* a renewal started before signing out never signs anyone in after */
  endSession("signout", "", {clearKeys: true});
  tokenPut(null);
}
/* the user menu's Sign out: notes kept only in this browser are mentioned first (app.js sets MT.auth.beforeSignOut) */
function signOutAsk() {
  var why = null; try { why = MT.auth.beforeSignOut ? MT.auth.beforeSignOut() : null; } catch (e) {}
  if (!why) { signOut(); return Promise.resolve(true); }
  return MT.confirm({title: "Sign out?", text: why, ok: "Sign out", cancel: "Cancel"}).then(function (ok) { if (ok) signOut(); return ok; });
}

/* expiry phases, evaluated by the 1 s ticker: ok -> soon (offer renewal) -> hold (freeze every frame) -> expired */
function setPhase(force) {
  var p = "ok";
  if (A.state === "signed-in" && A.exp) {
    var left = A.exp - now();
    p = left <= 0 || A.forcedExpiry ? "expired" : left <= HOLD_AT ? "hold" : left <= RENEW_AT ? "soon" : "ok";
  }
  if (p === A.phase && !force) return;
  A.phase = p;
  document.body.classList.toggle("mt-expiring", p === "soon" || p === "hold");
  document.body.classList.toggle("mt-expired", p === "expired");
  Frames.setAuthHold(p === "hold" || p === "expired");
  renewPanel(p);
  if (p === "expired" && gateMode !== "switch") showGate("expired");
  MT.emit("auth", {type: "phase", phase: p});
}
/* the floating renewal prompt (.mt-renew-panel): offered at "soon" (can be put off), again at "hold" (tools paused) */
var renewLater = false, renewMin = null;
function endsAt() { return new Date(A.exp).toLocaleTimeString("en-US", {hour: "numeric", minute: "2-digit"}); }
/* "Your sign-in ends at 3:45 PM (in 5 minutes)", the minutes kept current by the 1 s ticker */
function renewTitle() {
  var t = $("mt-renew-title"); if (!t) return;
  var mins = Math.max(0, Math.ceil((A.exp - now()) / 60e3));
  if (mins === renewMin && t.firstChild) return;
  renewMin = mins;
  t.textContent = "Your sign-in ends at " + endsAt() + " ";
  var f = document.createElement("span"); f.className = "mt-faint"; f.style.fontWeight = "400";
  f.appendChild(document.createTextNode("(in "));
  var n = document.createElement("span"); n.className = "mt-num"; n.textContent = String(mins); f.appendChild(n);
  f.appendChild(document.createTextNode(mins === 1 ? " minute)" : " minutes)"));
  t.appendChild(f);
}
function renewPanel(p) {
  var el = $("mt-renew"); if (!el) return;
  var ends = $("mt-user-ends");
  if (p === "ok" || p === "expired") { el.hidden = true; renewLater = false; if (ends) ends.hidden = true; return; }
  if (ends) { ends.textContent = "Sign-in ends " + endsAt(); ends.hidden = !renewLater; }
  if (p === "soon" && renewLater) return;   /* after "Not now", ask again when the tools pause (2 minutes before the end) */
  renewMin = null; renewTitle();
  $("mt-renew-text").textContent = p === "hold"
    ? "The tools are paused so nothing signs you out. Renew to pick up where you left off."
    : "Renew to keep working. If it ends, you sign in again and come back to this page.";
  $("mt-renew-later").hidden = p === "hold";
  el.hidden = false;
}

MT.auth = {
  user: null,
  token: function () { return A.state === "signed-in" ? A.token : null; },
  exp: function () { return A.exp; },
  state: function () { return A.state; },
  phase: function () { return A.phase; },
  ensure: function () {
    if (A.state === "signed-in" && A.phase !== "expired") return Promise.resolve(A.user);
    return new Promise(function (res) { var off = MT.on("auth", function (e) { if (e.type === "signin" || e.type === "renew") { off(); res(A.user); } }); });
  },
  renew: renew,
  signIn: signIn,
  signOut: signOut,
  signOutAsk: signOutAsk,
  beforeSignOut: null,   /* app.js: () => a sentence to confirm before a deliberate sign-out, or null */
  check: check,
  on: function (fn) { return MT.on("auth", fn); },
  _stats: function () { return {state: A.state, phase: A.phase, exp: A.exp, restores: A.restores, hasToken: !!tokenGet(), tokenIsOurs: !!A.token && tokenGet() === A.token, email: emailOf(A.user), switching: !!A.pendingSwitch, gate: gateMode, epoch: A.epoch, holding: Frames.switchHeld(), tab: TAB_ID}; },
  _switch: switchChoose   /* test hook: the gate's two buttons */
};

/* authenticated fetch to the Worker. Default cache mode; never no-store on a versioned (?v=) URL. */
MT.api = function (path, opts) {
  opts = Object.assign({}, opts || {});
  var t = A.token;
  opts.headers = Object.assign({}, opts.headers || {}, t ? {Authorization: "Bearer " + t} : {});
  if (/[?&]v=/.test(path) && opts.cache === "no-store") delete opts.cache;
  return fetch(API + path, opts).then(function (r) {
    if (r.status === 401 && t && t === A.token) {
      /* a 401 for the current token: confirm with /me once, then it is our own 401 */
      me(t).then(function (x) { if (x.status === "401" && A.token === t) own401(t); });
    }
    return r;
  });
};
MT.api.json = function (path, opts) { return MT.api(path, opts).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }); };

/* ============================================================================================ GATE + USER CHIP */
/* [title, text, button, note] per gate state */
var GATE_TEXT = {
  signin: ["Sign in", "Use your Greysteel Microsoft account. One sign-in opens LoanID, Owner 360, TOPA Tracker, MarketIQ and MAMF Deals.", "Continue with Microsoft", ""],
  checking: ["Checking your sign-in", "One moment.", "", ""],
  redirect: ["Taking you to Microsoft", "One moment.", "", ""],
  offline: ["Can't reach the sign-in service", "You are still signed in. The Terminal tries again every few seconds.", "Try again now", ""],
  expired: ["Your sign-in has ended", "Sign in again to keep working. The tools you have open stay exactly as they are.", "Sign in again", ""]
};
var gateMode = null, gateShowT = null;
function gateNote(mode) {
  if (mode !== "signin") return "";
  var rt = Router.current();
  if (rt.v === "tool" && DRV.tool(rt.t)) return "After you sign in, you come back to " + DRV.tool(rt.t).name + ".";
  return "";
}
/* custom = {title, text, btn, alt} for the "switch" question; info = the message is news, not an error */
function showGate(mode, msg, info, custom) {
  var g = $("mt-gate"); if (!g) return;
  clearTimeout(gateShowT);
  gateMode = mode;
  var tx = custom ? [custom.title, custom.text, custom.btn, ""] : (own(GATE_TEXT, mode) ? GATE_TEXT[mode] : GATE_TEXT.signin);
  $("mt-gate-title").textContent = tx[0];
  $("mt-gate-text").textContent = tx[1];
  var b = $("mt-gate-btn"); b.textContent = tx[2]; b.hidden = !tx[2]; b.disabled = false;
  var alt = $("mt-gate-alt"); if (alt) { alt.textContent = custom && custom.alt || ""; alt.hidden = !(custom && custom.alt); }
  var n = $("mt-gate-msg"); n.textContent = msg || gateNote(mode); n.classList.toggle("is-error", !!msg && !info);
  g.dataset.mode = mode;
  g.hidden = false;
  ["mt-top", "mt-rail", "mt-view", "mt-stage", "mt-ask"].forEach(function (id) { var el = $(id); if (el) el.inert = true; });   /* Tab stays in the box (mt-ask: site/ask.js) */
  document.body.classList.add("mt-gated");
  if (!b.hidden) try { b.focus({preventScroll: true}); } catch (e) {}
}
function hideGate() {
  clearTimeout(gateShowT); gateMode = null;
  var g = $("mt-gate"); if (g) g.hidden = true;
  ["mt-top", "mt-rail", "mt-view", "mt-stage", "mt-ask"].forEach(function (id) { var el = $(id); if (el) el.inert = false; });
  document.body.classList.remove("mt-gated");
}
function gateClick() {
  if (gateMode === "switch") switchMain();
  else if (gateMode === "expired") renew();
  else if (gateMode === "offline") { showGate("checking"); bootAuth(); }
  else signIn();
}

function initials(u) {
  var full = (u.name || u.email || "").trim();
  var parts = full.indexOf(",") > -1 ? full.split(",").reverse() : full.split(/\s+/);
  return (((parts[0] || "").trim().charAt(0)) + ((parts[parts.length - 1] || "").trim().charAt(0) || "")).toUpperCase();
}
function renderUser() {
  var u = A.user;
  var btn = $("mt-user"), av = $("mt-avatar"), nm = $("mt-user-name"), em = $("mt-user-email");
  if (btn) btn.hidden = !u;
  if (!u) { toggleUserMenu(false); return; }
  if (av) av.textContent = initials(u);
  if (btn) { btn.title = (u.name || u.email) + ": account and sign out"; btn.setAttribute("aria-label", btn.title); }
  if (nm) nm.textContent = u.name || u.email;
  if (em) em.textContent = u.name ? u.email : "";
}
function toggleUserMenu(open) {
  var m = $("mt-user-menu"), b = $("mt-user"); if (!m) return;
  var o = open == null ? m.hidden : open;
  if (o === !m.hidden) return;
  m.hidden = !o;
  if (b) b.setAttribute("aria-expanded", String(o));
  document.body.classList.toggle("mt-user-open", o);
  if (o) ctxMenu(false);
}
/* the tool bar's "More" menu (#mt-ctx-more / #mt-ctx-menu) */
function ctxMenu(open) {
  var m = $("mt-ctx-menu"), b = $("mt-ctx-more"); if (!m) return;
  var o = open == null ? m.hidden : open;
  if (o === !m.hidden) return;
  if (o) { Ctx.href(); toggleUserMenu(false); }
  m.hidden = !o;
  if (b) b.setAttribute("aria-expanded", String(o));
  if (o) { var it = m.querySelector(".mt-menu-item"); if (it) it.focus(); }
}

/* ============================================================================================ FRAMES */
var Frames = (function () {
  var R = Object.create(null);   /* tool -> record (no prototype: a tool name from a route is never an inherited key) */
  var active = null;     /* tool shown in the stage, or null while a native view is shown */
  var watchIv = null, hotT = null;
  /* "someone else signed in" is being asked (N3): every frame is frozen and its Worker calls wait for the answer; on
     Stay they go out with this session's token, on Continue the frames are gone */
  var switchHold = false, switchWaiters = [];
  function setSwitchHold(on, stay) {
    on = !!on;
    if (on === switchHold) return;
    switchHold = on;
    Object.keys(R).forEach(function (k) { R[k].switchHold = on; applyFrozen(R[k]); });
    if (!on) switchWaiters.splice(0).forEach(function (f) { try { f(!!stay); } catch (e) {} });
  }
  function switchDecided() { return new Promise(function (res) { switchWaiters.push(res); }); }

  function stage() { return $("mt-stage"); }

  function newRec(tool) {
    return {
      tool: tool, d: DRV.tool(tool), el: null, w: null, doc: null, created: now(), docs: 0, docAt: 0,
      hidden: false, hiddenAt: now(), authHold: false, switchHold: switchHold, thaw: false, frozen: false, frozenSince: 0,
      gen: 0, queue: Promise.resolve(), hotUntil: 0,
      manifests: {}, firstManifest: {}, held: {manifest: 0, presence: 0}, leaks: [], leakCount: 0, sent: 0, blocked: 0, meRescued: 0,
      gateSince: 0, recoveries: [], recovering: false, readyAt: 0, state: "loading", lastErr: null, snapBusy: 0, snapAt: 0
    };
  }

  /* -------------------------------------------------------- per-document install (re-run for every new document) */
  function watchAll() {
    Object.keys(R).forEach(function (k) { checkDoc(R[k]); });
  }
  function startWatch() {
    if (!watchIv) watchIv = setInterval(watchAll, 50);
  }
  function stopWatchIfIdle() {
    if (watchIv && !Object.keys(R).length) { clearInterval(watchIv); watchIv = null; }
  }
  /* after a frame starts navigating, look for the new document every 4 ms for a few seconds: the Storage patch has
     to be in place before the tool's /me answer arrives (one round trip after its first script runs) */
  function hot(rec, ms) {
    rec.hotUntil = Math.max(rec.hotUntil, now() + (ms || 6000));
    if (hotT) return;
    (function loop() {
      var any = false;
      Object.keys(R).forEach(function (k) { var r = R[k]; if (r.hotUntil > now()) { any = true; checkDoc(r); } });
      hotT = any ? setTimeout(loop, 4) : null;
    })();
  }

  function checkDoc(rec) {
    if (!rec.el) return;
    var w, d;
    try { w = rec.el.contentWindow; d = rec.el.contentDocument; } catch (e) { return; }
    if (!w || !d) return;
    if (d !== rec.doc) {
      var href = ""; try { href = w.location.href; } catch (e) { return; }
      if (href === "about:blank") return;   /* the initial empty document of a new frame */
      rec.doc = d; rec.w = w; rec.docs++; rec.docAt = now(); rec.gateSince = 0; rec.readyAt = 0;
      install(rec, w, d);
    }
    if (rec.cssPending) injectCss(rec);
  }

  function install(rec, w, d) {
    guardStorage(rec, w);
    guardFetch(rec, w);
    freezeDoc(rec, w, d);
    rec.cssPending = true; injectCss(rec);
    if (MT.motion) MT.motion.listen(w);   /* a key or a click inside the tool counts too */
    w.addEventListener("keydown", Keys.capture, true);
    w.addEventListener("click", function (e) { frameClick(rec, e); }, true);
    guardOpen(rec, w);
    /* Esc inside the tool goes back to the page the tool was opened from, unless the tool itself has something open
       that Esc closes first (a drawer, a modal, a field being typed in), read BEFORE the tool's own handler runs */
    w.addEventListener("keydown", function (e) { if (e.key === "Escape") { var o = true; try { o = !rec.d.overlay || rec.d.overlay(w); } catch (x) {} rec.escOverlay = o; } }, true);
    w.addEventListener("keydown", function (e) {
      if (e.key !== "Escape" || e.defaultPrevented || rec.escOverlay || confirmOpen || gateMode) return;
      if (active === rec.tool && Ctx.back && Ctx.back.tool === rec.tool) { e.preventDefault(); Ctx.goBack(); }
    });
    w.addEventListener("popstate", function () { framePop(rec); });
    w.addEventListener("hashchange", function () { framePop(rec); });
    w.addEventListener("pagehide", function () { hot(rec, 8000); });
    if (rec.d.onDocument) { try { rec.d.onDocument(w, d, rec); } catch (e) { console.warn("driver onDocument", rec.tool, e); } }
    MT.emit("frame", {type: "document", tool: rec.tool, n: rec.docs});
  }

  function injectCss(rec) {
    var d = rec.doc; if (!d) return;
    var root = d.head || d.documentElement; if (!root) return;
    if (!d.getElementById("mt-inject")) {
      var s = d.createElement("style"); s.id = "mt-inject"; s.textContent = rec.d.css || "";
      root.appendChild(s);
    }
    if (d.head && d.getElementById("mt-inject").parentNode !== d.head) d.head.appendChild(d.getElementById("mt-inject"));
    if (d.head) rec.cssPending = false;
  }

  /* Guardian, part 1: in the frame's own realm, hap_session cannot be removed or blanked (TOPA idx:3743/1238,
     Owner 360 3786/2445, MarketIQ 4029/1321, LoanID 1971/1065, MAMF Deals app.js:2281 all call removeItem). The
     shell's realm is untouched. */
  function guardStorage(rec, w) {
    var SP; try { SP = w.Storage && w.Storage.prototype; } catch (e) { return; }
    if (!SP || SP.__mtGuard) return;
    var ls = null; try { ls = w.localStorage; } catch (e) { return; }
    var rm = SP.removeItem, set = SP.setItem, clr = SP.clear;
    SP.removeItem = function (k) {
      if (this === ls && String(k) === TKEY && A.token) { blocked(rec, "remove"); return; }
      return rm.apply(this, arguments);
    };
    /* a frame never changes who is signed in: blanking is refused, and so is any other token (a tool that read #auth=
       from a link in its own data would otherwise plant a session, browser review finding 3) */
    SP.setItem = function (k, v) {
      if (this === ls && String(k) === TKEY) {
        var s = String(v);
        if (A.token && (!v || s === "null" || s === "undefined")) { blocked(rec, "blank"); return; }
        if (s !== A.token) { blocked(rec, A.token ? "replace" : "plant"); return; }
        return set.apply(this, arguments);
      }
      return set.apply(this, arguments);
    };
    SP.clear = function () {
      if (this === ls && A.token) { var keep = A.token; clr.apply(this, arguments); set.call(this, TKEY, keep); blocked(rec, "clear"); return; }
      return clr.apply(this, arguments);
    };
    try { Object.defineProperty(SP, "__mtGuard", {value: true}); } catch (e) {}
  }
  function blocked(rec, kind) {
    rec.blocked++;
    MT.emit("guard", {kind: "blocked", how: kind, tool: rec.tool});
    checkSoon();   /* the frame thinks the session failed: confirm it ourselves */
  }

  /* fetch guard in the frame's realm: while frozen, manifest polls and presence posts are answered here; anything
     else a frozen frame sends is counted. A frame's /me that fails on the network (or 5xx) is answered from the
     shell's own good /me for the same token, so a blip does not drop the frame to its gate. */
  function guardFetch(rec, w) {
    var of; try { of = w.fetch; } catch (e) { return; }
    if (!of || of.__mt) return;
    var R0 = w.Response;
    function synth(body) { return new R0(body, {status: 200, headers: {"Content-Type": "application/json"}}); }
    var g = function (input, init) {
      var url; try { url = new URL(typeof input === "string" ? input : (input && input.url) || String(input), w.location.href); } catch (e) { return of.apply(w, arguments); }
      if (url.href.indexOf(API + "/") !== 0 || (url.origin === location.origin && !WORKER_PATH.test(url.pathname))) return of.apply(w, arguments);
      if (switchHold) {
        /* held until the person answers "someone else signed in"; a token the tool read from storage meanwhile (the
           other person's) is replaced by this session's on Stay */
        return switchDecided().then(function (stay) {
          if (!stay || R[rec.tool] !== rec) throw new w.TypeError("The session in this tab ended");
          var init2 = init;
          try {
            var H = new w.Headers((init && init.headers) || (typeof input === "object" && input && input.headers) || {}), au = H.get("Authorization");
            if (au && A.token && au !== "Bearer " + A.token) { H.set("Authorization", "Bearer " + A.token); init2 = Object.assign({}, init || {}, {headers: H}); }
          } catch (e) {}
          return g(input, init2);
        });
      }
      var path = url.pathname, q = url.search;
      rec.sent++;
      if (rec.frozen) {
        if (/\/presence$/.test(path)) { rec.held.presence++; return Promise.resolve(synth('{"ok":true}')); }
        if (/\/manifest$/.test(path) && !/[?&](load|fresh)=1/.test(q) && rec.manifests[path]) { rec.held.manifest++; return Promise.resolve(synth(rec.manifests[path])); }
        rec.leakCount++;
        rec.leaks.push({path: path + q.replace(/([?&](v|t)=)[^&]+/g, "$1…"), at: now()});
        if (rec.leaks.length > 50) rec.leaks.shift();
      }
      var p = of.apply(w, arguments);
      if (rec.d.onData) p.then(function (r) { try { rec.d.onData(path, r, rec); } catch (e) {} }, function () {});
      if (/\/snapshot\/(begin|rows|commit)$/.test(path)) {   /* a connector snapshot upload in flight: never reload under it */
        rec.snapBusy++;
        var done = function () { rec.snapBusy = Math.max(0, rec.snapBusy - 1); rec.snapAt = now(); };
        p.then(done, done);
      }
      if (/\/manifest$/.test(path)) {
        p.then(function (r) { if (r.ok) r.clone().text().then(function (t) { rec.manifests[path] = t; if (!rec.firstManifest[path]) rec.firstManifest[path] = t; }, function () {}); }, function () {});
      }
      if (url.origin + url.pathname === API + "/me") {
        var auth = ""; try { auth = (init && init.headers ? new w.Headers(init.headers).get("Authorization") : "") || ""; } catch (e) {}
        var rescue = function () {
          if (A.state === "signed-in" && A.user && auth === "Bearer " + A.token && A.exp > now()) {
            rec.meRescued++;
            return synth(JSON.stringify({ok: true, email: A.user.email, name: A.user.name, given: A.user.given, exp: A.exp}));
          }
          return null;
        };
        return p.then(function (r) { if (r.status >= 500) { var s = rescue(); if (s) return s; } return r; },
                      function (err) { var s = rescue(); if (s) return s; throw err; });
      }
      return p;
    };
    g.__mt = true;
    try { w.fetch = g; } catch (e) {}
  }

  /* FREEZE: own accessors on the frame's document. Pass-through getters: frozen -> hidden; not frozen -> the
     frame realm's real Document.prototype getters, so a really hidden browser tab still reads hidden. */
  function freezeDoc(rec, w, d) {
    try {
      var P = w.Document.prototype;
      var gh = Object.getOwnPropertyDescriptor(P, "hidden").get, gv = Object.getOwnPropertyDescriptor(P, "visibilityState").get;
      Object.defineProperty(d, "hidden", {configurable: true, get: function () { return rec.frozen ? true : gh.call(d); }});
      Object.defineProperty(d, "visibilityState", {configurable: true, get: function () { return rec.frozen ? "hidden" : gv.call(d); }});
    } catch (e) { console.warn("freeze install", rec.tool, e); }
  }
  function applyFrozen(rec) {
    var f = !rec.thaw && (rec.hidden || rec.authHold || rec.switchHold);
    if (f === rec.frozen) return;
    rec.frozen = f;
    rec.frozenSince = f ? now() : 0;
    try { if (rec.doc) rec.doc.dispatchEvent(new rec.w.Event("visibilitychange")); } catch (e) {}
  }

  /* -------------------------------------------------------- clicks, history, keys inside frames */
  function frameClick(rec, e) {
    closeSearch();
    toggleUserMenu(false); ctxMenu(false);
    var t = e.target;
    if (!t || !t.closest) return;
    var d = rec.d;
    if (d.signIn && t.closest(d.signIn)) { e.preventDefault(); e.stopImmediatePropagation(); renew(); return; }
    if (d.signOut && t.closest(d.signOut)) { e.preventDefault(); e.stopImmediatePropagation(); signOutAsk(); return; }
    if (d.swallow && t.closest(d.swallow)) { e.preventDefault(); return; }
    var a = t.closest("a[href]");
    if (!a || e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || a.hasAttribute("download")) return;
    var u; try { u = new URL(a.getAttribute("href"), rec.w.location.href); } catch (x) { return; }
    var hit = DRV.matchUrl(u, location.origin);
    if (hit && hit.tool !== rec.tool) {
      /* a link to another of the five tools (with or without target=_blank) opens it in its frame here, never in a new
         tab; the back link comes along (links.md 9, 12b) */
      e.preventDefault(); e.stopImmediatePropagation();
      sibling(rec, hit);
      return;
    }
    if (!hit && u.origin === location.origin && u.pathname === location.pathname) {
      e.preventDefault(); e.stopImmediatePropagation();
      Router.go(Router.parse(u.search));
    }
  }
  /* tool A opened tool B (a link, or window.open from its script): B shows the way back. A back link that pointed at A
     now belongs to B (back to the page A was opened from); without one, B's back link returns to A as it is now.
     MT.frames.resolveLink (app.js) may name a better target from the index: Owner 360's TOPA button points at TOPA's
     home page and its LoanID button carries only an address (O:3296-3297); the open property's own records are known. */
  function sibling(rec, hit) {
    var src = null; try { src = rec.w ? rec.d.current(rec.w, rec) : null; } catch (e) {}
    if (Ctx.back && Ctx.back.tool === rec.tool) Ctx.back.tool = hit.tool;
    else Ctx.back = {tool: hit.tool, label: rec.d.name, route: {v: "tool", t: rec.tool, r: src && src.ref ? src.ref : ""}, scroll: 0};
    var r = null; try { r = MT.frames.resolveLink ? MT.frames.resolveLink(rec.tool, src, hit) : null; } catch (e) {}
    MT.emit("frame", {type: "sibling", from: rec.tool, to: hit.tool, target: hit.target});
    return Promise.resolve(r).then(function (x) {
      if (x && x.route) { Ctx.back = null; return Router.go(x.route); }
      var h = x && x.tool && DRV.tool(x.tool) ? x : hit;
      if (Ctx.back && Ctx.back.tool !== h.tool) Ctx.back.tool = h.tool;
      return open(h.tool, h.target);
    }, function () { return open(hit.tool, hit.target); });
  }
  /* window.open from a tool's own script to another of the five tools: the same as a click on such a link */
  function guardOpen(rec, w) {
    var wo; try { wo = w.open; } catch (e) { return; }
    if (!wo || wo.__mt) return;
    var g = function (url) {
      var u = null; try { u = url != null ? new URL(String(url), w.location.href) : null; } catch (e) {}
      var hit = u ? DRV.matchUrl(u, location.origin) : null;
      if (hit && hit.tool !== rec.tool) { sibling(rec, hit); return null; }
      return wo.apply(w, arguments);
    };
    g.__mt = true;
    try { w.open = g; } catch (e) {}
  }
  /* a Back/Forward step that lands on a frame's own entry (e.g. MAMF Deals nav links push hash entries) fires in that
     frame; if it is not the visible one, bring it forward */
  function framePop(rec) {
    if (active === rec.tool || !R[rec.tool]) return;
    show(rec.tool, {history: false});
  }

  /* -------------------------------------------------------- create / show / hide */
  function create(tool, url) {
    var rec = R[tool] = newRec(tool);
    var f = document.createElement("iframe");
    f.className = "mt-frame";
    f.dataset.tool = tool;
    f.title = rec.d.name;
    f.setAttribute("allow", "clipboard-read; clipboard-write; fullscreen");
    f.src = url;   /* the only time src is assigned; later navigation uses contentWindow.location.replace */
    rec.el = f;
    stage().appendChild(f);
    startWatch(); hot(rec, 10000);
    setRail(tool, "loading");
    return rec;
  }

  function hideRec(rec) {
    if (!rec || rec.hidden) return;
    rec.hidden = true; rec.hiddenAt = now();
    rec.el.classList.add("mt-off");
    rec.el.setAttribute("inert", "");
    rec.el.setAttribute("aria-hidden", "true");
    try { var ae = rec.doc && rec.doc.activeElement; if (ae && ae !== rec.doc.body && ae.blur) ae.blur(); } catch (e) {}   /* TOPA saves a cell edit on blur, as clicking away does */
    applyFrozen(rec);
  }

  function showRec(rec) {
    var hiddenMs = rec.hidden ? now() - rec.hiddenAt : 0;
    rec.hidden = false;
    rec.el.classList.remove("mt-off");
    if (MT.motion) MT.motion.frame(rec.el);
    rec.el.removeAttribute("inert");
    rec.el.removeAttribute("aria-hidden");
    applyFrozen(rec);
    var w = rec.w;
    if (w) {
      try { w.dispatchEvent(new w.Event("resize")); } catch (e) {}
      try { if (rec.d.onShow) rec.d.onShow(w, rec, ctxFor(rec, {hiddenMs: hiddenMs})); } catch (e) { console.warn("driver onShow", rec.tool, e); }
      if (hiddenMs >= (CFG.staleAfterMs != null ? CFG.staleAfterMs : STALE_AFTER) && rec.d.ready(w)) {
        rec.d.stale(w, rec, ctxFor(rec)).then(function (s) {
          if (!s) return;
          if (active === rec.tool && !busy(rec)) reloadRec(rec);
          else Ctx.set(rec.tool, {behind: true});   /* the refresh button says "Load newer data" */
        }).catch(function () {});
      }
    }
  }

  /* never reload a frame while the user is typing, has an edit drawer or modal open, or an upload is in flight */
  function busy(rec) {
    var b = false; try { b = rec.d.busy(rec.w); } catch (e) {}
    return b || rec.snapBusy > 0 || now() - rec.snapAt < 1500;
  }
  /* what would be lost if every frame went now: one sentence per tool with unsaved typing (S4) */
  function busyTexts() {
    var out = [];
    Object.keys(R).forEach(function (k) {
      var rec = R[k]; if (!rec.w || !busy(rec)) return;
      var bt = null; try { bt = rec.d.busyText ? rec.d.busyText(rec.w) : null; } catch (e) {}
      out.push(bt || rec.d.name + " has a form open that is not saved yet.");
    });
    return out;
  }

  function setActive(tool) {
    var was = active;
    active = tool;
    document.body.dataset.mode = tool ? "tool" : "view";
    document.body.classList.toggle("mt-mode-tool", !!tool);
    document.body.classList.toggle("mt-mode-view", !tool);
    if (tool) document.body.dataset.tool = tool; else delete document.body.dataset.tool;
    Rail.mark(tool ? {tool: tool} : {view: Views.active()});
    if (was !== tool) note(null);
    progress();
    Ctx.render();
    MT.emit("frame", {type: "active", tool: tool});
  }

  function show(tool, opt) {
    opt = opt || {};
    var rec = R[tool];
    if (!rec) return open(tool, null, opt);
    if (opt.history !== false) Router.pushTool(tool, null);
    Object.keys(R).forEach(function (k) { if (k !== tool) hideRec(R[k]); });
    Views.hideCurrent();
    var was = active;
    setActive(tool);
    if (was !== tool || rec.hidden) showRec(rec);
    return Promise.resolve({ok: true, how: "shown"});
  }

  function hideAll() {
    Object.keys(R).forEach(function (k) { hideRec(R[k]); });
    setActive(null);
  }

  function destroy(tool) {
    var rec = R[tool]; if (!rec) return;
    rec.gen++;
    try { rec.el.remove(); } catch (e) {}
    delete R[tool];
    setRail(tool, "idle");
    if (active === tool) setActive(null);
    stopWatchIfIdle();
  }
  function destroyAll() { Object.keys(R).forEach(destroy); }

  function reloadRec(rec, url) {
    var w = rec.w; if (!w) return;
    rec.state = "loading"; setRail(rec.tool, "loading"); progress();
    hot(rec, 10000);
    try {
      if (url) {
        var u = new URL(url, w.location.href);
        var sameDoc = u.pathname === w.location.pathname && u.search === w.location.search;
        w.location.replace(u.href);
        if (sameDoc) w.location.reload();   /* a hash-only change would not reload */
      } else w.location.reload();
    } catch (e) { console.warn("reload", rec.tool, e); }
  }

  /* -------------------------------------------------------- the auth hold (exp minus 2 min) */
  function setAuthHold(on) {
    Object.keys(R).forEach(function (k) { R[k].authHold = !!on; applyFrozen(R[k]); });
  }
  /* a fresh token: frames showing their own gate are reloaded (they read the token on their next call, F4) */
  function authRestored() {
    Object.keys(R).forEach(function (k) {
      var rec = R[k];
      if (rec.w && (rec.d.gate(rec.w) || rec.d.error(rec.w))) reloadRec(rec);
    });
  }

  /* -------------------------------------------------------- 1 s health check (called by the ticker) */
  function tick() {
    Object.keys(R).forEach(function (k) {
      var rec = R[k], w = rec.w; if (!w) return;
      var d = rec.d, st;
      var up = false; try { up = d.gate(w) || d.error(w); } catch (e) {}
      if (up) {
        if (!rec.gateSince) rec.gateSince = now();
        if (now() - rec.gateSince > GATE_GRACE && now() - rec.docAt > GATE_GRACE) recover(rec);
        st = "error";
      } else {
        rec.gateSince = 0;
        var ok = false; try { ok = d.ready(w); } catch (e) {}
        if (ok && !rec.readyAt) rec.readyAt = now();
        st = ok ? "ready" : "loading";
      }
      if (st !== rec.state) { rec.state = st; setRail(k, st); }
    });
    progress();
    Ctx.tick();
  }
  /* a tool is showing its own gate or boot error: confirm our session, then reload it (at most 3 times in 2 min) */
  function recover(rec) {
    if (rec.recovering || A.phase === "expired" || A.state !== "signed-in") return;
    rec.recoveries = rec.recoveries.filter(function (t) { return now() - t < 120000; });
    if (rec.recoveries.length >= 3) {
      if (!rec.gaveUp) { rec.gaveUp = true; MT.toast(rec.d.name + " could not load.", {action: {label: "Reload it", run: function () { rec.gaveUp = false; rec.recoveries = []; reloadRec(rec); }}}); }
      return;
    }
    rec.recovering = true;
    check({tries: 3}).then(function (r) {
      rec.recovering = false;
      if (r.status === "ok" && R[rec.tool] === rec && rec.w && (rec.d.gate(rec.w) || rec.d.error(rec.w))) {
        rec.recoveries.push(now());
        MT.emit("frame", {type: "recover", tool: rec.tool});
        reloadRec(rec);
      } else if (r.status === "error") rec.gateSince = now();   /* offline: look again after the grace */
    });
  }

  /* -------------------------------------------------------- open: create on demand, drive in place, read back */
  function ctxFor(rec, extra) {
    var gen = rec.gen;
    var c = {
      rec: rec,
      hiddenMs: 0,
      sleep: sleep,
      wait: function (fn, ms, step) {
        var t0 = now();
        return new Promise(function (res) {
          (function poll() {
            if (rec.gen !== gen || R[rec.tool] !== rec) return res(false);
            var v = false; try { v = !!fn(); } catch (e) {}
            if (v) return res(true);
            if (now() - t0 >= ms) return res(false);
            setTimeout(poll, step || 100);
          })();
        });
      },
      json: function (path) { return MT.api.json(path); }
    };
    return Object.assign(c, extra || {});
  }

  function normTarget(tool, target) {
    if (!target) return null;
    var t = Object.assign({}, target);
    if (t.ref && !t.id && !t.slug && !t.prop && !t.market) { var p = DRV.parseRef(t.ref); if (p && p.tool === tool) t = Object.assign(p.target, t); }
    if (!t.ref) { var r = DRV.tool(tool).ref(t); if (r) t.ref = r; }
    return t;
  }
  function hasNav(t) { return !!(t && (t.id != null || t.slug || t.view || t.prop || t.market || t.addr)); }

  function open(tool, target, opt) {
    opt = opt || {};
    if (!tool && target && target.ref) { var pr = DRV.parseRef(target.ref); if (pr) { tool = pr.tool; target = Object.assign(pr.target, target); } }
    var d = DRV.tool(tool);
    if (!d) return Promise.resolve({ok: false, how: "failed", note: "Unknown tool"});
    var t = normTarget(tool, target);
    var mode = CFG.tools[tool] || "embed";
    if (opt.history !== false) Router.pushTool(tool, t);
    if (mode === "off") { MT.toast(d.name + " is turned off in the Terminal for now."); return Promise.resolve({ok: false, how: "off", note: d.name + " is off in config.json"}); }
    if (mode === "newtab") {
      var nw = window.open(location.origin + d.url(t), "_blank");
      if (nw) try { nw.opener = null; } catch (e) {}
      return Promise.resolve({ok: !!nw, how: "newtab", note: nw ? "" : "The browser blocked the new tab"});
    }
    var rec = R[tool], g0 = 0;
    if (rec) rec.gen++;   /* a newer open supersedes any wait still running for this tool */
    return MT.auth.ensure().then(function () {
      var r = R[tool];
      if (!r) return openCold(tool, t);
      g0 = r.gen;
      var job = r.queue.then(function () { return openWarm(r, t); });
      r.queue = job.catch(function () {});
      return job;
    }).then(function (res) {
      if (R[tool] && R[tool].gen !== g0 && !res.ok) res = {ok: false, how: "superseded", note: "a newer open replaced this one"};
      MT.emit("frame", {type: "open", tool: tool, target: t, result: res});
      if (!res.ok && res.how === "failed" && active === tool) {
        note("Couldn't open that in " + d.name + ". " + (res.note ? res.note.replace(/\.?$/, ". ") : "") + "Search for it in " + d.name + ", or go back.", location.origin + d.url(t), tool);
      } else if (res.ok && active === tool) note(null);
      /* after the tool shows the record: the driver's finishing step (Owner 360 puts the cursor in the team note box) */
      if (res.ok && R[tool] && R[tool].w && d.after) { try { d.after(R[tool].w, t); } catch (e) {} }
      return res;
    });
  }

  async function openCold(tool, t) {
    var d = DRV.tool(tool);
    Object.keys(R).forEach(function (k) { hideRec(R[k]); });
    Views.hideCurrent();
    var rec = create(tool, d.url(t));
    setActive(tool); if (MT.motion) MT.motion.here();
    var ctx = ctxFor(rec);
    var t0 = now();
    if (!hasNav(t)) {
      var ok = await ctx.wait(function () { return rec.w && d.ready(rec.w); }, d.bootMs);
      return {ok: ok, how: ok ? "deeplink" : "failed", ms: now() - t0, note: ok ? "" : d.name + " did not finish loading"};
    }
    if (d.deepOk && !d.deepOk(t)) {
      /* this tool has no deep link for that record (TOPA rows, Owner 360 properties): boot, then drive */
      if (!(await ctx.wait(function () { return rec.w && d.ready(rec.w); }, d.bootMs))) return {ok: false, how: "failed", ms: now() - t0, note: d.name + " did not finish loading"};
      await frames2();
      var r0 = await drive(rec, t); r0.ms = now() - t0; if (r0.ok && r0.how === "inplace") r0.how = "boot+inplace"; return r0;
    }
    /* the deep link boots the tool on the record; read back that it really shows it */
    var settledAt = 0;
    var landed = await ctx.wait(function () {
      var w = rec.w; if (!w) return false;
      if ((d.booted && d.booted(w, t, rec)) || d.same(w, t, rec)) return true;
      var settled = d.id === "loanid" ? d.loaded(w) === t.market : d.ready(w);
      if (settled && !settledAt) settledAt = now();
      return settled && now() - settledAt > 2500;   /* booted but not on the record: stop waiting, drive it */
    }, d.bootMs);
    if (landed && ((d.booted && d.booted(rec.w, t, rec)) || d.same(rec.w, t, rec))) return byAddr(rec, t, {ok: true, how: "deeplink", ms: now() - t0});
    if (!landed) return {ok: false, how: "failed", ms: now() - t0, note: d.name + " did not finish loading"};
    var res = await drive(rec, t);
    res.ms = now() - t0;
    return byAddr(rec, t, res);
  }

  async function openWarm(rec, t) {
    var d = rec.d, t0 = now();
    if (active !== rec.tool || rec.hidden) {
      Object.keys(R).forEach(function (k) { if (k !== rec.tool) hideRec(R[k]); });
      Views.hideCurrent();
      setActive(rec.tool);
      showRec(rec);
    }
    await frames2();   /* navigate only into a laid-out, non-zero frame (LoanID L:2303, TOPA idx:2240 throw at 0x0) */
    var ctx = ctxFor(rec);
    var ok = await ctx.wait(function () { return rec.w && d.ready(rec.w); }, d.bootMs);
    if (!ok) return {ok: false, how: "failed", ms: now() - t0, note: d.name + " did not finish loading"};
    if (!hasNav(t)) return {ok: true, how: "shown", ms: now() - t0};
    if (d.same(rec.w, t, rec)) return byAddr(rec, t, {ok: true, how: "already", ms: now() - t0});
    /* never throw away what the user is typing: a tool with an unsaved form asks first (browser review finding 6) */
    if (busy(rec)) {
      var bt = null; try { bt = d.busyText ? d.busyText(rec.w) : null; } catch (e) {}
      var go = await MT.confirm({title: "Leave the unsaved form?", text: (bt || d.name + " has a form open that is not saved yet.") + " Opening this record there closes it and what you typed is lost.",
        ok: "Discard and open", cancel: "Keep editing", danger: true});
      if (!go) return {ok: false, how: "busy", ms: now() - t0, note: "Kept your unsaved form in " + d.name};
      if (R[rec.tool] !== rec) return {ok: false, how: "superseded", note: "a newer open replaced this one"};
    }
    var res = await drive(rec, t);
    res.ms = now() - t0;
    return byAddr(rec, t, res);
  }
  /* a LoanID record found by its address because its id is not in LoanID's data says so (finding 4) */
  function byAddr(rec, t, res) {
    if (res && res.ok && rec.d.matchHow) { var m = null; try { m = rec.d.matchHow(rec.w, t); } catch (e) {} if (m === "address") { res.how = "address"; res.note = "Found by address: that id is not in " + rec.d.name + "'s data"; } }
    return res;
  }

  /* in place first; then a deep-link reload with location.replace (never iframe.src); the caller offers a new tab */
  async function drive(rec, t) {
    var d = rec.d, w = rec.w, ctx = ctxFor(rec);
    var st = d.selfTest(w), res;
    if (st.ok) {
      try { res = await d.open(w, t, ctx); } catch (e) { res = {ok: false, how: "failed", reload: true, note: e.message}; }
      if (res.ok) return res;
    } else res = {ok: false, how: "failed", reload: true, note: "selfTest failed: missing " + st.missing.join(", ")};
    if (!res.reload) return res;
    if (now() - rec.docAt < 60000 && rec.readyAt) return res;   /* it just loaded: a reload would read the same data */
    if (busy(rec)) return {ok: false, how: "failed", note: d.name + " is in the middle of an edit or an upload; try again in a moment"};
    var before = rec.doc;
    reloadRec(rec, d.url(t));
    if (!(await ctx.wait(function () { return rec.doc !== before; }, 15000))) return {ok: false, how: "failed", note: res.note || d.name + " did not reload"};
    var landed = await ctx.wait(function () { var x = rec.w; return !!x && ((d.booted && d.booted(x, t, rec)) || d.same(x, t, rec)); }, d.bootMs);
    return landed ? {ok: true, how: "reload", note: res.note} : {ok: false, how: "failed", note: res.note || d.name + " could not open that record"};
  }

  /* -------------------------------------------------------- misc */
  /* a storage removal made by one of THIS tab's frames before the shell patched that document: the frame shows that
     path and its current document is unpatched, or was installed under 3 s ago. A standalone tool in another tab has
     the same path but its removal arrives while our frame's document is patched. */
  function ownRemoval(u) {
    if (!u) return false;
    var path; try { path = new URL(u).pathname; } catch (e) { return false; }
    return Object.keys(R).some(function (k) {
      var r = R[k], w = null, p = null;
      try { w = r.el.contentWindow; p = w.location.pathname; } catch (e) { return false; }
      if (p !== path) return false;
      var patched = false; try { patched = !!(w.Storage && w.Storage.prototype.__mtGuard) && r.doc === w.document; } catch (e) {}
      return !patched || now() - r.docAt < 3000;
    });
  }
  /* .mt-stage-wait covers the stage until the tool's page has painted (its own loading UI then shows) or it is ready */
  function progress() {
    var p = $("mt-stage-wait"); if (!p) return;
    var rec = active && R[active], on = false;
    if (rec && rec.state === "loading") {
      var painted = false; try { painted = !!rec.doc && rec.doc.readyState === "complete"; } catch (e) {}
      on = !painted;
    }
    p.hidden = !on;
    if (on) $("mt-stage-wait-text").textContent = "Opening " + rec.d.name;
  }
  /* .mt-stage-note: a jump into a tool that could not be confirmed, with the ways out: back to the page it came from
     (the main button, when there is one), stay in the tool, and only then the standalone tool in a new tab */
  function note(text, href, tool) {
    var n = $("mt-stage-note"); if (!n) return;
    if (!text) { n.hidden = true; return; }
    $("mt-stage-note-text").textContent = text;
    var bk = $("mt-stage-note-back"), on = !!(Ctx.back && Ctx.back.tool === tool);
    if (bk) { bk.hidden = !on; bk.textContent = on ? "Back to " + Ctx.back.label : ""; }
    var st = $("mt-stage-note-stay"); if (st) { st.textContent = "Stay in " + (DRV.tool(tool) ? DRV.tool(tool).name : "the tool"); st.classList.toggle("mt-btn--primary", !on); }
    var a = $("mt-stage-note-newtab"); a.href = href || "#"; a.hidden = !href;
    if (href && DRV.tool(tool)) { a.title = "Open " + DRV.tool(tool).name + " on its own in a new browser tab"; }
    n.hidden = false;
  }
  function setRail(tool, st) { Rail.state(tool, st); }

  function status(tool) {
    var r = R[tool];
    if (!r) return {exists: false, mode: CFG.tools[tool] || "embed"};
    var cur = null, url = null; try { cur = r.w ? r.d.current(r.w, r) : null; } catch (e) {}
    try { url = r.w ? r.w.location.href : null; } catch (e) {}
    return {
      exists: true, mode: CFG.tools[tool], state: r.state, visible: active === tool && !r.hidden, frozen: r.frozen, authHold: r.authHold, switchHold: r.switchHold,
      docs: r.docs, sent: r.sent, held: Object.assign({}, r.held), leakCount: r.leakCount, leaks: r.leaks.slice(-10), blocked: r.blocked,
      meRescued: r.meRescued, recoveries: r.recoveries.length, busy: busy(r), url: url, current: cur, readyAt: r.readyAt, created: r.created
    };
  }

  return {
    open: open, show: show, hideAll: hideAll, destroy: destroy, destroyAll: destroyAll,
    active: function () { return active; }, status: status, records: function () { return R; },
    setAuthHold: setAuthHold, setSwitchHold: setSwitchHold, switchHeld: function () { return switchHold; }, busyTexts: busyTexts, authRestored: authRestored, tick: tick, ownRemoval: ownRemoval, reload: function (tool) { if (R[tool]) reloadRec(R[tool]); },
    current: function (tool) { var r = R[tool || active]; try { return r && r.w ? r.d.current(r.w, r) : null; } catch (e) { return null; } },
    _thaw: function (tool, on) { var r = R[tool]; if (r) { r.thaw = !!on; applyFrozen(r); } }   /* test hook: measure a hidden frame unfrozen */
  };
})();

/* the tool context in the top bar (tool mode only): name, how fresh its data is, Refresh, Open in new tab.
   The date is the framed tool's OWN data date, read by its driver (asOf) from what the tool loaded; when the driver
   cannot read one, no date is shown. The cross-tool index's dates are never shown here as if they were the tool's.
   fresh[tool].behind: the tool's data files moved since it loaded (showRec's stale check). */
var Ctx = {
  fresh: Object.create(null),
  seen: Object.create(null),   /* tool -> last asOf string rendered, so the 1 s tick re-renders only on a change */
  asOf: function (tool) {
    var r = Frames.records()[tool], d = DRV.tool(tool); if (!r || !r.w || !d || !d.asOf) return null;
    var a = null; try { a = d.asOf(r.w, r); } catch (e) {}
    if (!a || !/^\d{4}-\d{2}-\d{2}$/.test(a.date || "")) return null;
    var today = DRV.etDay(now()), age = Math.round((Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10)) - Date.UTC(+a.date.slice(0, 4), +a.date.slice(5, 7) - 1, +a.date.slice(8, 10))) / 864e5);
    return {date: a.date, long: a.label + " " + mdy(a.date), age: age, stale: d.cadence != null && age > d.cadence};
  },
  tick: function () {
    var tool = Frames.active(); if (!tool) return;
    var a = Ctx.asOf(tool), k = a ? a.long + "|" + a.stale : "";
    if (Ctx.seen[tool] !== k) { Ctx.seen[tool] = k; Ctx.render(); }
  },
  back: null,   /* {tool, label, route, scroll}: the page a tool was opened from (DESIGN.md section 4, .mt-ctx-back) */
  render: function () {
    var tool = Frames.active(), el = $("mt-top-ctx"); if (!el) return;
    el.hidden = !tool;
    if (!tool) return;
    var d = DRV.tool(tool), f = Ctx.fresh[tool] || {}, fr = $("mt-fresh"), a = Ctx.asOf(tool);
    var behind = !!f.behind, long = a ? a.long : "", state = a && a.stale && !behind ? a.age + " days old" : "";
    Ctx.seen[tool] = a ? a.long + "|" + a.stale : "";
    $("mt-fresh-tool").textContent = d.name;
    $("mt-fresh-long").textContent = long;
    $("mt-fresh-state").textContent = state;
    fr.classList.toggle("is-behind", behind);
    fr.classList.toggle("is-stale", !!state);
    fr.classList.toggle("is-bare", !long && !state);   /* the tool shows no date the driver can read: only its name */
    fr.title = [d.name + (long ? ": " + long + ", from " + d.name + "'s own data" : ""), state ? "Older than " + d.name + " is usually refreshed (" + d.cadence + " days)." : "",
      behind ? d.name + " has newer data than this page loaded." : ""].filter(Boolean).join(". ").replace(/\.\./g, ".");
    var rb = $("mt-ctx-refresh"), lab = rb && rb.querySelector(".mt-btn-label");
    if (lab) lab.textContent = behind ? "Load newer data" : "Refresh";
    if (rb) rb.title = "Reload " + d.name + (behind ? " with the newest data" : "");
    var nt = $("mt-ctx-newtab"), ntt = $("mt-ctx-newtab-text");
    if (ntt) ntt.textContent = "Open " + d.name + " on its own in a new browser tab";
    if (nt) nt.removeAttribute("title");
    var mo = $("mt-ctx-more"); if (mo) mo.title = "More for " + d.name;
    var bk = $("mt-ctx-back");
    if (bk) {
      var on = !!(Ctx.back && Ctx.back.tool === tool);
      bk.hidden = !on;
      if (on) {
        $("mt-ctx-back-text").textContent = Ctx.back.label;
        bk.title = "Back to " + Ctx.back.label + "  (Esc)";
        bk.setAttribute("href", Router.href(Ctx.back.route));
      }
    }
    Ctx.href();
  },
  setBack: function (tool, from) {
    Ctx.back = from && from.label && from.route ? {tool: tool, label: String(from.label), route: from.route, scroll: from.scroll || 0, anchor: from.anchor || null} : null;
    Ctx.render();
  },
  /* back to the page the tool was opened from: a step back through this tab's history when that is where it was (so the
     browser's own Back afterwards does not land in the tool again), else that page in place of this entry */
  goBack: function () {
    if (MT.motion) MT.motion.back();
    var b = Ctx.back; if (!b) return false;
    Ctx.back = null;
    MT.emit("back", b);
    Router.back(b.route);
    return true;
  },
  href: function () {
    var tool = Frames.active(), a = $("mt-ctx-newtab"); if (!tool || !a) return;
    var cur = Frames.current(tool), d = DRV.tool(tool);
    a.href = location.origin + d.url(cur && (cur.ref || cur.market || cur.slug || cur.view) ? cur : null);
  },
  set: function (tool, f) { Ctx.fresh[tool] = Object.assign({}, Ctx.fresh[tool] || {}, f || {}); if (Frames.active() === tool) Ctx.render(); }
};

MT.frames = {
  asOf: function (tool) { return Ctx.asOf(tool); },
  /* opt.from = {label, route, scroll}: the native page this jump came from, shown as the back link in the tool bar */
  open: function (tool, target, opt) {
    opt = opt || {};
    var t = tool; if (!t && target && target.ref) { var pr = DRV.parseRef(target.ref); if (pr) t = pr.tool; }
    Ctx.setBack(t, opt.from || null);
    return Frames.open(tool, target, opt);
  },
  back: function () { return Ctx.goBack(); },
  active: Frames.active,
  show: function (tool, opt) { return Frames.show(tool, opt); },
  hideAll: Frames.hideAll,
  status: Frames.status,
  current: Frames.current,
  reload: Frames.reload,
  close: Frames.destroy,
  _thaw: Frames._thaw
};

/* ============================================================================================ KEYS */
var Keys = {
  /* Ctrl/Cmd+K: search. Alt+1..7: the numbered rail items (MarketIQ and MAMF Deals ignore altKey, Q:3933, M:2259). */
  chord: function (e) {
    var k = String(e.key || "").toLowerCase();
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && k === "k") return "search";
    if (e.altKey && !e.ctrlKey && !e.metaKey && /^Digit[1-7]$/.test(e.code || "")) return "go:" + e.code.slice(5);
    return null;
  },
  /* installed in the capture phase on every frame window, so it runs before the tools' own document listeners
     (MarketIQ takes Ctrl/Cmd+K itself, Q:3933-3938) */
  capture: function (e) {
    var c = Keys.chord(e); if (!c) return;
    e.preventDefault(); e.stopImmediatePropagation();
    Keys.run(c);
  },
  /* the shell's own window: the same chords, plus "/" (search) and "?" (shortcuts) when not typing. Inside a tool,
     "/" belongs to the tool (MarketIQ Q:3933, MAMF Deals M:2258), so those two are not forwarded. */
  shell: function (e) {
    if (confirmOpen) return;   /* the open question owns the keyboard (Esc = the safe answer) */
    var c = Keys.chord(e);
    if (!c && !e.ctrlKey && !e.metaKey && !e.altKey) {
      var a = document.activeElement, typing = a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable);
      if (!typing && e.key === "/") c = "search";
      else if (!typing && e.key === "?") c = "keys";
    }
    if (c) { e.preventDefault(); e.stopImmediatePropagation(); Keys.run(c); return; }
    if (e.key === "Escape") {
      var menuOpen = ($("mt-user-menu") && !$("mt-user-menu").hidden) || ($("mt-ctx-menu") && !$("mt-ctx-menu").hidden), sheet = !!$("mt-keys-sheet");
      toggleUserMenu(false); ctxMenu(false); Keys.closeSheet();
      /* tool mode: Esc in the Terminal's own top bar returns to the page the tool was opened from */
      var ae = document.activeElement;
      if (!menuOpen && !sheet && Frames.active() && Ctx.back && !gateMode &&
          (!ae || ae === document.body || ($("mt-top").contains(ae) && !(ae.id === "mt-q" && ae.value)))) { e.preventDefault(); Ctx.goBack(); }
    }
  },
  run: function (c) {
    if (confirmOpen) return;
    if (c === "search") { openSearch(); return; }
    if (c === "keys") { Keys.sheet(); return; }
    var n = c.slice(3), el = document.querySelector('#mt-rail [data-key="' + n + '"]');
    if (el && !el.hidden) Rail.activate(el);
  },
  /* Help: what each tool holds, how to read the pages, then the shortcuts (.mt-dialog-backdrop > .mt-dialog > .mt-keys).
     app.js may add rows: MT.keys.extra = [[what, key...]]; "or" and "then" print as words; a row named like one of
     the shell's rows joins it ("Today  Alt 1 or G then T"). */
  sheet: function (opt) {
    if ($("mt-keys-sheet")) return;
    opt = opt || {};
    var rows = [["Search", "Ctrl K"], ["Search (outside a tool)", "/"], [Views.has("today") ? "Today" : "Home", "Alt 1"]];
    DRV.order.forEach(function (k, i) { rows.push([DRV.tools[k].name, "Alt " + (i + 2)]); });
    (MT.keys.extra || []).forEach(function (x) {
      var same = rows.filter(function (r) { return r[0] === x[0]; })[0];
      if (same) { var ks = x.slice(1); if (ks[0] !== "or") ks.unshift("or"); Array.prototype.push.apply(same, ks); } else rows.push(x.slice());
    });
    rows = rows.concat([["Help and these shortcuts", "?"], ["Close", "Esc"]]);
    var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return {"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"}[c]; }); };
    var key = function (k) { return k === "or" || k === "then" ? '<span class="mt-keys-word">' + k + "</span>" : '<kbd class="mt-kbd">' + esc(k) + "</kbd>"; };
    /* each tool named in its own colour with its icon (site/color.css), as everywhere else in the Terminal */
    var tools = DRV.order.map(function (k) { return '<dt><span class="mt-tool-name" data-tool="' + esc(k) + '">' + esc(DRV.tools[k].name) + "</span></dt><dd>" + esc(DRV.tools[k].blurb || "") + "</dd>"; }).join("");
    var help = opt.keysOnly ? "" :
      '<h3 class="mt-dialog-sub">The five tools</h3><dl class="mt-help-tools">' + tools + "</dl>" +
      '<h3 class="mt-dialog-sub">Reading the pages</h3><ul class="mt-help-list">' +
      "<li>Search finds a building, owner, lender, broker, listing, sale or TOPA filing in all five tools at once.</li>" +
      "<li>A building page shows each fact from the one tool that owns it, with that tool’s date. An amber date is older than the tool is usually refreshed.</li>" +
      "<li>“Not reported” means the tool has no value for it. It is not zero.</li>" +
      "<li>Unit counts differ between tools because each counts something different (a parcel, a complex, a filing). They are never added up.</li>" +
      "<li>“Possibly related” records are nearby or similar, never merged. Open them to check.</li>" +
      "<li>Each colour is one tool, everywhere: the rail, a section’s band, a fact’s icon, a source’s name and its “Open in” button. The Terminal’s own sections (Who to call, In other tools) are grey.</li>" +
      "<li>“Open in LoanID” (and each tool’s button) opens that very record in the tool, here in the Terminal; the bar above the tool leads back. “Open property in LoanID” lands on the property that lists the item.</li>" +
      "<li>A figure looks wrong? Open the record in its tool and correct it there; the Terminal shows the change after its next update (every 30 minutes on weekdays).</li></ul>";
    var bd = document.createElement("div"); bd.className = "mt-dialog-backdrop"; bd.id = "mt-keys-sheet";
    bd.innerHTML = '<div class="mt-dialog mt-dialog--help" role="dialog" aria-modal="true" aria-labelledby="mt-keys-title"><div class="mt-dialog-head"><h2 class="mt-dialog-title" id="mt-keys-title">' + (opt.keysOnly ? "Keyboard shortcuts" : "Help") + "</h2>" +
      '<button class="mt-btn mt-btn--quiet mt-btn--icon mt-btn--sm" type="button" aria-label="Close"><span class="mt-ico mt-ico--16 mt-ico-close" aria-hidden="true"></span></button></div>' + help +
      (opt.keysOnly ? "" : '<h3 class="mt-dialog-sub" id="mt-keys-h">Keyboard shortcuts</h3>') + '<dl class="mt-keys">' +
      rows.map(function (r) { return "<dt>" + esc(r[0]) + "</dt><dd>" + r.slice(1).map(key).join("") + "</dd>"; }).join("") + "</dl></div>";
    Keys.opener = document.activeElement;
    bd.addEventListener("click", function (e) { if (e.target === bd || e.target.closest("button")) Keys.closeSheet(); });
    document.body.appendChild(bd);
    var b = bd.querySelector("button"); if (b) b.focus();
  },
  closeSheet: function () {
    var s = $("mt-keys-sheet"); if (!s) return;
    s.remove(); if (MT.motion) MT.motion.scrim();
    /* back where it was opened from, but not left highlighted on the rail */
    var o = Keys.opener; Keys.opener = null;
    if (o && o.closest && o.closest("#mt-rail")) o.blur();
    else if (o && o.focus && document.contains(o)) o.focus();
  }
};
MT.keys = {run: Keys.run, extra: []};

function openSearch() {
  if (gateMode) return;
  var q = $("mt-q"); if (q) { q.focus(); q.select(); }
  MT.emit("search", {type: "focus"});
}
function closeSearch() {
  var q = $("mt-q"); if (q && document.activeElement === q) q.blur();
}

/* ============================================================================================ VIEWS */
var Views = (function () {
  var V = Object.create(null), cur = null;   /* no prototype: ?v=__proto__ is not a view (browser review finding 5) */
  function has(n) { return typeof n === "string" && own(V, n); }
  function section(name) {
    var host = $("mt-view"), el = host.querySelector('[data-view="' + name + '"]');
    if (!el) { el = document.createElement("section"); el.className = "mt-pane"; el.dataset.view = name; el.hidden = true; host.appendChild(el); }
    return el;
  }
  function register(name, impl) {
    if (!/^[a-z]{1,20}$/.test(String(name))) throw new Error("bad view name");
    V[name] = {impl: impl, el: null, mounted: false};
    if (typeof Rail !== "undefined" && Rail) Rail.refresh();
    /* the route asked for this view before app.js registered it; or the route asked for nothing and the built-in
       home was drawn because Today was not registered yet (then Today takes over: 2026-12-11, the first refresh
       after signing in could stay on the bare home table) */
    var rv = booted ? Router.current().v : null;
    if (booted && Frames.active() === null && (rv === name || (name === "today" && !rv && cur === "home"))) show(name, Router.current());
    return impl;
  }
  function show(name, params) {
    if (!has(name)) name = defaultView();
    if (Frames.active()) Frames.hideAll();
    var v = V[name], same = cur === name;
    if (cur && cur !== name && has(cur) && V[cur].el) { before(cur); V[cur].el.hidden = true; try { V[cur].impl.hide && V[cur].impl.hide(); } catch (e) { console.error(e); } }
    if (!v.el) v.el = section(name);
    if (!v.mounted) { v.mounted = true; try { v.impl.mount && v.impl.mount(v.el); } catch (e) { console.error(e); } }
    $("mt-view").hidden = false;
    v.el.hidden = false;
    cur = name;
    if (MT.motion) MT.motion.page(v.el, name, same);   /* before the page draws itself: a drawn one says so (motion.content) */
    try { v.impl.show && v.impl.show(params || {}); } catch (e) { console.error(e); }
    Rail.mark({view: name});
    document.body.classList.add("mt-mode-view"); document.body.classList.remove("mt-mode-tool");
    document.body.dataset.view = name;
    MT.emit("view", {name: name, params: params});
  }
  /* "beforeview": the page is about to be hidden; its scroll position is still there to read (app.js keeps it for Back) */
  function before(name) { var host = $("mt-view"); if (host && !host.hidden) MT.emit("beforeview", {from: name, scroll: host.scrollTop}); }
  function hideCurrent() {
    if (cur && has(cur) && V[cur].el) { before(cur); V[cur].el.hidden = true; try { V[cur].impl.hide && V[cur].impl.hide(); } catch (e) { console.error(e); } }
    cur = null;
    delete document.body.dataset.view;
    var host = $("mt-view"); if (host) host.hidden = true;
  }
  function defaultView() { return has("today") ? "today" : "home"; }
  /* sign-out: every page's DOM goes (nothing of the last person stays behind the gate); pages mount again when shown */
  function resetAll() {
    if (cur && has(cur)) { try { V[cur].impl.hide && V[cur].impl.hide(); } catch (e) { console.error(e); } }
    cur = null;
    Object.keys(V).forEach(function (k) { V[k].el = null; V[k].mounted = false; });
    var host = $("mt-view"); if (host) { host.textContent = ""; host.hidden = true; host.scrollTop = 0; }
    delete document.body.dataset.view;
  }
  return {register: register, show: show, hideCurrent: hideCurrent, resetAll: resetAll, active: function () { return cur; }, has: has, defaultView: defaultView};
})();
MT.views = {register: Views.register, show: function (name, params) { Router.go(Object.assign({v: name}, params || {})); }, active: Views.active, has: Views.has};

/* built-in home, used until app.js registers "today": the five tools, plainly */
Views.register("home", {
  mount: function (el) {
    var h = '<div class="mt-page mt-page--narrow"><div class="mt-page-head"><div class="mt-page-head-main"><h1 class="mt-h1">MAMF Terminal</h1>' +
      '<p class="mt-page-sub">Open a tool. Each one keeps its place while you move between them.</p></div></div>' +
      '<div class="mt-table-wrap"><table class="mt-table"><thead><tr><th>Tool</th><th>What it holds</th><th class="is-num">Shortcut</th></tr></thead><tbody>';
    DRV.order.forEach(function (k, i) {
      var d = DRV.tool(k);
      h += '<tr class="is-link" data-tool="' + k + '"><td><a href="?v=tool&amp;t=' + k + '" data-tool="' + k + '">' + d.name + "</a></td><td>" + d.blurb + '</td><td class="is-num"><kbd class="mt-kbd">Alt ' + (i + 2) + "</kbd></td></tr>";
    });
    el.innerHTML = h + "</tbody></table></div></div>";
    el.addEventListener("click", function (e) {
      var a = e.target.closest("[data-tool]"); if (!a || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault(); MT.frames.open(a.dataset.tool);
    });
  },
  show: function () {}, hide: function () {}
});

/* ============================================================================================ ROUTER */
var Router = (function () {
  var KEYS = ["v", "t", "r", "q", "p", "preset"], KNOWN = ["today", "search", "rec", "near", "watch", "home"];
  /* every route value is allow-listed (browser review finding 5): v a view (or "tool"), t one of the five tools (or a
     one-letter search group), r a ref the drivers can parse, q plain text. Anything else is dropped. */
  function clean(o) {
    o = o || {};
    var out = {}, v = typeof o.v === "string" ? o.v : "";
    if (v === "tool" || Views.has(v) || KNOWN.indexOf(v) >= 0) out.v = v;
    if (typeof o.t === "string" && (out.v === "tool" ? !!DRV.tool(o.t) : out.v === "search" && /^[a-z]$/.test(o.t))) out.t = o.t;
    if (typeof o.r === "string" && o.r.length <= 300 && DRV.parseRef(o.r)) out.r = o.r;
    if (typeof o.q === "string" && o.q) out.q = o.q.slice(0, 200);
    /* p: the person a people search opened the record for (a contact card number and a short check of the name, never the
       name itself); preset: the watchlist's view */
    if (typeof o.p === "string" && out.v === "rec" && /^\d{1,7}\.[0-9a-f]{4}$/.test(o.p)) out.p = o.p;
    if (typeof o.preset === "string" && out.v === "watch" && /^(changed|mat|topa)$/.test(o.preset)) out.preset = o.preset;
    return out;
  }
  function parse(search) {
    var p = new URLSearchParams(search || ""), o = {};
    KEYS.forEach(function (k) { var v = p.get(k); if (v) o[k] = v; });
    return clean(o);
  }
  function str(rt) {
    var p = new URLSearchParams();
    KEYS.forEach(function (k) { if (rt[k]) p.set(k, rt[k]); });
    var s = p.toString();
    return location.pathname + (s ? "?" + s : "");
  }
  function current() { return parse(location.search); }
  function same(a, b) { return KEYS.every(function (k) { return (a[k] || "") === (b[k] || ""); }); }
  /* this tab's own history entries, by position (history.state.i), so "back to the page I came from" can step back
     through the browser history instead of adding an entry (links.md 12c). Lost on reload; then a back link replaces. */
  /* lens[i] = history.length right after entry i was made: a frame that pushed entries of its own (MAMF Deals' hash
     routes) makes the joint history longer than our own count, and then a step back would land inside that frame, so
     the back link replaces instead */
  var stack = [], lens = [];
  function idx() { var s = history.state; return s && typeof s.i === "number" ? s.i : 0; }
  function setEntry(how, rt) {
    var i = how === "push" ? idx() + 1 : idx(), u = str(rt);
    if (how === "push") { stack.length = i; lens.length = i; history.pushState({mt: 1, i: i}, "", u); lens[i] = history.length; }
    else { history.replaceState({mt: 1, i: i}, "", u); if (lens[i] == null) lens[i] = history.length; }
    stack[i] = u;
  }
  /* before leaving a tool, write what it shows now into the current entry, so Back returns to it */
  function remember() {
    var c = current(), tool = Frames.active();
    if (c.v !== "tool" || !tool || c.t !== tool) return;
    var cur = Frames.current(tool), r = cur && cur.ref ? cur.ref : "";
    if ((c.r || "") !== r) { c.r = r; setEntry("replace", c); }
  }
  function push(rt, opt) {
    opt = opt || {};
    if (same(rt, current())) return false;
    if (opt.replace) setEntry("replace", rt);
    else { remember(); setEntry("push", rt); }
    MT.emit("route", rt);
    return true;
  }
  /* back to `rt` without a new entry: when an earlier entry of this tab is exactly that page and every entry after it is
     a tool, step back to it (the browser's Back then goes where it would have before); else replace this entry with it */
  function back(rt) {
    rt = clean(rt);
    var want = str(rt), i = idx();
    var exact = history.length < 50 && lens[i] === history.length;   /* nothing after this entry, and the browser still counts every entry */
    for (var j = i - 1; exact && j >= 0; j--) {
      if (lens[j + 1] == null || lens[j] == null || lens[j + 1] - lens[j] !== 1) break;   /* a frame's own entry in between */
      if (stack[j] === want) { var between = stack.slice(j + 1, i + 1); if (between.every(function (u) { return u && parse(u.split("?")[1] || "").v === "tool"; })) { history.go(j - i); return Promise.resolve({ok: true, how: "history"}); } break; }
      if (!stack[j]) break;
    }
    push(rt, {replace: true});
    return apply(rt);
  }
  function pushTool(tool, t) { push({v: "tool", t: tool, r: t && t.ref ? t.ref : ""}); }
  function apply(rt, opt) {
    opt = opt || {};
    if (rt.v === "tool" && DRV.tool(rt.t)) {
      var pr = rt.r ? DRV.parseRef(rt.r) : null;
      return Frames.open(rt.t, pr && pr.tool === rt.t ? pr.target : null, {history: false});
    }
    Views.show(Views.has(rt.v) ? rt.v : Views.defaultView(), rt);
    return Promise.resolve({ok: true, how: "view"});
  }
  function go(rt, opt) {
    opt = opt || {};
    rt = clean(rt);
    push(rt, opt);
    return apply(rt, opt);
  }
  window.addEventListener("popstate", function () {
    if (A.state !== "signed-in") return;
    apply(current(), {fromPop: true});
  });
  return {parse: parse, clean: clean, href: str, current: current, go: go, push: push, pushTool: pushTool, apply: apply, back: back,
    boot: function (rt) { setEntry("replace", rt); }, _stack: function () { return {i: idx(), stack: stack.slice()}; }};
})();
MT.router = {
  go: function (rt, opt) { return Router.go(rt, opt); },
  current: Router.current,
  href: Router.href,
  parse: Router.parse,
  on: function (fn) { return MT.on("route", fn); }
};

/* ============================================================================================ RAIL */
var Rail = {
  items: function () { return Array.prototype.slice.call(document.querySelectorAll("#mt-rail [data-tool], #mt-rail [data-view]")); },
  activate: function (el) {
    if (el.dataset.tool) MT.frames.open(el.dataset.tool);
    else if (el.dataset.view) Router.go({v: el.dataset.view === "today" && !Views.has("today") ? "home" : el.dataset.view});
  },
  mark: function (o) {
    Rail.items().forEach(function (el) {
      var on = o.tool ? el.dataset.tool === o.tool : !!el.dataset.view && (el.dataset.view === o.view || (o.view === "home" && el.dataset.view === "today"));
      if (on) el.setAttribute("aria-current", "page"); else el.removeAttribute("aria-current");
      el.classList.toggle("is-active", on);
    });
    if (MT.motion) MT.motion.rail();
  },
  state: function (tool, st) {
    var el = document.querySelector('#mt-rail [data-tool="' + tool + '"]'); if (el) el.dataset.state = st;
  },
  refresh: function () {
    Rail.items().forEach(function (el) {
      var v = el.dataset.view;
      if (v && v !== "today") el.hidden = !Views.has(v);
      if (v === "today") { var l = el.querySelector(".mt-rail-label"); var name = Views.has("today") ? "Today" : "Home"; if (l) l.textContent = name; el.title = name + "  (Alt 1)"; }
      var tool = el.dataset.tool;
      if (tool) { var m = CFG.tools[tool]; el.hidden = m === "off"; if (m === "newtab") el.dataset.state = "newtab"; }
    });
  },
  wire: function () {
    var rail = $("mt-rail"); if (!rail) return;
    rail.addEventListener("click", function (e) {
      var el = e.target.closest("[data-tool], [data-view], [data-action]"); if (!el) return;
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;   /* let the browser open a new tab */
      e.preventDefault();
      if (el.dataset.action === "search") openSearch();
      else if (el.dataset.action === "keys") Keys.sheet();
      else Rail.activate(el);
    });
  }
};

/* ============================================================================================ PRESENCE */
/* {site:"terminal"} only while no tool frame is visible (each visible tool reports itself); same rules as the tools:
   visible page, input in the last 5 min, about once a minute, a token not already refused. */
var Presence = {
  lastInput: now(), lastSent: 0,
  wire: function () {
    ["pointermove", "pointerdown", "keydown", "wheel", "touchstart", "scroll"].forEach(function (t) {
      window.addEventListener(t, function () { Presence.lastInput = now(); }, {passive: true, capture: true});
    });
    document.addEventListener("visibilitychange", function () { Presence.check(); });
  },
  check: function () {
    if (document.visibilityState !== "visible" || Frames.active() || A.state !== "signed-in" || A.phase === "expired") return;
    var t = now();
    if (t - Presence.lastInput > IDLE || t - Presence.lastSent < 55000) return;
    var tok = A.token; if (!tok || tok === A.refusedPresence) return;
    Presence.lastSent = t;
    fetch(API + "/presence", {method: "POST", keepalive: true, headers: {Authorization: "Bearer " + tok, "Content-Type": "application/json"}, body: JSON.stringify({site: "terminal"})})
      .then(function (r) { if (r.status === 401) A.refusedPresence = tok; }).catch(function () {});
  }
};

/* ============================================================================================ BOOT */
var booted = false, tickN = 0;
function ticker() {
  tickN++;
  setPhase(false);
  if ($("mt-renew") && !$("mt-renew").hidden) renewTitle();
  Frames.tick();
  if (tickN % 15 === 0) Presence.check();
  if (A.state === "offline-wait" && tickN % 5 === 0) bootAuth();
}

/* #auth=<token> from the Worker is taken only with the one-time nonce this tab saved before it went to sign in
   (?mtn=, sessionStorage). Anything else (a link someone sent, an old bookmark) is dropped unread. Both are removed
   from the address bar at once. The token is not stored here: bootAuth() checks it against the session already on
   this browser first. */
var hashTok = null, hashNote = "";
function captureHashToken() {
  var m = /[#&]auth=([^&]+)/.exec(location.hash || "");
  var q = new URLSearchParams(location.search), n = q.get("mtn");
  if (n !== null) q.delete("mtn");
  if (m || n !== null) { try { var qs = q.toString(); history.replaceState(null, "", location.pathname + (qs ? "?" + qs : "")); } catch (e) {} }
  if (!m) return false;
  var want = null; try { want = JSON.parse(sessionStorage.getItem(NONCE_KEY) || "null"); } catch (e) {}
  try { sessionStorage.removeItem(NONCE_KEY); } catch (e) {}
  var t = null; try { t = decodeURIComponent(m[1]); } catch (e) {}
  if (t && want && want.n && n === want.n && now() - (want.at || 0) < NONCE_TTL) { hashTok = t; return true; }
  hashNote = "A sign-in link that was not started from this tab was ignored.";
  return false;
}

var bootGo = null;
function bootAuth() {
  var t = tokenGet(), ht = hashTok;
  hashTok = null;
  if (ht && ht !== t) return bootWithHash(ht, t);
  if (!t) { A.state = "signed-out"; document.body.classList.add("mt-signed-out"); showGate("signin", hashNote, true); hashNote = ""; return Promise.resolve(); }
  A.state = A.state === "signed-in" ? "signed-in" : "checking";
  gateShowT = setTimeout(function () { if (A.state === "checking") showGate("checking"); }, 400);
  var ep = A.epoch, start = now();
  return meRetry(t, 3).then(function (r) {
    if (ep !== A.epoch) return;   /* N1 */
    /* S1: the stored token was removed or replaced, or someone signed out, while this /me was in flight: its answer
       is about a session that is no longer this browser's. Never sign in with it (and never write it back). */
    var cur = tokenGet();
    if (A.state !== "signed-in" && (cur !== t || signedOutSince(start))) {
      if (cur && !signedOutSince(start)) return bootAuth();   /* replaced: check the token that is there now */
      if (r.status === "ok" && signedOutSince(start)) A.lastEmail = emailOf(r.me);   /* the same person signing in again is followed */
      A.state = "signed-out"; document.body.classList.add("mt-signed-out");
      showGate("signin", signedOutSince(start) ? "You signed out in another tab." : "", true);
      return;
    }
    if (r.status === "ok") { arrive(t, r.me, "boot"); if (hashNote) { MT.toast(hashNote); hashNote = ""; } }
    else if (r.status === "401") own401(t);
    else { A.state = "offline-wait"; showGate("offline"); }   /* network error: keep the token, try again */
  });
}
/* a sign-in this tab started came back: the same person (or nobody) here takes it; a different person than the one
   still signed in on this browser is asked about, never swapped in silently */
function bootWithHash(ht, old) {
  A.state = "checking";
  var ep = A.epoch, start = now();
  gateShowT = setTimeout(function () { if (A.state === "checking") showGate("checking"); }, 400);
  return meRetry(ht, 3).then(function (r) {
    if (ep !== A.epoch) return;   /* N1 */
    if (r.status !== "ok") { hashNote = "That sign-in did not complete."; return bootAuth(); }
    if (!old) { tokenPut(ht); adopt(ht, r.me, "hash"); return; }
    return meRetry(old, 2).then(function (o) {
      if (ep !== A.epoch) return;
      /* S1: the old session was removed or replaced while its /me was in flight: it is not asked about. The stored
         token now (if any) is the one this new sign-in is weighed against. */
      if (tokenGet() !== old) return bootWithHash(ht, tokenGet());
      if (o.status === "ok" && emailOf(o.me) !== emailOf(r.me)) { A.state = "signed-out"; askSwitch({t: ht, j: r.me}, {t: old, j: o.me}, "hash"); return; }
      tokenPut(ht); adopt(ht, r.me, "hash");
    });
  });
}

function wireChrome() {
  Rail.wire();
  Presence.wire();
  window.addEventListener("keydown", Keys.shell, true);
  window.addEventListener("storage", onStorage);
  /* the brand goes to the first page in place; its href ("./") reloaded the whole site, open tools included */
  var brand = document.querySelector(".mt-brand");
  if (brand) brand.addEventListener("click", function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || A.state !== "signed-in") return;
    e.preventDefault(); Router.go({v: Views.defaultView()});
  });
  /* a tab the browser restores from its back-forward cache missed every storage and broadcast event while it was
     frozen: re-check who is signed in before showing the last person's page (Ask review, 2026-12-11) */
  window.addEventListener("pageshow", function (e) {
    if (!e.persisted) return;
    var t = tokenGet();
    /* storage no longer holds this page's token (signed out, or someone else signed in): start over rather than
       show the last person's page while that is worked out; a fresh boot reads storage safely */
    if (t !== A.token) { location.reload(); return; }
    if (A.token) check({retry: false});
  });
  try {
    var bc = new BroadcastChannel(BC_NAME);
    bc.onmessage = function (e) { var d = e.data || {}; if (d.type === "token") takeHandoff(); else if (d.type === "signout") otherTabSignedOut(); };
    MT._bc = bc;
  } catch (e) {}
  var gb = $("mt-gate-btn"); if (gb) gb.addEventListener("click", gateClick);
  var ga = $("mt-gate-alt"); if (ga) ga.addEventListener("click", function () { if (gateMode === "switch") switchAlt(); });
  var on = function (id, ev, fn) { var el = $(id); if (el) el.addEventListener(ev, fn); };
  on("mt-user", "click", function (e) { e.stopPropagation(); toggleUserMenu(); });
  document.addEventListener("click", function (e) { if (!e.target.closest("#mt-user, #mt-user-menu")) toggleUserMenu(false); });
  on("mt-signout", "click", function () { toggleUserMenu(false); signOutAsk(); });
  on("mt-renew-menu", "click", function () { toggleUserMenu(false); renew(); });
  on("mt-keys-menu", "click", function () { toggleUserMenu(false); Keys.sheet({keysOnly: true}); });
  on("mt-renew-go", "click", function () { renew(); });
  on("mt-renew-later", "click", function () {
    renewLater = true; $("mt-renew").hidden = true;
    var ends = $("mt-user-ends"); if (ends) { ends.textContent = "Sign-in ends " + endsAt(); ends.hidden = false; }
  });
  /* Refresh reloads the tool: an unsaved form in it is asked about first, like any open over it */
  on("mt-ctx-refresh", "click", function () {
    var t = Frames.active(); if (!t) return;
    var st = Frames.status(t), d = DRV.tool(t), bt = null;
    try { bt = st.busy && d.busyText ? d.busyText(Frames.records()[t].w) : null; } catch (e) {}
    (st.busy ? MT.confirm({title: "Leave the unsaved form?", text: (bt || d.name + " has a form open that is not saved yet.") + " Reloading " + d.name + " closes it and what you typed is lost.", ok: "Discard and reload", cancel: "Keep editing", danger: true}) : Promise.resolve(true))
      .then(function (go) { if (go && Frames.active() === t) { Ctx.set(t, {behind: false}); Frames.reload(t); } });
  });
  on("mt-ctx-back", "click", function (e) { if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); Ctx.goBack(); });
  on("mt-ctx-newtab", "mouseenter", Ctx.href); on("mt-ctx-newtab", "focus", Ctx.href);
  on("mt-ctx-newtab", "click", function () { Ctx.href(); setTimeout(function () { ctxMenu(false); }, 0); });
  /* the tool bar's "More" menu: the explicit, secondary way to open the standalone tool in a new tab */
  on("mt-ctx-more", "click", function (e) { e.stopPropagation(); ctxMenu(); });
  on("mt-ctx-menu", "keydown", function (e) { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); ctxMenu(false); var b = $("mt-ctx-more"); if (b) b.focus(); } });
  document.addEventListener("click", function (e) { if (!e.target.closest("#mt-ctx-more, #mt-ctx-menu")) ctxMenu(false); });
  on("mt-stage-note-x", "click", function () { $("mt-stage-note").hidden = true; });
  on("mt-stage-note-stay", "click", function () { $("mt-stage-note").hidden = true; });
  on("mt-stage-note-back", "click", function () { $("mt-stage-note").hidden = true; Ctx.goBack(); });
  /* the search box belongs to app.js (the panel, results, keys). Without app.js, Enter says so plainly. */
  var q = $("mt-q"), clr = $("mt-search-clear");
  if (q) q.addEventListener("input", function () { if (clr) clr.hidden = !q.value; });
  if (clr) clr.addEventListener("click", function () { q.value = ""; clr.hidden = true; q.focus(); MT.emit("search", {type: "clear"}); });
  if (q) q.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && !q.value) { q.blur(); return; }
    if (e.key !== "Enter" || Views.has("search") || (bus.search && bus.search.length)) return;
    e.preventDefault();
    if (q.value.trim()) MT.toast("Search across the tools is not available yet. Open a tool from the left to search in it.");
  });
}

MT.boot = function () {
  if (booted) return MT.ready;
  booted = true;
  /* a renewal nonce or an unclaimed hand-off older than 30 minutes is dropped (it holds a token) */
  [RENEW_KEY, HANDOFF_KEY].forEach(function (k) { var v = lsJSON(k); if (v && !(now() - (v.at || 0) < NONCE_TTL)) lsPut(k, null); });
  captureHashToken();
  wireChrome();
  Rail.refresh();
  setInterval(ticker, 1000);
  var cfg = loadConfig().then(function () { Rail.refresh(); });
  MT.ready = new Promise(function (res) {
    bootGo = function () {
      cfg.then(function () {
        document.body.classList.remove("mt-booting");
        var rt = Router.current();
        Router.boot(rt);
        /* a tool opened while config.json was still loading already owns the route: applying it again would start a
           second open and supersede the first */
        if (!Frames.active()) Router.apply(rt);
        res(true);
        MT.emit("ready", {});
      });
    };
  });
  bootAuth();
  return MT.ready;
};

/* Boot once every deferred script has run (names.js, app.js, ask.js come after this file). Deferred scripts run with
   readyState "interactive", so testing for "loading" here always took the timer branch, and the timer could fire
   BEFORE app.js had been fetched and had registered its pages: with a session already stored, the first route was then
   drawn without them (found 2026-12-11 by the warm-reload test: 3 failures in 4 full runs). DOMContentLoaded fires
   after the last deferred script; "load" is the fallback if this file is ever added after that event; boot runs once. */
if (document.readyState === "complete") setTimeout(MT.boot, 0);
else { document.addEventListener("DOMContentLoaded", function () { MT.boot(); }); window.addEventListener("load", function () { MT.boot(); }); }
})();
