/* MAMF Terminal display normaliser: one place that turns third-party strings into what a broker reads.
 *
 * Used by app.worker.js (importScripts), by app.js (window.MTNames) and by tools/test_app.js (require), so the page
 * and its test read the same rules. Display only: the index keeps the raw strings, and search matches raw words too.
 *
 *   addr(s)        "1622 17Th St Se" -> "1622 17th St SE"; "2800 Shipley Terrace SE" -> "2800 Shipley Ter SE"
 *   shortAddr(s)   "2800-2830 Shipley Terrace and 3223 and 3229 Buena Vista Terrace SE" -> "2800-2830 Shipley Ter SE and 2 more addresses"
 *   name(s)        owners, buyers, sellers, firms: "Petra Apartments Lc" -> "Petra Apartments LC", "A | B" -> "A and B",
 *                  "14081410 Quincy Street NW LLC" -> "1408-1410 Quincy Street NW LLC", unclosed "(" closed
 *   lender(s)      name() plus the recorder's abbreviations: "Forbright Bk" -> "Forbright Bank", "Pnc" -> "PNC"
 *   recorder(s)    DC recorder lot status: "assigned; assigned" -> "Assigned (2 filings)"
 *   topaTab(slug, type)  sentence-case filing type: ("ofs5", "w/ Contract") -> "Offer of sale to tenants, with contract"
 *   deeds(list, group)   merged, normalised, de-duplicated, sorted deed-owner names (the group name itself left out)
 *   key(s)         comparison key for names ("Dunkin Maxwell Co" == "Dunkinmaxwell Company")
 */
(function (root) {
"use strict";

var STREET = {street: "St", st: "St", avenue: "Ave", ave: "Ave", av: "Ave", place: "Pl", pl: "Pl", road: "Rd", rd: "Rd", terrace: "Ter", ter: "Ter", terr: "Ter",
  drive: "Dr", dr: "Dr", court: "Ct", ct: "Ct", boulevard: "Blvd", blvd: "Blvd", lane: "Ln", ln: "Ln", parkway: "Pkwy", pkwy: "Pkwy", circle: "Cir", cir: "Cir",
  square: "Sq", sq: "Sq", highway: "Hwy", hwy: "Hwy", way: "Way", trail: "Trl", trl: "Trl", alley: "Aly", row: "Row", walk: "Walk", crescent: "Cres", plaza: "Plz"};
var QUAD = {nw: "NW", ne: "NE", sw: "SW", se: "SE", northwest: "NW", northeast: "NE", southwest: "SW", southeast: "SE"};

/* bidirectional-text controls reverse a name on screen (second browser review nit): never kept */
var BIDI = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
function str(s) { return s == null ? "" : String(s).replace(BIDI, "").replace(/\s+/g, " ").trim(); }
/* capitalise the first letter of each word; never a letter that follows a digit ("17th", not "17Th") */
function titleCase(s) {
  return String(s).replace(/[A-Za-z0-9'’]+/g, function (w) {
    /* an all-caps token of two or three consonants is initials ("WC Smith"), not a word */
    if (/^[B-DF-HJ-NP-TV-Z]{2,3}$/.test(w) && !/^(ST|RD|DR|CT|PL|LN|SQ|MT|FT|JR|SR|TH|ND|NW|NE|SW|SE)$/.test(w)) return w;
    return w.toLowerCase().replace(/^([^a-z]*)([a-z])/, function (m, p, c) { return /\d$/.test(p) ? m : p + c.toUpperCase(); });
  });
}
function ordinals(s) { return s.replace(/\b(\d+)(St|Nd|Rd|Th|ST|ND|RD|TH)\b/g, function (m, n, x) { return n + x.toLowerCase(); }); }

/* ------------------------------------------------------------------------------------------ addresses */
function addr(s) {
  s = str(s);
  if (!s) return null;
  if (!/[a-z]/.test(s)) s = titleCase(s);
  s = ordinals(s);
  /* "Street NW" -> "St NW", "Southeast" -> "SE": a street word or quadrant that ends a street part (before a quadrant,
     a comma, "and", a unit, or the end) */
  var toks = s.split(" "), out = [];
  for (var i = 0; i < toks.length; i++) {
    var t = toks[i], m = /^([A-Za-z]+)([,;.]?)$/.exec(t), next = (toks[i + 1] || "").replace(/[,;.]$/, "").toLowerCase();
    if (m) {
      var w = m[1].toLowerCase(), punct = m[2];
      var ends = !next || QUAD[next] || punct || next === "and" || next === "&" || next === "unit" || next === "apt" || next === "#" || /^\d/.test(next);
      if (QUAD[w] && i > 1) { out.push(QUAD[w] + punct); continue; }
      if (STREET[w] && ends && i > 1 && !/^\d/.test(toks[i - 1] || "x") && !STREET[(toks[i - 1] || "").toLowerCase()]) { out.push(STREET[w] + punct); continue; }
      if (STREET[w] && ends && i > 1 && /^\d+(st|nd|rd|th)$/i.test(toks[i - 1] || "")) { out.push(STREET[w] + punct); continue; }
      if (w.length === 1 && /^[nsew]$/.test(w) && i >= 1 && /^\d/.test(toks[i - 1])) { out.push(w.toUpperCase() + punct); continue; }
      if (t === t.toUpperCase() && t.length > 2 && /[a-z]/.test(s)) { out.push(m[1].charAt(0) + m[1].slice(1).toLowerCase() + punct); continue; }   /* "8210 Houston CT" -> handled above; "HOUSTON" in a mixed string */
    }
    out.push(t);
  }
  return out.join(" ");
}
/* a long multi-address string as a title: the first address (with the shared quadrant) and "and N more addresses" */
function shortAddr(s) {
  var full = addr(s);
  if (!full || full.length <= 44) return full;
  var parts = full.split(/\s*(?:;|,|\band\b|&)\s*/i).filter(Boolean);
  var name = [], first = null, more = 0;
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i];
    if (/^\d/.test(p)) { if (first == null) first = p; else more++; }
    else if (first == null) name.push(p);
  }
  if (first == null || !more) return full;
  var q = /\b(NW|NE|SW|SE)$/.exec(full);
  if (q && !/\b(NW|NE|SW|SE)\b/.test(first)) first += " " + q[1];
  return (name.length ? name.join(", ") + ", " : "") + first + " and " + more + (more === 1 ? " more address" : " more addresses");
}

/* ------------------------------------------------------------------------------------------ names */
var ACRO = ["LLC", "LLLP", "LLP", "LP", "LC", "PLLC", "REIT", "PNC", "CLO", "CRE", "JV", "SPE", "USA", "HUD", "FHA", "HOC", "NCB", "CBRE", "JLL", "ORIX",
  "TD", "FCU", "FSB", "AGM", "PGIM", "CIBC", "MVB", "CMBS", "II", "III", "IV", "VI", "VII", "VIII", "NV", "AHC", "FNMA", "FHLMC", "BGO", "RCN", "BPL", "NHT", "VCC",
  "DC", "MD", "VA", "PA", "WV", "DE", "NW", "NE", "SW", "SE", "UDR", "AIG", "TIAA", "MF1", "CREFI", "WFB", "GSB", "LIHTC", "HAP", "NFP", "CDC", "CDFI", "AHF", "MHP", "TIC", "RG"];
var ACROSET = {}; ACRO.forEach(function (a) { ACROSET[a.toLowerCase()] = a; });
var STATE2 = {md: "MD", va: "VA", pa: "PA", dc: "DC", wv: "WV", de: "DE", ny: "NY", nj: "NJ", in: "IN", wa: "WA"};

function fixWords(s) {
  return s.replace(/[A-Za-z][A-Za-z0-9]*/g, function (w) {
    var l = w.toLowerCase();
    if (ACROSET[l] && (w === titleCase(w) || w === w.toLowerCase() || w === w.toUpperCase())) return ACROSET[l];
    return w;
  });
}
/* "14081410 Quincy Street NW LLC": the source dropped the hyphen of a house-number range */
function fixRange(s) {
  return s.replace(/^(\d{6}|\d{8})(?=\s)/, function (m) {
    var h = m.length / 2, lo = +m.slice(0, h), hi = +m.slice(h);
    return hi > lo && hi - lo <= 40 ? m.slice(0, h) + "-" + m.slice(h) : m;
  });
}
function joinList(a) { return a.length <= 1 ? a.join("") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1]; }
function balance(s) {
  var o = (s.match(/\(/g) || []).length, c = (s.match(/\)/g) || []).length;
  if (o > c) s = s.replace(/[\s,;-]+$/, "") + new Array(o - c + 1).join(")");
  else if (c > o) { var k = c - o; s = s.replace(/\)/g, function (m) { return k-- > 0 ? "" : m; }); }
  return s;
}
function name(s) {
  s = str(s);
  if (!s) return null;
  if (/\s\|\s?|\s?\|\s/.test(s)) s = joinList(s.split(/\s*\|\s*/).map(function (x) { return x.trim(); }).filter(Boolean).map(function (x) { return name(x); }));
  if (!/[a-z]/.test(s) && s.length > 4) s = titleCase(s);
  s = ordinals(s);
  s = fixWords(s);
  s = fixRange(s);
  s = s.replace(/\b([A-Za-z]{1,2}) ?& ?([A-Za-z])\b/g, function (m, a, b) { return a.toUpperCase() + "&" + b.toUpperCase(); });   /* BB&T, M&T */
  s = s.replace(/(?<=\S) (For|Of|The|And|At|In|On)(?= )/g, function (m, w) { return " " + w.toLowerCase(); });   /* "Institution for Savings" */
  s = initials(s);
  s = balance(s);
  return s;
}
/* a short token without a vowel is initials ("Jb & Mkm LLC" -> "JB & MKM LLC"), unless it is a common abbreviation */
var NOT_INITIALS = /^(st|rd|dr|ct|pl|ln|sq|mt|ft|jr|sr|th|nd|mr|mrs|ms|ltd|mgt|mgmt|bldg|bldgs|hwy|pkwy|blvd|cmty|ctr|twr|trl|pkg|svc|svcs|grp|bk|tr|hdqtrs|dept|cnty|hsng)$/i;
function initials(s) { return s.replace(/\b[A-Za-z]{2,4}\b/g, function (w) { return /[aeiouy]/i.test(w) || !/^[A-Z][a-z]+$/.test(w) || NOT_INITIALS.test(w) ? w : w.toUpperCase(); }); }
/* a job title as a sentence: "Vice President At IWC Residential" -> "Vice President at IWC Residential" */
function title(s) {
  s = str(s);
  if (!s) return null;
  if (!/[a-z]/.test(s) && s.length > 4) s = titleCase(s);
  s = s.replace(/(?<=\S) (For|Of|The|And|At|In|On|To|With)(?= )/g, function (m, w) { return " " + w.toLowerCase(); });
  return initials(fixWords(s));
}

/* lenders: the recorder's abbreviations, then a few house names */
var LWORD = {bk: "Bank", bkng: "Banking", tr: "Trust", hsng: "Housing", fin: "Finance", "fin'l": "Financial", finl: "Financial", agcy: "Agency", age: "Agency", auth: "Authority",
  dev: "Development", cmnty: "Community", "com'l": "Commercial", coml: "Commercial", mtg: "Mortgage", svgs: "Savings", inst: "Institution", ins: "Insurance",
  assn: "Association", "nat'l": "National", natl: "National", "fed'l": "Federal", fedl: "Federal", cap: "Capital", fndg: "Funding", ptrs: "Partners", rlty: "Realty",
  svcg: "Servicing", svcng: "Servicing", svcs: "Services", emps: "Employees", emp: "Employees", cu: "Credit Union", lndg: "Lending", invs: "Investment", invtrs: "Investors",
  hldgs: "Holdings", lns: "Loans", hm: "Home", grp: "Group", admn: "Administration", dept: "Department", ents: "Enterprises", cmnwlt: "Commonwealth",
  sthrn: "Southern", cnty: "County", dep: "Deposit", cooptv: "Cooperative", fnd: "Fund", "r/e": "Real Estate", pt: "Point", sr: "SR", st: "St"};
var LENDER = [
  [/^pentagon federal credit u(nion)?$/i, "PenFed Credit Union"], [/^virginia h(sng|ousing) (&|and) dev(elopment)? auth(ority)?$/i, "Virginia Housing"],
  [/^fvc ?bank$/i, "FVCbank"], [/^key ?bank( na)?$/i, "KeyBank"], [/^towne ?bank( mtg)?$/i, "TowneBank"], [/^j\.? ?p\.? ?morgan chase bk( na)?$/i, "JPMorgan Chase Bank"],
  [/^jpmorgan chase bk( na)?$/i, "JPMorgan Chase Bank"], [/^jp morgan chase bank$/i, "JPMorgan Chase Bank"], [/^capital one\/national association$/i, "Capital One, N.A."],
  [/^district\/columbia hsng fin age$/i, "DC Housing Finance Agency"], [/^dc hsng fin'?l agcy$/i, "DC Housing Finance Agency"], [/^pnc (bk|bank)( national assn| na)?$/i, "PNC Bank"],
  [/^pnc$/i, "PNC"], [/^treppcre$/i, "Trepp CRE"], [/^m ?& ?t realty capital$/i, "M&T Realty Capital"], [/^m&t rlty cap corp$/i, "M&T Realty Capital"], [/^cre clo$/i, "CRE CLO"]
];
function lender(s) {
  s = str(s);
  if (!s) return null;
  for (var i = 0; i < LENDER.length; i++) if (LENDER[i][0].test(s)) return LENDER[i][1];
  if (!/[a-z]/.test(s) && s.length > 4) s = titleCase(s);
  s = s.replace(/([A-Za-z]{2,})&([A-Za-z]{2,})/g, "$1 & $2");
  /* "Department/Hsng & Cmnty Dev" -> "Department of Housing & Community Development"; "Harbor Bk/Md" -> "Harbor Bank (MD)" */
  s = s.replace(/([A-Za-z])\/([A-Za-z]{2,})\b/g, function (m, a, b) { return STATE2[b.toLowerCase()] && b.length === 2 ? a + " (" + STATE2[b.toLowerCase()] + ")" : /^(r|e)$/i.test(a) ? m : a + " of " + b; });
  s = s.replace(/[A-Za-z][A-Za-z'/]*/g, function (w) {
    var l = w.toLowerCase();
    if (LWORD[l] && w !== w.toUpperCase()) return LWORD[l];
    return w;
  });
  s = s.replace(/\bNa$/, "N.A.").replace(/\bCo\b(?=\s|$)/g, "Co");
  return name(s);
}

/* a calendar date "YYYY-MM-DD..." that exists, as M/D/YYYY; anything else (a 13th month, the 45th) -> null (review nit) */
function mdyOk(v) {
  var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(typeof v === "string" ? v : "");
  if (!m) return null;
  var y = +m[1], mo = +m[2], d = +m[3], dt = new Date(Date.UTC(y, mo - 1, d));
  if (mo < 1 || mo > 12 || d < 1 || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return mo + "/" + d + "/" + y;
}

/* ------------------------------------------------------------------------------------------ small vocabularies */
function recorder(s) {
  s = str(s);
  if (!s) return null;
  var parts = s.split(/\s*;\s*/).filter(Boolean), cnt = {};
  parts.forEach(function (p) { cnt[p] = (cnt[p] || 0) + 1; });
  return Object.keys(cnt).map(function (p) {
    var t = p.replace(/_/g, " "), m = /^(.*?)\s*\(sale (\d{4})-(\d{2})-(\d{2})\)$/.exec(t);
    if (m) t = m[1] + ", sale set for " + (+m[3]) + "/" + (+m[4]) + "/" + m[2];
    t = t.replace(/^not foreclosure$/, "not a foreclosure");
    t = t.charAt(0).toUpperCase() + t.slice(1);
    return t + (cnt[p] > 1 ? " (" + cnt[p] + " filings)" : "");
  }).join("; ");
}
var TOPA_TAB = {ofs5: "Offer of sale to tenants", not: "Notice of transfer", dopa: "DOPA notice", rofr: "Right of first refusal", aor: "Assignment of rights",
  loi: "Letter of interest", torg: "Tenant association registration", tassoc: "Tenant association (DC corporation)", nof: "Notice of foreclosure",
  te5: "Tenant election (5+ units)", raze: "Raze permit", condo: "Condo registration", nha: "Not-a-housing exemption", vac: "Vacancy exemption"};
/* the importance order on Today: offers of sale first, exemptions last */
var TOPA_RANK = {ofs5: 0, not: 1, dopa: 1, rofr: 2, nof: 2, te5: 3, loi: 3, aor: 3, torg: 4, tassoc: 4, raze: 5, condo: 6, nha: 7, vac: 7};
function topaType(type) {
  var t = str(type);
  if (!t) return null;
  if (/^w\/o\b/i.test(t)) return "No contract";
  if (/^w\/\s*/i.test(t)) return "With contract";
  t = t.replace(/right of first (of )?refusal/i, "").replace(/[()]/g, " ").replace(/\s+/g, " ").trim();
  if (/^sfd$/i.test(t)) return "Single-family";
  if (/^(2-4|2to4)( units)?$/i.test(t)) return "2-4 units";
  if (/^5\+( ?units| ?more)?$/i.test(t)) return "5+ units";
  if (/^(dopa( notice)?|nha( exemption)? application)$/i.test(t)) return null;
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : null;
}
function topaTab(slug, type) {
  var b = TOPA_TAB[slug] || "Filing";
  if (slug === "ofs5") { var ty = topaType(type); if (ty === "With contract") return b + ", with contract"; if (ty === "No contract") return b + ", no contract"; }
  return b;
}
function topaStatus(s) { return s === "Past 420 days" ? "TOPA period over" : s; }
var MIQ_STATUS = {Dead: "Off market"};
function miqStatus(s) { return MIQ_STATUS[s] || s; }

/* ------------------------------------------------------------------------------------------ comparing names */
var KEYW = {company: "co", corporation: "corp", incorporated: "inc", association: "assn", assoc: "assn", associates: "assocs", limited: "ltd", partnership: "lp",
  "limited partnership": "lp", "limited liability company": "llc", "and": "", "the": "", street: "st", avenue: "ave", apartments: "apts", apartment: "apts"};
function key(s) {
  s = str(s).toLowerCase().replace(/&/g, " and ").replace(/limited liability company/g, "llc").replace(/limited partnership/g, "lp");
  return s.split(/[^a-z0-9]+/).filter(Boolean).map(function (w) { return w in KEYW ? KEYW[w] : w; }).join("");
}
function lev(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  var prev = [], cur, i, j;
  for (j = 0; j <= b.length; j++) prev[j] = j;
  for (i = 1; i <= a.length; i++) {
    cur = [i]; var lo = i;
    for (j = 1; j <= b.length; j++) { cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); if (cur[j] < lo) lo = cur[j]; }
    if (lo > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}
/* deed owners: normalise, merge spellings of one name (same key; a trailing "Co" or "Inc" ignored; or one word of five
   letters or more misspelt by one or two letters while every other word and every number is equal), drop the group's
   own name and fragments, sort A-Z. "Parkway Apts I LLC" and "Parkway Apts II LLC" stay two names. */
function deedWords(n) {
  return str(n).toLowerCase().replace(/&/g, " and ").split(/[^a-z0-9]+/).filter(Boolean).map(function (w) { return w in KEYW ? KEYW[w] : w; }).filter(Boolean);
}
function sameDeed(a, b) {
  if (a.k === b.k || a.k2 === b.k2) return true;
  if (a.w.length !== b.w.length) return false;
  var diff = 0;
  for (var i = 0; i < a.w.length; i++) {
    if (a.w[i] === b.w[i]) continue;
    var short = Math.min(a.w[i].length, b.w[i].length);
    if (++diff > 1 || /\d/.test(a.w[i] + b.w[i]) || short < 4 || lev(a.w[i], b.w[i], 2) > (short >= 5 ? 2 : 1)) return false;
  }
  return true;
}
function deeds(list, group) {
  var gk = key(group || ""), out = [];
  (list || []).forEach(function (raw) {
    var n = name(raw); if (!n) return;
    var w = deedWords(n), k = w.join("");
    if (k.replace(/[0-9]/g, "").length < 3 || (gk && k === gk)) return;
    var x = {k: k, k2: w.filter(function (t, i) { return !(i === w.length - 1 && /^(co|inc|corp|llc|ltd)$/.test(t)); }).join(""), w: w, n2: [n]};
    for (var i = 0; i < out.length; i++) if (sameDeed(out[i], x)) { out[i].n2.push(n); return; }
    out.push(x);
  });
  return out.map(function (o) {
    /* the more common spelling, then mixed case over all-caps, then the form with separate words, then the shorter */
    var c = {}; o.n2.forEach(function (x) { c[x] = (c[x] || 0) + 1; });
    return Object.keys(c).sort(function (a, b) {
      return c[b] - c[a] || (/[a-z]/.test(b) ? 1 : 0) - (/[a-z]/.test(a) ? 1 : 0) || b.split(" ").length - a.split(" ").length || a.length - b.length;
    })[0];
  }).sort(function (a, b) { return a.localeCompare(b, "en", {sensitivity: "base", numeric: true}); });
}

/* ------------------------------------------------------------------------------------------ phones, emails, websites
   Contact strings arrive as each tool holds them ("(202)-555-0147", "2025550147", "(202) 555-0147 (mobile)",
   "202.555.0147", "2025550147.0", "(202) 555-0147 * 12"). A tel: or mailto: href is built ONLY from a value that passed
   these checks: a North American number of exactly 10 digits (area code and exchange 2-9) and an address of plain
   letters, digits and . _ + ' - around one @. Anything else is shown as text and never becomes a link, so no
   "javascript:" or "data:" can come from data. app.js checks the finished href again before it sets it. */
var PHONE_RX = /(?:^|[^\d])((?:\+?1[\s.\-]{0,2})?\(?(\d{3})\)?[\s.\-]{0,3}(\d{3})[\s.\-]{0,3}(\d{4}))(?!\d)/g;
var EXT_RX = /^\s*(?:x|ext\.?|extension|\*|#)\s*(\d{1,6})\b/i;
var TEL_RX = /^tel:\+1[2-9]\d{2}[2-9]\d{6}(;ext=\d{1,6})?$/;
var EMAIL_RX = /^[A-Za-z0-9._+'\-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9\-]{0,62}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9\-]{0,62}[A-Za-z0-9])?)*\.[A-Za-z]{2,24}$/;
var MAILTO_RX = /^mailto:[A-Za-z0-9._+'\-]{1,64}@[A-Za-z0-9.\-]{1,190}\.[A-Za-z]{2,24}$/;
/* one raw phone string -> [{ok, digits, fmt, tel, ext, note, raw}]; a string that holds no valid number -> [{ok:false, raw}] */
function phones(raw) {
  var s = str(raw); if (!s) return [];
  if (s.length > 200) s = s.slice(0, 200);
  s = s.replace(/^(\d{10,11})\.0$/, "$1");
  var out = [], m, last = 0, rest = [];
  PHONE_RX.lastIndex = 0;
  while ((m = PHONE_RX.exec(s))) {
    var start = m.index + m[0].length - m[1].length, end = m.index + m[0].length;
    var area = m[2], exch = m[3], line = m[4];
    rest.push(s.slice(last, start));
    var x = EXT_RX.exec(s.slice(end)), ext = x ? x[1] : null;
    if (x) end += x[0].length;
    last = end; PHONE_RX.lastIndex = end;
    var ok = /^[2-9]/.test(area) && /^[2-9]/.test(exch);
    var digits = area + exch + line;
    out.push({ok: ok, digits: digits, ext: ext, fmt: "(" + area + ") " + exch + "-" + line + (ext ? " ext. " + ext : ""), tel: ok ? "tel:+1" + digits + (ext ? ";ext=" + ext : "") : null, note: "", raw: m[1]});
  }
  rest.push(s.slice(last));
  if (!out.length) return [{ok: false, raw: s, digits: s.replace(/\D/g, "").slice(0, 40), fmt: s, tel: null, note: ""}];
  /* what is left ("(mobile)", "main office") is the first number's note */
  var note = rest.join(" ").replace(/[()\[\]*#:;,\/|\-]+/g, " ").replace(/\s+/g, " ").trim();
  if (note && note.length <= 40 && /[a-z]/i.test(note)) out[0].note = note.charAt(0).toLowerCase() + note.slice(1);
  return out;
}
function email(raw) {
  var s = str(raw).replace(/^mailto:/i, "");
  var ok = s.length <= 254 && EMAIL_RX.test(s);
  return {ok: ok, addr: s, href: ok ? "mailto:" + s : null};
}
/* a website as written ("www.example.com", "https://example.com/x") -> an https link only for a plain host name */
function website(raw) {
  var s = str(raw); if (!s) return null;
  var m = /^(?:(https?):\/\/)?((?:[A-Za-z0-9](?:[A-Za-z0-9\-]{0,62}[A-Za-z0-9])?\.)+[A-Za-z]{2,24})(\/[A-Za-z0-9._~\-\/%?=&#+]*)?$/.exec(s);
  return {text: s, href: m ? safeHref((m[1] === "http" ? "http" : "https") + "://" + m[2] + (m[3] || "")) : null};
}
/* A third-party website field is never a way into the firm's own sites (security check S3): no link to the five tools'
   host or the sign-in Worker (a tool opened from it in a new tab would take a #auth= from the link), and nothing that
   carries an auth= anywhere. Such a value is shown as plain text. */
var OWN_HOSTS = /^(mrare-cmd\.github\.io|hap-update\.mrareshide\.workers\.dev)$/i;
function ownLink(h) {
  var m = /^https?:\/\/([^\/?#]+)(.*)$/i.exec(String(h || ""));
  if (!m) return false;
  var host = m[1].replace(/:\d+$/, "");
  var here = ""; try { here = typeof location === "object" && location && location.hostname ? String(location.hostname) : ""; } catch (e) {}
  return OWN_HOSTS.test(host) || (!!here && host.toLowerCase() === here.toLowerCase()) || /auth(=|%3d)/i.test(m[2]);
}
function safeHref(h) {
  if (typeof h !== "string") return null;
  if (TEL_RX.test(h) || MAILTO_RX.test(h)) return h;
  return /^https?:\/\/(?:[A-Za-z0-9\-]+\.)+[A-Za-z]{2,24}(?:\/[A-Za-z0-9._~\-\/%?=&#+]*)?$/.test(h) && !ownLink(h) ? h : null;
}
/* the digits a phone search compares: a leading 1 on 11 digits dropped, an extension ignored */
function phoneDigits(raw) { return phones(raw).filter(function (p) { return p.ok || p.digits.length === 10; }).map(function (p) { return p.digits; }); }

var api = {addr: addr, shortAddr: shortAddr, name: name, title: title, mdyOk: mdyOk, lender: lender, recorder: recorder, topaTab: topaTab, topaType: topaType, topaStatus: topaStatus,
  miqStatus: miqStatus, deeds: deeds, key: key, lev: lev, titleCase: titleCase, TOPA_RANK: TOPA_RANK, TOPA_TAB: TOPA_TAB,
  phones: phones, email: email, website: website, safeHref: safeHref, ownLink: ownLink, phoneDigits: phoneDigits, TEL_RX: TEL_RX, MAILTO_RX: MAILTO_RX};
if (typeof module === "object" && module && module.exports) module.exports = api;
root.MTNames = api;
})(typeof self !== "undefined" ? self : typeof window !== "undefined" ? window : globalThis);
