/* Dashboard client script — one same-origin file, no libraries, no network
   beyond this server. Everything is progressive enhancement: every page
   works without it (links are real links, details open natively). */
(function () {
  "use strict";
  var doc = document;

  function $(sel, root) { return (root || doc).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || doc).querySelectorAll(sel)); }
  function el(tag, cls, text) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function isTyping(t) {
    if (!t || !t.tagName) return false;
    var n = t.tagName;
    return n === "INPUT" || n === "TEXTAREA" || n === "SELECT" || t.isContentEditable;
  }

  /* ── Copy: any [data-copy] (literal text) or [data-copy-from] (selector) ── */
  function legacyCopy(text) {
    return new Promise(function (resolve, reject) {
      var back = doc.activeElement;
      var t = el("textarea");
      t.value = text;
      t.setAttribute("readonly", "");
      t.style.position = "fixed";
      t.style.opacity = "0";
      doc.body.appendChild(t);
      t.select();
      var ok = false;
      try { ok = doc.execCommand("copy"); } catch (e) { /* reported below */ }
      doc.body.removeChild(t);
      if (back && back.focus) back.focus();
      if (ok) resolve(); else reject(new Error("copy refused"));
    });
  }
  /* navigator.clipboard only exists on HTTPS/localhost, and can be refused. */
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(function () { return legacyCopy(text); });
    }
    return legacyCopy(text);
  }
  doc.addEventListener("click", function (e) {
    var b = e.target.closest ? e.target.closest("[data-copy],[data-copy-from]") : null;
    if (!b) return;
    var text = b.getAttribute("data-copy");
    var from = b.getAttribute("data-copy-from");
    if (from) {
      var src = $(from);
      text = src ? (src.value != null && src.value !== "" ? src.value : src.textContent) : "";
    }
    if (!text) return;
    function flash(label, cls) {
      if (!b.hasAttribute("data-label")) b.setAttribute("data-label", b.textContent);
      b.textContent = label;
      b.classList.add(cls);
      setTimeout(function () {
        b.textContent = b.getAttribute("data-label");
        b.classList.remove(cls);
      }, 1400);
    }
    copyText(text).then(
      function () { flash("Copied", "done"); },
      function () { flash("Copy failed", "failed"); }
    );
  });

  /* ── Library: filter by title and kind (each row carries data-*) ── */
  function initLibrary() {
    var q = $("#lib-q");
    if (!q) return;
    var count = $("#lib-count"), rows = $$(".lib-row"), chips = $$("[data-filter-kind]"), kind = "all";
    function apply() {
      var needle = (q.value || "").trim().toLowerCase(), shown = 0;
      rows.forEach(function (r) {
        var ok = (kind === "all" || r.getAttribute("data-kind") === kind) &&
          (!needle || r.getAttribute("data-search").indexOf(needle) !== -1);
        r.hidden = !ok;
        if (ok) shown++;
      });
      if (count) count.textContent = shown === rows.length ? "" : shown + " of " + rows.length + " shown";
    }
    q.addEventListener("input", apply);
    chips.forEach(function (b) {
      b.addEventListener("click", function () {
        kind = b.getAttribute("data-filter-kind");
        chips.forEach(function (x) {
          x.classList.toggle("on", x === b);
          x.setAttribute("aria-pressed", String(x === b));
        });
        apply();
      });
    });
    apply(); // the browser can restore typed text on Back
  }

  /* ── Overlays share one Escape handler ── */
  var closers = [];
  function pushCloser(fn) { closers.push(fn); }
  function popCloser(fn) { closers = closers.filter(function (c) { return c !== fn; }); }
  doc.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && closers.length) {
      e.preventDefault();
      closers[closers.length - 1]();
    }
  });

  /* ── Command palette: "/" or Cmd/Ctrl-K ── */
  var pal = null, palIndex = null, palItems = [], palActive = 0, palFocus = null;
  function buildPalette() {
    pal = el("div", "pal");
    pal.hidden = true;
    pal.setAttribute("role", "dialog");
    pal.setAttribute("aria-modal", "true");
    pal.setAttribute("aria-label", "Search");
    var box = el("div", "pal-box");
    var input = el("input", "pal-input");
    input.type = "search";
    input.placeholder = "Search library, books and jobs…";
    input.setAttribute("aria-label", "Search");
    input.autocomplete = "off";
    var list = el("ul", "pal-list");
    list.setAttribute("role", "listbox");
    var foot = el("p", "pal-foot", "↑ ↓ move · Enter open · Esc close");
    box.appendChild(input); box.appendChild(list); box.appendChild(foot);
    pal.appendChild(box);
    doc.body.appendChild(pal);
    pal.addEventListener("mousedown", function (e) { if (e.target === pal) closePalette(); });
    input.addEventListener("input", function () { palRender(input.value); });
    input.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown") { e.preventDefault(); palMove(1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); palMove(-1); }
      else if (e.key === "Enter") {
        e.preventDefault();
        var it = palItems[palActive];
        if (it) location.href = it.h;
      }
    });
  }
  function palMove(d) {
    if (!palItems.length) return;
    palActive = (palActive + d + palItems.length) % palItems.length;
    $$(".pal-list li", pal).forEach(function (li, i) {
      li.classList.toggle("on", i === palActive);
      if (i === palActive) li.scrollIntoView({ block: "nearest" });
    });
  }
  function palRender(query) {
    var list = $(".pal-list", pal);
    list.textContent = "";
    palItems = [];
    palActive = 0;
    if (!palIndex) { list.appendChild(el("li", "pal-empty", "Loading…")); return; }
    var toks = (query || "").toLowerCase().split(/\s+/).filter(Boolean);
    var scored = [];
    palIndex.forEach(function (it) {
      var hay = (it.t + " " + it.k + " " + (it.s || "")).toLowerCase();
      for (var i = 0; i < toks.length; i++) if (hay.indexOf(toks[i]) === -1) return;
      var score = toks.length && it.t.toLowerCase().indexOf(toks[0]) === 0 ? 0 : 1;
      scored.push({ it: it, score: score });
    });
    scored.sort(function (a, b) { return a.score - b.score; });
    palItems = scored.slice(0, 12).map(function (s) { return s.it; });
    if (!palItems.length) { list.appendChild(el("li", "pal-empty", "Nothing matches.")); return; }
    palItems.forEach(function (it, i) {
      var li = el("li", i === 0 ? "on" : "");
      var a = el("a", "pal-row");
      a.href = it.h;
      a.appendChild(el("span", "pal-title", it.t));
      a.appendChild(el("span", "pal-kind", it.k));
      li.appendChild(a);
      list.appendChild(li);
    });
  }
  function openPalette() {
    if (!pal) buildPalette();
    if (!pal.hidden) return;
    palFocus = doc.activeElement;
    pal.hidden = false;
    doc.body.classList.add("is-overlay");
    pushCloser(closePalette);
    var input = $(".pal-input", pal);
    input.value = "";
    palRender("");
    input.focus();
    if (!palIndex) {
      fetch("/api/search", { headers: { accept: "application/json" } })
        .then(function (r) { return r.ok ? r.json() : { items: [] }; })
        .then(function (d) { palIndex = d.items || []; palRender(input.value); })
        .catch(function () { palIndex = []; palRender(input.value); });
    }
  }
  function closePalette() {
    if (!pal || pal.hidden) return;
    pal.hidden = true;
    doc.body.classList.remove("is-overlay");
    popCloser(closePalette);
    if (palFocus && palFocus.focus) palFocus.focus();
  }
  doc.addEventListener("keydown", function (e) {
    var k = (e.key || "").toLowerCase();
    if ((e.metaKey || e.ctrlKey) && k === "k") { e.preventDefault(); openPalette(); return; }
    if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey && !isTyping(e.target)) {
      e.preventDefault();
      openPalette();
    }
  });
  doc.addEventListener("click", function (e) {
    if (e.target.closest && e.target.closest("[data-palette]")) openPalette();
  });

  /* ── Lightbox: creative previews on Today (links still work without JS) ── */
  var lb = null, lbFocus = null;
  function closeLightbox() {
    if (!lb) return;
    if (lb.parentNode) lb.parentNode.removeChild(lb);
    lb = null;
    doc.body.classList.remove("is-overlay");
    popCloser(closeLightbox);
    if (lbFocus && lbFocus.focus) lbFocus.focus();
  }
  doc.addEventListener("click", function (e) {
    var a = e.target.closest ? e.target.closest("a[data-preview]") : null;
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    lbFocus = a;
    lb = el("div", "lightbox");
    lb.setAttribute("role", "dialog");
    lb.setAttribute("aria-modal", "true");
    lb.setAttribute("aria-label", "Preview");
    var img = el("img");
    img.src = a.getAttribute("data-preview");
    img.alt = "";
    var bar = el("div", "lightbox-bar");
    var open = el("a", "btn", "Open page");
    open.href = a.getAttribute("href");
    var close = el("button", "btn ghost", "Close");
    close.type = "button";
    close.addEventListener("click", closeLightbox);
    bar.appendChild(open); bar.appendChild(close);
    lb.appendChild(img); lb.appendChild(bar);
    lb.addEventListener("mousedown", function (ev) { if (ev.target === lb) closeLightbox(); });
    doc.body.appendChild(lb);
    doc.body.classList.add("is-overlay");
    pushCloser(closeLightbox);
    open.focus();
  });

  /* ── Present mode: one section at a time, keyboard + swipe ── */
  var stage = null, stageFocus = null, stageKey = null;
  function startPresent() {
    var root = $(".present");
    if (!root || stage) return;
    var slides = $$("[data-slide]", root);
    if (!slides.length) return;
    stageFocus = doc.activeElement;
    var idx = 0;
    stage = el("div", "stage" + (root.classList.contains("burmese") ? " burmese" : ""));
    stage.setAttribute("role", "dialog");
    stage.setAttribute("aria-modal", "true");
    stage.setAttribute("aria-label", "Presenting");
    var top = el("div", "stage-top");
    var eyebrow = el("span", "stage-eyebrow");
    var counter = el("span", "stage-count");
    var close = el("button", "stage-close", "Exit");
    close.type = "button";
    top.appendChild(eyebrow); top.appendChild(counter); top.appendChild(close);
    var body = el("div", "stage-body");
    var bar = el("div", "stage-bar");
    var fill = el("i");
    bar.appendChild(fill);
    var hint = el("p", "stage-hint", "← → to move · Esc to exit");
    stage.appendChild(top); stage.appendChild(body); stage.appendChild(bar); stage.appendChild(hint);
    doc.body.appendChild(stage);
    doc.body.classList.add("is-overlay");

    function render() {
      var s = slides[idx];
      body.textContent = "";
      var clone = s.cloneNode(true);
      clone.removeAttribute("data-slide");
      var inner = el("div", "stage-slide");
      inner.appendChild(clone);
      body.appendChild(inner);
      body.scrollTop = 0;
      eyebrow.textContent = s.getAttribute("data-title") || "";
      counter.textContent = (idx + 1) + " / " + slides.length;
      fill.style.width = (((idx + 1) / slides.length) * 100) + "%";
    }
    function go(d) {
      var n = Math.max(0, Math.min(slides.length - 1, idx + d));
      if (n !== idx) { idx = n; render(); }
    }
    stageKey = function (e) {
      if (isTyping(e.target)) return;
      if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") { e.preventDefault(); go(1); }
      else if (e.key === "ArrowLeft" || e.key === "PageUp") { e.preventDefault(); go(-1); }
      else if (e.key === "Home") { e.preventDefault(); idx = 0; render(); }
      else if (e.key === "End") { e.preventDefault(); idx = slides.length - 1; render(); }
    };
    doc.addEventListener("keydown", stageKey);
    var x0 = null;
    stage.addEventListener("touchstart", function (e) { x0 = e.touches[0].clientX; }, { passive: true });
    stage.addEventListener("touchend", function (e) {
      if (x0 == null) return;
      var dx = e.changedTouches[0].clientX - x0;
      x0 = null;
      if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
    }, { passive: true });
    close.addEventListener("click", endPresent);
    pushCloser(endPresent);
    render();
    close.focus();
  }
  function endPresent() {
    if (!stage) return;
    if (stage.parentNode) stage.parentNode.removeChild(stage);
    stage = null;
    doc.removeEventListener("keydown", stageKey);
    doc.body.classList.remove("is-overlay");
    popCloser(endPresent);
    if (stageFocus && stageFocus.focus) stageFocus.focus();
  }
  doc.addEventListener("click", function (e) {
    if (e.target.closest && e.target.closest("[data-present]")) startPresent();
  });

  /* ── Today and Planner: live pulse. Counts are checked every 30 s while visible and the
        page content is swapped in place when something changed. ── */
  function stamp() {
    var s = $("#pulse-status");
    if (!s) return;
    var d = new Date();
    var hh = ("0" + d.getUTCHours()).slice(-2), mm = ("0" + d.getUTCMinutes()).slice(-2);
    s.textContent = "Up to date, checked " + hh + ":" + mm + " UTC";
  }
  function refreshPage() {
    return fetch(location.pathname + location.search, { headers: { accept: "text/html" } })
      .then(function (r) { return r.ok ? r.text() : ""; })
      .then(function (t) {
        if (!t) return;
        var next = new DOMParser().parseFromString(t, "text/html").querySelector("main");
        var cur = $("main");
        if (next && cur) { cur.innerHTML = next.innerHTML; stamp(); }
      });
  }
  function initPulse() {
    if (!$("#pulse")) return;
    stamp();
    function tick() {
      if (doc.hidden) return;
      var cur = $("#pulse");
      if (!cur) return;
      fetch("/api/pulse", { headers: { accept: "application/json" } })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) {
          if (!d) return;
          if (d.sig !== cur.getAttribute("data-sig")) return refreshPage();
          stamp();
        })
        .catch(function () { /* offline — try again next tick */ });
    }
    setInterval(tick, 30000);
    doc.addEventListener("visibilitychange", function () { if (!doc.hidden) tick(); });
  }

  /* A link to a folded chapter unfolds it. */
  function openTarget() {
    var t = location.hash && doc.getElementById(location.hash.slice(1));
    if (t && t.tagName === "DETAILS") { t.open = true; t.scrollIntoView(); }
  }
  window.addEventListener("hashchange", openTarget);

  function init() {
    openTarget();
    initLibrary();
    initPulse();
  }
  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", init);
  else init();
})();
