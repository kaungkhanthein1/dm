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

  /* ── Reading mode: dark page and text size, remembered in this browser.
        Runs in <head> on reading pages, before anything is painted. ── */
  var SIZES = [0.9, 1, 1.15, 1.3, 1.5];
  /* Storage can be blocked: the switch then works until the page is left. */
  function recall(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function remember(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* see above */ } }
  var reading = recall("dm-reading") === "on";
  var editing = false;
  var original = recall("dm-original") === "on";
  var size = SIZES.indexOf(Number(recall("dm-size")));
  if (size < 0) size = 1;
  function paintReading() {
    var root = doc.documentElement;
    /* Only where the page has the switch: elsewhere it would narrow the page and hide the menu
       with no way back. In <head> there is no body yet, and only pages with the switch run it there. */
    root.classList.toggle("reading", reading && (!doc.body || !!$("[data-reading]")));
    root.style.setProperty("--read", SIZES[size]);
    $$("[data-reading]").forEach(function (b) { b.setAttribute("aria-checked", String(reading)); });
    $$("[data-original]").forEach(function (b) { b.setAttribute("aria-checked", String(original)); });
    $$("[data-edit-mode]").forEach(function (b) { b.setAttribute("aria-checked", String(editing)); });
    $$("[data-size]").forEach(function (b) {
      b.disabled = size === (b.getAttribute("data-size") < 0 ? 0 : SIZES.length - 1);
    });
  }
  /* ── Dark: every page, remembered in this browser. html.ts sets it before the first paint. ── */
  function initDark() {
    var root = doc.documentElement;
    $$("[data-dark]").forEach(function (b) {
      function paint() { b.setAttribute("aria-checked", String(root.classList.contains("dark"))); }
      b.hidden = false;
      paint();
      b.addEventListener("click", function () {
        remember("dm-dark", root.classList.toggle("dark") ? "on" : "off");
        paint();
      });
    });
  }
  function initReading() {
    var bar = $(".read-bar");
    if (!bar) return;
    bar.hidden = false;
    paintReading();
  }
  if (doc.currentScript && !doc.currentScript.defer) paintReading();
  doc.addEventListener("click", function (e) {
    var b = e.target.closest ? e.target.closest("[data-reading],[data-size]") : null;
    if (!b) return;
    /* Keep the line being read where it is while the page changes around it. */
    var line = $$(".reader p, .reader h2").filter(function (p) { return p.getBoundingClientRect().bottom > 80; })[0];
    var before = line && scrollY > 200 ? line.getBoundingClientRect().top : null;
    if (b.hasAttribute("data-reading")) { reading = !reading; remember("dm-reading", reading ? "on" : "off"); }
    else { size = Math.max(0, Math.min(SIZES.length - 1, size + Number(b.getAttribute("data-size")))); remember("dm-size", SIZES[size]); }
    paintReading();
    if (before !== null) scrollBy(0, line.getBoundingClientRect().top - before);
  });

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

  /* ── Ready to post: save every picture at once, add a recording, say that a video is being made ── */
  function initReady() {
    $$("[data-save-all]").forEach(function (b) {
      b.hidden = false;
      b.addEventListener("click", function () {
        /* One after another: browsers drop downloads that start together. */
        $$(".pics a[download]", b.closest(".kit")).forEach(function (a, i) { setTimeout(function () { a.click(); }, i * 400); });
      });
    });
    $$("form[data-upload]").forEach(function (f) {
      var input = $("input", f), say = $("[role=status]", f);
      f.hidden = false;
      input.addEventListener("change", function () {
        var file = input.files[0];
        if (!file) return;
        input.disabled = true;
        say.className = "hint";
        say.textContent = "Adding " + file.name + "…";
        fetch(f.getAttribute("data-upload"), {
          method: "POST", body: file,
          headers: { "content-type": "application/octet-stream", "x-form-token": f.getAttribute("data-token"), "x-file-type": (/\.[a-z0-9]+$/i.exec(file.name) || [""])[0] }
        }).then(function (r) {
          if (r.redirected) throw new Error("Not added. You are signed out. Sign in and try again.");
          return r.json().catch(function () { return {}; }).then(function (d) {
            if (!r.ok) throw new Error(d.error || "Not added. dm had a problem.");
            location.reload();
          });
        }, function () { throw new Error("Not added. The dashboard is not running or cannot be reached."); }).catch(function (e) {
          input.disabled = false;
          input.value = "";
          say.className = "error";
          say.textContent = e.message;
        });
      });
    });
    $$("form[data-confirm]").forEach(function (f) {
      f.addEventListener("submit", function (e) {
        if (!confirm(f.getAttribute("data-confirm"))) { e.preventDefault(); return; }
        $("button", f).textContent = "Posting…";
      });
    });
    $$("button[value=video]").forEach(function (b) {
      b.form.addEventListener("submit", function () { b.textContent = "Making the video…"; });
    });
  }

  /* ── Edit a script while reading it: switch Edit on, click a line, change it.
        One line is open at a time. The server checks the line is still the same. ── */
  var ed = null, stageSync = null, toastTimer = null;
  function setEditing(on) {
    editing = on;
    doc.documentElement.classList.toggle("editing", on);
    markLines();
    paintReading();
  }
  function markLines() {
    $$(".blk").forEach(function (b) {
      if (editing) { b.tabIndex = 0; b.setAttribute("role", "button"); }
      else { b.removeAttribute("tabindex"); b.removeAttribute("role"); }
    });
  }
  function toast(text, undo) {
    var old = $(".toast");
    if (old) old.parentNode.removeChild(old);
    clearTimeout(toastTimer);
    var t = el("div", "toast", text);
    t.setAttribute("role", "status");
    if (undo) {
      var b = el("button", "", "Undo");
      b.type = "button";
      b.addEventListener("click", undo);
      t.appendChild(b);
    }
    doc.body.appendChild(t);
    toastTimer = setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 9000);
  }
  /* Bring the saved script and the approval buttons in, keeping a half-written note. */
  function reloadScript() {
    return fetch(location.pathname, { headers: { accept: "text/html" } }).then(function (r) {
      if (!r.ok || r.redirected) throw new Error("reload");
      return r.text();
    }).then(function (t) {
      var next = new DOMParser().parseFromString(t, "text/html");
      var note = $("#note"), kept = note && note.value;
      [".reader.pack", ".beside", ".decide"].forEach(function (sel) {
        var a = $("main " + sel), b = $("main " + sel, next);
        if (a && b) a.innerHTML = b.innerHTML;
      });
      if (kept && $("#note")) { $("#note").value = kept; $("#note").closest("details").open = true; }
      if (stageSync) stageSync();
      markLines();
    });
  }
  function sendEdit(scene, block, before, after) {
    var art = $("main .reader.pack");
    return fetch(art.getAttribute("data-edit"), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ token: art.getAttribute("data-token"), scene: scene, block: block, before: before, after: after })
    }).then(function (r) {
      if (r.redirected) throw new Error("Not saved. You are signed out. Copy your text, then sign in again.");
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) throw new Error(d.error || "Not saved. dm had a problem. Copy your text, then try again.");
        return d;
      });
    }, function () { throw new Error("Not saved. The dashboard is not running or cannot be reached."); });
  }
  function clean(s) {
    return s.replace(/\r\n?/g, "\n").split(/\n{2,}/).map(function (p) { return p.trim(); }).filter(Boolean);
  }
  function edText() {
    return clean(ed.box.value).map(function (p) { return ed.cue ? "*" + p.replace(/\*/g, "") + "*" : p; }).join("\n\n");
  }
  function edDirty() { return ed && edText() !== ed.before; }
  function closeEditor() {
    if (!ed) return;
    ed.node.parentNode.removeChild(ed.node);
    ed.line.hidden = false;
    popCloser(cancelEdit);
    ed = null;
  }
  function cancelEdit() {
    if (edDirty() && !confirm("Throw away this change?")) return;
    var line = ed && ed.line;
    closeEditor();
    if (line) line.focus();
  }
  function saveLine(after) {
    if (!ed || ed.busy) return Promise.resolve(false);
    var e = ed, scene = e.scene, block = e.block, before = e.before;
    if (after === before) { closeEditor(); return Promise.resolve(true); }
    e.busy = true;
    e.status.textContent = e.tools === "picture" ? "Saving and drawing the picture…" : "Saving…";
    return sendEdit(scene, block, before, after).then(function (d) {
      closeEditor();
      toast(d.warning || (after ? "Saved." : "Line removed."), function () {
        if (ed) { toast("Save or cancel the open line first."); return; }
        sendEdit(scene, block, after, before).then(reloadScript).then(function () { toast("Undone."); }).catch(function (x) { toast(x.message); });
      });
      return reloadScript().catch(function () { toast("Saved, but the page could not refresh. Reload it before you go on."); }).then(function () { return true; });
    }, function (x) {
      e.busy = false;
      e.status.textContent = x.message;
      return false;
    });
  }
  function openEditor(line) {
    var src = line.getAttribute("data-src"), block = Number(line.getAttribute("data-b"));
    /* A platform post says which tools its lines have; a script has them all. */
    var held = line.closest("[data-tools]"), tools = held ? held.getAttribute("data-tools") : "script";
    var cue = tools === "script" && block >= 0 && /^\*[^*]+\*$/.test(src);
    var node = el("div", "ed"), box = el("textarea"), bar = el("div", "ed-bar");
    box.value = cue ? src.slice(1, -1) : src;
    box.setAttribute("aria-label", "Change this line");
    function button(label, cls, fn) {
      var b = el("button", cls, label);
      b.type = "button";
      b.addEventListener("click", fn);
      bar.appendChild(b);
      return b;
    }
    ed = { node: node, box: box, line: line, scene: Number(line.getAttribute("data-s")), block: block, before: src, cue: cue, tools: tools, busy: false };
    button("Save", "btn", function () { saveLine(edText()); });
    button("Cancel", "", cancelEdit);
    if (block >= 0) {
      if (tools !== "text") button(tools === "picture" ? "Highlight" : "Bold", "", function () {
        var a = box.selectionStart, z = box.selectionEnd;
        if (a === z) { ed.status.textContent = "Select the words first."; box.focus(); return; }
        box.setRangeText("**" + box.value.slice(a, z) + "**", a, z, "select");
        box.focus();
      });
      if (tools === "script") {
      var note = button("Not read aloud", "", function () {
        ed.cue = !ed.cue;
        note.setAttribute("aria-pressed", String(ed.cue));
        box.focus();
      });
      note.setAttribute("aria-pressed", String(cue));
      }
      button("Remove line", "", function () { saveLine(""); });
    }
    ed.status = el("span", "ed-status", block >= 0 ? "An empty line starts a new paragraph." : "");
    ed.status.setAttribute("role", "status");
    bar.appendChild(ed.status);
    node.appendChild(box);
    node.appendChild(bar);
    line.hidden = true;
    line.parentNode.insertBefore(node, line);
    function grow() { box.style.height = "auto"; box.style.height = box.scrollHeight + 2 + "px"; }
    box.addEventListener("input", grow);
    box.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); saveLine(edText()); }
    });
    pushCloser(cancelEdit);
    grow();
    box.focus({ preventScroll: true });
    box.setSelectionRange(box.value.length, box.value.length);
    node.scrollIntoView({ block: "nearest" });
  }
  /* Going to another line saves the open one, then opens the one that was clicked. */
  function goToLine(line) {
    if (!ed) { openEditor(line); return; }
    var scene = line.getAttribute("data-s"), src = line.getAttribute("data-src");
    if (!edDirty()) { closeEditor(); openEditor(line); return; }
    saveLine(edText()).then(function (ok) {
      if (!ok) return;
      var again = $$(".blk", stage || $("main")).filter(function (b) { return b.getAttribute("data-s") === scene && b.getAttribute("data-src") === src; })[0];
      if (again) openEditor(again);
    });
  }
  doc.addEventListener("click", function (e) {
    if (!e.target.closest) return;
    if (e.target.closest("[data-edit-mode]")) {
      if (!ed) setEditing(!editing);
      else saveLine(edText()).then(function (ok) { if (ok) setEditing(false); });
      return;
    }
    var line = editing && e.target.closest(".blk");
    if (line) { e.preventDefault(); goToLine(line); }
  });
  doc.addEventListener("keydown", function (e) {
    if (editing && !ed && e.key === "Enter" && e.target.classList && e.target.classList.contains("blk")) { e.preventDefault(); openEditor(e.target); }
  });
  window.addEventListener("beforeunload", function (e) { if (edDirty()) e.preventDefault(); });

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

  /* ── Lightbox: creative previews on the Desk (links still work without JS) ── */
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
    top.appendChild(eyebrow); top.appendChild(counter);
    var readBar = $(".read-bar");
    if (readBar) $$("button", readBar).forEach(function (b) { top.appendChild(b.cloneNode(true)); });
    /* The original beside the script: the passage this scene retells. */
    var source = $(".source"), beside = el("aside", "stage-source"), shown = -1;
    beside.setAttribute("aria-label", "The original");
    beside.tabIndex = 0;
    function showSource() {
      stage.classList.toggle("split", !!source && original);
      if (!source || shown === idx) return;
      shown = idx;
      beside.innerHTML = source.children[idx] ? source.children[idx].innerHTML : "";
      beside.scrollTop = 0;
    }
    if (source) {
      var ob = el("button", "switch", "Original");
      ob.type = "button";
      ob.setAttribute("role", "switch");
      ob.setAttribute("data-original", "");
      ob.setAttribute("aria-checked", String(original));
      ob.addEventListener("click", function () {
        original = !original;
        remember("dm-original", original ? "on" : "off");
        paintReading();
        showSource();
      });
      top.insertBefore(ob, $("[data-size]", top));
    }
    top.appendChild(close);
    var body = el("div", "stage-body");
    var bar = el("div", "stage-bar");
    var fill = el("i");
    bar.appendChild(fill);
    var hint = el("p", "stage-hint", "← → to move · Esc to exit");
    var cols = el("div", "stage-cols");
    cols.appendChild(body); cols.appendChild(beside);
    stage.appendChild(top); stage.appendChild(cols); stage.appendChild(bar); stage.appendChild(hint);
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
      showSource();
      fill.style.width = (((idx + 1) / slides.length) * 100) + "%";
    }
    /* After an edit: the same scene, at the same place, with the new words. */
    stageSync = function () {
      var at = body.scrollTop;
      slides = $$("[data-slide]", root);
      render();
      body.scrollTop = at;
    };
    function go(d) {
      if (ed) return;
      var n = Math.max(0, Math.min(slides.length - 1, idx + d));
      if (n !== idx) { idx = n; render(); }
    }
    stageKey = function (e) {
      if (ed || isTyping(e.target)) return;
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
    if (ed) { cancelEdit(); if (ed) return; }
    stageSync = null;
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

  /* ── Desk, Work and books: live pulse. Counts are checked every 30 s while visible and the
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

  /* The Team page follows the work by itself. */
  function initTeam() {
    if (!doc.body.classList.contains("at-work")) return;
    setInterval(function () { if (!doc.hidden) location.reload(); }, 15000);
  }

  function init() {
    initTeam();
    initDark();
    initReading();
    initReady();
    openTarget();
    initLibrary();
    initPulse();
  }
  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", init);
  else init();
})();
