/* MAMF Terminal: the owners near a sale, and the call brief (loaded by app.worker.js; runs in the data worker).
 *
 * "Just sold near you": for one recorded sale, the private owners of similar LoanID buildings within a mile, nearest
 * first, with the people to call, how long they have owned, when the loan is due and what sold near THEM.
 *
 * A building's figures come from record() and contactsModel() in app.worker.js, the same as its own page. What is added
 * here: distance, the size range, one line per owner, and WHO IS LEFT OUT. A wrong name on a call list is the costliest
 * mistake, so a building is left out (and counted on the page) when:
 *   - its owner is public, a nonprofit, a co-op, a school or a church;
 *   - its owner is not confirmed: a recorded sale names another buyer, or the owner comes from a different property;
 *   - it is the building that sold, or belongs to the buyer or the seller of that sale;
 *   - no tool has a phone number for the owner or the owner's contacts (managers, brokers and lenders do not count).
 * The rules below follow an independent audit of every LoanID building on the real index (2026-12-16); change them only
 * with another one. Nothing is logged: calls and notes live in the CRM (owner, 2026-12-16). */
"use strict";
var NEAR = {miles: 1, compDays: 548, staleDays: 730, freshDays: 365, soldDays: 60, minUnits: 5, minPpu: 20000, same: 0.12};

function milesBetween(a, b) {
  var t = Math.PI / 180, x = (b[1] - a[1]) * t * Math.cos((a[0] + b[0]) / 2 * t), y = (b[0] - a[0]) * t;
  return 3958.8 * Math.sqrt(x * x + y * y);
}
function isPin(p) { return Array.isArray(p) && isFinite(p[0]) && isFinite(p[1]) && Math.abs(p[0]) > 1 && Math.abs(p[1]) > 1; }
function addrKeyOf(a) { return NM.key(shortAddr(a) || a || ""); }
/* an address as the matcher reads it (addrkey.js), kept: the same address is asked for many times */
function partsOf(D, a) {
  a = String(a || ""); if (!a) return [];
  if (!D.pa) D.pa = new Map();
  if (!D.pa.has(a)) { var p; try { p = AK.parseAddress(a, {}); } catch (e) { p = []; } D.pa.set(a, p); }
  return D.pa.get(a);
}
function sameAddr(D, a, b) { var x = typeof a === "string" ? partsOf(D, a) : a, y = typeof b === "string" ? partsOf(D, b) : b; return !!(x && y && x.length && y.length && AK.partsMatch(x, y)); }
function onSameStreet(x, y) { return x.some(function (p) { return y.some(function (q) { return AK.sameStreet(p, q); }); }); }
/* a record's own pin, else the pin of the same building in another tool */
function pinOf(D, ref) {
  var R = D.rec(ref); if (!R) return null;
  if (isPin(R.o.pin)) return R.o.pin;
  var e = D.edges(R.ref).filter(function (x) { return x[1] === "same"; }).map(function (x) { var r = D.rec(x[0]); return r && isPin(r.o.pin) ? r.o.pin : null; }).filter(Boolean);
  return e[0] || null;
}
/* things with a pin by map cell, made once per index */
function gridOf(list, cell) {
  var G = new Map();
  list.forEach(function (it) { var k = Math.floor(it.pin[0] / cell) + "," + Math.floor(it.pin[1] / cell), l = G.get(k); if (l) l.push(it); else G.set(k, [it]); });
  return G;
}
function around(G, cell, pin, mi, any) {   /* [item, miles] within `mi`, which must be under one cell */
  var out = [], a = Math.floor(pin[0] / cell), b = Math.floor(pin[1] / cell);
  for (var x = a - 1; x <= a + 1; x++) for (var y = b - 1; y <= b + 1; y++) {
    var l = G.get(x + "," + y); if (!l) continue;
    for (var i = 0; i < l.length; i++) { var d = milesBetween(pin, l[i].pin); if (d <= mi) { out.push([l[i], d]); if (any) return out; } }
  }
  return out;
}
/* LoanID buildings within `mi` (at most a mile) of a pin: [row ref, miles] */
function lidWithin(D, pin, mi, any) {
  if (!D.T.lid || !pin) return [];
  if (!D.lidG) { var ip = D.T.lid.ix.pin, l = []; D.T.lid.rows.forEach(function (r) { if (isPin(r[ip])) l.push({ref: r[0], pin: r[ip]}); }); D.lidG = gridOf(l, 0.02); }
  return around(D.lidG, 0.02, pin, mi, any).map(function (x) { return [x[0].ref, x[1]]; });
}
/* recorded sales (MAMF Deals, MarketIQ; closed) within a few blocks of a pin */
function salesWithin(D, pin, mi) {
  if (!pin) return [];
  if (!D.saleG) {
    var l = [];
    ["md", "miqs"].forEach(function (t) { var T = D.T[t]; if (!T) return; T.rows.forEach(function (r) { var p = T.get(r, "pin"); if (isPin(p) && isDate(T.get(r, "date")) && !T.get(r, "pending")) l.push({ref: r[0], pin: p}); }); });
    D.saleG = gridOf(l, 0.004);
  }
  return around(D.saleG, 0.004, pin, mi).map(function (x) { return x[0].ref; });
}

/* ---- is this owner a private owner? */
var NOT_PRIVATE_KIND = /^(public|non-?profit|co-?op)$/i;
/* Owner 360 files a few private companies under "Public" */
var REALLY_PRIVATE = /\b(skanska|john hancock|spotify)\b/i;
var NOT_PRIVATE_NAME = new RegExp([
  "\\b(housing authority|hsng authority|redevelopment (authority|and housing)|housing opportunit(y|ies) commission|montgomery housing partnership|housing enterprises|deputy mayor|united states of america|city of|county of|state of|commonwealth of|mayor (and|&) city council|board of education)\\b",
  "\\b(city|county) council\\b", "(^|& |government of (the )?)district of columbia\\b",
  "\\b(coo?o?perative|co-?op|condominium association|condo association|unit owners|housing trust|land trust|conservancy|habitat for humanity|community preservation and development)\\b",
  "\\b(house of ruth|open arms housing|tcb|the community builders|coalition for the homeless|community connections|community of hope|residing in group housing|clergy police|housing help plus|ncba|lincoln[- ]westmoreland|euclid housing|old dominion univ|unvi r|mendota apartments|mutual homes|justice housing|veterans on the rise|housing initiative partnership|marshall heights|access housing|jubilee baltimore|falls church housing|education association|supreme council|howard university|belmont abbey college|tilden gardens|parkside senior|severna phase|seminole tribe|claridge house corp|mary.?s house|brandywine chesapeake housing|provident resources|womens? community development|lee gardens housing|senior options|association of christian schools|heritage harbour community)\\b",
  "\\b(non-?profit|manna inc|mi casa|jubilee housing|homes for america|housing alexandria|affordable homes (and|&) communities|ahc inc|arlington partnership|wesley housing|washington housing conservancy|enterprise community partners)\\b",
  "\\b(university|college)\\b(?=\\s*($|the$|of\\b|and\\b|&|hospital|foundation|medical))",
  "(^|[^s] |[^l]s )church\\b(?! (st|street|rd|road|ave|avenue|hill|lane|ln|sq|square|llc|lp|properties|apartments)\\b)",
  "\\b(ministries|ministry|diocese|archdiocese|synagogue|congregation|baptist|methodist|lutheran|episcopal|presbyterian|ymca|ywca|salvation army|catholic charities)\\b"
].join("|"), "i");
function plainName(s) { return String(s || "").replace(/[.,]/g, " ").replace(/\s+/g, " ").trim(); }
function notPrivate(D, name, kind) {
  var n = plainName(name);
  if (kind && NOT_PRIVATE_KIND.test(kind) && !REALLY_PRIVATE.test(n)) return true;
  if (NOT_PRIVATE_NAME.test(n)) return true;
  /* the same name as a group Owner 360 does call a nonprofit (one organisation under two records) */
  if (!D.npn) { D.npn = new Set(); var T = D.T.o360o; if (T) T.rows.forEach(function (r) { if (NOT_PRIVATE_KIND.test(T.get(r, "kind") || "") && !REALLY_PRIVATE.test(T.get(r, "name") || "")) D.npn.add(coKey(T.get(r, "name"))); }); }
  return D.npn.has(coKey(name));
}

/* ---- are two names the same company or person? */
/* words a company name shares with a thousand others: they never make two names the same company */
var GENERIC = {}, COMMON = {};
("the and of for at by in on llc inc corp corporation company companies limited partnership partners partner group holdings holding properties property realty real estate management capital investment investments investors us usa dc md va pa " +
 "development developers developer residential apartments apartment housing homes home associates association ventures venture equity equities fund funds trust enterprises asset assets acquisition acquisitions owner owners ownership family revocable living " +
 "north south east west northwest northeast southeast southwest street avenue road court place park hill hills view village gardens garden plaza tower towers manor house square heights terrace station center centre city county ii iii iv " +
 "washington columbia district maryland virginia baltimore arlington alexandria fairfax norfolk hampton richmond newport news beach montgomery prince george georges national american america united first mid atlantic metro metropolitan " +
 "urban community communities global international services service building buildings multifamily portfolio joint new old one two three").split(" ").forEach(function (w) { GENERIC[w] = 1; });
/* alone, these say nothing about who it is */
("smith johnson williams brown jones miller davis wilson anderson thomas taylor moore jackson martin lee white harris clark lewis robinson walker young allen king wright scott hill green adams baker nelson carter mitchell roberts turner phillips " +
 "campbell parker evans edwards collins stewart morris rogers reed cook morgan bell murphy bailey cooper richardson cox howard ward peterson gray james watson brooks kelly sanders price bennett wood barnes ross henderson coleman jenkins perry powell " +
 "long patterson hughes patel kim nguyen chen wang singh khan cohen john david michael robert william richard joseph charles mark paul steven daniel george edward brian kevin jason jeffrey gary eric peter").split(" ").forEach(function (w) { COMMON[w] = 1; });
/* the words that tell one company or person from another ("16th", "Street" and "Capital" do not); `skip`: also not these
   (the building's own street: "Naylor Road LLC" and "1941 Naylor LLC" are not one company) */
function nameWords(s, skip) { return uniq(String(s || "").toLowerCase().replace(/[’']/g, "").split(/[^a-z0-9]+/).filter(function (w) { return w.length >= 2 && !GENERIC[w] && !/^\d/.test(w) && !(skip && skip[w]); })); }
/* "Akelius" and "Akelius US", "IronDoor Property Management" and "Iron Door Development", "Scott Simpson" and
   "Simpson, Scott". Every telling word of the shorter name must be in the longer one, and one common surname or first
   name is never enough. */
/* "Brooks Management Company" and "Brooks Management Co. Inc" */
function bareName(s) { return plainName(s).toLowerCase().replace(/&/g, "and").replace(/\b(the|company|co|corporation|corp|incorporated|inc|limited|ltd|llc|llp|lp|l l c)\b/g, " ").replace(/[^a-z0-9]+/g, ""); }
function sameParty(a, b, skip) {
  var x = coKey(a), y = coKey(b); if (!x || !y) return false;
  if (x === y) return true;
  if (bareName(a) === bareName(b)) return true;
  var wa = nameWords(a, skip), wb = nameWords(b, skip); if (!wa.length || !wb.length) return false;
  var s = wa.length <= wb.length ? wa : wb, l = s === wa ? wb : wa, js = s.join(""), jl = l.join("");
  if (s.length === 1 && (COMMON[s[0]] || s[0].length < 4 && !(s[0].length >= 2 && firstWord(a) === s[0] && firstWord(b) === s[0]))) return false;   /* "HH Fund" and "HH Red Stone" begin alike */
  return s.every(function (w) { return l.indexOf(w) >= 0; }) || js.length >= 7 && jl.length >= 7 && (jl.indexOf(js) === 0 || js.indexOf(jl) === 0);
}
function firstWord(s) { return (/^[a-z0-9]+/.exec(plainName(s).toLowerCase().replace(/^the /, "")) || [""])[0]; }
function partiesOf(s) { return String(s || "").split(/\s*[|;]\s*/).filter(Boolean); }
function anyParty(list, s, skip) { return partiesOf(s).some(function (p) { return list.some(function (n) { return sameParty(n, p, skip); }); }); }

/* a person's name: two to four words, none of them a company's */
function isPerson(s) { var w = plainName(s).split(" "); return w.length >= 2 && w.length <= 4 && !/\d/.test(s) && !w.some(function (x) { return GENERIC[x.toLowerCase()]; }) && !/\b(church|school|bank|llc|lp|inc|et al)\b/i.test(s); }
/* ---- one building as the near page and the brief use it; cached for this version of the index */
function nearBld(D, ref, today) {
  if (!D.nb || D.nbDay !== today) { D.nb = new Map(); D.nbDay = today; }
  if (!D.nb.has(ref)) D.nb.set(ref, nearBld0(D, ref, today));
  return D.nb.get(ref);
}
function nearBld0(D, ref, today) {
  var m = record(D, ref, {today: today}); if (!m.ok || m.kind !== "building") return null;
  var o = D.rec(m.ref).o, parts = partsOf(D, o.addr).slice(), skip = {};
  lst(o.alt).forEach(function (a) { parts = parts.concat(partsOf(D, a)); });
  parts.forEach(function (p) { String(p.core || "").split(/\s+/).forEach(function (w) { skip[w] = 1; }); });
  var O = m.owner.owners[0] || null, L = m.loan.items.filter(function (l) { return l.tier === "self" || l.tier === "same"; })[0] || null;
  var x = {ref: m.ref, title: m.title, full: m.fullTitle, place: m.placeShort, addrKey: addrKeyOf(m.addr || m.title), parts: parts, pin: pinOf(D, m.ref), units: m.units.used ? m.units.used.units : null,
    ownerRef: O ? O.ref : null, owner: O ? O.name : m.owner.deed[0] || null, kind: O ? O.kind : null, hq: O ? O.hq : null, n_props: O ? O.n_props : null, pUnits: O ? O.units : null, prop: O ? O.viaProp : null,
    since: null, sinceTool: null, last: null, mat: L ? L.mat : null, matDays: L ? L.matDays : null, lender: L ? L.lender : null, balance: L ? L.balance : null, blanket: L ? L.blanket : null, score: L ? L.score : null,
    changed: null, unsure: null, seller: null};

  /* every recorded sale of this building: the page's own, and those whose address is this one although the index has no
     firm link (MarketIQ's newest sales are linked only by their CoStar number), and LoanID's last sale seen in a tool */
  var rows = m.sales.items.filter(function (s) { return isDate(s.date) && s.date <= today && !s.pending; }).map(function (s) { return Object.assign({}, s, {partial: null}); });
  var have = new Set(); rows.forEach(function (s) { (s.members || [s.ref]).forEach(function (r) { have.add(r); }); });
  var extra = [];
  var more = function (r) {
    if (have.has(r)) return; var g = D.saleOf.get(r), mem = g != null ? D.groups[g].filter(function (y) { return D.byRef.has(y); }) : [r];
    if (mem.some(function (y) { return have.has(y); })) return;
    var s = saleRow(D, r, mem, null, false); mem.forEach(function (y) { have.add(y); });
    if (!isDate(s.date) || s.date > today || s.pending) return;
    if (rows.some(function (y) { return sameSale(y, s) && y.tool !== "loanid"; })) { extra.push(s); return; }   /* one more record of a sale already here: only its names count */
    rows.push(s);
  };
  var near = x.pin ? salesWithin(D, x.pin, NEAR.same) : [];
  near.forEach(function (r) { if (!have.has(r) && AK.partsMatch(partsOf(D, D.rec(r).o.addr), parts)) more(r); });
  if (L && L.sale_date && L.sale_price) D.edges(m.ref).forEach(function (e) { var y = e[1] === "possible" && /^(md|miq:s):/.test(e[0]) ? D.rec(e[0]) : null; if (y && y.o.date === L.sale_date && y.o.price && Math.abs(y.o.price - L.sale_price) <= 0.005 * L.sale_price) more(e[0]); });
  rows.sort(function (a, b) { return String(b.date).localeCompare(String(a.date)) || SALE_PRI[a.tool] - SALE_PRI[b.tool]; });
  partialPrices(rows);

  /* a sale's buyer or seller from any tool's record of it (one tool often leaves it blank) */
  var any = function (s, f) { var v = null; [s.ref].concat(s.members || []).some(function (r) { var y = D.rec(r); v = y && f(y.o) || null; return !!v; }); return v; };
  /* every buyer (or seller) any tool names for a sale, its other records of the same days included: MAMF Deals has "FCP"
     where MarketIQ has "FCP | AHC Inc. | Insight Property Group" */
  var all = rows.slice();
  var party = function (s, k) {
    var l = [], put1 = function (o) { partiesOf(o && o[k]).forEach(function (n) { if (!l.some(function (y) { return coKey(y) === coKey(n); })) l.push(n); }); };
    [s.ref].concat(s.members || []).forEach(function (r) { var y = D.rec(r); put1(y && y.o); });
    all.concat(extra).forEach(function (t) { if (t !== s && t.tool !== "loanid" && Math.abs(days(t.date, s.date)) <= 10) [t.ref].concat(t.members || []).forEach(function (r) { var y = D.rec(r); put1(y && y.o); }); });
    return l.join(" | ") || null;
  };
  /* between related companies, a part interest, single units, or a nominal price. "Not a market sale" alone can be a merger,
     and then the owner does change (AvalonBay to Equity): only with the same party on both sides, or one side unknown */
  var inside = function (s) {
    var m = [s.ref].concat(s.members || []), p, q;
    if (m.some(function (r) { var y = D.rec(r); return !!(y && y.o.nm); })) return true;
    if (!offMarket(D, m)) return false;
    p = party(s, "buyer"); q = party(s, "seller"); return !p || !q || anyParty(partiesOf(p), q, skip);
  };
  var kin = rows.filter(inside);
  var whole = rows.filter(function (s) { return !s.partial && !inside(s) && !(s.tool === "loanid" && kin.some(function (t) { return Math.abs(days(t.date, s.date)) <= 10; })); });
  var named = whole.filter(function (s) { return s.tool !== "loanid" && party(s, "buyer"); })[0] || null, newest = whole[0] || null;

  /* the owner's names: the Owner 360 group and its LLCs, or else the deed's and LoanID's */
  var deed = m.owner.deed.concat(L ? [L.ownerRaw] : []).filter(Boolean), names = O ? [O.name].concat(D.ents.get(O.ref) || []) : deed;
  var put = function (s, sure) { var b = party(s, "buyer"), sl = party(s, "seller"); x.changed = {date: s.date, buyer: b ? prettyName(partiesOf(b)[0]) : null, seller: sl ? prettyName(partiesOf(sl)[0]) : null, tool: s.tool, ref: s.ref, sure: sure && !!b && !/\b(bank|banc|n\.?a\.?|trustee|mortgage|fannie mae|freddie mac)\b/i.test(b)}; };
  var okBuyer = function (s) { return anyParty(names, party(s, "buyer"), skip); };
  /* the group's own name is the seller's and not the buyer's: it sold, even when the buyer's LLC is already in the group */
  var ownSold = named && O && anyParty([O.name], party(named, "seller"), skip) && !anyParty([O.name], party(named, "buyer"), skip);
  var confirmed = named && kin.some(function (s) { return s.date >= named.date && okBuyer(s); });   /* a later transfer to this owner */
  if (named && !confirmed && (ownSold || !okBuyer(named))) {
    /* the owner shown is that sale's seller, or the deed already names its buyer: at any age. Otherwise for two years */
    if (anyParty(names, party(named, "seller"), skip) || m.soldAfter && (named.members || [named.ref]).indexOf(m.soldAfter.ref) >= 0) put(named, true);
    else if (O && anyParty(deed, party(named, "buyer"), skip)) put(named, true);
    else if (days(named.date, today) <= NEAR.staleDays) put(named, false);
  }
  if (!x.changed && newest && newest !== named && (!named || days(named.date, newest.date) > 10)) {
    /* a newer sale that names no buyer: the owner on record sold it, or it is too fresh for the owner record to have caught up */
    var sl = party(newest, "seller"), age = days(newest.date, today);
    if (age <= NEAR.staleDays && sl && (anyParty(names, sl, skip) || named && anyParty(partiesOf(party(named, "buyer")), sl, skip)) || age <= (newest.tool === "loanid" ? 180 : NEAR.freshDays)) put(newest, false);
  }
  /* a parcel of a complex this owner sold: the sale is on the same street, a few doors away, with many more units, or it is
     of the very property Owner 360 has the owner for */
  var P = O && O.viaTier === "partof" ? D.rec(O.viaProp) : null, pp = P ? partsOf(D, P.o.addr) : [];
  if (!x.changed && names.length) near.some(function (r) {
    var y = D.rec(r).o; if (have.has(r) || days(y.date, today) > NEAR.staleDays || y.date > today || !y.seller || y.nonmkt || y.nm) return false;
    var yp = partsOf(D, y.addr), big = y.units && x.units != null && y.units >= 1.5 * x.units && onSameStreet(yp, parts);
    if (!big && !(pp.length && AK.partsMatch(yp, pp)) || !anyParty(names, y.seller, skip) || y.buyer && anyParty(names, y.buyer, skip)) return false;
    put(saleRow(D, r, [r], null, false), false); return true;
  });
  /* Owner 360 gives the owner of a larger property somewhere else on the block: only when the deed agrees */
  if (P && !x.changed) {
    if (!AK.partsMatch(pp, parts) && !(named && okBuyer(named)) && deed.length && !deed.some(function (d) { return anyParty(names, d, skip); })) x.unsure = {from: prettyAddr(P.o.addr) || prettyName(P.o.name)};
  }
  if (O && !x.changed && !x.unsure && isPerson(O.name) && deed.length && !(named && okBuyer(named)) && deed.every(isPerson) && !deed.some(function (d) { return anyParty(names, d, skip); })) x.unsure = {from: null};
  /* how long: the newest whole sale, unless it names a buyer who is not this owner */
  if (newest) {
    var nb = party(newest, "buyer");
    x.last = newest.date;
    if (x.changed ? x.changed.sure : !nb || anyParty(names.concat(deed), nb, skip)) { x.since = x.changed && x.changed.sure ? x.changed.date : newest.date; x.sinceTool = newest.tool; }
  }
  x.seller = named && !anyParty(names, party(named, "seller"), skip) ? party(named, "seller") : null;
  x.names = names; x.skip = skip;
  x.publicOwner = notPrivate(D, x.owner, x.kind) ||
    !!O && near.some(function (r) { var y = D.rec(r).o; return y.buyer && y.seller && days(y.date, today) <= 1095 && anyParty(names, y.seller, skip) && deed.some(function (d) { return notPrivate(D, d) && sameParty(d, y.buyer, skip); }); });   /* 649 Saint Paul St: the deed and the newest buyer are Johns Hopkins. A deed alone can be the land's (ground leases with the District) */
  return x;
}

/* ---- who to call for a building: the Owner and Owner's contacts people of contactsModel with a valid phone. Managers,
   lenders, brokers, past parties and the last seller's own people are never "the owner" here. Cached per building. */
var SENIOR = /\b(owner|principal|president|chief|ceo|cfo|coo|founder|managing|partner|director|acquisition|vice president|vp|evp|svp|member|chairman)\b/i;
var JUNIOR = /\b(information technology|accounting|accountant|bookkeeper|leasing|maintenance|marketing|human resources|property manager|administrative|assistant|engineer|superintendent)\b/i;
/* the companies a person is with: the card's, and "… at <company>" in a title */
function firmsOf(r) { return r.companies.concat(r.titles.map(function (t) { var k = /\bat (.+)$/.exec(t); return k ? k[1] : null; })).filter(Boolean); }
function saysOf(r) { return r.titles.concat(r.roles).filter(function (t) { return t && !/^(contact|office line|office email|mailing address)$/i.test(t); }); }
/* somebody on this building's cards who is not the owner's: the last seller's own people, a manager from another company.
   The list, the brief and the export all ask here, so a file never holds a person the page leaves out. */
function notTheirs(b, r) {
  var cos = firmsOf(r), says = saysOf(r), theirs = [r.display].concat(cos).some(function (c) { return anyParty(b.names, c, b.skip); });
  if (b.seller && !theirs && anyParty([r.display].concat(cos), b.seller, b.skip)) return true;
  return !!(says.length && says.every(function (t) { return /^property manager\b/i.test(t); }) && cos.length && !theirs);
}
function peopleOf(D, b) {
  if (!D.pp) D.pp = new Map();
  if (D.pp.has(b.ref)) return D.pp.get(b.ref);
  var out = [], m = contactsModel(D, b.ref);
  (m.ok && m.groups || []).forEach(function (g) {
    if (g.key !== "owner" && g.key !== "contacts") return;
    g.rows.forEach(function (r) {
      var ph = r.phones.filter(function (p) { return p.ok; }); if (r.sold || !ph.length) return;
      if (notTheirs(b, r)) return;
      var says = saysOf(r), cos = firmsOf(r), theirs = cos.some(function (c) { return anyParty(b.names, c, b.skip); });
      out.push({name: r.display, person: r.names.length > 0, role: says[0] || null, phones: ph.map(function (q) { return {fmt: q.fmt, tel: q.tel, digits: q.digits, ext: q.ext || null, note: q.note || null, ok: true}; }), tools: uniq(r.sources.map(function (s) { return s.tool; })), firms: cos,
        /* named people before switchboards; the owner's own line, a senior title, a company that is the owner, more than one tool */
        score: (r.names.length ? 8 : 0) + (g.key === "owner" ? 4 : 0) + (says.some(function (t) { return SENIOR.test(t); }) ? 3 : 0) + (theirs ? 2 : cos.length ? -3 : 0) + (r.sources.length > 1 ? 2 : 0) -
          (says.length && says.every(function (t) { return JUNIOR.test(t); }) ? 5 : 0) - (says.length === 1 && /registered agent/i.test(says[0]) ? 5 : 0)});
    });
  });
  D.pp.set(b.ref, out);
  return out;
}
/* one line per person over several buildings */
function peopleFor(D, blds) {
  var by = new Map(), seq = 0;
  blds.forEach(function (b, bi) {
    peopleOf(D, b).forEach(function (r) {
      var k = NM.key(r.name) || "?", p = by.get(k);
      /* "Vijay Doddi" and "Vijay P Doddi" on the same number are one person (mergeRows' own rule, over several buildings) */
      if (!p && r.person) by.forEach(function (x) { if (!p && x.person && namesAgree(x.name, r.name) && x.phones.some(function (z) { return r.phones.some(function (q) { return q.digits === z.digits; }); })) p = x; });
      if (!p) { p = {name: r.name, person: r.person, role: null, phones: [], tools: [], firms: [], score: -99, seq: seq++}; by.set(k, p); }
      if (!p.role) p.role = r.role;
      r.phones.forEach(function (q) { if (!p.phones.some(function (z) { return z.digits === q.digits; })) p.phones.push(q); });
      r.tools.forEach(function (t) { if (p.tools.indexOf(t) < 0) p.tools.push(t); });
      r.firms.forEach(function (f) { if (p.firms.indexOf(f) < 0) p.firms.push(f); });
      p.score = Math.max(p.score, r.score + (bi === 0 && r.tools.indexOf("loanid") >= 0 ? 1 : 0));
    });
  });
  var l = Array.from(by.values()), home = function (p) { return /resid|home|fax/i.test(p.note || "") ? 1 : 0; };
  l.forEach(function (p) { p.phones = p.phones.slice().sort(function (a, b) { return home(a) - home(b); }); });
  l.sort(function (a, b) { return b.score - a.score || a.seq - b.seq; });
  return l.map(function (p) { return {name: p.name, person: p.person, role: p.role, phones: p.phones, firms: p.firms, tools: orderTools(p.tools)}; });
}

/* ---- comparable sales: closed, with a price per unit that means something (one building, arm's length, not a part
   interest, not a share of a portfolio price), the last 18 months, one row per sale and per building */
function compSales(D, today) {
  if (D.comps && D.compsDay === today) return D.comps;
  var from = addDays(today, -NEAR.compDays), old = addDays(from, -731), all = [], byAddr = new Map(), price = new Map(), seen = new Set(), out = [];
  ["md", "miqs"].forEach(function (t) {
    var T = D.T[t]; if (!T) return;
    T.rows.forEach(function (r) {
      var dt = T.get(r, "date"); if (!isDate(dt) || dt > today || dt < old || T.get(r, "pending")) return;
      var o = T.obj(r), ak = addrKeyOf(o.addr), s = {ref: r[0], date: dt, ak: ak, ppu: o.ppu || (o.price && o.units ? o.price / o.units : null), pin: o.pin, units: o.units, o: o, t: t};
      if (ak && isPin(s.pin)) (byAddr.get(ak) || byAddr.set(ak, []).get(ak)).push(s);
      if (o.price) { var k = dt + "|" + o.price; (price.get(k) || price.set(k, new Set()).get(k)).add(ak); }
      all.push(s);
    });
  });
  /* a share of one price: MAMF Deals says so; CoStar gives one sale number to several properties ("c4107109-a0f665") */
  var shared = function (ref, o) { return !!(o.pf || o.nm || o.nonmkt || o.mh || /^miq:s:.*-[0-9a-z]{6}$/.test(ref)); };
  all.filter(function (s) { return s.date >= from; }).sort(function (a, b) { return b.date.localeCompare(a.date) || (a.t === "md" ? 0 : 1) - (b.t === "md" ? 0 : 1); }).forEach(function (s) {
    var g = D.saleOf.get(s.ref), o = s.o;
    if (g != null) { if (seen.has(g)) return; seen.add(g); }
    if (!isPin(s.pin) || !(s.units >= NEAR.minUnits) || !(s.ppu >= NEAR.minPpu)) return;
    var mem = g != null ? D.groups[g].map(function (r) { return D.rec(r); }).filter(Boolean) : [];
    if (shared(s.ref, o) || mem.some(function (x) { return shared(x.ref, x.o); }) || mem.filter(function (x) { return x.t === "lid"; }).length > 1) return;
    /* two tools, two prices: one of them is an allocation */
    if (o.price && mem.concat((byAddr.get(s.ak) || []).filter(function (x) { return x.ref !== s.ref && Math.abs(days(x.date, s.date)) <= 10; })).some(function (x) { return x.t !== "lid" && x.o.price && Math.abs(x.o.price - o.price) > 0.05 * o.price; })) return;
    if (o.price && price.get(s.date + "|" + o.price).size > 1) return;
    var here = (byAddr.get(s.ak) || []).filter(function (x) { return x !== s && milesBetween(x.pin, s.pin) < 0.3; });
    if (here.some(function (x) { return Math.abs(days(x.date, s.date)) <= 10 && shared(x.ref, x.o); })) return;
    /* under 35% of the sale before it within 24 months: a part interest (partialPrices' own rule) */
    var prev = here.filter(function (x) { return x.date < s.date && days(x.date, s.date) > 10 && days(x.date, s.date) <= 730 && x.ppu; }).sort(function (a, b) { return b.date.localeCompare(a.date); })[0];
    if (prev && s.ppu < 0.35 * prev.ppu) return;
    if (out.some(function (x) { return x.ak === s.ak && milesBetween(x.pin, s.pin) < 0.3; })) return;   /* one row per building: the newest sale */
    out.push({ref: s.ref, ak: s.ak, addr: o.addr, title: shortAddr(o.addr) || prettyName(o.name) || "Unknown address", units: s.units, ppu: Math.round(s.ppu), date: s.date, pin: s.pin, tool: toolOfRef(s.ref)});
  });
  /* a price per unit far below what similar sales within 3 miles brought (31 units at $23K each among $80K to $140K) is
     a transfer, a share or a typing error, not a price to quote to an owner */
  out = out.filter(function (s) {
    var l = []; out.forEach(function (x) { if (x !== s && Math.abs(x.pin[0] - s.pin[0]) < 0.044 && Math.abs(x.pin[1] - s.pin[1]) < 0.056 && milesBetween(x.pin, s.pin) <= 3) l.push(x.ppu); });
    if (l.length < 5) return true;
    l.sort(function (a, b) { return a - b; }); return s.ppu >= 0.3 * l[l.length >> 1];
  });
  D.comps = out; D.compsDay = today;
  return out;
}
/* what sold near this owner's building: of a similar size (a third to three times), never their own buildings (`mine`:
   their addresses); `first` (the sale the page is about) leads when it is one of them */
function soldNear(D, b, mine, first, today) {
  if (!b.pin) return [];
  var l = compSales(D, today).filter(function (s) { return Math.abs(s.pin[0] - b.pin[0]) < 0.025 && Math.abs(s.pin[1] - b.pin[1]) < 0.032 && (b.units == null || s.units >= b.units / 3 && s.units <= b.units * 3 || first.indexOf(s.ref) >= 0); })
    .map(function (s) { return {ref: s.ref, addr: s.addr, title: s.title, units: s.units, ppu: s.ppu, date: s.date, tool: s.tool, miles: milesBetween(b.pin, s.pin), isThis: first.indexOf(s.ref) >= 0}; })
    .filter(function (s) { return s.miles <= NEAR.miles + (s.isThis ? 0.5 : 0); })
    .sort(function (x, y) { return (y.isThis ? 1 : 0) - (x.isThis ? 1 : 0) || x.miles - y.miles; });
  var out = [];
  for (var i = 0; i < l.length && out.length < 3; i++) { var p = partsOf(D, l[i].addr); if (!mine.some(function (q) { return q.length && AK.partsMatch(p, q); })) out.push(l[i]); }
  return out;
}
function bldLine(b, miles) {
  return {ref: b.ref, title: b.title, full: b.full, units: b.units, miles: miles, since: b.since, sinceTool: b.sinceTool, last: b.last, mat: b.mat, matDays: b.matDays, lender: b.lender, balance: b.balance, blanket: b.blanket ? blanketNote(b.blanket) : null, score: b.score};
}
/* an owner's lines, nearest first, one per building: two parcels of one address, or of one Owner 360 property with the
   same unit count, are one line */
function addLine(list, b, miles) {
  var t = list.filter(function (x) { return x.b.addrKey === b.addrKey || b.prop && x.b.prop === b.prop && Math.abs((x.b.units || 0) - (b.units || 0)) <= 0.03 * Math.max(x.b.units || 0, b.units || 0) || AK.partsMatch(x.b.parts, b.parts); })[0];
  if (!t) { list.push({b: b, l: bldLine(b, miles)}); return; }
  var d = Math.min(miles, t.l.miles); if ((b.units || 0) > (t.l.units || 0)) { t.b = b; t.l = bldLine(b, d); } else t.l.miles = d;
}

/* ============================================================================================ owners near a sale */
/* a sale in MAMF Deals, MarketIQ or TOPA Tracker's comps, or LoanID's last sale of a building */
function isSale(R) { return !!R && (R.t === "md" || R.t === "miqs" || R.t === "topac" || R.t === "lid" && isDate(R.o.sale_date)); }
/* the sale to ask about for anything a user has open: itself, or the sale a MarketIQ listing closed with; null when there
   is none or no LoanID building within a mile of it */
function nearRef(D, ref) {
  var R = D.rec(ref); if (R && R.t === "miql") R = R.o.sale_ref ? D.rec(R.o.sale_ref) : null;
  return isSale(R) && !R.o.pending && hasNear(D, R.ref) ? R.ref : null;
}
/* the sale's figures, with every tool's record of it (the index's own grouping) */
function saleFacts(D, ref) {
  var R = D.rec(ref); if (!R || !isSale(R)) return null;
  if (!D.sf) D.sf = new Map(); if (D.sf.has(R.ref)) return D.sf.get(R.ref);
  var g = D.saleOf.get(R.ref), mem = g != null ? D.groups[g].filter(function (r) { return D.byRef.has(r); }) : [R.ref];
  var row = saleRow(D, R.ref, mem, null, R.t === "lid"), o = R.o;
  if (R.t === "lid") o = Object.assign({}, o, {date: o.sale_date, price: o.sale_price, ppu: null, units: unitsOf(D, R.ref).units, buyer: null, seller: null, yb: null, pending: 0});
  var all = mem.map(function (r) { return D.rec(r); }), pick = function (k) { if (o[k] != null && o[k] !== "") return o[k]; var x = all.filter(function (y) { return y.t !== "lid" && y.o[k] != null && y.o[k] !== ""; })[0]; return x ? x.o[k] : null; };
  var pin = pinOf(D, R.ref), parts = partsOf(D, o.addr);
  /* its building in LoanID: the index's link, else the LoanID building at this address */
  var bld = R.t === "lid" ? R.ref : D.edges(R.ref).filter(function (e) { return e[1] === "same" && /^lid:/.test(e[0]); }).map(function (e) { return e[0]; }).sort()[0] ||
    (pin ? lidWithin(D, pin, NEAR.same).sort(function (a, b) { return a[1] - b[1]; }).map(function (x) { return x[0]; }).filter(function (r) { return AK.partsMatch(partsOf(D, D.rec(r).o.addr), parts); })[0] : null) || R.ref;
  /* a part-interest price never shows as a price per unit: the building page's own rule */
  var rec = record(D, bld, {today: etToday()}), mine = rec.ok && rec.sales ? rec.sales.items.filter(function (s) { return (s.members || [s.ref]).indexOf(R.ref) >= 0; })[0] : null;
  var share = row.portfolio || mem.some(function (r) { return /^miq:s:.*-[0-9a-z]{6}$/.test(r); });
  var S1 = {ref: R.ref, members: mem, open: bld, tool: toolOfRef(R.ref), title: shortAddr(o.addr) || prettyName(o.name) || "Unknown address", full: prettyAddr(o.addr), addr: o.addr, place: [o.city, o.st].filter(Boolean).join(", ") || (R.t === "topac" ? "Washington, DC" : ""),
    date: o.date, price: pick("price"), ppu: share || mine && mine.partial ? null : pick("ppu"), units: pick("units"), buyer: pick("buyer"), seller: pick("seller"), yb: pick("yb"),
    note: share ? row.portfolioNote || "Part of a multi-property sale" : mine && mine.partial ? mine.partial.note : null, pending: !!o.pending, pin: pin};
  D.sf.set(R.ref, S1);
  return S1;
}
/* opt: {today, range: "sim" (half to twice the size that sold) or a minimum number of units; count: only how many owners;
   until: stop (out.more) at this time, after at least one new building: what is done stays cached} */
function nearSale(D, ref, opt) {
  opt = opt || {};
  if (!D.C || !D.tools.owner360 || !D.links) return {ok: false, loading: true};
  var today = opt.today || etToday(), S1 = saleFacts(D, ref); if (!S1) return {ok: false, missing: true};
  var lo = NEAR.minUnits, hi = Infinity;
  if (opt.range && opt.range !== "sim") lo = Math.max(NEAR.minUnits, +opt.range || NEAR.minUnits);
  else if (S1.units) { lo = Math.max(NEAR.minUnits, Math.ceil(S1.units / 2)); hi = Math.max(S1.units * 2, lo); }
  var out = {ok: true, sale: S1, owners: [], hidden: {parties: 0, notPrivate: 0, changed: 0, noPhone: 0}, prov: null};
  if (!S1.pin) { out.noPin = true; return out; }
  /* the building that sold, in any tool, at any link tier, or at any part of its address */
  var self = new Set(); S1.members.forEach(function (m) { self.add(m); D.edges(m).forEach(function (e) { self.add(e[0]); }); });
  var parts = partsOf(D, S1.addr), parties = partiesOf(S1.buyer).concat(partiesOf(S1.seller)), G = new Map(), byName = new Map(), did = false;
  lidWithin(D, S1.pin, NEAR.miles).sort(function (a, b) { return a[1] - b[1]; }).forEach(function (c) {
    if (out.more || self.has(c[0])) return;
    var u0 = unitsOf(D, c[0]).units; if (u0 == null || u0 < lo || u0 > hi) return;
    if (c[1] < 0.3 && AK.partsMatch(partsOf(D, D.rec(c[0]).o.addr), parts)) return;
    if (opt.until && did && now() > opt.until) { out.more = true; return; }
    if (!D.nb || !D.nb.has(c[0])) did = true;
    var b = nearBld(D, c[0], today); if (!b) return;
    if (b.units != null && (b.units < lo || b.units > hi)) return;
    if (!b.changed && !b.unsure && !b.publicOwner) { if (!D.pp || !D.pp.has(b.ref)) did = true; peopleOf(D, b); }
    /* after a sale the buyer is the owner; nobody's phone is known for them unless the buyer owns another building here */
    var owner = b.changed ? b.changed.buyer : b.owner, oref = b.changed ? null : b.ownerRef;
    if (!owner) { if (b.changed) out.hidden.changed++; else out.hidden.noPhone++; return; }
    if (b.changed ? notPrivate(D, owner) : b.publicOwner) { out.hidden.notPrivate++; return; }
    if (parties.some(function (p) { return sameParty(p, owner, b.skip); })) { out.hidden.parties++; return; }
    if (b.unsure) { out.hidden.changed++; return; }
    var nk = coKey(owner), k = oref || byName.get(nk) || "n:" + nk, e = G.get(k);
    if (!e) { e = {key: k, ref: oref, name: owner, hq: b.changed ? null : b.hq, n_props: oref ? b.n_props : null, pUnits: oref ? b.pUnits : null, lines: [], src: [], changed: []}; G.set(k, e); if (!byName.has(nk)) byName.set(nk, k); }
    if (b.changed) e.changed.push(b); else e.src.push(b);
    addLine(e.lines, b, c[1]);
    if (!out.prov) out.prov = [provOf(D, "owner360").text, provOf(D, "loanid", c[0].split(":")[1]).text];
  });
  if (out.more) return out;
  /* the same first person on the same number under several owner names (one landlord, an LLC per building): one line */
  var byWho = new Map(), list = [];
  G.forEach(function (e) {
    e.people = e.src.length ? peopleFor(D, e.src) : [];
    if (!e.people.length) { if (e.changed.length) out.hidden.changed += e.changed.length; else out.hidden.noPhone += e.lines.length; return; }
    var p = e.people[0], w = p.person ? NM.key(p.name) + "|" + p.phones[0].digits : null, t = w ? byWho.get(w) : null;
    if (!t) { if (w) byWho.set(w, e); list.push(e); return; }
    (t.also = t.also || []).push(e.name); if (!t.names) t.names = [t.name]; t.names.push(e.name); if (e.ref !== t.ref) { t.refs = (t.refs || [t.ref]).concat(e.ref); t.n_props = null; }
    e.lines.forEach(function (l) { addLine(t.lines, l.b, l.l.miles); }); t.src = t.src.concat(e.src);
  });
  if (opt.count) { out.n = list.length; return out; }
  list.forEach(function (e) { if (e.also) e.people = peopleFor(D, e.src); out.owners.push(brief(D, e, e.people, S1.members, today)); });
  out.owners.sort(function (a, b) { return a.lines[0].miles - b.lines[0].miles || String(a.name).localeCompare(String(b.name)); });
  return out;
}
function brief(D, e, people, first, today) {
  var lines = e.lines.slice().sort(function (a, b) { return a.l.miles - b.l.miles; }), mine = lines.map(function (x) { return x.b.parts; });
  (e.refs || [e.ref]).forEach(function (r) { if (r) (D.propsByOwner.get(r) || []).forEach(function (i) { var P = D.T.o360p; mine.push(partsOf(D, P.get(P.rows[i], "addr"))); }); });
  return {key: e.key, ref: e.ref, name: e.name, also: e.also || null, alsoOwn: !!e.also && e.names.filter(function (n) { return sameParty(n, people[0].name) || people[0].firms.some(function (f) { return sameParty(n, f); }); }).length === e.names.length, hq: e.hq, n_props: e.n_props, pUnits: e.pUnits, people: people, nPhones: people.reduce(function (n, p) { return n + p.phones.length; }, 0),
    lines: lines.map(function (x) { return x.l; }), sold: soldNear(D, lines[0].b, mine, first || [], today), note: e.note || null};
}
/* how many owners each of these sales has, for Today's buttons. About 40 ms at a time: the worker also answers clicks and
   keystrokes, and those must never wait for a count. `more`: ask again. Every ask gets at least one building further. */
function nearCounts(D, refs, opt) {
  var today = opt && opt.today || etToday(), out = {}, until = now() + 40;
  if (!D.nc || D.ncDay !== today) { D.nc = new Map(); D.ncDay = today; }
  for (var i = 0; i < Math.min((refs || []).length, 12); i++) {
    var r = refs[i];
    if (!D.nc.has(r)) { var m = nearSale(D, r, {today: today, count: true, until: until}); if (m.loading) return {loading: true}; if (m.more) return {counts: out, more: true}; D.nc.set(r, m.n || 0); }
    out[r] = D.nc.get(r);
    if (now() > until && i < refs.length - 1) return {counts: out, more: true};
  }
  return {counts: out};
}
/* is there anything near this sale at all? cheap: Today asks it for every sale before the counts arrive */
function hasNear(D, ref) {
  if (!D.hn) D.hn = new Map();
  if (!D.hn.has(ref)) D.hn.set(ref, lidWithin(D, pinOf(D, ref), NEAR.miles, true).length > 0);
  return D.hn.get(ref);
}

/* ============================================================================================ the call brief of one building */
function buildingBrief(D, ref, opt) {
  var today = opt && opt.today || etToday();
  if (!D.C || !D.links) return {ok: false, loading: true};
  var b = nearBld(D, ref, today); if (!b) return {ok: false, missing: true};
  var ch = b.changed, sure = ch && ch.sure, e = {key: b.ownerRef || "n:" + coKey(b.owner), ref: sure ? null : b.ownerRef, name: (sure ? ch.buyer : b.owner) || "Owner not on record", hq: sure ? null : b.hq, n_props: sure ? null : b.n_props, pUnits: sure ? null : b.pUnits};
  if (ch) e.note = sure ? "Bought it " + mdy(ch.date) + (ch.seller ? " from " + ch.seller : "") + "." : "Sold " + mdy(ch.date) + (ch.buyer ? " to " + ch.buyer : "; no tool names the buyer") + ". The owner named here may be out of date.";
  else if (b.unsure) e.note = "Owner 360 has this owner for " + (b.unsure.from || "this building") + "; the deed here names someone else.";
  var others = [];
  if (e.ref && b.pin) (D.propsByOwner.get(e.ref) || []).forEach(function (i) {
    var P = D.T.o360p;
    D.edges(P.rows[i][0]).forEach(function (x) {
      if (x[1] !== "same" || !/^lid:/.test(x[0]) || !D.byRef.has(x[0]) || x[0] === b.ref) return;
      var lp = pinOf(D, x[0]), d = lp ? milesBetween(b.pin, lp) : 99; if (d > NEAR.miles) return;
      var n = nearBld(D, x[0], today); if (!n || n.ownerRef !== e.ref || n.changed || n.unsure || n.addrKey === b.addrKey || b.prop && n.prop === b.prop && n.units === b.units) return;
      addLine(others, n, Math.max(d, 1e-6));
    });
  });
  e.lines = [{b: b, l: bldLine(b, 0)}].concat(others.sort(function (x, y) { return x.l.miles - y.l.miles; }));
  /* the former owner's people are not the new owner's: none is better than theirs */
  var r = brief(D, e, sure ? peopleOf(D, b).length ? peopleFor(D, [b]).filter(function (p) { return anyParty([ch.buyer], p.name); }) : [] : peopleFor(D, [b]), null, today);
  r.ok = true; r.bld = b.ref;
  return r;
}
OPS.near = function (m) { if (!S.cur) return {ok: false, loading: true}; return nearSale(S.cur, m.ref, {today: m.today, range: m.range}); };
OPS.nearCounts = function (m) { if (!S.cur) return {ok: false, loading: true}; var r = nearCounts(S.cur, m.refs, {today: m.today}); r.ok = !r.loading; return r; };
/* the near page's file: only the owners' own people, by the page's own rules; also those with an email and no phone, whom
   the page does not show */
OPS.nearExport = function (m) {
  if (!S.cur) return {ok: false, loading: true};
  var D = S.cur, today = m.today || etToday(), B = function (ref) { return nearBld(D, ref, today); };
  var r = callList(D, (m.items || []).filter(function (it) { var b = B(it.ref); return b && !b.changed && !b.unsure; }), {only: ["owner", "contacts"], leave: function (ref, row) { return row.sold || notTheirs(B(ref), row); }});
  r.ok = true; return r;
};
OPS.nearRef = function (m) { if (!S.cur || !S.cur.links) return {ok: false, loading: true}; return {ok: true, ref: nearRef(S.cur, m.ref)}; };
OPS.brief = function (m) { if (!S.cur) return {ok: false, loading: true}; return buildingBrief(S.cur, m.ref, {today: m.today}); };
