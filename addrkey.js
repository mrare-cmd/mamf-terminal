/* MAMF Terminal building-key normalizer + matcher (match study 2026-12-10), carried into tools/ unchanged except:
   - P7 (redteam-data): a quadrant token right after a post-direction is kept ("400 50th Street North NE" -> post n, quad ne).
   - ms3 (matching audit defect 6): "N 1/2 St" street names keep their fraction ("821 15 1/2 St" -> core "15\u00bd").
   - partsMatch already reports quadMissing (a part with no quadrant written and none inferred from a pin); the join
     layer (lib/join.js) demotes any DC link with quadMissing to "possible". Regression tests: test_addrkey.js.
   MATCHER_VERSION changes whenever a rule here changes (the publish guard compares link counts only within one version).
   Pure functions, no I/O. Reuses the rules of MarketIQ tools/common.py (norm_addr / addr_parts / same_street /
   overlap_side), Owner360 owner360_build.js (SUF map, parity rule sitesOverlap, yardiLine quadrant from lat/lng,
   UNIT_RE) and the Worker's topaNums (ranges, "-NNNN" continuation, 400-number cap).

   parseAddress(text, {geo, region}) -> [{core, suf, quad, dir, post, nums:[[lo,hi],...], wide}]
   sameStreet(p, q), numsOverlap(a, b), partsMatch(A, B) -> null | {tier:'exact'|'range', ...}
*/
'use strict';

const ABBR = {
  street: 'st', str: 'st', st: 'st', strret: 'st', streeet: 'st', stret: 'st', avenue: 'ave', av: 'ave', avn: 'ave', ave: 'ave',
  avneue: 'ave', avenu: 'ave', aveune: 'ave', place: 'pl', pl: 'pl', road: 'rd', rd: 'rd', roadd: 'rd', terrace: 'ter', terr: 'ter',
  ter: 'ter', drive: 'dr', dr: 'dr', court: 'ct', ct: 'ct', boulevard: 'blvd', blv: 'blvd', blvd: 'blvd', lane: 'ln', ln: 'ln',
  parkway: 'pkwy', pky: 'pkwy', pkwy: 'pkwy', circle: 'cir', cir: 'cir', square: 'sq', sq: 'sq', highway: 'hwy', hwy: 'hwy',
  pike: 'pike', way: 'way', wy: 'way', trail: 'trl', trl: 'trl', alley: 'aly', crescent: 'cres', turnpike: 'tpke', tpk: 'tpke',
  trace: 'trce', trce: 'trce', expressway: 'expy', point: 'pt', mews: 'mews', row: 'row', walk: 'walk', run: 'run',
  north: 'n', south: 's', east: 'e', west: 'w', northwest: 'nw', northeast: 'ne', southwest: 'sw', southeast: 'se',
  first: '1st', second: '2nd', third: '3rd', fourth: '4th', fifth: '5th', sixth: '6th', seventh: '7th', eighth: '8th',
  ninth: '9th', tenth: '10th', eleventh: '11th', twelfth: '12th', thirteenth: '13th', fourteenth: '14th', fifteenth: '15th',
  sixteenth: '16th', seventeenth: '17th', eighteenth: '18th', nineteenth: '19th', twentieth: '20th',
  saint: 'st', mount: 'mt', fort: 'ft', douglass: 'douglas',
};
/* a street ends at one of these (MarketIQ SUFFIXES + Owner 360's trl/aly/expy + mews/row/walk/run) */
const SUFFIX = new Set(['st', 'ave', 'pl', 'rd', 'ter', 'dr', 'ct', 'blvd', 'ln', 'pkwy', 'cir', 'sq', 'hwy', 'way', 'pike', 'trce',
  'cres', 'tpke', 'trl', 'aly', 'expy', 'mews', 'row', 'walk']);
const QUAD = new Set(['nw', 'ne', 'sw', 'se']);
const DIR = new Set(['n', 's', 'e', 'w']);
const UNIT = new Set(['apt', 'apartment', 'unit', 'units', 'ste', 'suite', 'bldg', 'building', 'fl', 'flr', 'floor', 'rm', 'room', 'pmb', 'lot']);
const ROUTE = new Set(['route', 'rt', 'rte', 'hwy', 'us', 'sr', 'interstate', 'i']);
const SEP = new Set(['&', 'and', ',', '/', ';', '+']);
const STATE = new Set(['dc', 'md', 'va', 'pa', 'wv', 'de']);

function norm(text) {
  let s = String(text == null ? '' : text).toLowerCase();
  s = s.replace(/\b(dr\.?\s+)?(martin\s+luther\s+king(\s+(jr|junior))?\.?|m\.?\s?l\.?\s?k(\s+jr)?\.?)(?=\s)/g, ' mlk ');
  s = s.replace(/\bmarion\s+barry\s+(avenue|ave)\b/g, 'good hope rd');            // DC renamed Good Hope Rd SE (2021)
  s = s.replace(/\b([ns])\.?\s?([ew])\.(?=\s|,|$)/g, '$1$2').replace(/\b([ns])\.([ew])\b/g, '$1$2');   // N.W. / N. W. -> nw
  // audit defect 6: "821 15 1/2 St" is house 821 on the street "15 1/2"; keep it as one street word ("15½") instead of
  // stripping "1/2" (which made "15" a second house number, so every address on that street overlapped every other)
  s = s.replace(/\b(\d+)\s+(\d{1,3})\s+1\/2(?=\s+(?:st|street|ave|avenue|av|rd|road|pl|place|ln|lane|dr|drive|ct|court|ter|terrace|way|blvd|boulevard)\b)/g, '$1 $2\u00bd');
  s = s.replace(/\b\d+\/\d+\b/g, ' ');                                     // "1205 1/2" (a half house number)
  s = s.replace(/(\d+(?:st|nd|rd|th))(street|avenue|place|st|ave)\b/g, '$1 $2');  // "18thStreet"
  s = s.replace(/(\d)\s*(?:-|–|—|thru|through|to)\s*(\d)/g, '$1-$2');     // "1600 - 1676", "2801 thru 2809"
  s = s.replace(/#\s*[a-z0-9-]+/g, ' ');                                   // "#8", "# FIRSTFLO"
  s = s.replace(/[&]/g, ' & ').replace(/[,;\/+]/g, (m) => ' ' + m + ' ');
  s = s.replace(/[.'’"()?]/g, ' ').replace(/(^|\s)-(?=\D)|(\D)-(?=\D)/g, '$1$2 ');   // hyphen between words -> space
  return s.split(/\s+/).filter(Boolean).map((w) => ABBR[w] || w);
}

const isNum = (t) => /^\d{1,6}[a-z]?(-\d{1,6}[a-z]?)?$/.test(t);
const isCont = (t) => /^-\d{1,6}[a-z]?$/.test(t);
function numRange(t) {
  const m = /^(\d{1,6})[a-z]?(?:-(\d{1,6})[a-z]?)?$/.exec(t);
  let lo = +m[1], hi = m[2] ? +m[2] : lo, wide = false;
  if (m[2] && hi < lo && m[2].length < m[1].length) hi = +(m[1].slice(0, m[1].length - m[2].length) + m[2]);   // 4519-21
  if (hi < lo) hi = lo;
  if (hi - lo > 400) { hi = lo; wide = true; }   // "2159-2525" is a block, not a building (topaNums / house_nums cap)
  return [lo, hi, wide];
}

/* quadrant from a DC pin when the address has none (Owner 360 yardiLine rule) */
function dcQuad(geo) {
  if (!geo) return '';
  return (geo[0] >= 38.8899 ? 'n' : 's') + (geo[1] <= -77.0091 ? 'w' : 'e');
}

function parseAddress(text, opt) {
  opt = opt || {};
  const toks = norm(text);
  const parts = [];
  let cur = null, pend = [], tail = false, preQuad = '', lastWasNum = false;
  const fresh = () => ({ words: [], suf: '', quad: '', dir: '', post: '', nums: [], wide: false, sufDone: false });
  cur = fresh();
  const finish = () => {
    if (cur.words.length || cur.suf) {
      let w = cur.words.slice();
      if (!w.length && cur.dir) { w = [cur.dir]; cur.dir = ''; }                // "N St NW": N is the name
      if (!w.length && cur.suf) { w = [cur.suf]; cur.suf = ''; }
      cur.core = w.join('');
      if (!cur.quad && preQuad) cur.quad = preQuad;
      cur.nums = pend.concat(cur.nums); pend = [];
      if (cur.core) parts.push(cur);
    } else if (cur.nums.length) { pend = pend.concat(cur.nums); }
    cur = fresh(); tail = false;
  };
  for (let i = 0; i < toks.length; i++) {
    let t = toks[i];
    if (UNIT.has(t)) { i++; continue; }                         // drop the designator and its value
    if (SEP.has(t)) { if (cur.words.length || cur.suf) finish(); lastWasNum = false; continue; }
    if (/^\d{5}(-\d{4})?$/.test(t) && (cur.sufDone || tail || i === toks.length - 1) && (cur.words.length || parts.length)) { continue; } // zip
    if (isCont(t) && cur.nums.length && !cur.words.length) {    // "2800 -2830"
      const last = cur.nums[cur.nums.length - 1], h = +t.replace(/\D/g, '');
      if (h > last[0] && h - last[0] <= 400) last[1] = h;
      continue;
    }
    if (isNum(t)) {
      const prev = cur.words[cur.words.length - 1];
      if (cur.words.length && ROUTE.has(prev) && !cur.sufDone) { cur.words.push(t); continue; }   // Route 108
      if (cur.words.length || cur.suf) finish();
      const [lo, hi, wide] = numRange(t);
      cur.nums.push([lo, hi]); if (wide) cur.wide = true;
      lastWasNum = true; continue;
    }
    // P7 fix (redteam-data): a quadrant right after a post-direction belongs to the street ("400 50th Street North NE")
    if (tail && QUAD.has(t) && cur.post && !cur.quad && toks[i - 1] === cur.post) { cur.quad = t; continue; }
    if (tail) continue;                                         // city / junk after a finished street
    if (QUAD.has(t)) {
      if (cur.words.length || cur.suf) { cur.quad = t; cur.sufDone = true; tail = true; continue; }
      if (!parts.length && !cur.nums.length) { preQuad = t; continue; }  // "NW M Street" (Yardi)
      if (parts.length && !cur.nums.length) { const p = parts[parts.length - 1]; if (!p.quad) p.quad = t; continue; }
      preQuad = t; continue;
    }
    if (DIR.has(t)) {
      if (!cur.words.length && !cur.suf) {
        // "N St" (letter street) vs "N Charles St": decide at finish(); keep as dir for now
        if (cur.dir) { cur.words.push(cur.dir); cur.dir = ''; }
        cur.dir = t; continue;
      }
      if (cur.sufDone || cur.suf) { cur.post = t; tail = true; continue; }   // "13th St S"
      cur.words.push(t); continue;
    }
    if (STATE.has(t) && (cur.sufDone || tail)) { tail = true; continue; }
    if (SUFFIX.has(t) && !cur.sufDone) {
      const nx = toks[i + 1];
      // a leading "St" followed by a name is Saint ("St Paul St")
      if (t === 'st' && !cur.words.length && nx && !SUFFIX.has(nx) && !QUAD.has(nx) && !DIR.has(nx) && !SEP.has(nx) && !isNum(nx) && /^[a-z]/.test(nx)) { cur.words.push('st'); continue; }
      if (!cur.words.length && !cur.dir) { cur.words.push(t); continue; }   // "Way" / "Row" as a name
      cur.suf = t; cur.sufDone = true; continue;
    }
    if (cur.sufDone) { tail = true; continue; }                 // a word after the suffix = city or junk
    if (!cur.words.length && !cur.nums.length && !pend.length && parts.length === 0 && !/^\d/.test(t) && i === 0) { cur.words.push(t); continue; }
    cur.words.push(t);
  }
  finish();
  if (pend.length && parts.length) parts[parts.length - 1].nums = parts[parts.length - 1].nums.concat(pend);
  // a quadrant written once at the end applies to every street of a DC list ("425 8th St and 420 7th St NW")
  const q = parts.map((p) => p.quad).filter(Boolean);
  if (q.length && new Set(q).size === 1) for (const p of parts) if (!p.quad) p.quad = q[0];
  if (opt.dc) for (const p of parts) if (!p.quad && opt.geo) { p.quad = dcQuad(opt.geo); p.quadInf = true; }
  return parts.filter((p) => p.core).map((p) => ({ core: p.core, suf: p.suf, quad: p.quad, quadInf: !!p.quadInf, dir: p.dir, post: p.post, nums: p.nums, wide: p.wide }));
}

function sameStreet(a, b) {
  return a.core === b.core && (!a.suf || !b.suf || a.suf === b.suf) && (!a.quad || !b.quad || a.quad === b.quad)
    && (!a.dir || !b.dir || a.dir === b.dir) && (!a.post || !b.post || a.post === b.post);
}
/* overlapping house numbers; two ranges each on one side of the street (both ends odd or both even) must be the same side;
   a single number never matches a one-sided range of the other parity (MarketIQ overlap_side, Owner 360 sitesOverlap) */
function numsOverlap(A, B) {
  for (const x of A) for (const y of B) {
    if (x[0] <= y[1] && y[0] <= x[1]) {
      if (x[0] % 2 === x[1] % 2 && y[0] % 2 === y[1] % 2 && x[0] % 2 !== y[0] % 2) continue;
      return true;
    }
  }
  return false;
}
const single = (nums) => nums.length === 1 && nums[0][0] === nums[0][1];
const span = (nums) => nums.reduce((t, n) => t + (n[1] - n[0] + 1), 0);
function sameNums(A, B) {
  if (A.length !== B.length) return false;
  const k = (N) => N.map((n) => n[0] + '-' + n[1]).sort().join(',');
  return k(A) === k(B);
}
/* best tier over the part pairs: exact (identical number set on the same street) beats range (overlap) */
function partsMatch(PA, PB) {
  let best = null;
  for (const a of PA) for (const b of PB) {
    if (!a.nums.length || !b.nums.length || !sameStreet(a, b) || !numsOverlap(a.nums, b.nums)) continue;
    const tier = sameNums(a.nums, b.nums) ? 'exact' : 'range';
    const quadInf = (a.quadInf || b.quadInf) && a.quad === b.quad;
    if (!best || (tier === 'exact' && best.tier !== 'exact')) best = { tier, a, b, quadInf, sufMissing: !a.suf || !b.suf, quadMissing: !a.quad || !b.quad };
  }
  return best;
}
function km(a, b) {
  if (!a || !b) return null;
  const dy = (a[0] - b[0]) * 111.2, dx = (a[1] - b[1]) * 111.2 * Math.cos(a[0] * Math.PI / 180);
  return Math.hypot(dx, dy);
}
function keyString(p) {      // display / index key of one part: "texas ave se|4801-4815"
  return [p.dir, p.core, p.suf, p.quad, p.post].filter(Boolean).join(' ') + '|' + p.nums.map((n) => n[0] === n[1] ? n[0] : n[0] + '-' + n[1]).join(',');
}

const MATCHER_VERSION = 'ms8';   // ms8 (2026-12-16): MarketIQ sales go through the address rule against LoanID and Owner 360 buildings (build_index.js, lib/join.js); no rule here changed
// MATCHER_VERSION = 'ms7';   // ms7 (2026-12-14): Northern Virginia link audit - one address, units more than half apart: a phase named on one side only -> partof, a building 15+ years newer (redeveloped lot) -> possible.
// MATCHER_VERSION = 'ms6';   // ms6 (2026-12-11): day2/possible.md - p-name needs a name word subset / same sale / equal units within 30 m, an alternate address alone links at most 1 km, p-sale over 500 m needs a shared name word (lib/join.js), MarketIQ listing city/state/ZIP tail stripped before matching (phase4 change 6 stays off: lib/join.js RULE_WEAK_RANGE_NEAR); ms5 (2026-12-10): phase4/audit.md - p-near and p-part switched off (lib/join.js RULE_P_NEAR / RULE_P_PART), defect 1 (no sale+cplx to a sibling building's row when the parcel has its own row of that sale); ms4 (2026-12-10): the re-audit's rule changes (phase3/audit.md fixes 1-6: weak unions, sale tiers, real scope, p-near corroboration, p-part, list groups); ms3: r2.md defects 1-9
module.exports = { MATCHER_VERSION, norm, parseAddress, sameStreet, numsOverlap, partsMatch, km, keyString, single, span, dcQuad };
