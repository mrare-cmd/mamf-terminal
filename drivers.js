/* MAMF Terminal: per-tool drivers.
 *
 * Everything the shell knows about the inside of a tool lives in this file: paths, deep-link formats, selectors,
 * global names, readiness tests and navigation recipes. Each item carries the tool file:line it depends on, so a
 * change in a tool is a one-place fix here. The shell (shell.js) never touches a tool's DOM or globals directly.
 *
 * Tool sources (read-only, never edited by the Terminal):
 *   LoanID      Current Stuff/HamptonRoads/site/index.html   (cited "L:<line>")
 *   Owner 360   Current Stuff/Owner360/site/index.html       (cited "O:<line>")
 *   TOPA        Current Stuff/TOPA/site/index.html           (cited "T:<line>")
 *   MarketIQ    Current Stuff/MarketIQ/site/index.html       (cited "Q:<line>")
 *   MAMF Deals  Current Stuff/MAMFDeals/site/app.js / index.html (cited "M:<line>" for app.js, "Mi:<line>" for index.html)
 *
 * Driver interface (all functions take the frame's contentWindow `w`; `rec` is the shell's frame record):
 *   id, name, path, blurb          identity and the tool's real path on the Pages origin
 *   url(t)                         deep link (path + query/hash) that boots the tool on target t
 *   css                            CSS injected into every tool document: SPEC decision 1's items, plus the tool's own
 *                                  sign-in gate (the shell owns sign-in; the TOPA/Owner 360/MarketIQ/LoanID gates are
 *                                  on screen from first paint until their /me answers, a sign-in flash in every boot)
 *   gateId                         id of that gate element (tests check it is never on screen)
 *   signIn / signOut / swallow     selectors the shell intercepts in a capture click listener
 *   gate(w)                        the tool's own sign-in gate is showing with its sign-in button
 *   error(w)                       the tool's boot failed and shows its own error screen
 *   ready(w)                       signed in and booted far enough to navigate
 *   selfTest(w)                    {ok, missing[]}: every global/selector the recipes below rely on exists
 *   current(w, rec)                what the tool shows now, as a target with .ref, or null
 *   same(w, t, rec)                the tool shows target t (READ BACK, never trusted from what was asked)
 *   open(w, t, ctx)                navigate in place; resolves {ok, how, note, reload}
 *   onDocument(w, d, rec)          called once per new tool document, as early as the shell sees it
 *   onShow(w, rec, ctx)            called after the frame is unfrozen and shown
 *   busy(w)                        user is mid-edit (never reload or evict then)
 *   stale(w, rec, ctx)             Promise<bool>: the data the frame loaded is older than the Worker's manifest
 *   parseLink(u)                   URL object on this tool -> target, for cross-tool link interception
 *   bootMs                         how long a cold boot may take before the shell gives up waiting
 *
 * Targets: {ref, market, id, addr, slug, view, kind, prop}. Refs (SPEC "Refs"):
 *   lid:<market>:<id>  o360:<ownerId>  o360p:<propId>  topa:<slug>/<id>  miq:l:<id>  miq:s:<id>  md:<id>
 */
(function () {
"use strict";

var PROD_ORIGIN = "https://mrare-cmd.github.io";
var TOKEN_KEY = "hap_session";   /* the shared session key every tool reads (L:1048, T:873, O:899, Q:1127, M:25) */

function $(w, id) { try { return w.document.getElementById(id); } catch (e) { return null; } }
function has(w, id, cls) { var el = $(w, id); return !!(el && el.classList.contains(cls)); }
function fn(w, name) { try { return typeof w[name] === "function"; } catch (e) { return false; } }
function ev(w, expr) { try { return w.eval(expr); } catch (e) { return undefined; } }   /* script-level `let`s are only reachable by eval */
function enc(s) { return encodeURIComponent(String(s)); }
function norm(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); }
function focusedInput(w) {
  try { var a = w.document.activeElement; return !!(a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable)); } catch (e) { return false; }
}
function missing(w, globals, ids) {
  var out = [];
  (globals || []).forEach(function (g) { var ok; try { ok = typeof w[g] !== "undefined"; } catch (e) { ok = false; } if (!ok) out.push(g); });
  (ids || []).forEach(function (id) { if (!$(w, id)) out.push("#" + id); });
  return out;
}
/* Tool gate used by TOPA, Owner 360 and MarketIQ (same code in each): #authGate loses .hidden/.gone while signed out
   (T:3731 showGate / T:39-40; O:3774 / O:37-38; Q:4017 / Q:37-38). The gate is also up for one round trip while /me is
   pending, so the shell only acts when this stays true for several seconds. */
function googleGate(w) {
  var g = $(w, "authGate");
  return !!(g && !g.classList.contains("hidden") && !g.classList.contains("gone"));
}

/* tools by id: no prototype, so a route value such as "__proto__" or "constructor" is never a tool */
var T = Object.create(null);

/* "YYYY-MM-DD" in America/New_York for a timestamp (ms or anything Date accepts), or null */
function etDay(v) {
  var d = v instanceof Date ? v : new Date(v);
  if (isNaN(d)) return null;
  try { return new Intl.DateTimeFormat("en-CA", {timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit"}).format(d); }
  catch (e) { return d.toISOString().slice(0, 10); }
}
/* a plain date "YYYY-MM-DD" stays as it is; a timestamp becomes its ET day */
function dayOf(v) { var s = String(v || ""); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : s ? etDay(s) : null; }

/* ============================================================================================ LoanID */
T.loanid = {
  id: "loanid", name: "LoanID", path: "/greysteel-hampton-roads/",
  blurb: "Loans, maturities and priority scores by market",
  markets: ["hampton", "dc", "montgomery", "princegeorges", "baltimore", "nova"],   /* L:3864-3874 REGIONS, L:4142 MK */
  bootMs: 90000,   /* DC cold load is ~14 s on a fast machine; the share poll itself gives up at 60 s (L:4262) */
  /* Deep link ?m=&p=&a= parsed once at boot (L:4252-4258), then lidEnter (L:4266) and arrive() (L:4270-4293).
     arrive() falls back to the FIRST record at the address when the id is missing (L:4275), which can be a different
     parcel at a shared address: the link carries the address only when there is no id, and the driver itself picks
     by address only when the id is absent and exactly one record has that address (select). */
  url: function (t) {
    if (!t || !t.market || this.markets.indexOf(t.market) < 0) return this.path;
    var id = t.id != null && t.id !== "";
    return this.path + "?m=" + enc(t.market) + (id ? "&p=" + enc(t.id) : "") + (!id && t.addr ? "&a=" + enc(t.addr) : "");
  },
  cadence: 7,
  /* the newest source date LoanID itself shows in its header (#srcAsOf, written by __renderSrcInfo L:3404-3405) */
  asOf: function (w) {
    var el = $(w, "srcAsOf"), s = el && (el.textContent || "").trim(); if (!s || !/\d{4}/.test(s)) return null;
    var d = new Date(s); if (isNaN(d)) return null;   /* the calendar day it prints, read back as printed */
    var p2 = function (n) { return (n < 10 ? "0" : "") + n; };
    return {date: d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate()), label: "Data as of"};
  },
  ref: function (t) { return t && t.market && t.id != null ? "lid:" + t.market + ":" + t.id : null; },
  /* only the sign-out (#signOutBtn, L:609) is hidden: the user menu stays, so "Usage & upload history" (#umUsage) is reachable. #lidShareBanner shows on every ?m= boot for 14 s (L:4286-4291). */
  css: "#authGate{display:none!important}#signOutBtn{display:none!important}#lidShareBanner{display:none!important}",
  gateId: "authGate",
  signIn: "#agBtn",        /* L:570, handler signIn() L:1957-1959 navigates the frame to /login */
  signOut: "#signOutBtn",  /* L:609, signOut() L:1961 deletes the shared token */
  swallow: "a.logo",       /* L:590 <a class="logo" href="#"> has no handler: a click pushes a dead "#" history entry */
  /* showGate (L:1953) un-hides #agBtn; while /me is pending the gate is up with the button hidden (L:566-574). */
  gate: function (w) { var g = $(w, "authGate"), b = $(w, "agBtn"); return !!(g && b && !g.classList.contains("hidden") && !g.classList.contains("gone") && !b.hidden); },
  error: function () { return false; },
  /* GS_USER is set on a good /me (L:2002); lidEnter is defined by the landing script (L:4034). */
  ready: function (w) { try { return !!w.GS_USER && fn(w, "lidEnter"); } catch (e) { return false; } },
  selfTest: function (w) {
    var m = missing(w, ["selectProperty", "closeDrawer", "lidEnter", "GS_USER"], ["detailDrawer", "backToMarkets", "landing", "authGate"]);
    if (ev(w, "typeof allData") !== "object") m.push("allData");        /* L:798 let allData */
    if (ev(w, "typeof selectedId") === "undefined") m.push("selectedId"); /* L:798 let selectedId */
    return {ok: !m.length, missing: m};
  },
  /* The market that is fully loaded. GS_REGION is set at entry (L:1034, L:3961), lid:loaded fires after the join
     (L:1759; our own listener, installed in onDocument, records it as __mtLid because __lidLoaded is only set on
     share-link boots, L:4268). `entering` is on body during the entry animation (L:3958). allData is emptied when
     the market is left (clearMarketData, wrapped at L:4216). */
  loaded: function (w) {
    try {
      var m = w.GS_REGION;
      if (!m || w.__mtLid !== m) return null;
      if (w.document.body.classList.contains("entering")) return null;
      return ev(w, "allData.length") > 0 ? m : null;
    } catch (e) { return null; }
  },
  landing: function (w) { var l = $(w, "landing"); return !!(l && l.style.display !== "none"); },   /* L:4008 hides, L:4046 shows */
  drawerOpen: function (w) { return has(w, "detailDrawer", "open"); },   /* L:795, closeDrawer L:2478 */
  selected: function (w) {
    var id = ev(w, "selectedId"); if (id == null) return null;
    var p = null; try { p = w.eval("allData").find(function (x) { return String(x.id) === String(id); }) || null; } catch (e) {}
    return {id: String(id), p: p};
  },
  addrOf: function (p) { return p ? (p.address_line_1 || p.address || (p._trepp && p._trepp.address) || "") : ""; },   /* same fields as openDrawer L:2307 */
  current: function (w) {
    var m = this.loaded(w); if (!m) return null;
    var t = {market: m};
    if (this.drawerOpen(w)) { var s = this.selected(w); if (s) { t.id = s.id; t.addr = this.addrOf(s.p); } }
    t.ref = this.ref(t);
    return t;
  },
  /* every record of the loaded market at this address (its own address or LoanID's building name for it) */
  atAddr: function (w, addr) {
    var want = norm(addr), self = this; if (!want) return [];
    try { return w.eval("allData").filter(function (x) { return norm(self.addrOf(x)) === want || norm(w.bldgName && w.bldgName(x)) === want; }); } catch (e) { return []; }
  },
  hasId: function (w, id) { try { var s = String(id); return w.eval("allData").some(function (x) { return String(x.id) === s; }); } catch (e) { return false; } },
  /* how the drawer shows target t: "id" (exact id), "address" (the id is not in this data and exactly one record has
     the address; pseudo ids trepp_/costar_/yardi_ drift between builds), or null. When the id exists, only the id counts;
     several records at one address are never guessed between. */
  matchHow: function (w, t) {
    if (!t || !t.market || this.loaded(w) !== t.market) return null;
    if (t.id == null && !t.addr) return "market";
    if (!this.drawerOpen(w)) return null;
    var s = this.selected(w); if (!s) return null;
    if (t.id != null && String(s.id) === String(t.id)) return "id";
    if (t.id != null && this.hasId(w, t.id)) return null;
    if (!t.addr) return null;
    var at = this.atAddr(w, t.addr);
    return at.length === 1 && String(at[0].id) === String(s.id) ? "address" : null;
  },
  same: function (w, t) {
    if (!t || !t.market) return this.ready(w);
    return !!this.matchHow(w, t);
  },
  /* select inside the loaded market: selectProperty(id) (L:2295, URL-syncing wrapper L:4211-4214) flies the map
     BEFORE opening the drawer (L:2303-2304) and that throws on a 0x0 map, so the shell only calls this on a visible
     frame. Returns {ok, how, note}: the exact id when it exists; the address only when the id is absent and exactly
     one record has it; several records at that address is a failure, never a guess. */
  select: function (w, t) {
    var p = null, how = "id";
    if (t.id != null && this.hasId(w, t.id)) {
      try { var id = String(t.id); p = w.eval("allData").find(function (x) { return String(x.id) === id; }) || null; } catch (e) {}
    } else if (t.addr) {
      var at = this.atAddr(w, t.addr);
      if (at.length > 1) return {ok: false, note: at.length + " LoanID records share the address " + t.addr + " and the record's own id is not in this data, so LoanID was not opened on any of them"};
      p = at[0] || null; how = "address";
    }
    if (!p) return {ok: false, note: "That property is not in LoanID's " + t.market + " data"};
    try { w.selectProperty(String(p.id)); } catch (e) {}
    return {ok: true, how: how};
  },
  open: async function (w, t, ctx) {
    var self = this;
    if (!t || !t.market) return {ok: true, how: "shown"};
    if (this.markets.indexOf(t.market) < 0) return {ok: false, how: "failed", note: "Unknown LoanID market " + t.market};
    /* never switch while a market load is in flight: loadData() has no generation guard (L:1131-1138) */
    if (w.GS_REGION && !this.loaded(w)) await ctx.wait(function () { return !w.GS_REGION || self.loaded(w); }, 60000);
    if (this.loaded(w) !== t.market) {
      if (this.loaded(w)) {
        /* another market is loaded: back to the market list (#backToMarkets -> showLanding, L:4093, L:4035) */
        w.__mtLid = null;
        var b = $(w, "backToMarkets"); if (b) b.click();
        if (!(await ctx.wait(function () { return self.landing(w) && !w.GS_REGION; }, 5000))) return {ok: false, how: "failed", reload: true, note: "LoanID did not return to the market list"};
        await ctx.sleep(120);
      }
      if (!this.landing(w)) return {ok: false, how: "failed", reload: true, note: "LoanID is not on its market list"};
      /* lidEnter works only from the landing screen (enter() returns early once entered, L:3927-3928) */
      try { w.lidEnter(t.market); } catch (e) { return {ok: false, how: "failed", reload: true, note: "lidEnter threw: " + e.message}; }
      if (!(await ctx.wait(function () { return self.loaded(w) === t.market; }, this.bootMs))) return {ok: false, how: "failed", reload: true, note: "LoanID did not finish loading " + t.market};
    }
    if (t.id == null && !t.addr) return {ok: true, how: "inplace"};
    if (this.same(w, t)) return {ok: true, how: "inplace"};
    var sel = this.select(w, t);
    if (!sel.ok) {
      /* never leave a drawer open on a record that is not the one asked for (a shared link's own address guess) */
      try { if (this.drawerOpen(w)) w.closeDrawer(); } catch (e) {}
      return {ok: false, how: "failed", note: sel.note};
    }
    var ok = await ctx.wait(function () { return self.same(w, t); }, 4000);
    return ok ? {ok: true, how: "inplace"} : {ok: false, how: "failed", note: "LoanID did not open the property drawer"};
  },
  /* something of the tool's own that Esc closes (a filter popover, closePops L:3806-3841) or a field being typed in, or
     the upload modal: Esc then belongs to the tool. LoanID's Esc never closes the property drawer, so an open drawer
     does not count: Esc there goes back to the page LoanID was opened from. */
  overlay: function (w) { try { if (w.document.querySelector("#filterBar .fp.open")) return true; } catch (e) {} return this.busy(w); },
  onDocument: function (w) {
    /* our own readiness signal (see loaded()) */
    w.addEventListener("lid:loaded", function () { try { w.__mtLid = w.GS_REGION; } catch (e) {} });
    /* a manual "Switch market" click empties allData; forget the loaded marker right away */
    w.addEventListener("click", function (e) { try { if (e.target.closest && e.target.closest("#backToMarkets")) w.__mtLid = null; } catch (x) {} }, true);
  },
  onShow: function (w) { try { if (w.map && w.map.invalidateSize) w.map.invalidateSize(); } catch (e) {} },   /* window.map, L:2145 */
  /* upload modal (L:3112-3142 #upModalOverlay), or typing in a field */
  busy: function (w) { var u = $(w, "upModalOverlay"); return focusedInput(w) || !!(u && u.offsetParent !== null); },
  /* LoanID never polls (only wordmark L:2120/2130 and presence L:4129). Stale = the loaded market's files moved in
     /loanid/manifest ({files:{"<region>/<file>":sha}}, L:1055-1060; window.__lidManifest holds what it loaded). */
  stale: async function (w, rec, ctx) {
    var m = this.loaded(w), had = w.__lidManifest; if (!m || !had) return false;
    var j = await ctx.json("/loanid/manifest"); if (!j || !j.files) return false;
    return ["data_reonomy.json", "data_trepp.json", "data_costar.json"].some(function (f) { var k = m + "/" + f; return j.files[k] && had[k] && j.files[k] !== had[k]; });
  },
  parseLink: function (u) {
    var m = u.searchParams.get("m"); if (!m) return {};
    return {market: m, id: u.searchParams.get("p") || undefined, addr: u.searchParams.get("a") || undefined};
  }
};

/* ============================================================================================ Owner 360 */
T.owner360 = {
  id: "owner360", name: "Owner 360", path: "/greysteel-owner360/",
  blurb: "Sponsors, their portfolios and who to call",
  bootMs: 60000,   /* cold boot measured 7.7 s */
  /* ?o=<ownerId> read once at boot, also matching retired ids in o.was (O:3672-3675) */
  url: function (t) { return this.path + (t && t.id ? "?o=" + enc(t.id) : ""); },
  ref: function (t) { return t ? (t.prop ? "o360p:" + t.prop : t.id ? "o360:" + t.id : null) : null; },
  deepOk: function (t) { return !(t && t.prop); },   /* only owners have a URL (O:3672-3675) */
  cadence: 14,
  /* owners.json's own build time, which the tool prints as "Built <ago>" (#dataLbl, O:3669) */
  asOf: function (w) { try { var d = dayOf(w.S.data.built.at); return d ? {date: d, label: "Built"} : null; } catch (e) { return null; } },
  css: "#authGate{display:none!important}#signOutBtn{display:none!important}",   /* gate O:762; sign-out O:797 (the menu stays) */
  gateId: "authGate",
  signIn: "#agBtn",        /* O:767, O:3776 */
  signOut: "#signOutBtn",  /* O:797, O:3777 */
  gate: googleGate,
  error: function (w) { var b = $(w, "boot"); return !!(b && b.style.display !== "none" && /Could not|failed/i.test(b.textContent || "")); },
  /* S.data set at O:3662, #boot hidden at O:3671 */
  ready: function (w) { try { var b = $(w, "boot"); return !!(w.S && w.S.data && b && b.style.display === "none"); } catch (e) { return false; } },
  selfTest: function (w) {
    var m = missing(w, ["openOwner", "openProp", "setView", "closeDrawer", "poll", "S", "PROP_BY_ID"], ["ov", "drawer", "boot", "authGate"]);
    return {ok: !m.length, missing: m};
  },
  ownerIndex: function (w, id) {
    try {
      var o = w.S.data.owners, ix = o.findIndex(function (x) { return x.id === id; });
      if (ix < 0) ix = o.findIndex(function (x) { return x.was && x.was.indexOf(id) >= 0; });   /* merged groups, O:3674 */
      return ix;
    } catch (e) { return -1; }
  },
  /* rec.o360Prop is the property whose drawer is open: set by open() below and by the wrapper onDocument puts around
     the tool's own openProp (O:3222), so a property the user opened inside Owner 360 is known too (its TOPA and LoanID
     buttons, O:3296-3297, then open that building's own records) */
  current: function (w, rec) {
    try {
      if (has(w, "drawer", "open") && rec && rec.o360Prop && w.PROP_BY_ID[rec.o360Prop]) return {prop: rec.o360Prop, ref: "o360p:" + rec.o360Prop};
      /* openOwner sets S.sel and S.view and adds .pick to #ov (O:2834-2843) */
      if (w.S.view === "owners" && w.S.sel >= 0 && has(w, "ov", "pick")) { var id = w.S.data.owners[w.S.sel].id; return {id: id, ref: "o360:" + id}; }
    } catch (e) {}
    return null;
  },
  same: function (w, t, rec) {
    if (!t || (!t.id && !t.prop)) return this.ready(w);
    var c = this.current(w, rec); if (!c) return false;
    if (t.prop) return c.prop === t.prop;
    if (c.id === t.id) return true;
    try { var o = w.S.data.owners[w.S.sel]; return !!(o && o.was && o.was.indexOf(t.id) >= 0); } catch (e) { return false; }
  },
  open: async function (w, t, ctx) {
    var self = this;
    if (!t || (!t.id && !t.prop)) return {ok: true, how: "shown"};
    if (t.prop) {
      /* openProp(propId) uses PROP_BY_ID filled at boot (O:3221-3222, O:3664) */
      if (!w.PROP_BY_ID[t.prop]) return {ok: false, how: "failed", reload: true, note: "That property is not in this Owner 360 build"};
      ctx.rec.o360Prop = t.prop;
      try { w.openProp(t.prop); } catch (e) { return {ok: false, how: "failed", note: "openProp threw: " + e.message}; }
      return (await ctx.wait(function () { return self.same(w, t, ctx.rec); }, 3000)) ? {ok: true, how: "inplace"} : {ok: false, how: "failed", note: "Owner 360 did not open the property"};
    }
    var ix = this.ownerIndex(w, t.id);
    /* poll() never reloads owners.json (O:3687, it only toasts), so a missing owner means reload */
    if (ix < 0) return {ok: false, how: "failed", reload: true, note: "That owner is not in this Owner 360 build"};
    try { if (has(w, "drawer", "open")) w.closeDrawer(); w.openOwner(ix); } catch (e) { return {ok: false, how: "failed", note: "openOwner threw: " + e.message}; }
    ctx.rec.o360Prop = null;
    return (await ctx.wait(function () { return self.same(w, t, ctx.rec); }, 3000)) ? {ok: true, how: "inplace"} : {ok: false, how: "failed", note: "Owner 360 did not open the owner"};
  },
  /* openProp (O:3222) is a top-level function declaration: the global property can be wrapped and the tool's own calls
     (its map, lists and search) go through the wrapper. openProp never touches the owner (O:3222-3301), and the drawer
     it fills stays that property's until it closes. Installed once the tool's script has run. */
  onDocument: function (w, d, rec) {
    var wrap = function () {
      try {
        if (typeof w.openProp === "function" && !w.openProp.__mt) {
          var op = w.openProp, f = function (id) { if (rec && w.PROP_BY_ID && w.PROP_BY_ID[id]) rec.o360Prop = id; return op.apply(this, arguments); };
          f.__mt = true; w.openProp = f;
        }
      } catch (e) {}
    };
    if (d.readyState === "complete") wrap(); else w.addEventListener("load", wrap);
    d.addEventListener("DOMContentLoaded", wrap);
  },
  /* after the owner is open: {focus:"notes"} brings the team-note box (#nText, O:3317) into view and puts the cursor
     there, for "Add a note in Owner 360" */
  after: function (w, t) {
    if (!t || t.focus !== "notes" || t.prop) return;
    try { var n = $(w, "nText"); if (n) { n.scrollIntoView({block: "center"}); n.focus({preventScroll: true}); } } catch (e) {}
  },
  /* Esc closes the drawer and the modal (O:3764): while one is open, Esc is the tool's */
  overlay: function (w) { return focusedInput(w) || has(w, "drawer", "open") || has(w, "modal", "open"); },
  /* the profile map is Leaflet (_omap O:2833, O:3057); fitBounds/setView are safe at 0x0, invalidate on show anyway */
  onShow: function (w, rec, ctx) {
    try { if (w._omap && w._omap.invalidateSize) w._omap.invalidateSize(); } catch (e) {}
    if (ctx.hiddenMs >= 10000 && fn(w, "poll")) { try { w.poll(); } catch (e) {} }   /* async function poll, O:3679 */
  },
  /* #modal O:878, openModal O:3481; a team note typed in #nText is saved only by "Add note" (O:3317, O:3334), so it
     counts while the field is not focused too (second browser review N5) */
  busy: function (w) { return focusedInput(w) || has(w, "modal", "open") || !!String(($(w, "nText") || {}).value || "").trim(); },
  busyText: function (w) { return String(($(w, "nText") || {}).value || "").trim() ? "Owner 360 has a team note typed that is not saved yet." : null; },
  /* owners.json changes are only toasted by poll() (O:3687); compare with the manifest instead */
  stale: async function (w, rec, ctx) {
    var had = w.S && w.S.files && w.S.files["owners.json"]; if (!had) return false;   /* S.files O:3658 */
    var j = await ctx.json("/owner360/manifest"); return !!(j && j.files && j.files["owners.json"] && j.files["owners.json"] !== had);
  },
  parseLink: function (u) { var o = u.searchParams.get("o"); var h = /#o=([^&]+)/.exec(u.hash || ""); return o || h ? {id: o || decodeURIComponent(h[1])} : {}; }
};

/* ============================================================================================ TOPA */
T.topa = {
  id: "topa", name: "TOPA Tracker", path: "/greysteel-topa/",
  blurb: "DC tenant filings, offers of sale and comps",
  views: ["map", "dash", "pipe", "table", "comps", "reports", "review"],   /* T:1561 readHash */
  bootMs: 60000,
  /* #<view> or #table/<slug>, read once at the end of boot (T:1388, T:1560-1562) */
  url: function (t) {
    if (t && t.slug) return this.path + "#table/" + enc(t.slug);
    if (t && t.view && this.views.indexOf(t.view) >= 0) return this.path + "#" + t.view;
    return this.path;
  },
  ref: function (t) { return t && t.slug && t.id ? "topa:" + t.slug + "/" + t.id : null; },
  /* only the sign-out (#signOutBtn, T:608) is hidden; the user menu stays. The header needs ~1348 px: below 1380 px show icon-only tabs, which is
     TOPA's own 760 px rule (T:565) moved up. Titles for the icon-only tabs are added in onDocument. */
  css: "#authGate{display:none!important}#signOutBtn{display:none!important}@media (max-width:1380px){nav.tabs .tl{display:none!important}}",
  gateId: "authGate",
  deepOk: function (t) { return !(t && (t.id || t.comp)); },   /* no URL opens a single filing or comp (T:1561, CLAUDE.md:224) */
  cadence: 21,
  /* index.json's "updated" (the last import, T:1526), the date Owner 360 also quotes for TOPA (O:3492) */
  asOf: function (w) { try { var d = dayOf(w.S.index.updated); return d ? {date: d, label: "Updated"} : null; } catch (e) { return null; } },
  signIn: "#agBtn",        /* T:575, T:3733 */
  signOut: "#signOutBtn",  /* T:608, T:3734 */
  gate: function (w) { return googleGate(w) && !(w.S && w.S.me); },
  error: function (w) { var b = $(w, "boot"); return !!(b && !b.hidden && /Could not load/.test(b.textContent || "")); },   /* T:3752 */
  /* #boot hidden after the first files load (T:1387); S.me set on a good /me (T:3744) */
  ready: function (w) { try { var b = $(w, "boot"); return !!(b && b.hidden === true && w.S && w.S.me && w.S.index && w.S.index.sheets.length); } catch (e) { return false; } },
  selfTest: function (w) {
    var m = missing(w, ["setView", "selectSheet", "openRow", "closeDrawer", "findRow", "ensureSheet", "poll", "S"], ["drawer", "boot", "authGate"]);
    return {ok: !m.length, missing: m};
  },
  /* S.drawer = {slug,id} while a filing's side panel is open (T:2763, closed T:2766); {comp:id} while a sales comp's
     panel is open (openComp T:2899-2901) */
  current: function (w) {
    try {
      var d = w.S.drawer;
      if (d && d.slug && d.id && has(w, "drawer", "open")) return {slug: d.slug, id: d.id, ref: "topa:" + d.slug + "/" + d.id};
      if (d && d.comp && d.comp !== "new" && has(w, "drawer", "open")) return {view: "comps", comp: d.comp, ref: "topa:comps/" + d.comp};
      return {view: w.S.view, slug: w.S.view === "table" ? w.S.sheet : undefined, ref: null};
    } catch (e) { return null; }
  },
  same: function (w, t) {
    if (!t || (!t.slug && !t.view)) return this.ready(w);
    try {
      if (t.comp) { var dc = w.S.drawer; return !!(dc && dc.comp === t.comp && has(w, "drawer", "open")); }
      if (t.id) { var d = w.S.drawer; return !!(d && d.slug === t.slug && d.id === t.id && has(w, "drawer", "open")); }
      if (t.slug) return w.S.view === "table" && w.S.sheet === t.slug;
      return w.S.view === t.view;
    } catch (e) { return false; }
  },
  /* recipe for one filing: openRow(slug,id) on top of whatever TOPA shows (async via ensureSheet, toasts "That row is
     gone" when missing, T:2760-2764). It works on any view (TOPA's own drawer links call it the same way, T:2783), so
     the user's view, tab, filters and sort are left exactly as they were: selectSheet resets the filters and sort
     (T:2423-2425) and is used only when a whole tab is asked for. An unsaved form is never closed here: the shell
     checks busy() first and asks. */
  open: async function (w, t, ctx) {
    var self = this;
    if (!t || (!t.slug && !t.view)) return {ok: true, how: "shown"};
    /* one closing comp: its own panel (openComp T:2899), on whatever view TOPA shows; an id that is not in S.comps
       would open an empty "comp" panel, so it is checked first */
    if (t.comp) {
      var known = false; try { known = (w.S.comps || []).some(function (c) { return c && c.id === t.comp; }); } catch (e) {}
      if (!known || !fn(w, "openComp")) return {ok: false, how: "failed", note: "That closing is no longer in TOPA's sales comps"};
      try { if (w.S.drawer) w.closeDrawer(); w.openComp(t.comp); } catch (e) { return {ok: false, how: "failed", note: "TOPA navigation threw: " + e.message}; }
      return (await ctx.wait(function () { return self.same(w, t); }, 3000)) ? {ok: true, how: "inplace"} : {ok: false, how: "failed", note: "TOPA did not open the comp"};
    }
    try {
      if (t.slug && t.id) { if (w.S.drawer) w.closeDrawer(); w.openRow(t.slug, t.id); }
      else if (t.slug) {
        if (w.S.view !== "table") w.setView("table");
        if (w.S.sheet !== t.slug) w.selectSheet(t.slug);
      } else w.setView(t.view);
    } catch (e) { return {ok: false, how: "failed", note: "TOPA navigation threw: " + e.message}; }
    var ok = await ctx.wait(function () { return self.same(w, t); }, 10000);
    if (ok) return {ok: true, how: "inplace"};
    var gone = false; try { gone = !!w.S.sheets[t.slug] && !w.findRow(t.slug, t.id); } catch (e) {}
    return {ok: false, how: "failed", reload: !gone, note: gone ? "That filing is no longer in TOPA" : "TOPA did not open the filing"};
  },
  onDocument: function (w, d) {
    /* icon-only tabs under 1380 px need a name: copy each tab's label (T:591-597 .tab > .tl) to title/aria-label */
    function titles() {
      try { d.querySelectorAll("nav.tabs .tab").forEach(function (b) { var l = b.querySelector(".tl"); if (l && !b.title) { b.title = l.textContent.trim(); b.setAttribute("aria-label", b.title); } }); } catch (e) {}
    }
    if (d.readyState === "loading") d.addEventListener("DOMContentLoaded", titles); else titles();
  },
  onShow: function (w, rec, ctx) {   /* Leaflet maps _map T:2056/2101, _pmap T:1728 */
    try { if (w._map && w._map.invalidateSize) w._map.invalidateSize(); if (w._pmap && w._pmap.invalidateSize) w._pmap.invalidateSize(); } catch (e) {}
    /* TOPA polls by itself on visibilitychange (T:1391); poll() is guarded by _polling (T:1397) so this is a no-op then */
    if (ctx.hiddenMs >= 10000 && fn(w, "poll")) { try { w.poll(); } catch (e) {} }
  },
  /* inline cell edits save on blur (T:2734); an existing row's drawer saves each field on blur too, but the "New row"
     form (S.drawer.newRow, T:3682) and a new sales comp (S.drawer.comp === "new", T:2901) hold unsaved typing until
     their Save button; #modal T:853, openModal T:3643 */
  busy: function (w) {
    try {
      var d = w.S && w.S.drawer, open = has(w, "drawer", "open");
      return focusedInput(w) || !!w.document.querySelector("td.editing") || has(w, "modal", "open") || !!(open && d && (d.newRow || d.comp === "new")) || this.compEdited(w);
    } catch (e) { return false; }
  },
  /* an existing comp's panel holds its fields until Save (T:2912): a field that differs from what the panel opened with */
  compEdited: function (w) {
    try {
      var d = w.S.drawer; if (!d || !d.comp || d.comp === "new" || !has(w, "drawer", "open")) return false;
      return [].some.call(w.document.querySelectorAll("#drB [data-f]"), function (f) { return f.value !== f.defaultValue; }) ||
        [].some.call(w.document.querySelectorAll("#drB select"), function (s) { return [].some.call(s.options, function (o) { return o.selected !== o.defaultSelected; }); });
    } catch (e) { return false; }
  },
  busyText: function (w) {
    try { var d = w.S.drawer; if (d && d.newRow) return "TOPA Tracker has a new row open that is not saved yet."; if (d && d.comp === "new") return "TOPA Tracker has a new sales comp open that is not saved yet."; if (this.compEdited(w)) return "TOPA Tracker has a sales comp with changes that are not saved yet."; } catch (e) {}
    return null;
  },
  /* Esc closes the modal, else the drawer (T:3654), and the right-click menu (T:3328) */
  overlay: function (w) { return focusedInput(w) || has(w, "drawer", "open") || has(w, "modal", "open") || has(w, "ctxMenu", "open") || !!(w.document && w.document.querySelector("td.editing")); },
  stale: async function () { return false; },   /* polls every 20 s (T:1390) and re-reads every changed file (T:1396-1420) */
  parseLink: function (u) {
    var m = /^#(map|dash|pipe|table|comps|reports|review)(?:\/([a-z0-9]+))?/.exec(u.hash || "");
    return m ? (m[2] ? {view: "table", slug: m[2]} : {view: m[1]}) : {};
  }
};

/* ============================================================================================ MarketIQ */
T.marketiq = {
  id: "marketiq", name: "MarketIQ", path: "/greysteel-marketiq/",
  blurb: "Listings on the market and closed sales",
  bootMs: 60000,   /* cold boot measured 8.3 s */
  /* ?l=<listing> / ?s=<sale>, read once at boot (Q:1366-1369) */
  url: function (t) {
    if (t && t.id) return this.path + (t.kind === "s" ? "?s=" : "?l=") + enc(t.id);
    return this.path;
  },
  ref: function (t) { return t && t.id ? "miq:" + (t.kind === "s" ? "s" : "l") + ":" + t.id : null; },
  cadence: 7,
  /* MarketIQ keeps no build date; its newest import (imports.json, S.raw.imports, Q:1386) is the newest data it holds */
  asOf: function (w) {
    try {
      var best = ""; (w.S.raw.imports || []).forEach(function (x) { if (x && x.at && String(x.at) > best) best = String(x.at); });
      var d = dayOf(best); return d ? {date: d, label: "Last import"} : null;
    } catch (e) { return null; }
  },
  css: "#authGate{display:none!important}#signOutBtn{display:none!important}",   /* gate Q:988; sign-out Q:1024 (the menu stays) */
  gateId: "authGate",
  signIn: "#agBtn",        /* Q:993, Q:4019 */
  signOut: "#signOutBtn",  /* Q:1024, Q:4020 */
  gate: function (w) { return googleGate(w) && !(w.S && w.S.me); },
  error: function (w) { var b = $(w, "boot"); return !!(b && !b.hidden && /Could not load/.test(b.textContent || "")); },   /* Q:4038 */
  ready: function (w) { try { var b = $(w, "boot"); return !!(b && b.hidden === true && w.S && w.S.me); } catch (e) { return false; } },   /* Q:1364, Q:4030 */
  selfTest: function (w) {
    var m = missing(w, ["openListing", "openSale", "closeDrawer", "closeRec", "setView", "poll", "S"], ["drawer", "rec", "boot", "authGate"]);
    return {ok: !m.length, missing: m};
  },
  recOpen: function (w) { var r = $(w, "rec"); return !!(r && !r.hidden); },   /* full-screen record, openRec Q:2935, closeRec Q:2947 */
  /* S.drawer = {kind:"l"|"s", id} (Q:3271, Q:3392); #drawer.open */
  current: function (w) {
    try {
      if (this.recOpen(w)) { var id = $(w, "rec").dataset.id; return {kind: "l", id: id, rec: true, ref: "miq:l:" + id}; }
      var d = w.S.drawer;
      if (d && d.id && has(w, "drawer", "open")) return {kind: d.kind, id: d.id, ref: "miq:" + d.kind + ":" + d.id};
      return {view: w.S.view, ref: null};
    } catch (e) { return null; }
  },
  same: function (w, t) {
    if (!t || !t.id) return this.ready(w);
    try { var d = w.S.drawer, k = t.kind === "s" ? "s" : "l"; return !this.recOpen(w) && !!(d && d.kind === k && d.id === t.id && has(w, "drawer", "open")); } catch (e) { return false; }
  },
  /* recipe: closeRec() if the record is open (its capture keydown swallows keys, Q:3263-3268), then openListing /
     openSale (both no-ops for an unknown id, Q:3269-3270, Q:3390-3391). Unknown id: poll() once, else reload. */
  open: async function (w, t, ctx) {
    var self = this;
    if (!t || !t.id) return {ok: true, how: "shown"};
    var k = t.kind === "s" ? "s" : "l";
    var known = function () { try { return k === "s" ? !!w.S.saleById[t.id] : !!w.S.byId[t.id]; } catch (e) { return false; } };
    if (!known()) { try { await w.poll(); } catch (e) {} }
    if (!known()) return {ok: false, how: "failed", reload: true, note: "That " + (k === "s" ? "sale" : "listing") + " is not in MarketIQ's data"};
    try {
      if (this.recOpen(w)) { w.closeRec(); await ctx.sleep(300); }
      if (k === "s") { if (w.S.view !== "sales") w.setView("sales"); w.openSale(t.id); } else w.openListing(t.id);
    } catch (e) { return {ok: false, how: "failed", note: "MarketIQ navigation threw: " + e.message}; }
    return (await ctx.wait(function () { return self.same(w, t); }, 3000)) ? {ok: true, how: "inplace"} : {ok: false, how: "failed", note: "MarketIQ did not open the record"};
  },
  onShow: function (w, rec, ctx) { if (ctx.hiddenMs >= 10000 && fn(w, "poll")) { try { w.poll(); } catch (e) {} } },   /* async function poll Q:1372 */
  /* the unit-mix editor (S._mixEdit) holds its rows until "Save unit mix"; openRec resets it (Q:2940, Q:3114-3120) */
  mixEditing: function (w) { try { var r = $(w, "rec"); return !!(w.S && w.S._mixEdit && r && !r.hidden); } catch (e) { return false; } },
  busy: function (w) { return focusedInput(w) || has(w, "modal", "open") || this.mixEditing(w); },
  busyText: function (w) { return this.mixEditing(w) ? "MarketIQ has a unit mix being edited that is not saved yet." : null; },
  /* Esc closes the full-screen record (Q:3266), the modal, else the drawer (Q:4001), and the combo pickers (Q:3970) */
  overlay: function (w) { return focusedInput(w) || this.recOpen(w) || has(w, "drawer", "open") || has(w, "modal", "open") || !!(w.document && w.document.querySelector(".cselp")); },
  stale: async function () { return false; },   /* polls every 20 s and re-derives on change (Q:1370-1395) */
  parseLink: function (u) {
    var l = u.searchParams.get("l"), s = u.searchParams.get("s");
    return l ? {kind: "l", id: l} : s ? {kind: "s", id: s} : {};
  }
};

/* ============================================================================================ MAMF Deals */
T.mamfdeals = {
  id: "mamfdeals", name: "MAMF Deals", path: "/mamf-deals/",
  blurb: "Recorded sales of 5+ unit buildings since 2019",
  bootMs: 45000,   /* cold boot measured 0.8 s */
  /* everything is in the hash: #/sales?d=<saleId> opens one sale on any route (M:435-447, M:460, M:481) */
  url: function (t) {
    if (t && t.id) return this.path + "#/sales?d=" + enc(t.id);
    var v = t && t.view ? String(t.view).replace(/^#?\/?/, "") : "";
    if (VIEW_RX.test(v)) return this.path + "#/" + v;   /* a route name, never free text in the hash (S5) */
    return this.path;
  },
  ref: function (t) { return t && t.id ? "md:" + t.id : null; },
  cadence: 30,
  /* the tool exposes no globals: sales.json's own "asOf" (its newest sale, M:337, written first in the file by
     serializeSales M:2164-2166) is read by the shell's fetch guard from the first bytes of the response (onData) */
  asOf: function (w, rec) { var d = rec && rec.mdAsOf; return d ? {date: d, label: "Newest sale"} : null; },
  onData: function (path, resp, rec) {
    if (!/\/mamfdeals\/data\/sales\.json$/.test(path) || !resp.ok || !resp.body) return;
    try {
      var rd = resp.clone().body.getReader();
      rd.read().then(function (c) {
        var s = c && c.value ? new TextDecoder().decode(c.value.slice(0, 400)) : "";
        var m = /"asOf"\s*:\s*"(\d{4}-\d{2}-\d{2})"/.exec(s);
        if (m) rec.mdAsOf = m[1];
        try { rd.cancel(); } catch (e) {}
      }, function () {});
    } catch (e) {}
  },
  /* only the sign-out (#signOut, Mi:52) is hidden: "Import history" (#histBtn) stays reachable; Territories (Mi:34) is kept out of the Terminal by default (SPEC 1) */
  css: "#gate{display:none!important}#signOut{display:none!important}.topnav a[data-nav=\"territories\"]{display:none!important}",
  gateId: "gate",
  signIn: "#gateBtn",   /* Mi:24, M:2273 */
  signOut: "#signOut",  /* Mi:52, M:2274 */
  gate: function (w) { var g = $(w, "gate"); return !!(g && !g.hidden); },   /* showGate M:2271 */
  error: function (w) { var a = $(w, "app"); var b = a && a.querySelector(".boot"); return !!(b && /Could not load/.test(b.textContent || "")); },   /* M:2289-2291 */
  /* boot() replaces the ".boot" placeholder with the routed page (M:2227, M:2243 onRoute -> M:472 app.innerHTML="") */
  ready: function (w) {   /* placeholder M:2227; routed page M:472 */
    try { var g = $(w, "gate"), a = $(w, "app"); return !!(g && g.hidden && a && a.children.length && !a.querySelector(":scope > .boot")); } catch (e) { return false; }
  },
  /* the tool exposes no globals (one IIFE, M:18-2295); only the DOM and the hash are reachable */
  selfTest: function (w) {
    var m = missing(w, [], ["app", "drawer", "drawerBody", "gate", "top"]);
    return {ok: !m.length, missing: m};
  },
  drawerOpen: function (w) { return has(w, "drawer", "open"); },   /* openDrawer M:1858, closeDrawer M:1865 */
  sheet: function (w) { var b = $(w, "drawerBody"); return b ? b.querySelector(".dw") : null; },   /* each openSale renders a new .dw (M:1885) */
  hashId: function (w) { try { var h = w.location.hash, i = h.indexOf("?"); return i < 0 ? null : new URLSearchParams(h.slice(i + 1)).get("d"); } catch (e) { return null; } },
  /* The open sale is private (V.drawerOpen). A sale opened through the shell is remembered with the .dw element it
     rendered; one the user opened shows as d= in the hash (non-quiet openSale -> syncUrl, M:1917, M:453-456). */
  current: function (w, rec) {
    if (!this.drawerOpen(w)) return {view: (w.location.hash || "#/").slice(1), ref: null};
    var dw = this.sheet(w);
    if (rec && rec.mdOpen && rec.mdOpen.el === dw) return {id: rec.mdOpen.id, ref: "md:" + rec.mdOpen.id};
    var h = this.hashId(w); return h ? {id: h, ref: "md:" + h} : null;
  },
  same: function (w, t, rec) {
    if (!t || !t.id) return this.ready(w);
    var c = this.current(w, rec); return !!(c && c.id === t.id);
  },
  /* the only way in: replace the hash. hashchange (M:2242) -> onRoute re-renders #app and, if d exists in the data,
     opens the drawer quietly (M:481); otherwise the drawer is closed (M:462, M:481). location.replace adds no joint
     history entry. Read back: #app's first child and the drawer sheet must both be NEW (marked before), and open. */
  open: async function (w, t, ctx) {
    var self = this;
    if (!t || (!t.id && !t.view)) return {ok: true, how: "shown"};
    var a = $(w, "app"), first = a && a.firstElementChild, dw = this.sheet(w);
    if (first) first.__mtStale = 1;
    if (dw) dw.__mtStale = 1;
    /* MAMF Deals rewrites its own address with history.replaceState (syncUrl, M:453-456), so the hash can already name
       the sale asked for while another one is on screen; replacing the address with itself fires no hashchange. Then
       its router (onRoute, M:2242) is run on the address as it is. */
    var to = w.location.pathname + w.location.search + this.url(t).slice(this.path.length), same = false;
    try { same = w.location.pathname + w.location.search + w.location.hash === to; } catch (e) {}
    try {
      w.location.replace(to);
      if (same) w.dispatchEvent(new w.HashChangeEvent("hashchange", {oldURL: w.location.href, newURL: w.location.href}));
    } catch (e) { return {ok: false, how: "failed", note: "MAMF Deals navigation threw: " + e.message}; }
    var routed = await ctx.wait(function () { var f = a.firstElementChild; return !!(f && !f.__mtStale); }, 5000);
    if (!routed) return {ok: false, how: "failed", reload: true, note: "MAMF Deals did not route"};
    if (!t.id) return {ok: true, how: "inplace"};
    var ok = await ctx.wait(function () { var s = self.sheet(w); return self.drawerOpen(w) && !!s && !s.__mtStale; }, 2000);
    if (!ok) return {ok: false, how: "failed", reload: true, note: "That sale is not in the data this MAMF Deals page loaded"};   /* it never polls */
    ctx.rec.mdOpen = {id: t.id, el: this.sheet(w)};
    return {ok: true, how: "inplace"};
  },
  /* a cold boot on #/sales?d= opens the sale quietly at the end of boot (M:2243 -> M:481) */
  booted: function (w, t, rec) {
    if (!t || !t.id || !this.ready(w) || !this.drawerOpen(w) || !this.sheet(w)) return false;
    if (!rec.mdOpen || rec.mdOpen.el !== this.sheet(w)) rec.mdOpen = {id: t.id, el: this.sheet(w)};
    return true;
  },
  onShow: function () {},
  busy: function (w) { var d = $(w, "imp"); return focusedInput(w) || !!(d && d.open); },   /* import <dialog id="imp"> Mi:67 */
  /* Esc closes the sale drawer (M:2256) */
  overlay: function (w) { return this.busy(w) || this.drawerOpen(w); },
  /* MAMF Deals never polls (no setInterval in app.js). Compare the manifest it booted with (captured by the shell's
     fetch guard from /mamfdeals/manifest?load=1, M:2229) with the current one. */
  stale: async function (w, rec, ctx) {
    var first = rec.firstManifest && rec.firstManifest["/mamfdeals/manifest"]; if (!first) return false;
    var had; try { had = JSON.parse(first).files; } catch (e) { return false; }
    var j = await ctx.json("/mamfdeals/manifest"); if (!j || !j.files) return false;
    return ["sales.json", "owners.json"].some(function (f) { return j.files[f] && had[f] && j.files[f] !== had[f]; });
  },
  parseLink: function (u) {
    var h = u.hash || "", i = h.indexOf("?"), d = i < 0 ? null : new URLSearchParams(h.slice(i + 1)).get("d");
    if (d) return {id: d};
    /* only a route name ("sales", "owners/<id>"): MAMF Deals reads a token from [#&]auth= anywhere in its hash (M:2275),
       so a link's free text never reaches the frame's address (security check S5) */
    var v = h.replace(/^#\/?/, "").split("?")[0];
    return VIEW_RX.test(v) ? {view: v} : {};
  }
};
var VIEW_RX = /^[a-z]+(\/[a-z0-9-]+)?$/;

/* ============================================================================================ refs + links */
var ORDER = ["loanid", "owner360", "topa", "marketiq", "mamfdeals"];

function parseRef(ref) {
  var s = String(ref || ""), m;
  /* a LoanID ref names one of LoanID's five markets, or it is not a ref (review nit: ?r=lid:javascript:x built a frame URL) */
  if ((m = /^lid:([a-z]+):(.+)$/.exec(s))) return T.loanid.markets.indexOf(m[1]) >= 0 ? {tool: "loanid", target: {ref: s, market: m[1], id: m[2]}} : null;
  if ((m = /^o360p:(.+)$/.exec(s))) return {tool: "owner360", target: {ref: s, prop: m[1]}};
  if ((m = /^o360:(.+)$/.exec(s))) return {tool: "owner360", target: {ref: s, id: m[1]}};
  /* a TOPA closing comp: TOPA boots on its Sales Comps view (#comps) and the driver opens that comp's own panel (openComp) */
  if ((m = /^topa:comps\/(.+)$/.exec(s))) return {tool: "topa", target: {ref: s, view: "comps", comp: m[1]}};
  if ((m = /^topa:([a-z0-9]+)\/(.+)$/.exec(s))) return {tool: "topa", target: {ref: s, slug: m[1], id: m[2]}};
  if ((m = /^miq:([ls]):(.+)$/.exec(s))) return {tool: "marketiq", target: {ref: s, kind: m[1], id: m[2]}};
  if ((m = /^md:(.+)$/.exec(s))) return {tool: "mamfdeals", target: {ref: s, id: m[1]}};
  return null;
}

/* A link that points at one of the five tools, on the Pages origin or on the origin the Terminal runs from. */
function matchUrl(u, here) {
  if (!u || (u.origin !== PROD_ORIGIN && u.origin !== here)) return null;
  for (var i = 0; i < ORDER.length; i++) {
    var d = T[ORDER[i]];
    if (u.pathname === d.path || u.pathname.indexOf(d.path) === 0 && /^(index\.html)?$/.test(u.pathname.slice(d.path.length))) {
      var t = d.parseLink(u) || {};
      /* nothing from a link that carries auth= goes on to a frame's address (S5) */
      Object.keys(t).forEach(function (k) { if (typeof t[k] === "string" && /auth(=|%3d)/i.test(t[k])) delete t[k]; });
      t.ref = d.ref(t) || undefined;
      return {tool: d.id, target: t};
    }
  }
  return null;
}

/* the driver for a tool id from anywhere (a route, a link, config.json): only the five, never an inherited key */
function tool(name) { return typeof name === "string" && ORDER.indexOf(name) >= 0 ? T[name] : null; }

window.MT_DRIVERS = {PROD_ORIGIN: PROD_ORIGIN, TOKEN_KEY: TOKEN_KEY, order: ORDER, tools: T, tool: tool, parseRef: parseRef, matchUrl: matchUrl, etDay: etDay};
})();
