/* MAMF Terminal: motion (owner, 2026-12-16: "smooth as can be"). With motion.css this is ALL of the site's motion; the
   rules are in design/DESIGN.md section 18.
   - Motion answers the mouse or a finger. After a key press everything is instant: what people do hundreds of times a
     day (search, J/K, Alt+number, Esc) must never wait for an animation. <html data-motion="on"> says which it is;
     motion.css gives every duration the value 0 without it.
   - It only ever shows where something came from: deeper slides in from the right, back from the left, a menu grows out
     of its button. Nothing loops, bounces or fades up in sequence.
   - Only opacity, transform and clip-path move, so the browser draws it without laying the page out again.
   - Nothing waits for it: clicks, focus, history and scroll are done before the first frame.
   Off with "motion": false in config.json, and for anyone whose computer asks for reduced motion. */
(function () {
"use strict";
var MT = window.MT = window.MT || {};
var root = document.documentElement, reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
var OUT = "cubic-bezier(.23, 1, .32, 1)", INOUT = "cubic-bezier(.77, 0, .175, 1)";
var on = false, lastIdx = null, pend = null, backAt = 0, slides = 0;

function allowed() { return !reduce.matches && !(MT.config && MT.config.motion === false) && typeof root.animate === "function"; }
function set(v) {
  v = !!v && allowed(); if (v === on) return;
  on = v; if (on) root.setAttribute("data-motion", "on"); else root.removeAttribute("data-motion");
}
function listen(w) {
  w.addEventListener("pointerdown", function () { set(true); }, true);
  w.addEventListener("keydown", function () { set(false); }, true);
}
listen(window);
if (reduce.addEventListener) reduce.addEventListener("change", function () { set(false); });

function idx() { var i = history.state && history.state.i; return typeof i === "number" ? i : 0; }
/* where the next page comes from: 1 deeper, -1 back, 0 sideways (the rail's own pages) or first */
function dir(name) {
  var i = idx(), was = lastIdx; lastIdx = i;
  if (backAt && Date.now() - backAt < 1500) { backAt = 0; return -1; }   /* our own back links add or replace an entry, so the number does not say it */
  if (was === null || i === was) return 0;
  if (i < was) return -1;
  return name === "rec" || name === "search" || name === "near" ? 1 : 0;
}
function play(el, d) {
  var host = document.getElementById("mt-view");
  if (d > 0 && host) host.classList.add("is-sliding");   /* 14 px to the right must not flash a scrollbar */
  var a = el.animate([{opacity: 0, transform: d ? "translateX(" + d * 14 + "px)" : "none"}, {opacity: 1, transform: "none"}], {duration: d ? 220 : 160, easing: OUT});
  var n = ++slides, done = function () { if (host && n === slides) host.classList.remove("is-sliding"); };
  a.onfinish = done; a.oncancel = done; setTimeout(done, 700);
  settle(a);
}
/* a page that has just been filled takes the browser some tens of ms to lay out and paint. Started at once, the movement
   stands still for that long and then skips: it waits at its first frame until two frames in a row came on time (about
   30 ms on a page that is quick), at most 120 ms. The timer is for a tab in the background, which gets no frames. */
function settle(a) {
  var go = function () { if (a.playState === "paused") a.play(); }, last = 0, good = 0, t0 = performance.now();
  a.pause(); setTimeout(go, 160);
  requestAnimationFrame(function f(t) {
    if (a.playState !== "paused") return;
    good = last && t - last < 24 ? good + 1 : 0; last = t;
    if (good >= 2 || performance.now() - t0 > 120) go(); else requestAnimationFrame(f);
  });
}
/* a page is being shown. Today and the Watchlist are drawn at once; a record or a search is drawn when the index answers
   (some tens of ms), so it is held invisible until then, at most 150 ms: without that the LAST building showed for a
   moment. That holds for the keyboard too; only the slide is left out there. */
function page(el, name, same) {
  var d = dir(name), late = name === "rec" || name === "search" || name === "near";
  if (MT.config && MT.config.motion === false) return;   /* the switch turns the hold off too */
  if (pend) { clearTimeout(pend.t); if (pend.hold) pend.hold.cancel(); pend = null; }
  if (!el || typeof el.animate !== "function") return;
  if (!late) { if (on && !same) play(el, d); return; }
  var p = pend = {el: el, d: d, hold: null, t: 0};
  if (!same) p.hold = el.animate([{opacity: 0}, {opacity: 0}], {duration: 1000, fill: "forwards"});
  p.t = setTimeout(function () { if (pend === p && p.hold) { p.hold.cancel(); p.hold = null; } }, same ? 4000 : 150);
}
/* ... and its content has just been put in (el: the page that says so; a late answer for another page changes nothing) */
function content(el) {
  var p = pend; if (!p || (el && p.el !== el)) return; pend = null; clearTimeout(p.t);
  if (p.hold) p.hold.cancel();
  if (on) play(p.el, p.d);
}
function frame(el) { lastIdx = idx(); if (on && el) el.animate([{opacity: 0}, {opacity: 1}], {duration: 180, easing: OUT}); }

/* a tool opening for the first time has its own "Opening" cover; only its place in the history is noted */
function here() { lastIdx = idx(); }
/* the session ended: no copy of anything outlives it */
function wipe() { document.querySelectorAll(".mt-leaving, .mt-scrim-out, .mt-folding").forEach(function (x) { x.remove(); }); }

/* an element that is being removed: a lifeless copy fades in its place, the real one is gone at once */
function leave(el, y) {
  if (!on || !el || !el.isConnected) return;
  var r = el.getBoundingClientRect(); if (!r.width) return;
  var c = el.cloneNode(true);
  c.removeAttribute("id"); c.removeAttribute("role"); c.setAttribute("aria-hidden", "true"); c.setAttribute("inert", "");
  c.querySelectorAll("[id]").forEach(function (x) { x.removeAttribute("id"); });
  c.classList.add("mt-leaving");
  c.style.cssText += ";position:fixed;margin:0;left:" + r.left + "px;top:" + r.top + "px;width:" + r.width + "px;right:auto;bottom:auto;pointer-events:none";
  document.body.appendChild(c);
  var gone = function () { c.remove(); };
  var a = c.animate([{opacity: 1, transform: "none"}, {opacity: 0, transform: y ? "translateY(" + y + "px)" : "none"}], {duration: 130, easing: "ease-out", fill: "forwards"});
  a.onfinish = gone; a.oncancel = gone; setTimeout(gone, 400);
}
/* a question has been answered: its dialog goes at once, the grey behind it fades */
function scrim() {
  if (!on) return;
  var s = document.createElement("div"); s.className = "mt-scrim-out"; s.setAttribute("aria-hidden", "true");
  document.body.appendChild(s);
  var gone = function () { s.remove(); };
  var a = s.animate([{opacity: 1}, {opacity: 0}], {duration: 150, easing: "ease-out", fill: "forwards"});
  a.onfinish = gone; a.oncancel = gone; setTimeout(gone, 400);
}

/* one marker that slides between items instead of each item lighting up: the rail's selected tool, and the line under the
   section in view. The first time it appears it does not slide in from somewhere. */
function put(ind, shown, style) {
  var first = ind.dataset.shown !== "1";
  if (shown) {
    if (first) ind.style.transition = "none";
    Object.keys(style).forEach(function (k) { if (ind.style[k] !== style[k]) ind.style[k] = style[k]; });
    if (first) { void ind.offsetWidth; ind.style.transition = ""; }
  }
  ind.dataset.shown = shown ? "1" : "0";
}
function rail() {
  var nav = document.getElementById("mt-rail"); if (!nav) return;
  var ind = nav.querySelector(".mt-rail-ind");
  if (!ind) {
    ind = document.createElement("span"); ind.className = "mt-rail-ind"; ind.setAttribute("aria-hidden", "true"); nav.insertBefore(ind, nav.firstChild); nav.classList.add("has-ind");
    if (window.ResizeObserver) { var ro = new ResizeObserver(rail); nav.querySelectorAll(".mt-rail-item").forEach(function (x) { ro.observe(x); }); }
  }
  var it = nav.querySelector(".mt-rail-item.is-active");
  if (!it || it.hidden || !it.offsetHeight) { put(ind, false); return; }
  var r = it.getBoundingClientRect(), n = nav.getBoundingClientRect();
  put(ind, true, {transform: "translateY(" + Math.round(r.top - n.top + nav.scrollTop) + "px)", height: Math.round(r.height) + "px",
    backgroundColor: getComputedStyle(it).getPropertyValue("--tc-2").trim()});   /* a tool's own tint; none on Today and the Watchlist: the grey in motion.css */
}
function under(nav, link) {
  var ind = nav.querySelector(".mt-rec-ind");
  if (!ind) { ind = document.createElement("span"); ind.className = "mt-rec-ind"; ind.setAttribute("aria-hidden", "true"); nav.appendChild(ind); nav.classList.add("has-ind"); }
  if (!link || !link.offsetWidth) { put(ind, false); return; }
  put(ind, true, {transform: "translateX(" + (link.offsetLeft + 8) + "px) scaleX(" + (link.offsetWidth - 16) / 100 + ")", backgroundColor: getComputedStyle(link).color});
}

/* a Today group opens, closes or shows all its rows: `redraw` rebuilds the page, then the groups below travel from where
   they were to where they are, and the rows are uncovered at the same speed */
function regroup(host, kind, redraw) {
  if (!on) { redraw(); return; }
  var tops = {}, H = window.innerHeight;
  host.querySelectorAll(".mt-feed-group").forEach(function (g) { tops[g.dataset.kind] = g.getBoundingClientRect().top; });
  var was = host.querySelector('.mt-feed-group[data-kind="' + kind + '"]'), h0 = was ? was.offsetHeight : 0;
  /* closing: a lifeless copy of the rows folds up in step with the groups rising over them (no hole in between) */
  var fold = null, r0 = was && was.getBoundingClientRect(), hd = was && was.querySelector(".mt-feed-head"), hh = hd ? hd.offsetHeight : 0;
  if (was && h0 > hh + 20) { fold = was.cloneNode(true); fold.setAttribute("aria-hidden", "true"); fold.setAttribute("inert", ""); }
  redraw();
  var opt = {duration: 240, easing: INOUT};
  if (fold) {
    var nowG = host.querySelector('.mt-feed-group[data-kind="' + kind + '"]'), h1 = nowG ? nowG.offsetHeight : 0;
    if (h1 && h1 < h0 - 20) {
      fold.classList.add("mt-folding");
      fold.style.cssText = "left:" + r0.left + "px;top:" + nowG.getBoundingClientRect().top + "px;width:" + r0.width + "px";
      host.appendChild(fold);
      var gone = function () { fold.remove(); }, vis = Math.max(0, h0 - H);   /* only the part that could be on screen folds */
      var a = fold.animate([{clipPath: "inset(" + hh + "px 0 " + vis + "px 0)"}, {clipPath: "inset(" + hh + "px 0 " + Math.max(vis, h0 - hh) + "px 0)"}], opt);
      a.onfinish = gone; a.oncancel = gone; setTimeout(gone, 600);
    }
  }
  host.querySelectorAll(".mt-feed-group").forEach(function (g) {
    var r = g.getBoundingClientRect();
    if (g.dataset.kind === kind) {
      if (r.height > h0 + 2 && r.top < H) g.animate([{clipPath: "inset(0 0 " + Math.min(r.height - h0, H) + "px 0)"}, {clipPath: "inset(0 0 0 0)"}], opt);
      return;
    }
    var t0 = tops[g.dataset.kind]; if (t0 == null) return;
    var dy = t0 - r.top; if (Math.abs(dy) < 2 || (r.top > H && t0 > H)) return;
    g.animate([{transform: "translateY(" + Math.max(-H, Math.min(H, dy)) + "px)"}, {transform: "none"}], opt);
  });
}

/* a switch that has just been turned on (Watch): its icon gives one small beat */
document.addEventListener("click", function (e) {
  var b = on && e.target.closest ? e.target.closest("button[aria-pressed]") : null; if (!b) return;
  setTimeout(function () {
    var i = b.isConnected && b.getAttribute("aria-pressed") === "true" ? b.querySelector(".mt-ico") : null;
    if (i) i.animate([{transform: "scale(1)"}, {transform: "scale(1.28)", offset: .35}, {transform: "scale(1)"}], {duration: 260, easing: "ease-out"});
  }, 0);
});

MT.motion = {
  on: function () { return on; }, listen: listen, page: page, content: content, frame: frame, here: here, wipe: wipe, leave: leave, scrim: scrim, back: function () { backAt = Date.now(); }, rail: rail, under: under, regroup: regroup,
  /* for scrollIntoView: smooth after a click, at once after a key */
  scroll: function () { return on ? "smooth" : "auto"; }
};
})();
