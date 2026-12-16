/* MAMF Terminal data worker (classic Web Worker, started by app.js).
 *
 * Holds the cross-site index (tools/INDEX_FORMAT.md) off the main thread: it fetches the manifest and the index files
 * from the Worker (default cache mode, ?v=<sha>), keeps the parsed files in IndexedDB "mt_cache" keyed by user email
 * and file sha (a repeat visit is answered from there before any network call), builds the search index, and
 * assembles Today, building records, owner records and watchlist rows as plain data. app.js turns that data into DOM
 * (always as text). No HTML is built here.
 *
 * Protocol: app.js posts {op, id, ...}; every op answers {id, ok, ...}. Unasked events: {ev: "progress" | "next" |
 * "auth401" | "swapped" | "error"}.
 */
"use strict";
var module = {exports: {}};           /* addrkey.js is a CommonJS file (a verbatim copy of tools/addrkey.js) */
importScripts("addrkey.js");
var AK = module.exports;
importScripts("names.js");            /* the display normaliser, shared with app.js and tools/test_app.js */
var NM = self.MTNames;

var FILES = ["build.json", "today.json.gz", "links.json.gz", "rec_loanid.json.gz", "rec_owner360.json.gz", "rec_topa.json.gz", "rec_marketiq.json.gz", "rec_mamfdeals.json.gz", "contacts.json.gz"];
var ALLOW = /^(build\.json|today\.json\.gz|links\.json\.gz|contacts\.json\.gz|rec_[a-z0-9]+\.json\.gz)$/;
var TOOL_OF_FILE = {"rec_loanid.json.gz": "loanid", "rec_owner360.json.gz": "owner360", "rec_topa.json.gz": "topa", "rec_marketiq.json.gz": "marketiq", "rec_mamfdeals.json.gz": "mamfdeals"};
var TOOL_NAME = {loanid: "LoanID", owner360: "Owner 360", topa: "TOPA Tracker", marketiq: "MarketIQ", mamfdeals: "MAMF Deals"};
var MARKET = {dc: "Washington, DC", montgomery: "Montgomery County", princegeorges: "Prince George’s County", baltimore: "Baltimore City", hampton: "Hampton Roads", nova: "Northern Virginia"};
var GRAIN = {parcel: "on this parcel", "loan property": "in the loan property", "sale comp": "in the sale comp", complex: "in the complex", property: "in the property",
  filing: "as filed", listing: "in the listing", land: "in the listing", sale: "at sale"};

var S = {email: null, api: "", token: null, db: null, cur: null, next: null, manifest: null, syncing: null, loadSent: false, gen: 0, shelf: 180};

/* ============================================================================================ small helpers */
function now() { return Date.now(); }
function etToday() {
  try { return new Intl.DateTimeFormat("en-CA", {timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit"}).format(new Date()); }
  catch (e) { return new Date().toISOString().slice(0, 10); }
}
function isDate(s) { return typeof s === "string" && /^\d{4}-\d{2}-\d{2}/.test(s); }
function dayNum(s) { return Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 864e5; }
function days(a, b) { return isDate(a) && isDate(b) ? Math.round(dayNum(b) - dayNum(a)) : null; }   /* whole days from a to b */
function addDays(s, n) { var d = new Date(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) + n * 864e5); return d.toISOString().slice(0, 10); }
function sundayOf(s) { var d = new Date(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10))); return addDays(s, -d.getUTCDay()); }
function etDateOfTs(ts) {
  if (!ts) return null;
  try { return new Intl.DateTimeFormat("en-CA", {timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit"}).format(new Date(ts)); } catch (e) { return String(ts).slice(0, 10); }
}
function uniq(a) { var s = new Set(), o = []; for (var i = 0; i < a.length; i++) if (!s.has(a[i])) { s.add(a[i]); o.push(a[i]); } return o; }
function toolOfRef(ref) {
  var s = String(ref || "");
  if (s.indexOf("lid:") === 0) return "loanid";
  if (s.indexOf("o360") === 0) return "owner360";
  if (s.indexOf("topa:") === 0) return "topa";
  if (s.indexOf("miq:") === 0) return "marketiq";
  if (s.indexOf("md:") === 0) return "mamfdeals";
  return null;
}
/* display forms of third-party strings (site/names.js): "1622 17Th St Se" -> "1622 17th St SE", "Forbright Bk" -> "Forbright Bank" */
function prettyAddr(s) { return NM.addr(s); }
function shortAddr(s) { return NM.shortAddr(s); }
function prettyName(s) { return NM.name(s); }
function prettyLender(s) { return NM.lender(s); }
function money(v) {
  if (v == null || !isFinite(v)) return null;
  var a = Math.abs(v), sg = v < 0 ? "−" : "";
  if (a >= 1e9) return sg + "$" + (a / 1e9).toFixed(2) + "B";
  if (a >= 1e6) return sg + "$" + (a / 1e6).toFixed(1) + "M";
  if (a >= 1e3) return sg + "$" + Math.round(a / 1e3) + "K";
  return sg + "$" + Math.round(a);
}
function mdy(s) { if (!isDate(s)) return null; var mo = +s.slice(5, 7), d = +s.slice(8, 10), y = +s.slice(0, 4), t = new Date(Date.UTC(y, mo - 1, d)); return t.getUTCMonth() === mo - 1 && t.getUTCDate() === d ? mo + "/" + d + "/" + y : null; }

/* ============================================================================================ columnar tables */
function Tbl(t) {
  this.cols = t && t.cols || [];
  this.rows = t && t.rows || [];
  this.ix = {};
  for (var i = 0; i < this.cols.length; i++) this.ix[this.cols[i]] = i;
}
Tbl.prototype.get = function (r, c) { var i = this.ix[c]; return i == null || !r || i >= r.length ? null : r[i]; };
Tbl.prototype.obj = function (r) { var o = {}; for (var i = 0; i < this.cols.length; i++) o[this.cols[i]] = i < r.length ? r[i] : null; return o; };

/* ============================================================================================ dataset */
function Dataset() {
  this.raw = {};        /* file name -> parsed json */
  this.shas = {};       /* file name -> sha */
  this.build = null;
  this.T = {};          /* table key -> Tbl */
  this.byRef = new Map();
  this.was = new Map();
  this.adj = new Map();         /* ref -> [[other, tier, how]] */
  this.saleOf = new Map();      /* ref -> group index */
  this.groups = [];
  this.propsByOwner = new Map();
  this.eventsByOwner = new Map();
  this.tabs = {};
  this.segs = {};
  this.tools = {};      /* tool -> true when its file is ingested */
  this.today = null;
  this.links = false;
  this.akIndex = null;
  this.blk = null;              /* LoanID loans and sales shared by several parcels (blanketIndex) */
  this.recEv = null;            /* LoanID ref -> DC recorder filings of the last 45 days (today.json) */
  this.C = null;                /* contacts.json.gz cards (Tbl) */
  this.cardsByRef = new Map();  /* record ref -> [card row index] */
  this.mdoByMd = new Map();     /* MAMF Deals sale ref -> [card row index] of the Top Owners entries naming it */
  this.ents = new Map();        /* o360:<id> -> entity (LLC) names */
  this.cAsOf = {};              /* contacts.json as_of */
  this.phoneIx = null;          /* {blob, offs, cards}: digits of every phone, for the phone search */
  this.emailIx = null;
}
Dataset.prototype.rec = function (ref) {
  var h = this.byRef.get(ref);
  if (!h && ref && ref.indexOf("o360:") === 0) { var w = this.was.get(ref.slice(5)); if (w) h = this.byRef.get("o360:" + w); }
  if (!h) return null;
  var T = this.T[h.t];
  return {t: h.t, T: T, row: T.rows[h.i], o: T.obj(T.rows[h.i]), ref: T.rows[h.i][0]};
};
/* a record's direct links, each [other, tier, how], with EXACTLY the tier links.json gives. The pages never re-tier a
   link: an independent audit certifies the index's tiers, and nothing here may show a link as stronger (or otherwise
   different) than the index does. */
Dataset.prototype.edges = function (ref) {
  return this.adj.get(ref) || [];
};
Dataset.prototype.lite = function (ref) {
  var h = this.byRef.get(ref); if (!h) return null;
  var T = this.T[h.t], r = T.rows[h.i];
  return {t: h.t, ref: r[0], units: T.get(r, "units"), grain: T.get(r, "grain"), addr: T.get(r, "addr")};
};
Dataset.prototype.asOf = function () { return (this.build && this.build.as_of) || {}; };

function ingest(D, name, j) {
  D.raw[name] = j;
  var T, i, r;
  if (name === "build.json") { D.build = j; return; }
  if (name === "today.json.gz") { D.today = j; D.recEv = null; return; }
  if (name === "contacts.json.gz") { ingestContacts(D, j); return; }
  if (name === "links.json.gz") {
    var E = j.edges || [];
    for (i = 0; i < E.length; i++) {
      var e = E[i];
      (D.adj.get(e[0]) || D.adj.set(e[0], []).get(e[0])).push([e[1], e[2], e[3]]);
      (D.adj.get(e[1]) || D.adj.set(e[1], []).get(e[1])).push([e[0], e[2], e[3]]);
    }
    D.groups = j.sales || [];
    for (i = 0; i < D.groups.length; i++) for (var k = 0; k < D.groups[i].length; k++) D.saleOf.set(D.groups[i][k], i);
    D.linksBuilt = j.built_at || null;
    D.links = true;
    return;
  }
  var tool = TOOL_OF_FILE[name];
  if (!tool) return;
  var tabs = (j && j.tables) || {};
  var add = function (key, t) {
    var tb = D.T[key] = new Tbl(t);
    for (var x = 0; x < tb.rows.length; x++) D.byRef.set(tb.rows[x][0], {t: key, i: x});
    return tb;
  };
  if (tool === "loanid") { add("lid", tabs.props); D.blk = null; }
  if (tool === "owner360") {
    T = add("o360o", tabs.owners);
    for (i = 0; i < T.rows.length; i++) { var was = T.get(T.rows[i], "was"); if (was) String(was).split(/[\s,]+/).filter(Boolean).forEach(function (w) { D.was.set(w, T.get(T.rows[i], "id")); }); }
    T = add("o360p", tabs.props);
    for (i = 0; i < T.rows.length; i++) { r = T.rows[i]; var ow = T.get(r, "owner_ref"); (D.propsByOwner.get(ow) || D.propsByOwner.set(ow, []).get(ow)).push(i); }
    var Ev = D.T.o360e = new Tbl(tabs.events);
    for (i = 0; i < Ev.rows.length; i++) { r = Ev.rows[i]; var o2 = Ev.get(r, "owner_ref"); (D.eventsByOwner.get(o2) || D.eventsByOwner.set(o2, []).get(o2)).push(i); }
  }
  if (tool === "topa") {
    add("topa", tabs.filings); add("topac", tabs.comps);
    var Tb = new Tbl(tabs.tabs);
    for (i = 0; i < Tb.rows.length; i++) D.tabs[Tb.get(Tb.rows[i], "slug")] = {title: Tb.get(Tb.rows[i], "title"), group: Tb.get(Tb.rows[i], "group")};
  }
  if (tool === "marketiq") { add("miql", tabs.listings); add("miqs", tabs.sales); }
  if (tool === "mamfdeals") add("md", tabs.sales);
  D.tools[tool] = true;
  D.segs[tool] = buildSeg(D, tool);
}

/* ============================================================================================ search index */
var LONG = {street: "st", avenue: "ave", av: "ave", place: "pl", road: "rd", terrace: "ter", terr: "ter", drive: "dr", court: "ct", boulevard: "blvd",
  lane: "ln", parkway: "pkwy", circle: "cir", square: "sq", highway: "hwy", trail: "trl", north: "n", south: "s", east: "e", west: "w",
  northwest: "nw", northeast: "ne", southwest: "sw", southeast: "se", first: "1st", second: "2nd", third: "3rd", fourth: "4th", fifth: "5th",
  sixth: "6th", seventh: "7th", eighth: "8th", ninth: "9th", tenth: "10th", saint: "st", mount: "mt", fort: "ft", apartments: "apts", company: "co"};
var LONGK = Object.keys(LONG);
function words(s) {
  if (s == null) return [];
  s = String(s).toLowerCase().replace(/['’`]/g, "").replace(/&/g, " and ").replace(/\b([ns])\.\s?([ew])\./g, "$1$2");
  return s.split(/[^a-z0-9]+/).filter(Boolean);
}
function tokset(texts) {
  var out = [];
  for (var i = 0; i < texts.length; i++) {
    var w = words(texts[i]);
    for (var k = 0; k < w.length; k++) { out.push(w[k]); if (LONG[w[k]]) out.push(LONG[w[k]]); }
  }
  return uniq(out);
}
/* house-number ranges ("1412-1420", "4000-4004") become every number of the range (same side of the street) */
function rangeNums(texts) {
  var out = [];
  for (var i = 0; i < texts.length; i++) {
    if (!texts[i]) continue;
    var re = /\b(\d{1,6})\s*(?:-|–|thru|to)\s*(\d{1,6})\b/g, m;
    while ((m = re.exec(String(texts[i])))) {
      var lo = +m[1], hi = +m[2];
      if (hi < lo && m[2].length < m[1].length) hi = +(m[1].slice(0, m[1].length - m[2].length) + m[2]);
      if (!(hi > lo) || hi - lo > 120) continue;
      var step = lo % 2 === hi % 2 ? 2 : 1;
      for (var n = lo; n <= hi; n += step) out.push(String(n));
    }
  }
  return uniq(out);
}
function sp(a) { return " " + a.join(" ") + " "; }

function Seg(tool) {
  this.tool = tool; this.ref = []; this.kind = []; this.P = []; this.Q = []; this.R = []; this.Z = []; this.base = []; this.hn = []; this.parties = [];
  this.map = new Map(); this.dict = null; this.post = null;
}
Seg.prototype.add = function (ref, kind, prim, parties, place, base) {
  var d = this.ref.length, P = tokset(prim), Qs = [], i;
  var plist = [];
  for (i = 0; i < parties.length; i++) if (parties[i][1]) { plist.push(parties[i]); Qs.push(parties[i][1]); }
  var Q = tokset(Qs), Z = tokset(place), R = rangeNums(prim);
  this.ref.push(ref); this.kind.push(kind); this.P.push(sp(P)); this.Q.push(Q.length ? sp(Q) : ""); this.R.push(R.length ? sp(R) : ""); this.Z.push(Z.length ? sp(Z) : "");
  this.base.push(base || 0); this.parties.push(plist.length ? plist : null);
  var hn = null; for (i = 0; i < prim.length && hn == null; i++) { var m = /^\s*(\d{1,6})/.exec(prim[i] || ""); if (m) hn = m[1]; }
  this.hn.push(hn);
  var all = uniq(P.concat(Q, Z, R));
  for (i = 0; i < all.length; i++) { var l = this.map.get(all[i]); if (l) l.push(d); else this.map.set(all[i], [d]); }
};
Seg.prototype.finish = function () {
  var keys = Array.from(this.map.keys()).sort();
  var off = new Int32Array(keys.length + 1), n = 0, i;
  for (i = 0; i < keys.length; i++) { off[i] = n; n += this.map.get(keys[i]).length; }
  off[keys.length] = n;
  var post = new Int32Array(n);
  for (i = 0; i < keys.length; i++) post.set(this.map.get(keys[i]), off[i]);
  this.dict = keys; this.off = off; this.post = post; this.map = null;
  return this;
};
Seg.prototype.lower = function (t) { var a = this.dict, lo = 0, hi = a.length; while (lo < hi) { var m = (lo + hi) >> 1; if (a[m] < t) lo = m + 1; else hi = m; } return lo; };
Seg.prototype.range = function (t) { var lo = this.lower(t), hi = this.lower(t + "￿"); return [lo, hi]; };

function buildSeg(D, tool) {
  var S2 = new Seg(tool), T, r, i;
  var yr = function (d) { return isDate(d) ? (+d.slice(0, 4) - 2000) / 8 : 0; };
  var ulog = function (u) { return u > 0 ? Math.log(u + 1) / Math.LN10 : 0; };
  if (tool === "loanid") {
    T = D.T.lid;
    for (i = 0; i < T.rows.length; i++) {
      r = T.rows[i];
      var alt = T.get(r, "alt") || [];
      S2.add(r[0], "b", [T.get(r, "addr"), T.get(r, "name")].concat(alt), [["owner", T.get(r, "owner")], ["lender", T.get(r, "lender")]],
        [T.get(r, "city"), T.get(r, "zip"), T.get(r, "market")], 2 + ulog(T.get(r, "units")) + (T.get(r, "score") || 0) / 60);
    }
  } else if (tool === "owner360") {
    T = D.T.o360o;
    for (i = 0; i < T.rows.length; i++) { r = T.rows[i]; S2.add(r[0], "o", [T.get(r, "name")], [], [T.get(r, "hq_city"), T.get(r, "hq_state")], 1.5 + ulog(T.get(r, "units")) + (T.get(r, "n_props") > 1 ? 0.5 : 0)); }
    T = D.T.o360p;
    for (i = 0; i < T.rows.length; i++) { r = T.rows[i]; S2.add(r[0], "b", [T.get(r, "addr"), T.get(r, "name"), T.get(r, "loanid_addr")], [], [T.get(r, "city"), T.get(r, "zip"), T.get(r, "market")], 1.5 + ulog(T.get(r, "units"))); }
  } else if (tool === "topa") {
    T = D.T.topa;
    for (i = 0; i < T.rows.length; i++) {
      r = T.rows[i];
      S2.add(r[0], "f", [T.get(r, "addr"), T.get(r, "name")], [["buyer", T.get(r, "buyer")], ["seller", T.get(r, "seller")]], ["washington", "dc"],
        (T.get(r, "tab") === "ofs5" ? 1.5 : 0.5) + yr(T.get(r, "date")));
    }
    T = D.T.topac;
    for (i = 0; i < T.rows.length; i++) { r = T.rows[i]; S2.add(r[0], "s", [T.get(r, "addr")], [["buyer", T.get(r, "buyer")], ["seller", T.get(r, "seller")]], ["washington", "dc"], 0.5 + yr(T.get(r, "date"))); }
  } else if (tool === "marketiq") {
    T = D.T.miql;
    for (i = 0; i < T.rows.length; i++) {
      r = T.rows[i];
      S2.add(r[0], "l", [T.get(r, "addr"), T.get(r, "name")], [["broker", T.get(r, "firm")]], [T.get(r, "city"), T.get(r, "st")],
        1 + yr(T.get(r, "on_market")) + (T.get(r, "status") === "Active" ? 1 : 0));
    }
    T = D.T.miqs;
    for (i = 0; i < T.rows.length; i++) {
      r = T.rows[i];
      S2.add(r[0], "s", [T.get(r, "addr"), T.get(r, "name")], [["buyer", T.get(r, "buyer")], ["seller", T.get(r, "seller")], ["broker", T.get(r, "firm")]],
        [T.get(r, "city"), T.get(r, "st")], 0.8 + yr(T.get(r, "date")));
    }
  } else if (tool === "mamfdeals") {
    T = D.T.md;
    for (i = 0; i < T.rows.length; i++) {
      r = T.rows[i];
      if (T.get(r, "mh")) continue;   /* manufactured housing: hidden by default */
      var lf = T.get(r, "lfirms") || [], bf = T.get(r, "bfirms") || [];
      S2.add(r[0], "s", [T.get(r, "addr"), T.get(r, "name")], [["buyer", T.get(r, "buyer")], ["seller", T.get(r, "seller")], ["broker", lf.join(" ; ")], ["buyer broker", bf.join(" ; ")]],
        [T.get(r, "city"), T.get(r, "county"), T.get(r, "st"), T.get(r, "zip"), T.get(r, "region")], 1 + yr(T.get(r, "date")));
    }
  }
  return S2.finish();
}

/* ---- query */
function qparse(q) {
  var w = words(q).slice(0, 8);
  return w.map(function (t) {
    var alts = [];
    if (LONG[t]) alts.push(LONG[t]);
    if (t.length >= 3) for (var i = 0; i < LONGK.length; i++) if (LONGK[i] !== t && LONGK[i].indexOf(t) === 0) alts.push(LONG[LONGK[i]]);
    return {t: t, alts: uniq(alts), num: /^\d+$/.test(t)};
  });
}
function tokScore(sg, d, qt) {
  var P = sg.P[d], t = qt.t, i;
  if (P.indexOf(" " + t + " ") >= 0) return 10;
  for (i = 0; i < qt.alts.length; i++) if (P.indexOf(" " + qt.alts[i] + " ") >= 0) return 9;
  if (P.indexOf(" " + t) >= 0) return 7;
  if (qt.num && sg.R[d] && sg.R[d].indexOf(" " + t + " ") >= 0) return 6;
  var Q = sg.Q[d];
  if (Q) {
    if (Q.indexOf(" " + t + " ") >= 0) return 5;
    for (i = 0; i < qt.alts.length; i++) if (Q.indexOf(" " + qt.alts[i] + " ") >= 0) return 5;
    if (Q.indexOf(" " + t) >= 0) return 4;
  }
  var Z = sg.Z[d];
  if (Z) {
    if (Z.indexOf(" " + t + " ") >= 0) return 3;
    for (i = 0; i < qt.alts.length; i++) if (Z.indexOf(" " + qt.alts[i] + " ") >= 0) return 3;
    if (Z.indexOf(" " + t) >= 0) return 2;
  }
  return 0;
}
/* candidates for one query token: the dictionary range of its prefix, plus its long-form alternatives */
function candRanges(sg, qt) {
  var rs = [], n = 0, r = sg.range(qt.t);
  if (r[1] > r[0]) { rs.push(r); n += sg.off[r[1]] - sg.off[r[0]]; }
  for (var i = 0; i < qt.alts.length; i++) {
    var lo = sg.lower(qt.alts[i]);
    if (lo < sg.dict.length && sg.dict[lo] === qt.alts[i]) { rs.push([lo, lo + 1]); n += sg.off[lo + 1] - sg.off[lo]; }
  }
  return {rs: rs, n: n};
}
var STAMP = new Int32Array(1), STAMPN = 0;
function searchSeg(sg, Q, out) {
  if (!Q.length) return;
  var best = null, bi = -1;
  for (var i = 0; i < Q.length; i++) { var c = candRanges(sg, Q[i]); if (!best || c.n < best.n) { best = c; bi = i; } }
  if (!best || !best.n) return;
  /* one or two letters match thousands of people: those are not worth a keystroke's time; the third letter searches */
  if ((sg.tool === "contacts" || sg.tool === "entities") && best.n > 3000 && Q.length === 1 && Q[0].t.length < 3) return;
  if (STAMP.length < sg.ref.length) STAMP = new Int32Array(sg.ref.length * 2);
  STAMPN++;
  for (var k = 0; k < best.rs.length; k++) {
    var r = best.rs[k];
    for (var p = sg.off[r[0]], e = sg.off[r[1]]; p < e; p++) {
      var d = sg.post[p];
      if (STAMP[d] === STAMPN) continue;
      STAMP[d] = STAMPN;
      var score = 0, inP = 0, ok = true;
      for (var j = 0; j < Q.length; j++) {
        var s = tokScore(sg, d, Q[j]);
        if (!s) { ok = false; break; }
        score += s; if (s >= 7) inP++;
      }
      if (!ok) continue;
      if (inP === Q.length) score += 5;
      else if (Q.length > 1) score += partyFit(sg, d, Q);
      if (Q[0].num && sg.hn[d] === Q[0].t) score += 6;
      out.push({sg: sg, d: d, s: score + sg.base[d]});
    }
  }
}

/* a multi-word query that is not all in the address or name: words in one party field (an owner, a lender, a buyer)
   beat words spread over several fields, and the words in order ("capital one") beat them in any order */
function partyFit(sg, d, Q) {
  var parties = sg.parties[d]; if (!parties) return -4;
  var best = -4;
  for (var i = 0; i < parties.length; i++) {
    var w = words(parties[i][1]); if (!w.length) continue;
    var hit = function (tok, qt, last) { return tok === qt.t || qt.alts.indexOf(tok) >= 0 || (last && tok.indexOf(qt.t) === 0); };
    var all = Q.every(function (qt, k) { return w.some(function (tok) { return hit(tok, qt, k === Q.length - 1); }); });
    if (!all) continue;
    best = Math.max(best, 6);
    for (var j = 0; j + Q.length <= w.length; j++) {
      var run = true;
      for (var k = 0; k < Q.length && run; k++) run = hit(w[j + k], Q[k], k === Q.length - 1);
      if (run) { best = 12; break; }
    }
    if (best === 12) break;
  }
  return best;
}

var GROUPS = [["b", "Buildings"], ["o", "Owners"], ["p", "People"], ["l", "Listings"], ["s", "Sales"], ["f", "Filings"]];
var GROUP_TOOLS = {b: ["loanid", "owner360"], o: ["owner360"], p: ["contacts"], l: ["marketiq"], s: ["mamfdeals", "marketiq", "topa"], f: ["topa"]};
var SALE_PRI = {mamfdeals: 0, marketiq: 1, loanid: 2, topa: 3};

function search(D, q, opt) {
  opt = opt || {};
  var t0 = now();
  var Q = qparse(q);
  var r0 = searchQ(D, q, Q, opt);
  /* nothing found: one spelling fix (edit distance 1-2 on a word of 4+ letters), shown as "Showing results for" */
  if (!r0.n && !opt.noFix && D.tools.loanid) {
    var fx = suggest(D, q, true);
    if (fx.mean && fx.mean.q) { var r1 = searchQ(D, fx.mean.q, qparse(fx.mean.q), opt); if (r1.n) { r1.q = q; r1.corrected = fx.mean.q; r1.ms = now() - t0; return r1; } }
  }
  r0.ms = now() - t0;
  return r0;
}
function searchQ(D, q, Q, opt) {
  var t0 = now();
  var hits = [];
  if (Q.length) Object.keys(D.segs).forEach(function (k) { searchSeg(D.segs[k], Q, hits); });
  hits.sort(function (a, b) { return b.s - a.s; });
  var byKind = {b: [], o: [], p: [], l: [], s: [], f: []};
  var seenGroup = new Set(), lidHit = new Set(), seenSale = new Set(), seenOwner = new Set(), seenCard = new Set();
  /* a phone number (4 digits and up, with or without punctuation) or an email address: People first */
  var dq = digitsQuery(q), eq = dq ? null : emailQuery(q), exactP = false;
  if (dq) phoneHits(D, dq).forEach(function (c) { if (!cardOpenable(D, c)) return; seenCard.add(c); byKind.p.push({card: c, s: 100, how: "phone"}); });
  if (eq) emailHits(D, eq).forEach(function (c) { if (!cardOpenable(D, c)) return; seenCard.add(c); byKind.p.push({card: c, s: 100, how: "email"}); });
  for (var i = 0; i < hits.length; i++) if (hits[i].sg.kind[hits[i].d] === "b" && hits[i].sg.tool === "loanid") lidHit.add(hits[i].sg.ref[hits[i].d]);
  for (i = 0; i < hits.length; i++) {
    var h = hits[i], ref = h.sg.ref[h.d], kind = h.sg.kind[h.d];
    if (kind === "p") {
      if (!seenCard.has(h.d) && cardOpenable(D, h.d)) {
        /* critic A5: the person whose full name is exactly the query comes first, far ahead of a match in a company,
           title or email */
        var ex = exactPerson(D, h.d, Q); if (ex) exactP = true;
        seenCard.add(h.d); byKind.p.push({card: h.d, s: h.s + (ex ? 60 : 0), how: "name", sg: h.sg, d: h.d});
      }
      continue;
    }
    if (kind === "o") {   /* an owner found by its name and by an entity name: once */
      var oR = D.rec(ref); if (!oR) continue;
      if (seenOwner.has(oR.ref)) continue; seenOwner.add(oR.ref);
    }
    if (kind === "s") {   /* the same CoStar sale in several tools: once, from the highest-priority tool */
      var g = D.saleOf.get(ref);
      if (g != null) {
        if (seenGroup.has(g)) continue;
        seenGroup.add(g);
        var mem = D.groups[g], bestRef = ref, bp = SALE_PRI[toolOfRef(ref)];
        for (var m = 0; m < mem.length; m++) { var tl = toolOfRef(mem[m]); if (tl !== "loanid" && D.byRef.has(mem[m]) && SALE_PRI[tl] < bp) { bp = SALE_PRI[tl]; bestRef = mem[m]; } }
        if (bestRef !== ref) { var hb = findDoc(D, bestRef); if (hb) h = {sg: hb.sg, d: hb.d, s: h.s}; }
      }
      /* the same sale in two tools that the index did not group: same date, price and house number */
      var so = D.rec(h.sg.ref[h.d]); so = so ? so.o : {};
      var skey = so.date ? so.date + "|" + (so.price || "") + "|" + firstNum(so.addr) + "|" + (so.units || "") : null;
      if (skey) { if (seenSale.has(skey)) continue; seenSale.add(skey); }
    }
    if (kind === "b" && h.sg.tool === "owner360") {   /* an Owner 360 property that is the same building as a LoanID hit is that row */
      var dup = D.edges(ref).some(function (e) { return e[1] === "same" && lidHit.has(e[0]); });
      if (dup) continue;
    }
    byKind[kind].push(h);
  }
  byKind.p.sort(function (a, b) { return b.s - a.s; });
  var want = opt.group ? [opt.group] : ["b", "o", "p", "l", "s", "f"];
  var nonEmpty = want.filter(function (k) { return byKind[k].length; }).length;
  var per = opt.group ? (opt.limit || 300) : (nonEmpty <= 2 ? 5 : 3);
  /* People in the panel: one row per person (the same name and number on several records once, "and N more") */
  var people = byKind.p;
  if (!opt.group && people.length > 1 && D.C) {
    var rows = [], byP = new Map();
    for (var pi = 0; pi < people.length && pi < 60 && rows.length <= per; pi++) {
      var pk = personRowKey(D, people[pi].card), ex = byP.get(pk);
      if (ex) { ex.more = (ex.more || 0) + 1; continue; }
      byP.set(pk, people[pi]); rows.push(people[pi]);
    }
    people = rows.concat(people.slice(pi));
  }
  var groups = [];
  GROUPS.forEach(function (G) {
    if (want.indexOf(G[0]) < 0) return;
    var list = G[0] === "p" ? people : byKind[G[0]];
    var loading = GROUP_TOOLS[G[0]].filter(function (t) { return !D.tools[t]; });
    if (!list.length && !loading.length) return;
    groups.push({key: G[0], label: G[1], one: {b: "building", o: "owner", p: "person", l: "listing", s: "sale", f: "filing"}[G[0]], total: G[0] === "p" ? byKind.p.length : list.length,
      rows: list.slice(0, per).map(function (x) { return G[0] === "p" ? fmtPerson(D, x, Q, x.how) : fmtHit(D, x, Q); }),
      loading: loading.map(function (t) { return TOOL_NAME[t] || t; })});
  });
  /* a phone, an email or a person's exact full name: People is the first group (critic A5) */
  if (dq || eq || exactP) groups.sort(function (a, b) { return (a.key === "p" ? 0 : 1) - (b.key === "p" ? 0 : 1); });
  return {q: q, groups: groups, ms: now() - t0, n: groups.reduce(function (s, g) { return s + g.total; }, 0), ready: !!D.tools.loanid, peopleFirst: !!(dq || eq || exactP)};
}
function exactPerson(D, i, Q) {
  if (!D.C || Q.length < 2) return false;
  var nm = D.C.get(D.C.rows[i], "name"); if (!nm) return false;
  return words(nm).join(" ") === Q.map(function (x) { return x.t; }).join(" ");
}
function findDoc(D, ref) {
  var tl = toolOfRef(ref), sg = D.segs[tl]; if (!sg) return null;
  if (!sg._ix) { sg._ix = new Map(); for (var i = 0; i < sg.ref.length; i++) sg._ix.set(sg.ref[i], i); }
  var d = sg._ix.get(ref);
  return d == null ? null : {sg: sg, d: d};
}

var ROLE = {owner: "Owner", lender: "Lender", buyer: "Bought by", seller: "Sold by", broker: "Listed by", "buyer broker": "Buyer broker", entity: "Owns through"};
function fmtHit(D, h, Q) {
  var ref = h.sg.ref[h.d], kind = h.sg.kind[h.d], R = D.rec(ref), o = R ? R.o : {};
  if (R) ref = R.ref;
  var row = {ref: ref, kind: kind, tool: toolOfRef(ref), title: "", sub: "", units: null, unitsWord: "", src: "", why: ""};
  var place = function (city, st) { return [city, st].filter(Boolean).join(", "); };
  var withName = function (name, addr) { addr = shortAddr(addr); name = prettyName(name); return name && addr && name.toLowerCase() !== addr.toLowerCase() ? name + ", " + addr : name || addr || ""; };
  if (kind === "b") {
    row.title = withName(o.name, o.addr);
    row.sub = place(o.city, o.st) || MARKET[o.market] || "";
    row.units = R && R.t === "lid" ? unitsOf(D, ref).units : o.units;
    var tools = [toolOfRef(ref)];
    row.toolRefs = {}; row.toolAddr = {};
    D.edges(ref).forEach(function (e) {
      if (e[1] !== "same") return;
      var t = toolOfRef(e[0]); tools.push(t);
      /* the first record of each other tool, so the results page can open it there (critic P4) */
      if (!row.toolRefs[t] && t !== row.tool && D.byRef.has(e[0])) { row.toolRefs[t] = e[0]; if (t === "loanid") { var lx = D.rec(e[0]); if (lx && lx.o.addr) row.toolAddr[t] = lx.o.addr; } }
    });
    row.src = srcText(tools); row.tools = orderTools(uniq(tools));
  } else if (kind === "o") {
    row.title = prettyName(o.name);
    var nb = o.n_props;
    row.sub = [place(o.hq_city, o.hq_state), nb ? nb + (nb === 1 ? " building" : " buildings") : ""].filter(Boolean).join(", ");
    row.units = o.units;
    row.src = "Owner 360"; row.tools = ["owner360"];
  } else if (kind === "l") {
    row.title = withName(o.name, o.addr);
    var st = miqStatus(o, S.today || etToday(), S.shelf);
    row.sub = st === "Closed" && o.price ? "Closed " + (mdy(o.sold) || "") + " for " + money(o.price) : (o.ask ? "Asking " + money(o.ask) : "Asking not given") + (o.on_market ? ", listed " + mdy(o.on_market) : "");
    if (st !== "Active" && st !== "Closed") row.sub = NM.miqStatus(st) + (o.on_market ? ", listed " + mdy(o.on_market) : "");
    row.units = o.units;
    row.src = "MarketIQ"; row.tools = ["marketiq"];
  } else if (kind === "s") {
    row.title = withName(o.name, o.addr);
    if (o.city && row.title.indexOf(o.city) < 0 && R.t !== "topac") row.title += ", " + o.city;
    row.sub = saleSub(o);
    row.units = o.units;
    var g = D.saleOf.get(ref);
    var st2 = g != null ? D.groups[g].map(toolOfRef) : [toolOfRef(ref)];
    row.src = srcText(st2); row.tools = orderTools(uniq(st2));
    row.toolRefs = {}; row.toolAddr = {};
    if (g != null) D.groups[g].forEach(function (m) { var t = toolOfRef(m); if (!row.toolRefs[t] && t !== row.tool && D.byRef.has(m)) { row.toolRefs[t] = m; if (t === "loanid") { var lx = D.rec(m); if (lx && lx.o.addr) row.toolAddr[t] = lx.o.addr; } } });
  } else if (kind === "f") {
    row.title = withName(o.name, o.addr);
    row.sub = NM.topaTab(o.tab, o.type) + (o.date ? " filed " + mdy(o.date) : "");
    row.units = o.units;
    row.src = "TOPA Tracker"; row.tools = ["topa"];
  }
  /* LoanID's own address for a LoanID row: "Open in LoanID" falls back to it when LoanID re-keyed the id */
  if (row.tool === "loanid" && o.addr) row.lidAddr = o.addr;
  /* when the words matched a party (owner, lender, buyer, broker) rather than the address, say who */
  var parties = h.sg.parties[h.d];
  if (parties) {
    var miss = Q.filter(function (qt) { return tokScore(h.sg, h.d, qt) < 6; });
    if (miss.length) {
      for (var i = 0; i < parties.length; i++) {
        var ptoks = " " + tokset([parties[i][1]]).join(" ") + " ";
        if (miss.every(function (qt) { return ptoks.indexOf(" " + qt.t) >= 0 || qt.alts.some(function (a) { return ptoks.indexOf(" " + a + " ") >= 0; }); })) {
          var who = parties[i][0] === "lender" ? prettyLender(parties[i][1]) : prettyName(String(parties[i][1]).split(" ; ")[0]);
          row.why = (kind === "s" && parties[i][0] === "broker" ? "Listing broker" : ROLE[parties[i][0]] || "") + " " + who;
          if (kind === "s") row.sub = row.why + ", " + saleSub(o).replace(/^S/, "s").replace(/^U/, "u");
          else row.sub = row.why + (row.sub ? ", " + row.sub : "");
          break;
        }
      }
    }
  }
  if (row.units != null) row.unitsWord = int(row.units) + (row.units === 1 ? " unit" : " units");
  if (kind !== "o") row.watchRef = canon(D, ref);
  if (row.watchRef && row.watchRef !== ref) { var WR = D.rec(row.watchRef); row.watchLabel = WR ? shortAddr(WR.o.addr) || prettyName(WR.o.name) : row.title; row.watchAddr = WR ? WR.o.addr || "" : ""; }
  return row;
}
/* "which tools", named in full; all five reads "All five tools" so the column stays one line */
function srcText(tools) {
  var t = orderTools(uniq(tools));
  if (t.length >= 5) return "All five tools";
  return t.map(function (x) { return x === "topa" && t.length > 2 ? "TOPA" : TOOL_NAME[x]; }).join(", ");
}
function saleSub(o) {
  if (o.pending) return "Under contract" + (o.price ? ", " + money(o.price) : "");
  return (o.date ? "Sold " + mdy(o.date) : "Sold") + (o.price ? " for " + money(o.price) : "");
}
function orderTools(a) { var O = ["loanid", "owner360", "topa", "marketiq", "mamfdeals"]; return a.filter(Boolean).sort(function (x, y) { return O.indexOf(x) - O.indexOf(y); }); }

/* "did you mean": the nearest dictionary word (edit distance <= 2) to the last word that found nothing */
function lev(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  var prev = [], cur = [], i, j;
  for (j = 0; j <= b.length; j++) prev[j] = j;
  for (i = 1; i <= a.length; i++) {
    cur = [i]; var rowMin = i;
    for (j = 1; j <= b.length; j++) { cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); if (cur[j] < rowMin) rowMin = cur[j]; }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}
function suggest(D, q, fixOnly) {
  var Q = qparse(q), out = {only: null, mean: null};
  if (Q.length > 1) {
    var word = Q.filter(function (x) { return !x.num && x.t.length >= 3; })[0];
    if (word && !fixOnly) { var r = search(D, word.t, {noFix: true}); if (r.n) out.only = word.t; }
  }
  var bad = null;
  for (var i = Q.length - 1; i >= 0; i--) {
    if (Q[i].num || Q[i].t.length < 4) continue;
    var hit = Object.keys(D.segs).some(function (k) { var sg = D.segs[k], rg = sg.range(Q[i].t); return rg[1] > rg[0]; });
    if (!hit) { bad = Q[i]; break; }
  }
  if (bad) {
    var best = null, bd = 3;
    Object.keys(D.segs).forEach(function (k) {
      var dict = D.segs[k].dict;
      for (var j = 0; j < dict.length; j++) {
        var w = dict[j];
        if (w.length < 4 || /^\d/.test(w)) continue;
        var dd = lev(bad.t, w, 2);
        if (dd < bd || (dd === bd && best && D.segs[k].off[j + 1] - D.segs[k].off[j] > best.n)) { bd = dd; best = {w: w, n: D.segs[k].off[j + 1] - D.segs[k].off[j]}; }
      }
    });
    if (best) {
      var fixed = Q.map(function (x) { return x === bad ? best.w : x.t; }).join(" ");
      if (fixOnly) { out.mean = {q: fixed}; return out; }
      var r2 = search(D, fixed, {noFix: true});
      if (r2.n) {
        var top = null; r2.groups.forEach(function (g) { if (!top && g.rows.length) top = g.rows[0]; });
        out.mean = {q: fixed, label: top ? top.title : fixed};
      }
    }
  }
  return out;
}

/* ============================================================================================ contacts: who to call
   contacts.json.gz (INDEX_FORMAT.md "contacts.json.gz", SPEC decision 2: CONTACTS ARE INCLUDED) carries every contact
   card the five tools show a signed-in user. Here: which cards belong to a building or owner, one row per person (the
   same person from several tools merged on a shared phone, email or name, never dropping a number), grouped by role,
   each with the tools it came from and their dates; plus the people / phone / email search. Strings stay text: the
   page builds tel: and mailto: links only from values names.js validated. */
var CG = [["owner", "Owner"], ["contacts", "Owner’s contacts"], ["manager", "Property manager"], ["lender", "Lender and servicer"], ["broker", "Brokers"], ["parties", "Buyers and sellers in past sales"]];
var CG_IX = {}; CG.forEach(function (g, i) { CG_IX[g[0]] = i; });
var FIELD = {
  "loanid|deed_owner": {g: "owner", role: "Owner on the deed", sub: "deed"},
  "loanid|reonomy_contacts": {g: "contacts", role: "Contact", sub: "Reonomy"},
  "loanid|salesforce.ownership_entity": {g: "owner", role: "Ownership entity", sub: "Salesforce"},
  "loanid|salesforce.contacts": {g: "contacts", role: "Contact", sub: "Salesforce"},
  "loanid|yardi.property_phone": {g: "manager", role: "Leasing office", sub: "Yardi"},
  "loanid|yardi.owner": {g: "owner", role: "Owner", sub: "Yardi"},
  "loanid|yardi.manager": {g: "manager", role: "Property manager", sub: "Yardi"},
  "loanid|yardi.special_servicer": {g: "lender", role: "Special servicer", sub: "Yardi"},
  "loanid|trepp.special_servicer": {g: "lender", role: "Special servicer", sub: "Trepp"},
  "loanid|recorder.substitute_trustees": {g: "lender", role: "Substitute trustee", sub: "DC recorder"},
  "owner360|contacts": {g: "contacts", role: "Contact"},
  "owner360|office_phones": {g: "owner", role: "Office line"},
  "owner360|emails": {g: "owner", role: "Office email"},
  "owner360|mailing_addresses": {g: "owner", role: "Mailing address"},
  "topa|ownerName+phone+ownerAddress": {g: "owner", role: "Owner or registered agent", sub: "TOPA sheet"},
  "topa|broker": {g: "broker", role: "Broker on the filing", sub: "TOPA sheet"},
  "marketiq|broker+brokerCo": {g: "broker", role: "Listing broker"},
  "marketiq|clientContact+clientCo": {g: "contacts", role: "Seller’s contact on the listing"},
  "mamfdeals|lb": {g: "broker", role: "Listing broker on the sale"},
  "mamfdeals|bb": {g: "broker", role: "Buyer’s broker on the sale"},
  "mamfdeals|owners.principal+principalContact": {g: "parties", role: "Principal", sub: "Top Owners"},
  "mamfdeals|owners.junior+juniorContact": {g: "parties", role: "Team", sub: "Top Owners"}
};
var SRC_PRI = {owner360: 0, loanid: 1, topa: 2, marketiq: 3, mamfdeals: 4};
/* words that say nothing about a person in an email address */
var MAILWORDS = {com: 1, net: 1, org: 1, edu: 1, gov: 1, us: 1, biz: 1, info: 1, co: 1, gmail: 1, yahoo: 1, aol: 1, hotmail: 1, outlook: 1, icloud: 1, msn: 1, comcast: 1, verizon: 1, live: 1, me: 1, att: 1, mail: 1};

function ingestContacts(D, j) {
  var T = D.C = new Tbl(j && j.tables && j.tables.cards);
  D.cAsOf = (j && j.as_of) || {};
  D.cardsByRef = new Map(); D.mdoByMd = new Map(); D.ents = new Map();
  for (var i = 0; i < T.rows.length; i++) {
    var r = T.rows[i], ref = r[0];
    (D.cardsByRef.get(ref) || D.cardsByRef.set(ref, []).get(ref)).push(i);
    var also = T.get(r, "also");
    if (also && also.length) also.forEach(function (m) { (D.mdoByMd.get(m) || D.mdoByMd.set(m, []).get(m)).push(i); });
  }
  var E = new Tbl(j && j.tables && j.tables.entities);
  for (i = 0; i < E.rows.length; i++) D.ents.set(E.rows[i][0], E.get(E.rows[i], "names") || []);
  /* phone and email search: one string of every number's digits / every address, "|"-separated, with the start of each */
  var pb = ["|"], po = [], pc = [], len = 1, eb = ["|"], eo = [], ec = [], elen = 1;
  for (i = 0; i < T.rows.length; i++) {
    r = T.rows[i];
    (T.get(r, "phones") || []).forEach(function (p) { NM.phoneDigits(p).forEach(function (d) { po.push(len); pc.push(i); pb.push(d + "|"); len += d.length + 1; }); });
    (T.get(r, "emails") || []).forEach(function (e) { var s = String(e).toLowerCase(); eo.push(elen); ec.push(i); eb.push(s + "|"); elen += s.length + 1; });
  }
  D.phoneIx = {blob: pb.join(""), offs: po, cards: pc};
  D.emailIx = {blob: eb.join(""), offs: eo, cards: ec};
  /* the name search index of 38,000 cards is the costliest part: it is built in small steps AFTER the pages have
     what they need (cards, phones, emails), so Today and a record never wait for it; until it is done, People in
     search says "Searching contacts" and phone / email searches already work */
  buildPeopleSegSoon(D);
}
function addCardDoc(S2, D, i) {
  var T = D.C, r = T.rows[i], f = T.get(r, "src") + "|" + T.get(r, "field");
  var mail = (T.get(r, "emails") || []).map(function (e) { return String(e).split("@").map(function (p) { return words(p).filter(function (w) { return !MAILWORDS[w]; }).join(" "); }).join(" "); }).join(" ");
  S2.add(r[0], "p", [T.get(r, "name"), T.get(r, "company"), cardText(D, i)], mail ? [["email", mail]] : [], [T.get(r, "title")],
    (T.get(r, "src") === "owner360" ? 2 : 1.5) + ((T.get(r, "phones") || []).length ? 1 : 0) + ((T.get(r, "emails") || []).length ? 0.5 : 0) - (FIELD[f] && FIELD[f].g === "broker" ? 0.5 : 0));
}
function buildPeopleSegSoon(D) {
  var T = D.C, S2 = new Seg("contacts"), i = 0;
  if (self.__syncContacts) { for (; i < T.rows.length; i++) addCardDoc(S2, D, i); D.segs.contacts = S2.finish(); D.segs.entities = buildEntitySeg(D); D.tools.contacts = true; return; }
  var step = function () {
    if (D.C !== T) return;   /* a newer contacts file replaced this one */
    var end = Math.min(T.rows.length, i + 2500);
    for (; i < end; i++) addCardDoc(S2, D, i);
    if (i < T.rows.length) { setTimeout(step, 0); return; }
    D.segs.contacts = S2.finish(); D.segs.entities = buildEntitySeg(D); D.tools.contacts = true;
    if (D === S.cur) post({ev: "progress", tools: Object.keys(D.tools), file: "contacts.json.gz"});
  };
  setTimeout(step, 0);
}
/* a card's own words for the name search: name, company, the free text without its phones and emails; title as a weak
   field; the address part of an email (not gmail / com) weaker still */
function cardText(D, i) {
  var T = D.C, r = T.rows[i];
  var text = T.get(r, "text");
  if (text && /^Sources:/.test(text)) text = null;   /* Owner 360's "Sources: Reonomy, Yardi" names tools, not people */
  if (text) text = String(text).replace(/[A-Za-z0-9._%+'\-]+@[A-Za-z0-9.\-]+/g, " ").replace(/[\d().+\-\s]{7,}/g, " ").replace(/\s+/g, " ").trim();
  return text || null;
}
function buildPeopleSeg(D) { var S2 = new Seg("contacts"); for (var i = 0; i < D.C.rows.length; i++) addCardDoc(S2, D, i); return S2.finish(); }
function buildEntitySeg(D) {
  var S2 = new Seg("entities");
  D.ents.forEach(function (names, ref) { S2.add(ref, "o", [], names.slice(0, 40).map(function (n) { return ["entity", n]; }), [], 1); });
  return S2.finish();
}
/* the records whose cards a building shows: itself, its direct same / part-of links, and the Owner 360 owner of any
   Owner 360 property among them; an owner shows only its own cards */
function contactRefs(D, ref) {
  var R = D.rec(ref); if (!R) return [];
  if (R.t === "o360o") return [R.ref];
  var out = [R.ref];
  D.edges(R.ref).forEach(function (e) { if (e[1] !== "possible" && D.byRef.has(e[0])) out.push(e[0]); });
  out.slice().forEach(function (r) { var x = D.rec(r); if (x && x.t === "o360p" && x.o.owner_ref) { var ow = D.rec(x.o.owner_ref); if (ow) out.push(ow.ref); } });
  return uniq(out);
}
/* the card rows of those records, plus the MAMF Deals Top Owners entries that name one of their sales */
function cardIdxOf(D, refs) {
  var out = [], seen = new Set();
  refs.forEach(function (r) {
    (D.cardsByRef.get(r) || []).forEach(function (i) { if (!seen.has(i)) { seen.add(i); out.push({i: i, via: r}); } });
    if (r.indexOf("md:") === 0) (D.mdoByMd.get(r) || []).forEach(function (i) { if (!seen.has(i)) { seen.add(i); out.push({i: i, via: r}); } });
  });
  return out;
}
function coKey(s) { return NM.key(String(s || "").replace(/\b(l\.?l\.?c|inc|lp|llp|ltd|corp|co|the)\b\.?/gi, " ")); }
/* a contact card (index row, or a card built from the live detail) as the page shows it */
function cardView(D, c, ctx) {
  var f = c.src + "|" + c.field, info = FIELD[f] || {g: "contacts", role: c.role || "Contact"};
  var g = info.g, role = info.role, when = null, whenTxt = null;
  /* the same dates the sections print (build.json as_of), else the contacts file's own */
  var B = D.asOf(), C0 = D.cAsOf || {}, via = c.via ? D.rec(c.via) : null;
  var A = {loanid: Object.assign({}, C0.loanid || {}, B.loanid || {}), owner360: B.owner360_build || B.owner360 || C0.owner360, mamfdeals: B.mamfdeals || C0.mamfdeals};
  /* each source's date: the tool's data date, or the date of the record the card came from */
  var whenTitle = null;
  /* a card read live from /terminal/detail carries the same date as the section it belongs to: the live read is of the
     same snapshot, and Owner 360's data date is its owners.json build, not the snapshot's */
  if (c.src === "loanid") { var mk = via ? via.o.market : null; when = (A.loanid || {})[mk] || null; whenTitle = when ? "From LoanID’s snapshot of " + mdy(when) : null; }
  else if (c.src === "owner360") { when = A.owner360 || null; whenTitle = when ? "Owner 360 data as of " + mdy(when) : null; }
  else if (c.src === "topa") { when = via ? via.o.date : null; whenTitle = when ? "From the TOPA filing of " + mdy(when) : null; }
  else if (c.src === "marketiq") { when = via ? via.o.on_market : null; whenTitle = when ? "From the MarketIQ listing of " + mdy(when) : null; }
  else if (c.src === "mamfdeals") { var sale = via && via.t === "md" && !/^owners./.test(c.field); when = sale ? via.o.date : A.mamfdeals; whenTitle = when ? (sale ? "From the MAMF Deals sale of " : "MAMF Deals Top Owners, as of ") + mdy(when) : null; }
  whenTxt = when ? mdy(when) : null;
  /* a Top Owners entry: the buyer of this building's newest sale is its owner; otherwise a party to a past sale */
  if (/^owners\./.test(c.field) && ctx && ctx.sales) {
    var k = coKey(c.company), hit = null;
    ctx.sales.forEach(function (s) { if (hit) return; if (k && coKey(s.buyer) === k) hit = {as: "buyer", s: s}; else if (k && coKey(s.seller) === k) hit = {as: "seller", s: s}; });
    if (hit && hit.as === "buyer" && ctx.newest && hit.s.date === ctx.newest.date) { g = c.field === "owners.principal+principalContact" ? "owner" : "contacts"; role = (c.field === "owners.principal+principalContact" ? "Principal" : "Team") + " of the buyer, " + (mdy(hit.s.date) || "latest sale"); }
    else if (hit) role = (c.field === "owners.principal+principalContact" ? "Principal" : "Team") + " of the " + hit.as + ", sale of " + (mdy(hit.s.date) || "unknown date");
    when = A.mamfdeals || null; whenTxt = when ? mdy(when) : null; whenTitle = when ? "MAMF Deals Top Owners, as of " + mdy(when) : "MAMF Deals Top Owners";
  }
  var name = c.name ? NM.name(c.name) || String(c.name) : null;
  var text = c.text && !/^Sources:/.test(c.text) ? String(c.text) : null;
  /* Owner 360's own office line, email and mailing address belong to the owner group: they carry its name */
  var company0 = c.company;
  if (!name && !company0 && c.src === "owner360" && c.field !== "contacts") { var OW = D.rec(c.ref); if (OW && OW.t === "o360o") company0 = OW.o.name; }
  if (text) {   /* "John Smith 202-555-0147": the person's name is what is left after the number and address */
    var left = text.replace(/[A-Za-z0-9._%+'\-]+@[A-Za-z0-9.\-]+/g, " ").replace(/(?:\+?1[\s.\-]?)?\(?\d{3}\)?[\s.\-]*\d{3}[\s.\-]*\d{4}/g, " ").replace(/[|;,\/\n\r\t]+/g, " ").replace(/\s+/g, " ").trim();
    if (!name && left && left.length <= 60 && /[a-z]/i.test(left)) { name = NM.name(left) || left; text = null; }
    /* a cell that only repeats the name, numbers and addresses shown beside it is not printed again */
    else if (name && (!/[a-z]{2}/i.test(left) || NM.key(left) === NM.key(name) || NM.key(left) === NM.key(c.name))) text = null;
    else if (!name && !/[a-z]{2}/i.test(left)) text = null;
  }
  var ph = [];
  (c.phones || []).forEach(function (p) { NM.phones(p).forEach(function (x) { ph.push(x); }); });
  var em = (c.emails || []).map(function (e) { return NM.email(e); });
  var srcSub = info.sub || (c.src === "owner360" && c.text && /^Sources:/.test(c.text) ? "from " + String(c.text).slice(9).trim() : null);
  return {g: g, role: role, name: name, title: c.title ? NM.title(c.title) || String(c.title) : null, company: company0 ? NM.name(company0) || String(company0) : null,
    phones: ph, emails: em, address: c.address ? String(c.address) : null, website: c.website ? NM.website(c.website) : null, text: text,
    source: {tool: c.src, sub: srcSub, when: when, whenTxt: whenTxt, whenTitle: whenTitle, ref: c.via || c.ref}};
}
function cardFromRow(D, i, via) {
  var T = D.C, r = T.rows[i];
  return {ref: r[0], via: r[0].indexOf("mdo:") === 0 ? via : r[0], src: T.get(r, "src"), field: T.get(r, "field"), role: T.get(r, "role"), name: T.get(r, "name"), title: T.get(r, "title"),
    company: T.get(r, "company"), phones: T.get(r, "phones") || [], emails: T.get(r, "emails") || [], address: T.get(r, "address"), website: T.get(r, "website"), text: T.get(r, "text"), idx: i};
}
/* cards from a live /terminal/detail answer (worker/CONTRACT.md), in the same shape as the index's */
function lst(v) { return v == null ? [] : Array.isArray(v) ? v.filter(function (x) { return x != null && x !== ""; }).map(String) : [String(v)]; }
function detailCards(it) {
  var out = []; if (!it || !it.ok || !it.data) return out;
  var x = it.data, ref = it.ref, live = it.as_of ? String(it.as_of).slice(0, 10) : null;
  var add = function (src, field, o) {
    var c = Object.assign({ref: ref, via: ref, src: src, field: field, live: live, phones: [], emails: []}, o);
    c.phones = lst(c.phones); c.emails = lst(c.emails);
    if (c.name || c.company || c.phones.length || c.emails.length || c.address || c.text) out.push(c);
  };
  if (it.tool === "loanid") {
    if (x.deed_owner && (x.deed_owner.name || x.deed_owner.mailing_address)) add("loanid", "deed_owner", {name: x.deed_owner.name, address: x.deed_owner.mailing_address});
    (x.reonomy_contacts || []).forEach(function (c) { add("loanid", "reonomy_contacts", {name: c.name, company: c.company, title: c.title, phones: c.phone, emails: c.email}); });
    if (x.salesforce) {
      if (x.salesforce.ownership_entity) add("loanid", "salesforce.ownership_entity", {company: x.salesforce.ownership_entity});
      (x.salesforce.contacts || []).forEach(function (c) { add("loanid", "salesforce.contacts", {name: c.name, phones: c.phones, emails: c.emails}); });
    }
    (x.yardi || []).forEach(function (y) {
      if (y.property_phone) add("loanid", "yardi.property_phone", {name: y.name, phones: y.property_phone});
      if (y.owner) add("loanid", "yardi.owner", {company: y.owner.company, name: y.owner.contact, phones: y.owner.phone, emails: y.owner.email, website: y.owner.website});
      if (y.manager) add("loanid", "yardi.manager", {company: y.manager.company, name: y.manager.contact, phones: y.manager.phone, emails: y.manager.email, website: y.manager.website});
      if (y.special_servicer) add("loanid", "yardi.special_servicer", {company: y.special_servicer});
    });
    if (x.trepp_loan && x.trepp_loan.special_servicer) add("loanid", "trepp.special_servicer", {company: x.trepp_loan.special_servicer});
    var st = new Set(); (x.recorder_filings || []).forEach(function (f) { lst(f.substitute_trustees).forEach(function (n) { st.add(n); }); });
    Array.from(st).sort().forEach(function (n) { add("loanid", "recorder.substitute_trustees", {name: n}); });
  } else if (it.tool === "owner360") {
    (x.contacts || []).forEach(function (c) { var s = lst(c.sources); add("owner360", "contacts", {name: c.name, title: c.title, company: c.company, phones: c.phones, emails: c.emails, text: s.length ? "Sources: " + s.join(", ") : null}); });
    if (lst(x.office_phones).length) add("owner360", "office_phones", {phones: x.office_phones});
    if (lst(x.emails).length) add("owner360", "emails", {emails: x.emails});
    lst(x.mailing_addresses).forEach(function (a) { add("owner360", "mailing_addresses", {address: a}); });
  } else if (it.tool === "marketiq") {
    if (x.broker || x.broker_company) add("marketiq", "broker+brokerCo", {name: x.broker, company: x.broker_company});
    if (x.client_contact || x.client_company) add("marketiq", "clientContact+clientCo", {company: x.client_company, text: x.client_contact, phones: phonesInText(x.client_contact), emails: emailsInText(x.client_contact)});
  }
  return out;
}
function phonesInText(s) { var m = String(s || "").match(/(?:\+?1[\s.\-]?)?\(?\d{3}\)?[\s.\-]*\d{3}[\s.\-]*\d{4}/g); return m || []; }
function emailsInText(s) { var m = String(s || "").match(/[A-Za-z0-9._%+'\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,24}/g); return m || []; }

/* one row per person. A card with a person's name is a person; one without (an office line, an ownership entity, a
   mailing address) is a company line. Two cards are one row when they carry the same name (person or company), or when
   they share a valid phone or an email AND are both company lines, or both people whose names agree ("John Smith" and
   "John A. Smith", "J. Smith"). A person and a company line never merge on a shared switchboard number, and neither do two
   different people: the number is then shown on both rows. Every phone and email of every card is kept. */
function nameToks(n) { return NM.name(n || "").toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter(function (w) { return w.length > 1 && !/^(jr|sr|ii|iii|iv|mr|mrs|ms|dr)$/.test(w); }); }
function namesAgree(a, b) {
  var x = nameToks(a), y = nameToks(b); if (!x.length || !y.length) return false;
  var sub = function (p, q) { return p.every(function (w) { return q.indexOf(w) >= 0; }); };
  if (sub(x, y) || sub(y, x)) return true;
  return x[x.length - 1] === y[y.length - 1] && x[0].charAt(0) === y[0].charAt(0);
}
function mergeRows(views) {
  views = views.slice().sort(function (a, b) { return CG_IX[a.g] - CG_IX[b.g] || SRC_PRI[a.source.tool] - SRC_PRI[b.source.tool]; });
  var rows = [], byKey = new Map();
  var keysOf = function (v) {
    var k = [];
    v.phones.forEach(function (p) { if (p.digits && p.digits.length === 10) k.push("p" + p.digits); });
    v.emails.forEach(function (e) { if (e.addr) k.push("e" + e.addr.toLowerCase()); });
    return k;
  };
  var index = function (row, k) { var l = byKey.get(k) || []; if (l.indexOf(row) < 0) l.push(row); byKey.set(k, l); };
  views.forEach(function (v) {
    var person = !!v.name, dk = NM.key(v.name || v.company || "") || null, ks = keysOf(v);
    var row = dk ? (byKey.get("n" + dk) || [])[0] : null;
    if (!row) {
      var cands = [];
      ks.forEach(function (k) { (byKey.get(k) || []).forEach(function (r) { if (cands.indexOf(r) < 0) cands.push(r); }); });
      row = cands.filter(function (r) { return person ? r.person && r.names.some(function (n) { return namesAgree(n, v.name); }) : !r.person; })[0] || null;
    }
    if (!row) { row = {g: v.g, person: person, names: [], titles: [], companies: [], roles: [], phones: [], emails: [], addresses: [], websites: [], texts: [], sources: [], cards: []}; rows.push(row); }
    (v.cards || []).forEach(function (i) { if (row.cards.indexOf(i) < 0) row.cards.push(i); });
    if (v.sold) row.sold = true; if (v.buyer) row.buyerLine = true;
    if (CG_IX[v.g] < CG_IX[row.g]) row.g = v.g;
    if (person) row.person = true;
    var push = function (a, x, keyf) { if (x == null || x === "") return; var kx = keyf ? keyf(x) : String(x).toLowerCase(); if (!a.some(function (y) { return (keyf ? keyf(y) : String(y).toLowerCase()) === kx; })) a.push(x); };
    push(row.names, v.name, NM.key); push(row.titles, v.title); push(row.companies, v.company, coKey); push(row.roles, v.role); push(row.addresses, v.address, NM.key); push(row.texts, v.text);
    if (v.website) push(row.websites, v.website, function (w) { return String(w.text).toLowerCase(); });
    v.phones.forEach(function (p) { push(row.phones, p, function (q) { return q.digits ? "d" + q.digits + (q.ext || "") : "r" + q.raw; }); });
    v.emails.forEach(function (e) { push(row.emails, e, function (q) { return String(q.addr).toLowerCase(); }); });
    /* one line per tool and source, with the newest date any of its cards has */
    var src = row.sources.filter(function (x) { return x.tool === v.source.tool && (x.sub || "") === (v.source.sub || ""); })[0];
    if (!src) row.sources.push(Object.assign({}, v.source));
    else if (v.source.when && (!src.when || v.source.when > src.when)) { src.when = v.source.when; src.whenTxt = v.source.whenTxt; src.whenTitle = v.source.whenTitle; }
    ks.forEach(function (k) { index(row, k); });
    if (dk) index(row, "n" + dk);
    if (v.name && v.company) index(row, "n" + NM.key(v.name));
  });
  rows.forEach(function (r) {
    /* a row with any card of the seller of the newest sale is the seller's (critic B2): past sales, "Sold the building" first */
    if (r.sold) { r.g = "parties"; r.roles.sort(function (a, b) { return (/^Sold the building/.test(b) ? 1 : 0) - (/^Sold the building/.test(a) ? 1 : 0); }); }
    r.display = r.names[0] || r.companies[0] || (r.addresses.length ? "Mailing address" : r.phones.length ? "Phone" : r.emails.length ? "Email" : "Contact");
    r.companies = r.companies.filter(function (c) { return coKey(c) !== coKey(r.display); });
    r.otherNames = r.names.slice(1);
    r.callable = r.phones.some(function (p) { return p.ok; }) || r.emails.some(function (e) { return e.ok; });
    delete r.person;
  });
  /* in each group: people you can call first, then by name */
  rows.sort(function (a, b) { return CG_IX[a.g] - CG_IX[b.g] || (b.callable ? 1 : 0) - (a.callable ? 1 : 0) || String(a.display).localeCompare(String(b.display)); });
  return rows;
}
/* the "Who to call" model of a building or an owner; `detail` = live /terminal/detail items (their cards join the
   index's; nothing is dropped) */
/* critic P2: a sale whose price per unit is under 35% of the sale before it (within 24 months) is most likely a part
   interest (the record page's own rule, partialPrices): it carries .partial and never makes its buyer "the owner".
   LoanID's last sale (CoStar) takes part only as the sale before; each sale is counted once (sameSale). */
function newestSales(D, refs) {
  var rows = [], gseen = new Set();
  refs.map(function (r) { return D.rec(r); }).filter(function (x) {
    return x && (((x.t === "md" || x.t === "miqs") && isDate(x.o.date) && !x.o.pending) || (x.t === "lid" && isDate(x.o.sale_date) && x.o.sale_price));
  }).sort(function (a, b) { return SALE_PRI[toolOfRef(a.ref)] - SALE_PRI[toolOfRef(b.ref)]; }).forEach(function (x) {
    var g = D.saleOf.get(x.ref);   /* the index's own grouping of one CoStar sale in several tools, then the page's rule */
    if (g != null) { if (gseen.has(g)) return; gseen.add(g); }
    var row = saleRow(D, x.ref, [x.ref], null, x.t === "lid");
    if (g != null) row.members = D.groups[g].filter(function (r) { return D.byRef.has(r); });
    var t = rows.filter(function (y) { return sameSale(y, row); })[0];
    if (t) { fillSale(t, row); t.members = t.members.concat(row.members); } else rows.push(row);
  });
  rows.sort(function (a, b) { return String(b.date).localeCompare(String(a.date)) || SALE_PRI[a.tool] - SALE_PRI[b.tool]; });
  partialPrices(rows);
  var lid = rows.filter(function (r) { return r.tool === "loanid"; })[0];
  return rows.filter(function (r) { return r.tool !== "loanid"; }).map(function (r) {
    return {ref: r.ref, tool: r.tool, date: r.date, buyer: rawOf(D, r, "buyer"), seller: rawOf(D, r, "seller"), partial: r.partial || null, notWhole: notWhole(D, r.members), off: offMarket(D, r.members),
      later: !!(lid && days(r.date, lid.date) > 30 && !(r.price && lid.price && days(r.date, lid.date) <= 400 && Math.abs(r.price - lid.price) <= 0.005 * lid.price))};   /* (not the same deed recorded later) */   /* LoanID has a later, different sale: this buyer has sold since */
  });
}
/* the short check a people search puts beside the card number in the address (?p=<card>.<h4>): never the name itself */
function h4(s) { var h = 2166136261; s = String(s || ""); for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return ((h >>> 0) & 0xffff).toString(16).padStart(4, "0"); }
function contactsModel(D, ref, detail, point) {
  var R = D.rec(ref); if (!R) return {ok: false};
  if (!D.C) return {ok: true, loading: true, groups: [], n: 0};
  var refs = contactRefs(D, R.ref);
  /* recorded sales of this building, newest first (MAMF Deals, then MarketIQ, closed only): for Top Owners (is the
     company the buyer of the newest sale?) and for who owns it now (critic B2) */
  var sales = newestSales(D, refs);
  /* the newest WHOLE sale decides who owns it now; a newer part-interest sale only adds its buyer (critic P2) */
  var whole = sales.filter(function (s) { return !s.partial && !s.notWhole && !buyerIsSeller(s); });
  /* a transfer outside the market names a new owner only when its seller is who bought before (Kite's merger is not a sale by JRK) */
  whole = whole.filter(function (s, i) { var p = whole.slice(i + 1).filter(function (x) { return x.buyer; })[0]; 
    return !s.off || !p || anyParty(partiesOf(p.buyer), s.seller, {}) || anyParty(refs.filter(function (r) { return r.indexOf("o360:") === 0; }).map(function (r) { return D.rec(r).o.name; }), s.buyer, {}); });   /* or Owner 360 already names its buyer (Apollo, Bridge) */
  var ctx = {sales: sales, newest: whole[0] || null};
  var P0 = sales[0] && sales[0].partial ? sales[0] : null;
  var views = cardIdxOf(D, refs).map(function (x) { var v = cardView(D, cardFromRow(D, x.i, x.via), ctx); v.cards = [x.i]; return v; });
  var live = [];
  (detail || []).forEach(function (it) { if (it && it.ok && refs.indexOf(it.ref) >= 0) detailCards(it).forEach(function (c) { live.push(cardView(D, c, ctx)); }); });
  var all = views.concat(live);
  /* critic B2: after a sale, the seller's people are not "the owner": they move to "Buyers and sellers in past sales"
     ("Sold the building 1/8/2026"), and the buyer is named under Owner even without a phone */
  var S0 = ctx.newest;
  if (S0) {
    var sk = coKey(S0.seller), bk = coKey(S0.buyer), when = mdy(S0.date);
    /* an Owner 360 group that is the seller (its name, or a company on its own cards): all its lines are the seller's */
    /* never the group that IS the buyer: Owner 360 can still hold a contact of the former owner on the group that bought it */
    var sellerGroups = sk ? refs.filter(function (r) {
      if (r.indexOf("o360:") !== 0) return false;
      var x = D.rec(r);
      if (x && bk && coKey(x.o.name) === bk) return false;
      return (x && coKey(x.o.name) === sk) || (D.cardsByRef.get(r) || []).some(function (i) { return coKey(D.C.get(D.C.rows[i], "company")) === sk; });
    }) : [];
    if (sk && sk !== bk) all.forEach(function (v) {
      if (v.g === "parties" || v.g === "broker" || v.g === "lender") return;
      var grp = v.source && v.source.tool === "owner360" && sellerGroups.indexOf(v.source.ref) >= 0;
      if (grp || coKey(v.company) === sk || coKey(v.name) === sk) { v.g = "parties"; v.role = "Sold the building " + when; v.sold = true; }
    });
    if (S0.buyer && bk && bk !== sk && !S0.later) all.push({g: "owner", role: "Bought the building " + when, name: null, title: null, company: NM.name(S0.buyer) || String(S0.buyer), phones: [], emails: [], address: null, website: null, text: null,
      source: {tool: S0.tool, sub: "sale", when: S0.date, whenTxt: when, whenTitle: "From the " + TOOL_NAME[S0.tool] + " sale of " + when, ref: S0.ref}, buyer: true});
  }
  /* a newer sale at a part-interest price: its buyer is listed under Owner as having bought an interest; nobody moves */
  if (P0 && P0.buyer && coKey(P0.buyer) && coKey(P0.buyer) !== coKey(P0.seller) && !(S0 && coKey(S0.buyer) === coKey(P0.buyer))) {
    var pw = mdy(P0.date);
    all.push({g: "owner", role: "Bought an interest " + pw + " (price looks partial)", name: null, title: null, company: NM.name(P0.buyer) || String(P0.buyer), phones: [], emails: [], address: null, website: null, text: null,
      source: {tool: P0.tool, sub: "sale", when: P0.date, whenTxt: pw, whenTitle: "From the " + TOOL_NAME[P0.tool] + " sale of " + pw + ". " + P0.partial.note, ref: P0.ref}, buyer: true});
  }
  var rows = mergeRows(all);
  /* critic A3: the person a people or phone search opened this page for */
  var pm = /^(\d{1,7})\.([0-9a-f]{4})$/.exec(String(point || ""));
  if (pm) rows.forEach(function (r) { if (r.cards && r.cards.indexOf(+pm[1]) >= 0 && r.names.concat(r.companies, [r.display]).some(function (n) { return h4(NM.key(n)) === pm[2]; })) r.pointed = true; });
  var groups = CG.map(function (g) { return {key: g[0], label: g[1], rows: rows.filter(function (r) { return r.g === g[0]; })}; }).filter(function (g) { return g.rows.length; });
  var phones = new Set(), emails = new Set();
  rows.forEach(function (r) { r.phones.forEach(function (p) { if (p.ok) phones.add(p.digits); }); r.emails.forEach(function (e) { if (e.ok) emails.add(e.addr.toLowerCase()); }); });
  var owners = refs.filter(function (r) { return r.indexOf("o360:") === 0; });
  return {ok: true, ref: R.ref, refs: refs, groups: groups, n: rows.length, callable: rows.filter(function (r) { return r.callable; }).length, phones: phones.size, emails: emails.size,
    owners: owners.map(function (o) { var x = D.rec(o); return {ref: o, name: x ? prettyName(x.o.name) : o}; }), lid: refs.filter(function (r) { return r.indexOf("lid:") === 0; })[0] || null,
    asOf: D.cAsOf};
}
/* Today and the watchlist: does this building have a number or an address to call or write to? (index only) */
function contactBrief(D, ref) {
  if (!D.C || !ref) return null;
  var ph = new Set(), em = new Set();
  cardIdxOf(D, contactRefs(D, ref)).forEach(function (x) {
    var r = D.C.rows[x.i];
    (D.C.get(r, "phones") || []).forEach(function (p) { NM.phones(p).forEach(function (q) { if (q.ok) ph.add(q.digits); }); });
    (D.C.get(r, "emails") || []).forEach(function (e) { if (NM.email(e).ok) em.add(String(e).toLowerCase()); });
  });
  return ph.size || em.size ? {phones: ph.size, emails: em.size} : null;
}
/* the watchlist's call list (critic A2): ONE line per person you can call or write to, with every building of the list
   they are on; the role group kept; people of past sales (sellers, buyers' teams) left out unless asked for; numbers and
   addresses de-duplicated, none dropped. Sorted by group, then the highest LoanID priority among their buildings. */
function callList(D, items, opt) {
  opt = opt || {};
  var people = [], byName = new Map(), withC = 0, missing = [], only = opt.only || null;   /* only: these groups of people (the near page exports owners and their contacts) */
  (items || []).forEach(function (it) {
    var m = contactsModel(D, it.ref), any = false;
    if (m.ok && m.groups) m.groups.forEach(function (g) {
      if (g.key === "parties" && !opt.parties || only && only.indexOf(g.key) < 0) return;
      g.rows.forEach(function (r) {
        var ph = r.phones.filter(function (p) { return p.ok; }), em = r.emails.filter(function (e) { return e.ok; });
        if (!ph.length && !em.length || opt.leave && opt.leave(it.ref, r)) return;
        any = true;
        var nk = NM.key(r.display) || "?", keys = ph.map(function (p) { return "p" + p.digits; }).concat(em.map(function (e) { return "e" + e.addr.toLowerCase(); }));
        /* the same person on another building: the same name and a shared phone or email */
        var cand = (byName.get(nk) || []).filter(function (x) { return keys.some(function (k) { return x.keys.has(k); }); })[0];
        if (!cand) { cand = {name: r.display, nk: nk, g: g.key, group: g.label, companies: [], roles: [], phones: [], emails: [], addresses: [], keys: new Set(), sources: [], bld: [], owners: [], ownerRefs: []}; people.push(cand); (byName.get(nk) || byName.set(nk, []).get(nk)).push(cand); }
        if (CG_IX[g.key] < CG_IX[cand.g]) { cand.g = g.key; cand.group = g.label; }
        keys.forEach(function (k) { cand.keys.add(k); });
        var put = function (a, x) { if (x && !a.some(function (y) { return NM.key(y) === NM.key(x); })) a.push(x); };
        r.companies.forEach(function (c) { put(cand.companies, c); });
        r.titles.concat(r.roles).forEach(function (x) { put(cand.roles, x); });
        ph.forEach(function (p) { put(cand.phones, p.fmt + (p.note ? " (" + p.note + ")" : "")); });
        em.forEach(function (e) { put(cand.emails, e.addr); });
        r.addresses.forEach(function (a) { put(cand.addresses, a); });
        r.sources.forEach(function (s) { put(cand.sources, TOOL_NAME[s.tool] + (s.sub ? " (" + s.sub + ")" : "")); });
        if (!cand.bld.some(function (b) { return b.ref === it.ref; })) cand.bld.push({ref: it.ref, title: it.title || "", mat: it.mat || null, score: it.score != null ? it.score : null, units: it.units != null ? it.units : null});
        if (it.owner) put(cand.owners, it.owner);
        (m.owners || []).forEach(function (o) { if (cand.ownerRefs.indexOf(o.ref) < 0) cand.ownerRefs.push(o.ref); });
      });
    });
    if (any) withC++; else missing.push(it.title || it.ref);
  });
  /* critic P9, the B11 rule: a role says who someone is. Field names ("Office line", "Mailing address") are not roles
     (an owner group's own line is "Owner’s office"); the generic "Contact" goes when another role says more. */
  var FIELDISH = /^(office line|office email|mailing address|phone|email)$/i;
  people.forEach(function (p) {
    var rs = [];
    p.roles.forEach(function (x) { var y = FIELDISH.test(x) ? (p.g === "owner" ? "Owner’s office" : null) : x; if (y && !rs.some(function (z) { return z.toLowerCase() === y.toLowerCase(); })) rs.push(y); });
    if (rs.length > 1) rs = rs.filter(function (x) { return !/^contact$/i.test(x); });
    p.roles = rs;
  });
  people.forEach(function (p) {
    p.top = p.bld.reduce(function (a, b) { return b.score != null && (a == null || b.score > a) ? b.score : a; }, null);
    var mats = p.bld.filter(function (b) { return isDate(b.mat); }).sort(function (a, b) { return a.mat.localeCompare(b.mat); });
    p.mat = mats[0] ? mats[0].mat : null;
    delete p.keys;
  });
  people.sort(function (a, b) { return CG_IX[a.g] - CG_IX[b.g] || (b.top == null ? -1 : b.top) - (a.top == null ? -1 : a.top) || String(a.name).localeCompare(String(b.name)); });
  return {rows: people, buildings: (items || []).length, withContacts: withC, missing: missing, parties: !!opt.parties};
}

/* ---- search: People (names, companies, phones, emails) */
function digitsQuery(q) {
  var s = String(q || "").trim();
  if (!s || /[a-z@]/i.test(s) || !/^[\d\s().+\-\/]+$/.test(s)) return null;
  var d = s.replace(/\D/g, "");
  if (d.length === 11 && d.charAt(0) === "1") d = d.slice(1);
  return d.length >= 4 && d.length <= 10 ? d : null;
}
function emailQuery(q) {
  var s = String(q || "").trim().toLowerCase();
  if (!s || /\s/.test(s) || s.length < 3) return null;
  return /@/.test(s) || /^[a-z0-9._%+'\-]*[a-z0-9]\.[a-z]{2,}$/.test(s) ? s : null;
}
/* every card whose phone has these digits: 7 or more anywhere in the number, 4 to 6 at its end (the line number) */
function phoneHits(D, d) {
  var P = D.phoneIx; if (!P || !d) return [];
  var out = [], seen = new Set();
  /* 7 or more digits: anywhere in the number; 4 to 6: the end of the number (the line), then its start (area code) */
  var needles = d.length >= 7 ? [[d, 0]] : [[d + "|", 0], ["|" + d, 1]];
  needles.forEach(function (nd) {
    var at = 0;
    while (out.length < 500 && (at = P.blob.indexOf(nd[0], at)) >= 0) {
      var pos = at + nd[1], lo = 0, hi = P.offs.length - 1;
      while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (P.offs[mid] <= pos) lo = mid; else hi = mid - 1; }
      /* the digits must sit inside one number, not across the "|" between two */
      var endOf = lo + 1 < P.offs.length ? P.offs[lo + 1] - 1 : P.blob.length - 1, ci = P.cards[lo];
      if (pos >= P.offs[lo] && pos + d.length <= endOf && !seen.has(ci)) { seen.add(ci); out.push(ci); }
      at += 1;
    }
  });
  return out;
}
function emailHits(D, s) {
  var E = D.emailIx; if (!E || !s) return [];
  var out = [], seen = new Set(), at = 0;
  while ((at = E.blob.indexOf(s, at)) >= 0) {
    var lo = 0, hi = E.offs.length - 1;
    while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (E.offs[mid] <= at) lo = mid; else hi = mid - 1; }
    var endOf = lo + 1 < E.offs.length ? E.offs[lo + 1] - 1 : E.blob.length - 1;
    if (at + s.length <= endOf && !seen.has(E.cards[lo])) { seen.add(E.cards[lo]); out.push(E.cards[lo]); }
    at += 1;
    if (out.length >= 500) break;
  }
  return out;
}
/* the record a People row opens: the card's own record; a Top Owners entry opens the newest sale it names */
function cardTarget(D, i) {
  var T = D.C, r = T.rows[i], ref = r[0];
  if (ref.indexOf("mdo:") === 0) {
    var also = (T.get(r, "also") || []).filter(function (m) { return D.byRef.has(m); });
    also.sort(function (a, b) { return String((D.rec(b).o || {}).date || "").localeCompare(String((D.rec(a).o || {}).date || "")); });
    return {ref: also[0] || null, n: also.length};
  }
  var R = D.rec(ref);
  return {ref: R ? R.ref : null, n: 1};
}
/* a card opens a page only when its record (or, for a Top Owners entry, one of its sales) is in the index */
function cardOpenable(D, i) {
  var r = D.C.rows[i], ref = r[0];
  if (ref.indexOf("mdo:") === 0) return (D.C.get(r, "also") || []).some(function (m) { return D.byRef.has(m); });
  return !!D.rec(ref);
}
/* one person in the search panel: the same name and first number (or address) */
function personRowKey(D, i) {
  var T = D.C, r = T.rows[i], ph = T.get(r, "phones"), em = T.get(r, "emails");
  var d = ph && ph.length ? NM.phoneDigits(ph[0])[0] : null;
  return NM.key(T.get(r, "name") || T.get(r, "company") || cardText(D, i) || "") + "|" + (d || (em && em.length ? String(em[0]).toLowerCase() : T.get(r, "src") + T.get(r, "field")));
}
function fmtPerson(D, h, Q, how) {
  var i = h.card, T = D.C, r = T.rows[i], v = cardView(D, cardFromRow(D, i, null), null), tg = cardTarget(D, i);
  var row = {ref: tg.ref, card: i, kind: "p", tool: T.get(r, "src"), title: v.name || v.company || "Contact", sub: "", units: null, unitsWord: "", src: TOOL_NAME[T.get(r, "src")] || "", tools: [T.get(r, "src")]};
  var where = "";
  if (tg.ref) {
    var R = D.rec(tg.ref);
    if (R && R.t === "o360o") where = prettyName(R.o.name) + " in Owner 360";
    else if (R) where = shortAddr(R.o.addr) || prettyName(R.o.name) || "";
  }
  var phone = v.phones.filter(function (p) { return p.ok; })[0], em = v.emails.filter(function (e) { return e.ok; })[0];
  var lead = how === "phone" && phone ? phone.fmt : how === "email" && em ? em.addr : (v.title || v.role);
  var co = v.name && v.company ? v.company : null;
  /* critic B11: the company is not repeated when the record it opens has (nearly) the same name */
  if (co && where) { var ck = coKey(co), wk = coKey(where); if (ck && wk && (ck === wk || wk.indexOf(ck) === 0 || ck.indexOf(wk) === 0)) co = null; }
  row.sub = [lead, co, where ? (r[0].indexOf("mdo:") === 0 ? "on " + tg.n + (tg.n === 1 ? " MAMF Deals sale, latest " : " MAMF Deals sales, latest ") + where : where) : null].filter(Boolean).join(", ");
  if (h.more) row.sub += " and " + h.more + (h.more === 1 ? " more record" : " more records");
  row.role = v.role;
  row.pkey = i + "." + h4(NM.key(row.title));
  row.phone = phone ? phone.fmt : null; row.email = em ? em.addr : null;
  return row;
}

/* ============================================================================================ tool rules */
var TOPA_STAGES = [[5, "Tenants notified"], [50, "TA formation window"], [185, "TA contract & deposit"], [305, "TA securing financing"], [420, "TA financing extension"]];
function topaState(o, today, latestWeek) {
  var out = {status: "", stage: "", days: null, toClose: null, isNew: !!(o.wk && latestWeek && o.wk === latestWeek)};
  if (o.tab !== "ofs5" || !isDate(o.date)) return out;
  var d = days(o.date, today);
  out.days = d;
  if (o.close) { out.status = "Closed"; out.toClose = days(o.date, o.close); }
  else if (d > 420) out.status = "Past 420 days";
  else {
    out.status = "In TOPA";
    for (var i = 0; i < TOPA_STAGES.length; i++) if (d <= TOPA_STAGES[i][0]) { out.stage = TOPA_STAGES[i][1]; break; }
  }
  out.label = NM.topaStatus(out.status);   /* what the page prints: "Past 420 days" reads "TOPA period over" */
  return out;
}
function miqStatus(o, today, shelf) {
  var st = o.status;
  if (o.hand || (st !== "Active" && st !== "Dead")) return st;
  if (!isDate(o.on_market)) return st;
  return days(o.on_market, today) <= (shelf || 180) ? "Active" : "Dead";
}

/* ============================================================================================ as-of and freshness */
var CADENCE = {loanid: 7, owner360: 14, marketiq: 7, topa: 21, mamfdeals: 30};
function provOf(D, tool, market) {
  var A = D.asOf(), today = S.today || etToday(), p = {tool: tool, name: TOOL_NAME[tool], date: null, text: "", stale: false, age: null, behind: false, cadence: CADENCE[tool]};
  var beh = (S.manifest && S.manifest.behind) || {};
  if (tool === "loanid") {
    var m = market || null, lid = A.loanid || {};
    p.date = m ? lid[m] : Object.keys(lid).map(function (k) { return lid[k]; }).sort().pop();
    /* critic B7: the index's LoanID date is the snapshot it was built from; LoanID's own header (the tool bar) shows the
       newest date of its sources. Different words for different dates. */
    p.text = "From LoanID’s " + (m && MARKET[m] ? MARKET[m] + " " : "") + "snapshot of " + (mdy(p.date) || "an unknown date");
    p.behind = !!(beh.loanid && (m ? beh.loanid[m] : Object.keys(beh.loanid).some(function (k) { return beh.loanid[k]; })));
  } else if (tool === "owner360") {
    p.date = A.owner360_build || A.owner360;
    p.text = "Owner 360 data as of " + (mdy(p.date) || "an unknown date");
    p.behind = !!beh.owner360;
  } else if (tool === "marketiq") {
    p.date = A.marketiq;
    p.text = "From MarketIQ’s snapshot of " + (mdy(p.date) || "an unknown date");
    p.behind = !!beh.marketiq;
  } else if (tool === "topa") {
    var tp = A.topa || {};
    p.date = tp.latest_week;
    p.text = "TOPA Tracker, checked through the report week of " + (mdy(tp.latest_week) || "an unknown date");
  } else if (tool === "mamfdeals") {
    p.date = A.mamfdeals;
    p.text = "MAMF Deals data as of " + (mdy(p.date) || "an unknown date");
  }
  if (isDate(p.date)) {
    p.age = days(p.date, today);
    if (p.age > p.cadence) { p.stale = true; p.text += ", " + p.age + " days old"; }
  }
  /* since 2026-12-14 the index job refreshes a snapshot that is behind by itself, so this note is short-lived */
  if (p.behind) p.text += ". " + TOOL_NAME[tool] + " has newer data, due here at the next update";
  return p;
}

/* ============================================================================================ shared building facts */
function firstNum(addr) { var m = /(\d{1,6})/.exec(String(addr || "")); return m ? +m[1] : 1e9; }
function spanOf(addr) { try { return AK.parseAddress(String(addr || ""), {}).reduce(function (t, p) { return t + AK.span(p.nums); }, 0); } catch (e) { return 0; } }
/* does `other` cover more than `self` (a larger address range, else more units)? decides "Part of" against "Includes" */
function covers(D, other, self) {
  var a = D.lite(other), b = D.lite(self); if (!a || !b) return false;
  var sa = spanOf(a.addr), sb = spanOf(b.addr);
  if (sa && sb && sa !== sb) return sa > sb;
  if (a.units != null && b.units != null && a.units !== b.units) return a.units > b.units;
  return false;
}
/* the building a watch item is kept under: the LoanID parcel that is the same building, else the lowest-numbered LoanID
   parcel the record is part of or includes, else the record itself */
function canon(D, ref) {
  var R = D.rec(ref); if (!R) return ref;
  if (R.t === "lid" || R.t === "o360o") return R.ref;
  var E = D.edges(R.ref).filter(function (e) { return toolOfRef(e[0]) === "loanid" && D.byRef.has(e[0]); });
  var same = E.filter(function (e) { return e[1] === "same"; }).map(function (e) { return e[0]; }).sort();
  if (same.length) return same[0];
  var part = E.filter(function (e) { return e[1] === "partof"; }).map(function (e) { return e[0]; });
  if (part.length) return part.sort(function (a, b) { return firstNum(D.rec(a).o.addr) - firstNum(D.rec(b).o.addr) || (a < b ? -1 : 1); })[0];
  return R.ref;
}
/* LoanID loans and last sales that several parcels carry (one blanket mortgage, one portfolio sale): counted once */
function blanketIndex(D) {
  if (D.blk) return D.blk;
  var T = D.T.lid, loans = new Map(), sales = new Map(), byLoan = new Map(), bySale = new Map();
  if (T) for (var i = 0; i < T.rows.length; i++) {
    var r = T.rows[i], bal = T.get(r, "balance"), ln = T.get(r, "lender"), mk = T.get(r, "market");
    if (bal != null && bal > 0 && ln) { var k = mk + "|" + String(ln).toLowerCase() + "|" + bal + "|" + (T.get(r, "mat") || ""); (loans.get(k) || loans.set(k, []).get(k)).push(r[0]); }
    var sd = T.get(r, "sale_date"), sp = T.get(r, "sale_price");
    if (sd && sp) { var k2 = mk + "|" + sd + "|" + sp; (sales.get(k2) || sales.set(k2, []).get(k2)).push(r[0]); }
  }
  var nameOf = function (refs) {
    var c = {}; refs.forEach(function (x) { var n = prettyName(D.rec(x).o.name); if (n) c[n] = (c[n] || 0) + 1; });
    var ks = Object.keys(c).sort(function (a, b) { return c[b] - c[a]; }); return ks[0] || null;
  };
  loans.forEach(function (refs, k) { if (refs.length > 1) { var o = {key: k, n: refs.length, refs: refs, name: nameOf(refs)}; refs.forEach(function (x) { byLoan.set(x, o); }); } });
  sales.forEach(function (refs, k) { if (refs.length > 1) { var o = {key: k, n: refs.length, refs: refs, name: nameOf(refs)}; refs.forEach(function (x) { bySale.set(x, o); }); } });
  D.blk = {loan: byLoan, sale: bySale};
  return D.blk;
}
function blanketNote(b) { return b ? "One mortgage on " + b.n + " parcels" + (b.name ? " (" + b.name + ")" : "") : null; }
/* LoanID's unit count, unless it is implausible: over 2,000, or 200+ and more than 3 times every other tool's count. Then
   the largest other count is shown and the LoanID figure is flagged. Never a sum. */
function unitsOf(D, ref) {
  var R = D.rec(ref); if (!R) return {units: null};
  var u = R.o.units;
  if (R.t !== "lid" || u == null) return {units: u};
  var others = D.edges(R.ref).filter(function (e) { return e[1] !== "possible"; }).map(function (e) { var x = D.rec(e[0]); return x && x.t !== "o360o" ? x.o.units : null; })
    .filter(function (v) { return v != null && v > 0; });
  var mx = others.length ? Math.max.apply(null, others) : null;
  if (u > 2000 || (u >= 200 && mx != null && u > 3 * mx)) return {units: mx != null ? mx : u, raw: u, flag: true, other: mx != null};
  return {units: u};
}
function recorderEvents(D) {
  if (D.recEv) return D.recEv;
  var M = new Map();
  ((D.today && D.today.groups && D.today.groups.lid_recorder) || []).forEach(function (it) { (M.get(it.ref) || M.set(it.ref, []).get(it.ref)).push(it); });
  D.recEv = M;
  return M;
}

/* ============================================================================================ record (building) */
var TIER_ORDER = {self: 0, same: 1, partof: 2, possible: 3};
/* why two records are linked, in one plain phrase (the strongest evidence), plus what weakens or qualifies it */
var HOW_MAIN = [["apn", "Same parcel number"], ["comp", "Same CoStar property"], ["real", "Same Trepp loan property"], ["x", "Owner 360 links this filing to the property"],
  ["miq", "MarketIQ matched this listing to the sale"], ["topa", "TOPA Tracker links this sale to the filing"], ["addr", "Same address"], ["range", "The address ranges overlap"],
  ["name", "The address is in the record’s name"], ["pinfix", "Same written address"], ["alt", "Same as another address LoanID has for this property"],
  ["p-street", "Same number nearby, on a street with a different quadrant or type"], ["p-spell", "Nearby street spelled almost the same"], ["p-name", "Nearby, with a shared name and a similar unit count"],
  ["p-near", "A neighbouring number on the same street, with a similar unit count"], ["p-sale", "LoanID's last sale is this sale (same price and date)"]];
function howText(how, tier, ctx) {
  var codes = String(how || "").split("+").filter(Boolean), has = function (c) { return codes.indexOf(c) >= 0; };
  var main = null;
  for (var i = 0; i < HOW_MAIN.length && !main; i++) if (has(HOW_MAIN[i][0])) main = HOW_MAIN[i][1];
  if ((has("addr") || has("range")) && has("alt") && !has("apn") && !has("comp") && !has("real") && !has("x")) main = "Matches another address LoanID has for this property";
  var weak = [];
  if (has("noquad")) weak.push("no quadrant is written, so it is not certain");
  if (has("place")) weak.push("the city and ZIP disagree");
  if (has("tab")) weak.push("this filing type is not matched automatically yet");
  if (has("far")) weak.push("the two map pins are more than 300 m apart");
  if (has("list") && tier !== "same") weak.push("one of them lists several buildings");
  if (has("qinf")) weak.push("the quadrant on one side was inferred");
  var s = (main || "Matched by the cross-tool index") + (weak.length ? ", but " + weak.join("; ") : "") + ".";
  return s;
}
function int(v) { return v == null ? "" : Math.round(v).toLocaleString("en-US"); }
function refLabel(D, ref) {
  var R = D.rec(ref); if (!R) return {title: ref, units: null, grain: null};
  var o = R.o, t = R.t, title = "", grain = o.grain || null, addr = shortAddr(o.addr), name = prettyName(o.name);
  if (t === "md" || t === "miqs") { title = (addr || name || "Sale") + (o.date ? ", sale on " + mdy(o.date) : o.pending ? ", under contract" : ""); grain = "sale"; }
  else if (t === "topac") { title = (addr || "Sale") + (o.date ? ", sale on " + mdy(o.date) : ""); grain = "sale"; }
  else if (t === "topa") { title = (addr || name || "Filing") + ", " + NM.topaTab(o.tab, o.type).replace(/^./, function (c) { return c.toLowerCase(); }).replace(/^dOPA/, "DOPA") + (o.date ? " " + mdy(o.date) : ""); grain = "filing"; }
  else if (t === "o360o") { title = name; grain = "owner"; }
  else title = name && addr && name.toLowerCase() !== addr.toLowerCase() ? name + ", " + addr : name || addr || ref;
  return {title: title, addr: addr, full: prettyAddr(o.addr), units: o.units, grain: grain};
}
function unitsWord(u, grain) {
  if (u == null) return "";
  return int(u) + (u === 1 ? " unit " : " units ") + (GRAIN[grain] || "");
}

function record(D, ref, opt) {
  opt = opt || {};
  var R = D.rec(ref);
  if (!R) return {ok: false, missing: true, ref: ref};
  if (R.t === "o360o") return owner(D, R.ref, opt);
  ref = R.ref;
  var today = opt.today || etToday();
  var me = {ref: ref, tool: toolOfRef(ref), kind: "building", today: today};
  /* the star: this record and its DIRECT links, never chained */
  var star = [{ref: ref, tier: "self", how: ""}];
  var seen = new Set([ref]);
  D.edges(ref).forEach(function (e) { if (!seen.has(e[0]) && D.byRef.has(e[0])) { seen.add(e[0]); star.push({ref: e[0], tier: e[1], how: e[2], bigger: e[1] === "partof" ? covers(D, e[0], ref) : false}); } });
  star.sort(function (a, b) { return TIER_ORDER[a.tier] - TIER_ORDER[b.tier]; });
  var near = star.filter(function (s) { return s.tier !== "possible"; });   /* what the sections draw from */
  var byT = function (tbl) { return near.filter(function (s) { var h = D.byRef.get(s.ref); return h && h.t === tbl; }); };
  var o = R.o;
  me.title = shortAddr(o.addr) || prettyName(o.name) || ref;
  me.fullTitle = prettyAddr(o.addr) || me.title;
  me.name = prettyName(o.name) && me.title.toLowerCase() !== String(prettyName(o.name)).toLowerCase() ? prettyName(o.name) : null;
  var market = o.market || (R.t === "topa" || R.t === "topac" ? "dc" : null);
  me.market = market;
  me.placeShort = [o.city || (R.t === "topa" || R.t === "topac" ? "Washington" : null), o.st || (R.t === "topa" || R.t === "topac" ? "DC" : null)].filter(Boolean).join(", ");
  me.place = me.placeShort + (o.zip ? " " + o.zip : "");
  me.kindLabel = {lid: "Building in LoanID", o360p: "Building in Owner 360", topa: "TOPA filing", topac: "Sale in TOPA Tracker", miql: "Listing in MarketIQ", miqs: "Sale in MarketIQ", md: "Sale in MAMF Deals"}[R.t];
  me.addr = o.addr || null;
  me.pin = o.pin || null;
  var BL = blanketIndex(D);

  /* ---- loan and priority: LoanID only */
  var lids = byT("lid").map(function (s) {
    var x = D.rec(s.ref).o, b = BL.loan.get(s.ref) || null, uu = unitsOf(D, s.ref);
    return {ref: s.ref, tier: s.tier, how: s.how, bigger: !!s.bigger, addr: prettyAddr(x.addr), name: prettyName(x.name), market: x.market, units: x.units, unitsFlag: uu.flag ? uu.raw : null, grain: x.grain, score: x.score, tier2: x.tier,
      mat: x.mat, matDays: days(today, x.mat), distressed: x.distressed, trepp: x.trepp, yardi: x.yardi, src: x.src, owner: prettyName(x.owner), ownerRaw: x.owner, lender: prettyLender(x.lender),
      balance: x.balance, blanket: b ? {n: b.n, name: b.name, note: blanketNote(b)} : null, sale_date: x.sale_date, sale_price: x.sale_price, recorder: NM.recorder(x.recorder), recorderRaw: x.recorder || null, apn: x.apn, id: x.id};
  });
  var sq = /^(\d+)[\d-]*\s+(\S+)/.exec(String(prettyAddr(o.addr) || ""));
  me.loan = {items: lids, prov: provOf(D, "loanid", lids[0] ? lids[0].market : market), tool: "loanid",
    possible: star.filter(function (s) { return s.tier === "possible" && toolOfRef(s.ref) === "loanid"; }).length,
    search: sq ? sq[1] + " " + sq[2] : null};

  /* ---- owner: Owner 360 groups the owner; LoanID names the owner on the deed */
  var props = byT("o360p").map(function (s) {
    var x = D.rec(s.ref).o, ow = D.rec(x.owner_ref);
    return {ref: s.ref, tier: s.tier, how: s.how, bigger: !!s.bigger, addr: prettyAddr(x.addr), name: prettyName(x.name), units: x.units, grain: x.grain, market: x.market,
      owner: ow ? ownerBrief(D, ow, today) : null};
  });
  var owners = [], oseen = new Set();
  props.forEach(function (p) { if (p.owner && !oseen.has(p.owner.ref)) { oseen.add(p.owner.ref); owners.push(Object.assign({viaProp: p.ref, viaTier: p.tier, viaBigger: p.bigger}, p.owner)); } });
  /* "Owner on the deed" is the deed's own entity (the contacts' deed_owner card, Reonomy); LoanID's summary owner (often a
     Yardi or CoStar company) is labelled "Owner in LoanID" and used only when there is no deed card (critic B1) */
  var dc = deedNames(D, lids.map(function (l) { return l.ref; }));
  me.owner = {owners: owners, props: props, deed: dc.length ? NM.deeds(dc) : NM.deeds(lids.map(function (l) { return l.ownerRaw; })), deedFrom: dc.length ? "deed" : "loanid", prov: provOf(D, "owner360"), tool: "owner360"};

  /* ---- TOPA filings */
  var lw = (D.asOf().topa || {}).latest_week;
  var fil = byT("topa").map(function (s) {
    var x = D.rec(s.ref).o;
    return {ref: s.ref, tier: s.tier, how: s.how, bigger: !!s.bigger, tab: x.tab, tabTitle: NM.topaTab(x.tab), date: x.date, addr: prettyAddr(x.addr), name: prettyName(x.name), type: NM.topaType(x.type),
      units: x.units, price: x.price, buyer: prettyName(x.buyer), seller: prettyName(x.seller), close: x.close, close_ref: x.close_ref, state: topaState(x, today, lw)};
  }).sort(function (a, b) { return String(b.date || "").localeCompare(String(a.date || "")); });
  fil = mergeTopaTwins(fil);
  me.filings = {items: fil, prov: provOf(D, "topa"), tool: "topa", possible: star.filter(function (s) { return s.tier === "possible" && toolOfRef(s.ref) === "topa"; }).length};

  /* ---- listings: MarketIQ */
  var lst = byT("miql").map(function (s) {
    var x = D.rec(s.ref).o, st = miqStatus(x, today, opt.shelf || S.shelf);
    return {ref: s.ref, tier: s.tier, how: s.how, id: x.id, name: prettyName(x.name), addr: prettyAddr(x.addr), status: st, statusText: NM.miqStatus(st), on_market: x.on_market, dom: st === "Active" ? days(x.on_market, today) : null,
      ask: x.ask, ppu: x.ppu, cap: x.cap_ask, noi: x.noi, units: x.units, grain: x.grain, firm: prettyName(x.firm), gs: x.gs, sold: x.sold, price: x.price, sale_ref: x.sale_ref,
      isNew: isDate(x.added) && x.added >= sundayOf(today) && x.not_new !== 1};
  }).sort(function (a, b) { return String(b.on_market || "").localeCompare(String(a.on_market || "")); });
  me.listings = {items: lst, prov: provOf(D, "marketiq"), tool: "marketiq"};

  /* ---- sales: MAMF Deals, else MarketIQ, else LoanID's last sale, else the TOPA comp; one row per CoStar sale */
  var cand = [];
  near.forEach(function (s) { var h = D.byRef.get(s.ref); if (h && (h.t === "md" || h.t === "miqs" || h.t === "topac")) cand.push({ref: s.ref, tier: s.tier}); });
  lids.forEach(function (l) { if (l.sale_date) cand.push({ref: l.ref, tier: l.tier, lidSale: true}); });
  fil.forEach(function (f) { if (f.close_ref && D.byRef.has(f.close_ref)) cand.push({ref: f.close_ref, tier: f.tier, via: f.ref}); });
  var rows = [], gseen = new Set(), rseen = new Set();
  cand.forEach(function (c) {
    if (rseen.has(c.ref)) return;
    var g = D.saleOf.get(c.ref), row;
    if (g != null) {
      if (gseen.has(g)) return;
      gseen.add(g);
      var mem = D.groups[g].slice();
      mem.forEach(function (m) { rseen.add(m); });
      var pick = mem.filter(function (m) { return D.byRef.has(m); }).sort(function (a, b) { return SALE_PRI[toolOfRef(a)] - SALE_PRI[toolOfRef(b)]; })[0] || c.ref;
      row = saleRow(D, pick, mem, c.tier, toolOfRef(pick) === "loanid");
      if (row.tool !== "loanid") ["buyer", "seller"].forEach(function (k) { if (!row[k]) row[k] = prettyName(rawOf(D, row, k)); });   /* another record of the same sale names them */
    } else {
      rseen.add(c.ref);
      row = saleRow(D, c.ref, [c.ref], c.tier, !!c.lidSale);
    }
    /* the same sale in two tools that the index did not group (the index's own rule: dates within 7 days, prices within
       0.5%): once, from the tool that came first (MAMF Deals, MarketIQ, then LoanID) */
    /* critic B3: the same sale also when the prices differ a little (one tool rounds, another adds closing costs) but
       the dates are within 7 days and the buyer or the seller is the same company: one row, the owning tool's price,
       the other tool's price kept as a second source */
    var twin = row.date ? rows.filter(function (x) { return sameSale(x, row); })[0] : null;
    if (twin) {
      orderTools(row.chips).forEach(function (t) { if (twin.chips.indexOf(t) < 0) twin.chips.push(t); });
      twin.chips = orderTools(twin.chips); twin.members = twin.members.concat(row.members);
      fillSale(twin, row);
      if (row.price != null && twin.price != null && row.price !== twin.price) (twin.sources = twin.sources || [{tool: twin.tool, price: twin.price}]).push({tool: row.tool, price: row.price});
      return;
    }
    rows.push(row);
  });
  rows.sort(function (a, b) { return String(b.date || "").localeCompare(String(a.date || "")); });
  partialPrices(rows);
  /* critic B2: the newest recorded sale's seller is still named as the owner (the deed, LoanID or Owner 360 has not
     caught up): the key facts say who bought it */
  /* critic P2: never from a sale whose price looks partial (a part interest is not a change of owner) */
  /* ms8 audit A, D: nor from one that is not the building changing hands */
  var real = rows.filter(function (r) { return r.date && !r.pending && r.tool !== "loanid" && !r.partial && !notWhole(D, r.members || [r.ref]); });
  var nsale = real.filter(function (r) { return r.buyer; })[0];
  if (nsale && buyerIsSeller({buyer: rawOf(D, nsale, "buyer"), seller: rawOf(D, nsale, "seller")})) nsale = null;
  if (nsale) {
    var sk = coKey(nsale.seller), bk = coKey(nsale.buyer);
    var o360Seller = owners.some(function (ow) { return coKey(ow.name) !== bk && (coKey(ow.name) === sk || (D.cardsByRef.get(ow.ref) || []).some(function (i) { return coKey(D.C.get(D.C.rows[i], "company")) === sk; })); });
    /* Owner 360 already names the buyer as the owner group: the page is up to date, nothing "sold after" it */
    var o360Buyer = owners.some(function (ow) { return bk && coKey(ow.name) === bk; });
    if (sk && sk !== bk && !o360Buyer && (me.owner.deed.some(function (d) { return coKey(d) === sk; }) || lids.some(function (l) { return coKey(l.ownerRaw) === sk; }) || o360Seller))
      me.soldAfter = {date: nsale.date, buyer: nsale.buyer, seller: nsale.seller, tool: nsale.tool, ref: nsale.ref};
  }
  /* a newer sale that names its seller, the owner shown here, but not its buyer (1201 Edenham Ct, 12/2/2026): it did sell */
  var nb = real[0];
  if (nb && !nb.buyer && nb.seller && !me.soldAfter && days(nb.date, today) <= 730) {   /* after two years without a buyer's name the owner record is the better witness */
    var sk2 = coKey(nb.seller);
    if (me.owner.deed.some(function (d) { return coKey(d) === sk2; }) || lids.some(function (l) { return coKey(l.ownerRaw) === sk2; }) || owners.some(function (ow) { return coKey(ow.name) === sk2; }))
      me.soldAfter = {date: nb.date, buyer: null, seller: nb.seller, tool: nb.tool, ref: nb.ref};
  }
  var top = rows[0] ? rows[0].tool : "mamfdeals";
  me.sales = {items: rows, provs: [provOf(D, top === "loanid" ? "loanid" : top, top === "loanid" ? (lids[0] ? lids[0].market : market) : null)], tool: top};

  /* ---- in other tools: the star itself */
  var TO = {loanid: 0, owner360: 1, topa: 2, marketiq: 3, mamfdeals: 4};
  var selfU = o.units;
  me.links = {items: star.filter(function (s) { return s.tier !== "self"; }).sort(function (a, b) { return TIER_ORDER[a.tier] - TIER_ORDER[b.tier] || TO[toolOfRef(a.ref)] - TO[toolOfRef(b.ref)]; }).map(function (s) {
    var L = refLabel(D, s.ref);
    return {ref: s.ref, tool: toolOfRef(s.ref), tier: s.tier, bigger: !!s.bigger, title: L.title, full: L.full, units: L.units, grain: L.grain, unitsText: unitsWord(L.units, L.grain).trim(),
      why: howText(s.how, s.tier, {u1: L.units, u2: selfU}),
      apn: s.tier === "partof" && D.byRef.get(s.ref).t === "lid" ? D.rec(s.ref).o.apn : null, ownerRef: D.byRef.get(s.ref).t === "o360p" ? D.rec(s.ref).o.owner_ref : null};
  }), built: D.linksBuilt || (D.build && D.build.built_at) || null};

  /* ---- unit counts, one per record, each with its grain; never added up */
  var uc = [], ucG = new Map();
  star.forEach(function (s) {
    if (s.tier === "possible") return;
    var x = D.rec(s.ref); if (!x || x.o.units == null) return;
    var L = refLabel(D, s.ref), g = D.saleOf.get(s.ref), tl = toolOfRef(s.ref);
    if (g != null && tl !== "loanid" && ucG.has(g)) { var u0 = ucG.get(g); if (u0.units === x.o.units && u0.tools.indexOf(tl) < 0) { u0.tools.push(tl); u0.also.push(s.ref); return; } }
    var row = {ref: s.ref, tool: tl, tools: [tl], also: [], units: x.o.units, grain: L.grain, label: L.title, tier: s.tier, bigger: !!s.bigger, date: x.o.date || null, tab: x.o.tab || null};
    if (g != null && tl !== "loanid") ucG.set(g, row);
    uc.push(row);
  });
  /* the count this page uses: LoanID's when LoanID has this very building (self or same); otherwise the record's own
     count (a filing for five parcels counts its 49 units, not one parcel's 8); otherwise the first there is */
  var used = uc.filter(function (u) { return u.tool === "loanid" && (u.tier === "self" || u.tier === "same"); })[0] || uc.filter(function (u) { return u.ref === ref; })[0] || uc[0] || null, flag = null;
  if (used && used.tool === "loanid") {
    var uu = unitsOf(D, used.ref);
    if (uu.flag) {
      flag = {raw: uu.raw};
      var alt = uc.filter(function (u) { return u.tool !== "loanid" && u.units === uu.units; }).sort(function (a, b) { return (a.tool === "owner360" ? 0 : 1) - (b.tool === "owner360" ? 0 : 1); })[0];
      if (alt) used = alt;
    }
  }
  me.units = {used: used, all: uc, flag: flag, differ: new Set(uc.map(function (u) { return u.units; })).size > 1};
  var wk = canon(D, ref), WR = D.rec(wk);
  me.watchKey = {ref: wk, label: WR ? shortAddr(WR.o.addr) || prettyName(WR.o.name) || me.title : me.title, kind: "building", addr: WR ? WR.o.addr || "" : o.addr || ""};
  me.detailRefs = uniq([ref].concat(owners.map(function (x) { return x.ref; }), lids.map(function (l) { return l.ref; }), lst.map(function (l) { return l.ref; })))
    .filter(function (r) { return /^(lid:|o360:|miq:l:)/.test(r); }).slice(0, 10);
  me.detailAddr = {};
  lids.forEach(function (l) { me.detailAddr[l.ref] = D.rec(l.ref).o.addr; });
  /* every LoanID record the page can open (its loans, the LoanID members of its sales, its links), with LoanID's own
     address: "Open in LoanID" passes it, so a re-keyed id still lands by address (links.md 14) */
  me.lidAddr = Object.assign({}, me.detailAddr);
  rows.forEach(function (r) { (r.members || []).forEach(function (x) { if (/^lid:/.test(x) && D.rec(x)) me.lidAddr[x] = D.rec(x).o.addr; }); });
  me.links.items.forEach(function (l) { if (/^lid:/.test(l.ref) && D.rec(l.ref)) me.lidAddr[l.ref] = D.rec(l.ref).o.addr; });
  /* the Owner 360 owner of each Owner 360 property among the links */
  me.owner.props.forEach(function (p) { if (p.owner) p.ownerRef = p.owner.ref; });
  /* who to call: the index's cards now; the page adds the live detail's when it arrives */
  if (opt.contacts) {
    me.contacts = contactsModel(D, ref, null, opt.point);
    /* "Owners nearby" (near.js) on every sale: each row of Sales, and the page itself (its own sale, else the newest) */
    rows.forEach(function (r) { r.near = nearRef(D, r.ref); });
    me.near = nearRef(D, R.t === "lid" ? "" : ref) || (rows.filter(function (r) { return r.near; })[0] || {}).near || null;
  }
  me.ok = true;
  return me;
}
/* a sale's buyer or seller as a tool wrote it ("A | B"), from the first of its records that has one */
function rawOf(D, row, k) { var v = null; [row.ref].concat(row.members || []).some(function (r) { var x = D.rec(r); v = x && x.o[k] || null; return !!v; }); return v; }
function saleRow(D, ref, members, tier, lidSale) {
  var R = D.rec(ref), o = R.o, tool = toolOfRef(ref), BL = blanketIndex(D);
  var row = {ref: ref, tool: tool, tier: tier, chips: orderTools(uniq(members.map(toolOfRef))), members: members};
  var lidParcels = members.filter(function (m) { return toolOfRef(m) === "loanid"; }).length;
  if (R.t === "lid") {
    var ps = BL.sale.get(ref);
    row.date = o.sale_date; row.price = o.sale_price; row.ppu = null; row.buyer = null; row.seller = null; row.note = "CoStar";
    /* LoanID's last sale carries the parcel, not the sale: its unit count is not the sale's */
    row.parcels = Math.max(lidParcels, ps ? ps.n : 1);
    row.units = row.parcels > 1 ? null : o.units; row.grain = row.parcels > 1 ? null : o.grain;
  } else {
    row.date = o.date; row.price = o.price; row.units = o.units; row.grain = "sale"; row.ppu = o.ppu; row.buyer = prettyName(o.buyer); row.seller = prettyName(o.seller); row.pending = !!o.pending;
    row.nm = o.nm || (o.nonmkt ? "Not a market sale" : null);
    row.parcels = lidParcels > 1 ? lidParcels : null;
  }
  var pf = R.t === "md" || R.t === "miqs" ? o.pf : null;
  row.portfolio = !!(pf || (row.parcels && row.parcels > 1));
  row.portfolioNote = pf ? String(pf).replace(/^Part of (a )?/i, "Part of a ").replace(/^Part of a Portfolio$/i, "Part of a portfolio").replace(/ Property /, "-property ").replace(/Sale$/, "sale").replace(/Portfolio$/, "portfolio").replace(/Multi-Property/i, "multi-property")
    : row.parcels > 1 ? "Covers " + row.parcels + " LoanID parcels" : null;
  row.addr = prettyAddr(o.addr);
  return row;
}
/* the deed owner's own name: the deed_owner contact cards (LoanID's Reonomy deed entity) of these LoanID records */
function deedNames(D, refs) {
  var out = [];
  if (!D.C) return out;
  refs.forEach(function (r) { (D.cardsByRef.get(r) || []).forEach(function (i) { var c = D.C.rows[i]; if (D.C.get(c, "src") === "loanid" && D.C.get(c, "field") === "deed_owner" && D.C.get(c, "name")) out.push(D.C.get(c, "name")); }); });
  return out;
}
/* two sale rows are one sale: dates within 7 days, and the price within 0.5% or the same buyer or seller (critic B3) */
/* why a sale is not the building changing hands (a part interest, single condo units, the same company on both sides, a
   nominal price), from any tool's record of it; null for an ordinary sale. "Not arm's length" alone is not a reason: a
   merger is one, and the owner does change (AvalonBay to Equity Residential, 8/17/2026). */
var NOT_WHOLE = /^(partial interest|single units|under \$10K|buyer and seller are the same)/i;
function notWhole(D, refs) { var v = null; refs.some(function (r) { var x = D.rec(r); v = x && NOT_WHOLE.test(String(x.o.nm || "")) ? x.o.nm : null; return !!v; }); return v; }
function offMarket(D, refs) { return refs.some(function (r) { var x = D.rec(r); return !!(x && (x.o.nonmkt || /arms/i.test(String(x.o.nm || "")))); }); }
/* a sale whose buyer tells us nothing about who owns it now: the seller is among the buyers (a tax-credit partner joined:
   "DC Housing Authority | Wells Fargo"), or the name is only a state ("Maryland Llc") */
function buyerIsSeller(o) {
  var sk = coKey(o.seller); if (!String(o.buyer || "").trim()) return false;
  return /^(the )?(maryland|virginia|west virginia|delaware|pennsylvania|district of columbia|washington)( l\.?l\.?c\.?| inc\.?)?$/i.test(String(o.buyer).trim()) ||
    !!sk && String(o.buyer).split(/\s*[|;]\s*/).some(function (b) { return coKey(b) === sk; });
}
function sameSale(a, b) {
  if (!a.date || !b.date || Math.abs(days(a.date, b.date)) > 7) return false;
  if (a.price && b.price && Math.abs(a.price - b.price) <= 0.005 * Math.max(a.price, b.price)) return true;
  var ba = coKey(a.buyer), bb = coKey(b.buyer), sa = coKey(a.seller), sb = coKey(b.seller);
  if ((ba && ba === bb) || (sa && sa === sb)) return true;
  /* one tool has no price (MAMF Deals often has neither price nor parties): the same address within the week is the sale;
     on the same day it is, whatever each tool gives as this building's share of the price */
  return a.tool !== b.tool && (!a.price || !b.price || Math.abs(days(a.date, b.date)) <= 1) && !!a.addr && NM.key(shortAddr(a.addr)) === NM.key(shortAddr(b.addr));
}
/* the row kept of two takes what it lacks from the other */
function fillSale(t, r) { ["price", "units", "ppu", "buyer", "seller"].forEach(function (k) { if ((t[k] == null || t[k] === "") && r[k] != null && r[k] !== "") { t[k] = r[k]; if (k === "units") t.grain = r.grain; } }); if (!t.nm && r.nm) t.nm = r.nm; }
/* critic B4: a price per unit under 35% of the sale before it, within 24 months, is most likely a partial interest or a
   share of a portfolio: the row says so and shows no per-unit figure. `rows` newest first. */
function partialPrices(rows) {
  rows.forEach(function (r, i) {
    if (!r.date || !r.price || r.portfolio) return;
    var ppu = r.ppu || (r.units ? r.price / r.units : null); if (!ppu) return;
    for (var j = i + 1; j < rows.length; j++) {
      var p = rows[j]; if (!p.date || !p.price || p.portfolio) continue;
      var gap = days(p.date, r.date); if (gap == null || gap > 730) return; if (gap <= 7) continue;   /* the same sale in another tool */
      var pp = p.ppu || (p.units ? p.price / p.units : null); if (!pp) return;
      if (ppu < 0.35 * pp) { var mo = Math.max(1, Math.round(gap / 30.44)); r.partial = {prevPrice: p.price, prevDate: p.date, months: mo, note: "Price looks partial (" + (gap < 45 ? gap + (gap === 1 ? " day" : " days") : mo + (mo === 1 ? " month" : " months")) + " after a " + money(p.price) + " sale)"}; }
      return;
    }
  });
}
/* critic B5: TOPA Tracker sometimes lists one filing twice (same type, date, units, price and parties): one row that says so */
function mergeTopaTwins(fil) {
  var out = [], by = new Map();
  fil.forEach(function (f) {
    var k = [f.tab, f.date, f.units, f.price, f.type, NM.key(f.buyer), NM.key(f.seller), NM.key(f.addr)].join("|"), t = by.get(k);
    if (t && f.date) { (t.twins = t.twins || []).push(f.ref); return; }
    by.set(k, f); out.push(f);
  });
  return out;
}
function ownerBrief(D, R, today) {
  var o = R.o;
  return {ref: R.ref, id: o.id, name: prettyName(o.name), kind: o.kind, hq: [o.hq_city, o.hq_state].filter(Boolean).join(", "), n_props: o.n_props, units: o.units, debt: o.debt,
    score: o.score, next: o.next, nextEvent: nextEvent(D, R.ref, today)};
}
function evRow(D, i) {
  var E = D.T.o360e, r = E.rows[i], o = E.obj(r);
  return {date: o.date, type: o.type, market: o.market, units: o.units, event: o.event, property: prettyName(o.property), addr: prettyAddr(o.addr), prop_ref: o.prop_ref, owner_ref: o.owner_ref};
}
function nextEvent(D, ownerRef, today) {
  var l = D.eventsByOwner.get(ownerRef) || [], best = null;
  l.forEach(function (i) { var e = evRow(D, i); if (isDate(e.date) && e.date >= today && (!best || e.date < best.date)) best = e; });
  return best;
}

/* ============================================================================================ owner record */
function owner(D, ref, opt) {
  opt = opt || {};
  var R = D.rec(ref);
  if (!R || R.t !== "o360o") return {ok: false, missing: true, ref: ref};
  var today = opt.today || etToday(), o = R.o, BL = blanketIndex(D);
  var me = {ok: true, ref: R.ref, kind: "owner", tool: "owner360", today: today, title: prettyName(o.name), hq: [o.hq_city, o.hq_state].filter(Boolean).join(", "), okind: o.kind,
    n_props: o.n_props, units: o.units, debt: o.debt, score: o.score, next: o.next, markets: o.markets ? String(o.markets).split(/\s+/).filter(Boolean) : [], prov: provOf(D, "owner360")};
  var lidMarkets = {};
  var bl = (D.propsByOwner.get(R.ref) || []).map(function (i) {
    var P = D.T.o360p, x = P.obj(P.rows[i]);
    var lid = null, lidTier = null;
    D.edges(x.ref).forEach(function (e) { if (!lid && e[1] === "same" && toolOfRef(e[0]) === "loanid" && D.byRef.has(e[0])) { lid = e[0]; lidTier = "same"; } });
    if (!lid) D.edges(x.ref).forEach(function (e) { if (!lid && e[1] === "partof" && toolOfRef(e[0]) === "loanid" && D.byRef.has(e[0])) { lid = e[0]; lidTier = "partof"; } });
    var L = lid ? D.rec(lid).o : null, b = lid ? BL.loan.get(lid) : null;
    if (L) lidMarkets[L.market] = true;
    var addr = prettyAddr(x.addr), nm = prettyName(x.name);
    return {ref: x.ref, lidRef: lid, lidTier: lidTier, addr: addr, name: nm && NM.key(nm) !== NM.key(addr) && NM.key(nm) !== NM.key(prettyAddr(x.loanid_addr)) ? nm : null, market: x.market,
      marketName: MARKET[x.market] || x.market, city: x.city, units: x.units, grain: x.grain,
      balance: L ? L.balance : null, blanket: b ? {n: b.n, name: b.name, key: b.key} : null, loanKey: b ? b.key : lid, mat: L ? L.mat : null, matDays: L && L.mat ? days(today, L.mat) : null,
      score: L ? L.score : null, tier: L ? L.tier : null, sale_date: L ? L.sale_date : null, deedOwner: L ? prettyName(L.owner) : null, deedRaw: L ? L.owner : null,
      watchRef: canon(D, x.ref), lidAddr: L ? L.addr || null : null};
  });
  me.buildings = bl;
  /* known debt: Owner 360's figure when it has one, else LoanID's balances with each loan counted once */
  var loans = new Map();
  bl.forEach(function (b) { if (b.balance != null && b.loanKey && !loans.has(b.loanKey)) loans.set(b.loanKey, b.balance); });
  me.withDebt = bl.filter(function (b) { return b.balance != null; }).length;
  me.loanDebt = loans.size ? Array.from(loans.values()).reduce(function (s, v) { return s + v; }, 0) : null;
  me.loanCount = loans.size;
  me.shared = bl.filter(function (b) { return b.blanket; }).length;
  me.hasMat = bl.some(function (b) { return b.mat; });
  var ev = (D.eventsByOwner.get(R.ref) || []).map(function (i) { return evRow(D, i); }).filter(function (e) { return isDate(e.date) && e.date >= today; })
    .sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
  var evSeen = new Set();
  ev = ev.filter(function (e) { var k = (e.prop_ref || e.addr || e.property) + "|" + e.date + "|" + e.type; if (evSeen.has(k)) return false; evSeen.add(k); return true; });
  ev.forEach(function (e) {
    if (!e.prop_ref) return;
    var lid = null; D.edges(e.prop_ref).forEach(function (x) { if (!lid && x[1] === "same" && toolOfRef(x[0]) === "loanid" && D.byRef.has(x[0])) lid = x[0]; });
    e.lidRef = lid; e.lidAddr = lid ? D.rec(lid).o.addr || null : null;
  });
  me.events = ev;
  /* each building's deed entity (the deed_owner card), else LoanID's owner for it (critic B1) */
  me.deeds = NM.deeds([].concat.apply([], bl.map(function (b) { var dn = b.lidRef ? deedNames(D, [b.lidRef]) : []; return dn.length ? dn : [b.deedRaw]; })), o.name);
  var nx = ev.filter(function (e) { return e.type === "mat"; })[0];
  me.nextMat = nx ? {date: nx.date, where: nx.property || nx.addr, ref: nx.lidRef || nx.prop_ref} : null;
  me.loanProv = provOf(D, "loanid", Object.keys(lidMarkets).length === 1 ? Object.keys(lidMarkets)[0] : null);
  me.detailRefs = [R.ref];
  me.contacts = contactsModel(D, R.ref, null, opt.point);
  me.entities = (D.ents.get(R.ref) || []).slice();
  me.watchItems = bl.map(function (b) { var W = D.rec(b.watchRef); return {ref: b.watchRef, label: W ? shortAddr(W.o.addr) || b.addr || "" : b.addr || "", kind: "building", addr: W ? W.o.addr || "" : b.addr || ""}; })
    .filter(function (it, i, a) { return a.findIndex(function (x) { return x.ref === it.ref; }) === i; });
  return me;
}

/* ============================================================================================ Today */
var TODAY_GROUPS = [
  ["sold", "Just sold"], ["topa_new", "New TOPA filings"], ["lid_maturity", "Loans maturing or just matured"], ["miq_listing_new", "New listings"], ["sales", "Other new sales"],
  ["o360_event", "Owner events"], ["lid_recorder", "DC recorder filings"], ["miq_info_new", "New listing information"]
];
/* the windows and merges of Today, as plain rules over today.json (tools/test_app.js applies the same) */
function todayKept(D, today) {   /* the same index and the same day give the same list: worked out once */
  var k = today + "|" + Object.keys(D.shas).length + "|" + Object.keys(D.tools).length;
  if (!D.kept || D.keptKey !== k) { D.kept = todayKept0(D, today); D.keptKey = k; }
  return D.kept;
}
function todayKept0(D, today) {
  var J = D.today, A = D.asOf(), sun = sundayOf(today), G = (J && J.groups) || {};
  var rule = {
    topa_new: function (it) { return !(A.topa && A.topa.latest_week) || it.wk === A.topa.latest_week; },
    miq_listing_new: function (it) { return isDate(it.date) && it.date >= sun; },
    miq_info_new: function (it) { return isDate(it.date) && it.date >= sun; },
    miq_sale_new: function (it) { return !A.marketiq_sales_import || !it.imp || it.imp === A.marketiq_sales_import; },
    md_latest: function () { return true; },
    o360_event: function (it) { return isDate(it.date) && it.date >= addDays(today, -7) && it.date <= addDays(today, 90); },
    lid_maturity: function (it) { return isDate(it.date) && it.date >= addDays(today, -30) && it.date <= addDays(today, 180); },
    lid_recorder: function (it) { return isDate(it.date) && it.date >= addDays(today, -45); }
  };
  var K = {};
  Object.keys(rule).forEach(function (k) { K[k] = (G[k] || []).filter(rule[k]); });
  /* one row per item: the same building, kind and date once */
  var dedupe = function (l) { var s = new Set(); return l.filter(function (it) { var k = it.kind + "|" + it.ref + "|" + (it.date || "") + "|" + (it.type || it.title || ""); if (s.has(k)) return false; s.add(k); return true; }); };
  Object.keys(K).forEach(function (k) { K[k] = dedupe(K[k]); });
  /* one recorded document on several parcels of one address (a loan over five lots of 1400 W St NW, 2026-12-09) is one
     row that says how many parcels, not the same line over and over */
  var rk = new Map();
  K.lid_recorder = K.lid_recorder.filter(function (it) {
    var k = String(it.title || it.ref).toUpperCase() + "|" + it.date + "|" + (it.sub || ""), f = rk.get(k);
    if (f) { f.parcels++; return false; }
    rk.set(k, it); it.parcels = 1; return true;
  });
  /* sales: MAMF Deals' newest and MarketIQ's newest import, one row per CoStar sale (MAMF Deals' row first) */
  var sales = [], sk = new Set();
  K.md_latest.concat(K.miq_sale_new).forEach(function (it) {
    var g = D.saleOf.get(it.ref), R = D.rec(it.ref);
    var k = g != null ? "g" + g : R && it.date ? "d" + it.date + "|" + firstNum(R.o.addr) + "|" + (R.o.price || "") : "r" + it.ref;
    if (sk.has(k)) return; sk.add(k); sales.push(it);
  });
  /* "Just sold" (owner, 2026-12-16): also every sale that closed in the last 60 days within a mile of a LoanID building,
     so a sale stays on the list while it is still a reason to call */
  var since = addDays(today, -NEAR.soldDays);
  ["md", "miqs"].forEach(function (t) {
    var T = D.T[t]; if (!T) return;
    T.rows.forEach(function (r) {
      var dt = T.get(r, "date"), un = T.get(r, "units"); if (!isDate(dt) || dt < since || dt > today || T.get(r, "pending") || !(un >= NEAR.minUnits)) return;
      var g = D.saleOf.get(r[0]), k = g != null ? "g" + g : "d" + dt + "|" + firstNum(T.get(r, "addr")) + "|" + (T.get(r, "price") || "");
      if (sk.has(k) || !hasNear(D, r[0])) return; sk.add(k);
      sales.push({kind: t === "md" ? "md_latest" : "miq_sale_new", ref: r[0], date: dt, title: T.get(r, "addr") || T.get(r, "name"), extra: true});
    });
  });
  sales.sort(function (a, b) { return String(b.date || "0").localeCompare(String(a.date || "0")); });
  /* CoStar sometimes holds one sale twice (two parcels: 1303 N Calvert St with 12 and with 6 units, days apart): the
     same address within 10 days is one row, the one with more units */
  var kept = [];
  sales.forEach(function (it) {
    var R = D.rec(it.ref), ak = R && R.o.addr ? NM.key(shortAddr(R.o.addr)) + "|" + String(R.o.city || "").toLowerCase() : null, i = -1;
    if (ak && isDate(it.date)) kept.forEach(function (x, j) { if (i < 0 && x.ak === ak && isDate(x.it.date) && Math.abs(days(x.it.date, it.date)) <= 10) i = j; });
    var u = R && R.o.units || 0;
    if (i < 0) kept.push({ak: ak, u: u, it: it}); else if (u > kept[i].u) kept[i] = {ak: ak, u: u, it: it};
  });
  sales = kept.map(function (x) { return x.it; });
  /* the sales with LoanID buildings around them are the calls to make; the rest (Pennsylvania, the Shenandoah) follow in their own group */
  sales.forEach(function (it) { it.near = isDate(it.date) && hasNear(D, it.ref); });
  K.sold = sales.filter(function (it) { return it.near; });
  sales = sales.filter(function (it) { return !it.near; });
  K.sales = sales;
  /* Owner 360 loan maturities that the LoanID group already lists (a linked LoanID building in it) */
  var lm = new Set(K.lid_maturity.map(function (it) { return it.ref; }));
  K.o360_event = K.o360_event.filter(function (it) {
    if (it.type !== "mat") return true;
    return !D.edges(it.ref).some(function (e) { return e[1] !== "possible" && lm.has(e[0]); });
  });
  /* TOPA: offers of sale first, exemptions last; newest first inside each kind */
  K.topa_new.sort(function (a, b) { return (NM.TOPA_RANK[a.tab] == null ? 9 : NM.TOPA_RANK[a.tab]) - (NM.TOPA_RANK[b.tab] == null ? 9 : NM.TOPA_RANK[b.tab]) || String(b.date || "").localeCompare(String(a.date || "")); });
  return K;
}
function todayModel(D, opt) {
  opt = opt || {};
  var today = opt.today || etToday(), J = D.today;
  if (!J) return {ok: true, today: today, groups: [], empty: true};
  var A = D.asOf(), sun = sundayOf(today), K = todayKept(D, today);
  var provs = {
    topa_new: function () { var t = (A.topa || {}).latest_week; var p = provOf(D, "topa"); p.text = "TOPA Tracker, report week of " + (mdy(t) || "unknown") + (p.stale ? ", " + p.age + " days old" : ""); return p; },
    lid_maturity: function () { var p = provOf(D, "loanid"); p.text += ". 30 days back to 180 days ahead"; return p; },
    lid_recorder: function () { var p = provOf(D, "loanid", "dc"); p.text = "DC recorder, last 45 days. " + p.text; return p; },
    miq_listing_new: function () { var p = provOf(D, "marketiq"); p.text = "MarketIQ, added since " + mdy(sun); return p; },
    miq_info_new: function () { var p = provOf(D, "marketiq"); p.text = "MarketIQ, new since " + mdy(sun); return p; },
    sold: function () { var p = provs.sales(); p.text = "Closed in the last " + NEAR.soldDays + " days. " + p.text; return p; },
    sales: function () {
      var p = provOf(D, "mamfdeals"), m = provOf(D, "marketiq");
      p.text = "MAMF Deals" + (p.stale ? " (" + p.age + " days old)" : "") + " and MarketIQ" + (A.marketiq_sales_import ? ", newest CoStar import " + mdy(etDateOfTs(A.marketiq_sales_import)) : "");
      p.stale = p.stale || m.stale; p.behind = p.behind || m.behind; return p;
    },
    o360_event: function () { var p = provOf(D, "owner360"); p.text += ". 7 days back to 90 days ahead"; return p; }
  };
  var groups = TODAY_GROUPS.map(function (G) {
    var kind = G[0], items = (K[kind] || []).map(function (it) { return todayItem(D, it, today); });
    var prov = provs[kind](), title = G[1];
    /* a stale TOPA week is labelled by its week, not "new" */
    if (kind === "topa_new" && prov.stale) title = "TOPA filings, week of " + (mdy((A.topa || {}).latest_week) || "unknown");
    return {kind: kind, title: title, items: items, prov: prov, raw: (J.groups[kind] || []).length};
  });
  /* groups whose data is older than the tool's usual refresh go after the fresh ones */
  groups = groups.filter(function (g) { return !g.prov.stale; }).concat(groups.filter(function (g) { return g.prov.stale; }));
  return {ok: true, today: today, groups: groups, built: J.built_at, todayEt: J.today_et};
}
var EV_WHEN = {mat: "Due", hap: "Expires", ofs: "Filed", distress: "Filed"};
/* which region something is in: dmv (DC, Montgomery, Prince George's, Northern Virginia), baltimore (city and county),
   evirginia (Richmond, Hampton Roads and the rest of eastern Virginia), wv, pa, or outlying (everything else). By state,
   by LoanID market, then by the county its pin stands in; without a pin, by the county MAMF Deals has for its city. */
var MARKET_REGION = {dc: "dmv", montgomery: "dmv", princegeorges: "dmv", nova: "dmv", baltimore: "baltimore", hampton: "evirginia"}, FIPS = {MD: 24, VA: 51};
function inShape(s, x, y) {
  var c = false;
  for (var i = 1, j = s.length - 2; i < s.length; j = i, i += 2) { var yi = s[i + 1], yj = s[j + 1]; if ((yi > y) !== (yj > y) && x < (s[j] - s[i]) * (y - yi) / (yj - yi) + s[i]) c = !c; }
  return c;
}
function shapeRegion(pin, st) {
  var hit = function (lat, lng) { var x = lng * 1e4, y = lat * 1e4; for (var r in REGION_SHAPES) if (REGION_SHAPES[r].some(function (s) { return s[0] === FIPS[st] && inShape(s, x, y); })) return r; return null; };
  var r = hit(pin[0], pin[1]), e = 0.0012;
  /* the outlines are simplified: a pin on a county line can fall in the hair between two of them */
  return r || hit(pin[0] + e, pin[1]) || hit(pin[0] - e, pin[1]) || hit(pin[0], pin[1] + e) || hit(pin[0], pin[1] - e) || "outlying";
}
function regionOf(D, ref) {
  if (!D.rg) D.rg = new Map(); if (D.rg.has(ref)) return D.rg.get(ref);
  var R = D.rec(ref), o = R ? R.o : {}, st = String(o.st || "").toUpperCase(), r = null;
  if (R && (R.t === "topa" || R.t === "topac") || st === "DC") r = "dmv";
  else if (st === "PA") r = "pa";
  else if (st === "WV") r = "wv";
  else if (o.market && MARKET_REGION[o.market]) r = MARKET_REGION[o.market];
  else if (st === "MD" || st === "VA") {
    var pin = R ? pinOf(D, R.ref) : null;
    if (pin) r = shapeRegion(pin, st);
    else {
      if (!D.cityReg) { D.cityReg = new Map(); var T = D.T.md; if (T) T.rows.forEach(function (x) { var p = T.get(x, "pin"), k = T.get(x, "st") + "|" + String(T.get(x, "city") || "").toLowerCase(), s2 = T.get(x, "st"); if (isPin(p) && FIPS[s2] && !D.cityReg.has(k)) D.cityReg.set(k, shapeRegion(p, s2)); }); }
      r = D.cityReg.get(st + "|" + String(o.city || "").toLowerCase()) || "outlying";
    }
  } else r = R && st ? "outlying" : null;
  D.rg.set(ref, r); return r;
}
function todayItem(D, it, today) {
  var R = D.rec(it.ref), o = R ? R.o : {}, x = {key: it.kind + "|" + it.ref + "|" + (it.date || ""), kind: it.kind, ref: it.ref, date: it.date, open: it.ref, missing: !R};
  var place = function (city, st) { return [city, st].filter(Boolean).join(", "); };
  x.addr = shortAddr(o.addr) || shortAddr(it.title) || it.title;
  x.full = prettyAddr(o.addr) || prettyAddr(it.title) || it.title;
  x.place = place(o.city, o.st) || (R && (R.t === "topa" || R.t === "topac") ? "Washington, DC" : "") || MARKET[o.market] || "";
  var uu = R ? unitsOf(D, it.ref) : {units: null};
  x.units = uu.units != null ? uu.units : null;
  var dd = days(today, it.date);
  var when = function (verb) { if (!isDate(it.date)) return verb; if (dd === 0) return verb + " today"; if (dd === -1) return verb + " yesterday"; return verb + " " + mdy(it.date); };
  var u = x.units != null ? int(x.units) + (x.units === 1 ? " unit" : " units") : "";
  if (it.kind === "topa_new") {
    x.what = NM.topaTab(o.tab || it.tab, o.type) + " filed";
    x.fig = u; x.when = when("Filed");
  } else if (it.kind === "lid_maturity") {
    x.what = dd > 0 ? "Loan matures in " + dd + (dd === 1 ? " day" : " days") : dd === 0 ? "Loan matures today" : "Loan matured " + (-dd) + (dd === -1 ? " day ago" : " days ago");
    x.faint = prettyLender(o.lender);
    var b = blanketIndex(D).loan.get(it.ref);
    x.figK = "Balance"; x.fig = money(o.balance); x.figNone = o.balance == null ? "not reported" : null; x.figNote = b ? blanketNote(b) : null; x.when = (dd != null && dd < 0 ? "Matured " : "Due ") + mdy(it.date);   /* critic B9 */
    x.tier = o.tier; x.score = o.score; x.dueDays = dd;
  } else if (it.kind === "lid_recorder") {
    x.what = String(it.sub || "").split(" · ")[0] || "Recorder filing";
    if (it.parcels > 1) x.faint = it.parcels + " parcels";
    x.fig = u; x.when = when("Recorded");
  } else if (it.kind === "miq_listing_new") {
    x.what = (o.firm ? "Listed by " + prettyName(o.firm) : "Listed") + (u ? ", " + u : "");
    x.figK = "Asking"; x.fig = money(o.ask); x.figNone = o.ask == null ? "not given" : null; x.when = when("Added");
  } else if (it.kind === "miq_info_new") {
    x.what = "New offering information" + (u ? ", " + u : "");
    x.figK = "Asking"; x.fig = money(o.ask); x.figNone = o.ask == null ? "not given" : null; x.when = when("Updated");
  } else if (it.kind === "miq_sale_new" || it.kind === "md_latest") {
    x.key = "sales|" + it.ref + "|" + (it.date || "");
    x.what = o.buyer ? "Sold to " + prettyName(o.buyer) + (u ? ", " + u : "") : o.pending ? "Under contract" + (u ? ", " + u : "") : u ? u + " sold" : "Sold";
    x.faint = o.ppu && !(R && R.t === "md" && o.pf) ? money(o.ppu) + " per unit" : R && R.t === "md" && o.pf ? "Portfolio sale" : null;
    x.figK = "Price"; x.fig = money(o.price); x.figNone = o.price == null ? "not reported" : null;
    x.when = it.date ? when("Sold") : "Under contract";
    x.extra = !!it.extra; x.near = !!it.near;
    if (x.addr && o.city && R && R.t === "md" && x.place.indexOf(o.city) < 0) x.place = place(o.city, o.st);
  } else if (it.kind === "o360_event") {
    var ow = it.owner_ref ? D.rec(it.owner_ref) : null;
    var P = R && R.t === "o360p" ? R.o : null;
    x.addr = P ? shortAddr(P.addr) || prettyName(P.name) : shortAddr(it.title);
    x.full = P ? prettyAddr(P.addr) || prettyName(P.name) : prettyAddr(it.title);
    x.place = P ? place(P.city, P.st) || MARKET[P.market] || "" : "";
    x.what = it.title || "Owner event";
    x.faint = ow ? prettyName(ow.o.name) : null;
    x.ownerRef = ow ? ow.ref : null;
    x.fig = P && P.units != null ? int(P.units) + (P.units === 1 ? " unit" : " units") : "";
    var verb = it.type === "mat" && dd != null && dd < 0 ? "Matured" : EV_WHEN[it.type] || "On";
    x.when = dd === 0 ? verb + " today" : verb + " " + mdy(it.date);
  }
  /* a row whose building is in LoanID opens the LoanID page (the same building, one page) */
  if (R && R.t !== "lid") {
    var same = D.edges(it.ref).filter(function (e) { return e[1] === "same" && toolOfRef(e[0]) === "loanid" && D.byRef.has(e[0]); }).map(function (e) { return e[0]; }).sort()[0];
    if (same && R.t === "o360p") x.open = same;
  }
  x.watchRef = canon(D, it.ref);
  x.lidAddr = {};
  [it.ref, x.open].forEach(function (r) { if (/^lid:/.test(r) && D.rec(r)) x.lidAddr[r] = D.rec(r).o.addr || null; });
  x.call = contactBrief(D, x.open);
  x.watchRefs = uniq([it.ref, x.watchRef].concat(D.edges(it.ref).filter(function (e) { return e[1] !== "possible"; }).map(function (e) { return e[0]; })));
  x.label = x.addr;
  x.region = regionOf(D, it.ref) || (it.kind === "topa_new" || it.kind === "lid_recorder" ? "dmv" : it.market && MARKET_REGION[it.market]) || regionOf(D, x.open) || "outlying";
  return x;
}

/* ============================================================================================ watchlist */
function akIndex(D) {
  if (D.akIndex) return D.akIndex;
  var M = new Map();
  var put = function (key, ref) { var l = M.get(key); if (l) { if (l.indexOf(ref) < 0) l.push(ref); } else M.set(key, [ref]); };
  ["lid", "o360p", "topa", "miql", "md", "miqs", "topac"].forEach(function (t) {
    var T = D.T[t]; if (!T) return;
    for (var i = 0; i < T.rows.length; i++) {
      var r = T.rows[i], a = T.get(r, "addr"); if (!a) continue;
      var st = T.get(r, "st") || (t === "topa" || t === "topac" ? "DC" : "");
      var parts; try { parts = AK.parseAddress(a, {}); } catch (e) { parts = []; }
      parts.forEach(function (p) { if (p.nums.length) put(String(st).toUpperCase() + "|" + AK.keyString(p), r[0]); });
    }
  });
  D.akIndex = M;
  return M;
}
var KIND_PRI = {lid: 0, o360p: 1, miql: 2, topa: 3, md: 4, miqs: 5, topac: 6};
function resolveWatch(D, it) {
  if (D.rec(it.ref)) return {ref: D.rec(it.ref).ref, how: "ref"};
  if (!it.addr) return {ref: null, how: "missing"};
  var st = "";
  var m = /^lid:([a-z]+):/.exec(it.ref);
  if (m) st = {dc: "DC", montgomery: "MD", princegeorges: "MD", baltimore: "MD", hampton: "VA", nova: "VA"}[m[1]] || "";
  else if (/^topa:/.test(it.ref)) st = "DC";
  var parts; try { parts = AK.parseAddress(it.addr, {}); } catch (e) { parts = []; }
  var M = akIndex(D), cands = [];
  parts.forEach(function (p) {
    if (!p.nums.length) return;
    var k = AK.keyString(p);
    (st ? [st + "|" + k] : ["DC|" + k, "MD|" + k, "VA|" + k, "PA|" + k, "WV|" + k, "DE|" + k]).forEach(function (key) { (M.get(key) || []).forEach(function (r) { cands.push(r); }); });
  });
  var want = toolOfRef(it.ref);
  cands = uniq(cands).sort(function (a, b) {
    var ta = toolOfRef(a) === want ? 0 : 1, tb = toolOfRef(b) === want ? 0 : 1;
    if (ta !== tb) return ta - tb;
    return KIND_PRI[D.byRef.get(a).t] - KIND_PRI[D.byRef.get(b).t];
  });
  return cands.length ? {ref: cands[0], how: "addr"} : {ref: null, how: "missing"};
}
/* rows of the watchlist: each saved item resolved (by ref, else by its address), kept under its building (canon), one
   row per building. `rekey` says which saved items to store under the building's ref instead (silently, app.js). */
function watchRows(D, items, opt) {
  opt = opt || {};
  var today = opt.today || etToday();
  var byB = new Map(), rows = [], rekey = [];
  items.slice().sort(function (a, b) { return (a.at || 0) - (b.at || 0); }).forEach(function (it) {
    var res = resolveWatch(D, it), b = res.ref ? canon(D, res.ref) : null;
    if (b && byB.has(b)) { rekey.push({from: it.ref, to: null, dup: true}); return; }
    if (b && b !== it.ref) { var W = D.rec(b); rekey.push({from: it.ref, to: {ref: b, label: W ? shortAddr(W.o.addr) || prettyName(W.o.name) || it.label : it.label, kind: "building", addr: W ? W.o.addr || it.addr : it.addr, at: it.at}}); }
    if (b) byB.set(b, true);
    rows.push(watchRow(D, it, res, b, today));
  });
  return {rows: rows, rekey: rekey};
}
function watchRow(D, it, res, b, today) {
  var row = {ref: it.ref, key: b || it.ref, label: it.label, addr: it.addr, kind: it.kind, at: it.at, resolved: res.ref, how: res.how};
  if (!res.ref) { row.title = prettyAddr(it.addr) || it.label || it.ref; return row; }
  var rec = record(D, b, {today: today});
  if (!rec.ok) { row.title = it.label; return row; }
  var L = rec.loan.items[0] || null, ow = rec.owner.owners[0] || null;
  row.title = rec.title; row.place = rec.placeShort; row.open = rec.ref;
  row.owner = ow ? ow.name : (rec.owner.deed[0] || null);
  row.sold = rec.soldAfter ? {date: rec.soldAfter.date, buyer: prettyName(rec.soldAfter.buyer)} : null;
  row.ownerRef = ow ? ow.ref : null;
  row.units = rec.units.used ? rec.units.used.units : null;
  row.unitsTool = rec.units.used ? rec.units.used.tool : null;
  row.balance = L ? L.balance : null; row.blanket = L ? L.blanket : null; row.mat = L ? L.mat : null; row.matDays = L ? L.matDays : null; row.score = L ? L.score : null; row.tier = L ? L.tier2 : null;
  row.lidRef = L ? L.ref : null;
  row.lidAddr = L ? rec.detailAddr[L.ref] || null : null;
  row.call = contactBrief(D, rec.ref);
  row.filings = rec.filings.items.length;
  row.listings = rec.listings.items.length;
  /* latest event: the newest dated thing that happened (not a date ahead) across the tools, the DC recorder included */
  var ev = [];
  /* each event names the record it is from (ref), so the page can open it in its tool; near: the tool lands on the
     property, not on the event itself (a recorder filing or a matured loan are listed in LoanID's property panel) */
  rec.filings.items.forEach(function (f) { if (f.date) ev.push({date: f.date, text: f.tabTitle + " filed " + mdy(f.date), ref: f.ref}); });
  rec.listings.items.forEach(function (l) { if (l.on_market) ev.push({date: l.on_market, text: "Listed" + (l.ask ? " at " + money(l.ask) : "") + " " + mdy(l.on_market), ref: l.ref}); if (l.sold) ev.push({date: l.sold, text: "Listing closed " + mdy(l.sold), ref: l.sale_ref || l.ref}); });
  rec.sales.items.forEach(function (s) { if (s.date) ev.push({date: s.date, text: "Sold" + (s.price ? " for " + money(s.price) : "") + " " + mdy(s.date), ref: s.ref, addr: /^lid:/.test(s.ref) && D.rec(s.ref) ? D.rec(s.ref).o.addr : null}); });
  var RE = recorderEvents(D);
  rec.loan.items.forEach(function (l) { (RE.get(l.ref) || []).forEach(function (x) { ev.push({date: x.date, text: (String(x.sub || "").split(" · ")[0] || "Recorder filing") + ", recorded " + mdy(x.date), ref: l.ref, near: true, addr: rec.detailAddr[l.ref] || null}); }); });
  if (L && L.mat && L.matDays != null && L.matDays < 0) ev.push({date: L.mat, text: "Loan matured " + mdy(L.mat), ref: L.ref, near: true, addr: rec.detailAddr[L.ref] || null});
  ev = ev.filter(function (e) { return isDate(e.date) && e.date <= today; }).sort(function (a, c) { return c.date.localeCompare(a.date); });
  row.latest = ev[0] || null;
  if (row.latest && it.at) row.latest.before = row.latest.date < etDateOfTs(it.at);
  row.related = [rec.ref].concat(rec.links.items.filter(function (l) { return l.tier !== "possible"; }).map(function (l) { return l.ref; }));
  return row;
}

/* links.md 9: Owner 360's property drawer has a "TOPA Tracker" button that opens TOPA's home page and a "LoanID"
   button that carries only an address (O:3296-3297). For the property open there, the index knows the building's own
   records: its LoanID parcel by the SAME tier (never stronger than the index says), and its TOPA filings (same or part
   of). The page decides what to open with them. */
function toolLinks(D, ref) {
  var R = D.rec(ref); if (!R) return {ok: true, lid: [], topa: [], rec: null};
  var lid = [], topa = [];
  D.edges(ref).forEach(function (e) {
    if (!D.byRef.has(e[0])) return;
    if (e[1] === "same" && toolOfRef(e[0]) === "loanid") lid.push({ref: e[0], addr: D.rec(e[0]).o.addr || null});
    if ((e[1] === "same" || e[1] === "partof") && /^topa:/.test(e[0]) && !/^topa:comps\//.test(e[0])) topa.push(e[0]);
  });
  return {ok: true, lid: lid, topa: uniq(topa), rec: canon(D, ref)};
}

/* JOB 3 (worker/CONTRACT.md "not in the current snapshot"): LoanID re-keyed a property, so /terminal/detail no longer
   knows the id the index has. The current id for the building, from rec_loanid itself: a record whose `was` names this
   id (when the index carries `was`), then the other records of the same market at this record's address or one of its
   other addresses (`alt`), or whose other addresses include this one. At most 9, so one more POST asks them all. */
function lidCurrent(D, ref) {
  var R = D.rec(ref); if (!R || R.t !== "lid") return [];
  var T = D.T.lid, o = R.o, mk = o.market, st = String(o.st || {dc: "DC", hampton: "VA"}[mk] || "MD").toUpperCase(), pre = "lid:" + mk + ":", out = [];
  var keysOf = function (a) { var p; try { p = AK.parseAddress(String(a || ""), {}); } catch (e) { p = []; } return p.filter(function (x) { return x.nums.length; }).map(function (x) { return st + "|" + AK.keyString(x); }); };
  var mine = []; [o.addr].concat(o.alt || []).forEach(function (a) { keysOf(a).forEach(function (k) { if (mine.indexOf(k) < 0) mine.push(k); }); });
  var put = function (r) { if (r !== R.ref && r.indexOf(pre) === 0 && out.indexOf(r) < 0) out.push(r); };
  if (T.ix.was != null) T.rows.forEach(function (r) { var w = T.get(r, "was"); if (w && T.get(r, "market") === mk && String(w).split(/[\s,]+/).indexOf(String(o.id)) >= 0) put(r[0]); });
  var M = akIndex(D);
  mine.forEach(function (k) { (M.get(k) || []).forEach(put); });
  T.rows.forEach(function (r) { var alt = T.get(r, "alt"); if (alt && alt.length && T.get(r, "market") === mk && alt.some(function (a) { return keysOf(a).some(function (k) { return mine.indexOf(k) >= 0; }); })) put(r[0]); });
  return out.slice(0, 9);
}

/* ============================================================================================ IndexedDB cache */
function idbOpen() {
  if (S.db) return Promise.resolve(S.db);
  return new Promise(function (res) {
    var r;
    try { r = indexedDB.open("mt_cache", 1); } catch (e) { return res(null); }
    r.onupgradeneeded = function () {
      var db = r.result;
      if (!db.objectStoreNames.contains("files")) db.createObjectStore("files", {keyPath: ["email", "name", "sha"]});
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", {keyPath: "email"});
    };
    r.onsuccess = function () { var db = r.result; db.onversionchange = function () { try { db.close(); } catch (e) {} if (S.db === db) S.db = null; }; S.db = db; res(db); };
    r.onerror = function () { res(null); };
    r.onblocked = function () { res(null); };
  });
}
function idbReq(store, mode, fn) {
  return idbOpen().then(function (db) {
    if (!db) return null;
    return new Promise(function (res) {
      try {
        var tx = db.transaction(store, mode), st = tx.objectStore(store), out = null;
        var rq = fn(st);
        if (rq) rq.onsuccess = function () { out = rq.result; };
        tx.oncomplete = function () { res(out); };
        tx.onerror = tx.onabort = function () { res(null); };
      } catch (e) { res(null); }
    });
  });
}
function cacheGetMeta(email) { return idbReq("meta", "readonly", function (st) { return st.get(email); }); }
function cachePutMeta(email, files) { return idbReq("meta", "readwrite", function (st) { return st.put({email: email, files: files, at: now()}); }); }
/* files are kept as the JSON text they arrived as: storing and reading one string is far cheaper than cloning tens of
   thousands of small arrays (contacts.json.gz alone has 38,000 rows); older entries hold the parsed object */
function cacheGet(email, name, sha) { return idbReq("files", "readonly", function (st) { return st.get([email, name, sha]); }).then(function (r) { if (!r) return null; if (typeof r.data !== "string") return r.data; var t = now(); try { var j = JSON.parse(r.data); S.parseMs = (S.parseMs || 0) + now() - t; return j; } catch (e) { return null; } }); }
function cachePut(email, name, sha, data) { return idbReq("files", "readwrite", function (st) { return st.put({email: email, name: name, sha: sha, data: data, at: now()}); }); }
/* keep only the current sha of each file for this person */
function cachePrune(email, keep) {
  return idbReq("files", "readwrite", function (st) {
    var rq = st.openCursor();
    rq.onsuccess = function () {
      var c = rq.result; if (!c) return;
      var v = c.value;
      if (v.email === email && keep[v.name] !== v.sha) c.delete();
      c.continue();
    };
    return null;
  });
}

/* ============================================================================================ network */
function api(path, opt) {
  opt = opt || {};
  var h = {}; if (S.token) h.Authorization = "Bearer " + S.token;
  return fetch(S.api + path, {headers: h, cache: opt.cache || "default"});
}
function getManifest(load) {
  return api("/terminal/manifest" + (load ? "?load=1" : ""), {cache: "no-store"}).then(function (r) {
    if (r.status === 401) { post({ev: "auth401"}); throw {status: 401}; }
    if (!r.ok) throw {status: r.status};
    return r.json();
  }).then(function (j) {
    if (!j || !j.ok) throw {status: 500};
    var files = {};
    Object.keys(j.files || {}).forEach(function (k) { if (ALLOW.test(k)) files[k] = j.files[k]; });
    S.manifest = {files: files, behind: j.behind || {}, now: j.now, at: now(), stale: !!j.stale};
    return S.manifest;
  });
}
function fetchFile(name, sha) {
  return api("/terminal/data/" + encodeURIComponent(name) + "?v=" + encodeURIComponent(sha)).then(function (r) {
    if (r.status === 401) { post({ev: "auth401"}); throw {status: 401}; }
    if (r.status === 409) throw {status: 409};
    if (!r.ok) throw {status: r.status};
    return r.text();
  }).then(function (t) { return {text: t, json: JSON.parse(t)}; });
}

/* ============================================================================================ load / sync / swap */
var ORDER_LOAD = ["build.json", "today.json.gz", "rec_loanid.json.gz", "links.json.gz", "rec_owner360.json.gz", "rec_marketiq.json.gz", "rec_mamfdeals.json.gz", "rec_topa.json.gz", "contacts.json.gz"];
function sortFiles(names) { return names.slice().sort(function (a, b) { var x = ORDER_LOAD.indexOf(a), y = ORDER_LOAD.indexOf(b); return (x < 0 ? 99 : x) - (y < 0 ? 99 : y); }); }

function fromCache(email) {
  var t0 = now();
  return cacheGetMeta(email).then(function (meta) {
    if (!meta || !meta.files || !Object.keys(meta.files).length) return {ok: false};
    var names = sortFiles(Object.keys(meta.files));
    return Promise.all(names.map(function (n) { return cacheGet(email, n, meta.files[n]); })).then(function (datas) {
      if (datas.some(function (d) { return d == null; })) return {ok: false, partial: true};
      var tRead = now() - t0;
      var D = new Dataset(), per = {};
      names.forEach(function (n, i) { var t1 = now(); D.shas[n] = meta.files[n]; ingest(D, n, datas[i]); per[n] = now() - t1; });
      if (!S.cur) { S.cur = D; }
      return {ok: true, files: meta.files, readMs: tRead, buildMs: now() - t0 - tRead, perFile: per};
    });
  });
}

/* fetch what the manifest names and we do not have; ingest progressively when nothing is shown yet,
   otherwise build a complete next dataset and wait for app.js to say "swap" */
function sync(load) {
  if (S.syncing) return S.syncing;
  var t0 = now(), gen = S.gen;
  var p = getManifest(load && !S.loadSent).then(function (man) {
    if (load) S.loadSent = true;
    var have = S.cur ? S.cur.shas : {};
    var names = sortFiles(Object.keys(man.files));
    var changed = names.filter(function (n) { return have[n] !== man.files[n]; });
    var removed = S.cur ? Object.keys(have).filter(function (n) { return !(n in man.files); }) : [];
    if (!changed.length && !removed.length) return {ok: true, changed: false, files: man.files, behind: man.behind};
    var progressive = !S.cur;
    var D = progressive ? (S.cur = new Dataset()) : new Dataset();
    var tFetch = 0, tParse = 0, retried = false, fromNet = 0, fromIdb = 0, puts = [];
    var one = function (n) {
      var sha = man.files[n], ts = now();
      if (!progressive && have[n] === sha && S.cur.raw[n]) { D.shas[n] = sha; ingest(D, n, S.cur.raw[n]); return Promise.resolve(); }
      return cacheGet(S.email, n, sha).then(function (c) {
        if (c) { fromIdb++; return c; }
        fromNet++;
        return fetchFile(n, sha).catch(function (e) {
          if (e && e.status === 409 && !retried) {   /* the index moved under us: read the manifest again, once */
            retried = true;
            return getManifest(false).then(function (m2) { man = m2; sha = m2.files[n]; if (!sha) return null; return fetchFile(n, sha); });
          }
          throw e;
        }).then(function (f) { if (!f) return null; puts.push(cachePut(S.email, n, sha, f.text)); return f.json; });
      }).then(function (j) {
        if (gen !== S.gen) throw {status: "reset"};
        tFetch += now() - ts;
        if (!j) return;
        var tp = now();
        D.shas[n] = sha; ingest(D, n, j);
        tParse += now() - tp;
        if (progressive) post({ev: "progress", tools: Object.keys(D.tools), file: n});
      });
    };
    /* all requests go out at once; each file is ingested as it lands */
    return Promise.all(names.map(one)).then(function () {
      if (gen !== S.gen) return {ok: false, reset: true};
      D.akIndex = null;
      var res = {ok: true, changed: true, files: D.shas, behind: man.behind, ms: now() - t0, fetchMs: tFetch, parseMs: tParse, fromNet: fromNet, fromIdb: fromIdb, names: changed};
      /* the file list is saved only once every file it names is stored, so a reload never finds half a version */
      var email = S.email;
      D._stored = Promise.all(puts);
      if (progressive) { D._saved = D._stored.then(function () { if (S.email === email && S.cur === D) return Promise.all([cachePutMeta(email, D.shas), cachePrune(email, D.shas)]); }); res.swapped = true; post({ev: "swapped", files: D.shas, progressive: true}); }
      else { S.next = D; res.pending = true; post({ev: "next", files: D.shas, names: changed}); }
      return res;
    });
  });
  S.syncing = p.then(function (r) { S.syncing = null; return r; }, function (e) { S.syncing = null; throw e; });
  return S.syncing;
}
function swap() {
  if (!S.next) return {ok: true, swapped: false};
  S.cur = S.next; S.next = null;
  var D = S.cur, email = S.email;
  D._saved = (D._stored || Promise.resolve()).then(function () { if (S.email === email && S.cur === D) return Promise.all([cachePutMeta(email, D.shas), cachePrune(email, D.shas)]); });
  post({ev: "swapped", files: S.cur.shas});
  return {ok: true, swapped: true, files: S.cur.shas};
}

/* ============================================================================================ messages */
function post(m) { try { self.postMessage(m); } catch (e) {} }
var OPS = {
  init: function (m) {
    S.email = String(m.email || "").toLowerCase(); S.api = m.api || ""; S.token = m.token || null; S.gen++; S.cur = null; S.next = null; S.loadSent = false;
    if (m.shelf) S.shelf = m.shelf;
    if (m.today) S.today = m.today;
    if (m.noCache) return {ok: true, source: "none"};
    var t0 = now();
    S.parseMs = 0;
    return fromCache(S.email).then(function (r) { return r.ok ? {ok: true, source: "cache", files: r.files, ms: now() - t0, readMs: r.readMs, buildMs: r.buildMs, perFile: r.perFile, jsonMs: S.parseMs} : {ok: true, source: "none", ms: now() - t0}; },
      function () { return {ok: true, source: "none"}; });
  },
  token: function (m) { S.token = m.token; return {ok: true}; },
  config: function (m) { if (m.shelf) S.shelf = m.shelf; if ("today" in m) S.today = m.today || null; return {ok: true}; },
  sync: function (m) { return sync(!!m.load).catch(function (e) { return {ok: false, status: e && e.status, error: String(e && (e.message || e.status) || e)}; }); },
  swap: function () { return swap(); },
  /* resolves once the current version is in this person's IndexedDB cache (a reload then reads it from there) */
  stored: function () { var D = S.cur; return D && D._saved ? D._saved.then(function () { return {ok: true, stored: true}; }) : {ok: true, stored: !!D}; },
  manifest: function () { return {ok: true, manifest: S.manifest}; },
  state: function () {
    var D = S.cur;
    return {ok: true, email: S.email, files: D ? D.shas : {}, tools: D ? Object.keys(D.tools) : [], links: D ? D.links : false, next: !!S.next, manifest: S.manifest,
      asOf: D ? D.asOf() : {}, built: D && D.build ? D.build.built_at : null, counts: D && D.build ? D.build.counts : null,
      prov: D ? ["loanid", "owner360", "topa", "marketiq", "mamfdeals"].reduce(function (o, t) { o[t] = provOf(D, t); return o; }, {}) : {}};
  },
  search: function (m) { if (!S.cur) return {ok: true, q: m.q, groups: [], loading: true, ms: 0}; var r = search(S.cur, m.q, {group: m.group, limit: m.limit}); r.ok = true; return r; },
  suggest: function (m) { if (!S.cur) return {ok: true}; var r = suggest(S.cur, m.q); r.ok = true; return r; },
  record: function (m) { if (!S.cur || !S.cur.tools.loanid) return {ok: false, loading: true}; return record(S.cur, m.ref, {today: m.today, shelf: m.shelf, contacts: true, point: m.point}); },
  contacts: function (m) { if (!S.cur) return {ok: false, loading: true}; return contactsModel(S.cur, m.ref, m.detail || null, m.point); },
  callList: function (m) { if (!S.cur) return {ok: false, loading: true}; var r = callList(S.cur, m.items || [], {parties: !!m.parties}); r.ok = true; return r; },
  today: function (m) { if (!S.cur) return {ok: false, loading: true}; return todayModel(S.cur, {today: m.today}); },
  watch: function (m) { if (!S.cur || !S.cur.tools.loanid) return {ok: false, loading: true}; var r = watchRows(S.cur, m.items || [], {today: m.today}); return {ok: true, rows: r.rows, rekey: r.rekey}; },
  toolLinks: function (m) { if (!S.cur) return {ok: false}; return toolLinks(S.cur, m.ref); },
  lidCurrent: function (m) { if (!S.cur) return {ok: false}; return {ok: true, refs: lidCurrent(S.cur, m.ref)}; },
  resolve: function (m) { if (!S.cur) return {ok: false}; return {ok: true, items: (m.items || []).map(function (it) { return resolveWatch(S.cur, it); })}; },
  label: function (m) { if (!S.cur) return {ok: false}; return {ok: true, items: (m.refs || []).map(function (r) { var R = S.cur.rec(r); return R ? {ref: R.ref, title: refLabel(S.cur, r).title, addr: R.o.addr || "", t: R.t} : {ref: r, missing: true}; })}; },
  raw: function (m) { if (!S.cur) return {ok: false}; return {ok: true, items: (m.refs || []).map(function (r) { var R = S.cur.rec(r); return R ? R.o : null; }), edges: (m.refs || []).map(function (r) { return S.cur.edges(r); })}; },
  reset: function () {
    S.gen++; S.cur = null; S.next = null; S.manifest = null; S.token = null; S.email = null;
    if (S.db) { try { S.db.close(); } catch (e) {} S.db = null; }
    return {ok: true};
  }
};
importScripts("regions.js");          /* county outlines for the Today page's regions */
importScripts("near.js");             /* owners near a sale, the call brief; uses everything above */

self.onmessage = function (e) {
  var m = e.data || {}, f = OPS[m.op];
  if (!f) { post({id: m.id, ok: false, error: "unknown op " + m.op}); return; }
  var t0 = now();
  Promise.resolve().then(function () { return f(m); }).then(function (r) {
    r = r || {}; r.id = m.id; r.workerMs = now() - t0; post(r);
  }, function (err) { post({id: m.id, ok: false, error: String(err && (err.message || err.status) || err)}); });
};
