/**
 * The channel's book workspace: choose a book, then read what the team made
 * for it and approve it or ask for a change. One book, one step waiting.
 * These are the dashboard's only buttons that save anything. They write a
 * decision and nothing else: no job, no AI, no publishing.
 */
import { env } from "../config.js";
import { originalOf, passagesOf, sectionState, type Decision, type SectionState, type Show, type ShowEntry } from "../show/store.js";
import type { Pack } from "../pack/store.js";
import { crumb, layout, readBar } from "./html.js";
import { esc } from "./labels.js";
import { markdown } from "./markdown.js";
import { chapterHtml } from "./reader.js";
import { nextPart } from "./ready.js";

export const TABS = [
  ["why", "Why this book"],
  ["inspiration", "Inspiration"],
  ["book", "Whole book"],
  ["plan", "Plan"],
  ["script", "Script"],
  ["launch", "Channel"],
] as const;
export type Tab = (typeof TABS)[number][0];
export const isTab = (s: string): s is Tab => TABS.some(([id]) => id === s);

export interface ShowCtx {
  ws: string;
  show: Show;
  scripts: Map<number, Pack>;
  decisions: Decision[];
  chosen: boolean;
  token: string;
}

const isMy = (s: string): boolean => /[\u1000-\u109F]/.test(s);
const my = (s: string): string => (isMy(s) ? ' lang="my"' : "");
const day = (at: string): string => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
const pic = (c: Pick<ShowCtx, "ws">, id: string, file: string): string => `/assets/${encodeURIComponent(c.ws)}/shows/${id}/${file}`;
const stateOf = (c: ShowCtx, section: string): SectionState => sectionState(c.show, c.scripts, c.decisions, section);
const list = (items: string[]): string => `<ul>${items.map((x) => `<li${my(x)}>${esc(x)}</li>`).join("")}</ul>`;

const STATE = { none: "Not started", yours: "Your turn", approved: "Approved by you", asked: "Change asked" } as const;
const mark = (s: SectionState): string => `<span class="st st-${s.is}">${STATE[s.is]}</span>`;

/** The one step that waits, in the order a book goes to the channel. */
export function nextStep(c: ShowCtx): { line: string; label?: string; href?: string } {
  const at = (tab: string): string => `/shows/${c.show.id}/${tab}`;
  if (c.show.hold) return { line: c.show.hold, label: "See the rights", href: `${at("launch")}#rights` };
  if (!c.show.plan) return { line: "The team has not made the plan yet." };
  const plan = stateOf(c, "plan");
  if (plan.is === "yours") return { line: plan.after ? "The plan changed. Read it again." : "Read the plan, then approve it or ask for a change.", label: "Read the plan", href: at("plan") };
  if (plan.is === "asked") return { line: "You asked for a change to the plan. Claude Code does it next.", label: "See your note", href: at("plan") };
  for (const [i, p] of c.show.plan.parts.entries()) {
    const s = stateOf(c, `script-${i + 1}`);
    if (s.is === "none") return { line: env.TEAM_WRITES === "yes" ? `The team writes part ${i + 1} next: ${p.title}.` : `Part ${i + 1} is next: ${p.title}. Ask for it in Claude Code.`, label: "Open Team", href: "/team" };
    if (s.is === "yours") return { line: `Part ${i + 1} is written: ${p.title}.`, label: `Read part ${i + 1}`, href: `/work/pack/${c.scripts.get(i + 1)!.id}` };
    if (s.is === "asked") return { line: `You asked for a change to part ${i + 1}. ${env.TEAM_WRITES === "yes" ? "The team" : "Claude Code"} does it next.`, label: "See your note", href: `/work/pack/${c.scripts.get(i + 1)!.id}` };
  }
  const launch = stateOf(c, "launch");
  if (launch.is === "none") return { line: "The titles and descriptions are next. Ask for them in Claude Code." };
  if (launch.is !== "approved") return { line: "Read what goes on the channel with it.", label: "Open Channel", href: at("launch") };
  if (stateOf(c, "rights").is !== "approved") return { line: "You approved everything. Check the rights, then record.", label: "See the rights", href: `${at("launch")}#rights` };
  const part = nextPart(c);
  return part ? { line: `Record part ${part}, then add it. The rest is prepared for you.`, label: "Ready to post", href: "/ready" } : { line: "Every part is on the channel." };
}

const hidden = (c: ShowCtx, section: string, print: string): string =>
  `<input type="hidden" name="token" value="${esc(c.token)}"><input type="hidden" name="section" value="${esc(section)}"><input type="hidden" name="print" value="${esc(print)}">`;

/** Approve, or ask for a change, for exactly the text on this page. */
export function reviewBar(c: ShowCtx, section: string, what: string, approvable = true): string {
  const s = stateOf(c, section);
  if (s.is === "none") return "";
  const last = s.is === "yours" ? s.after : s.by;
  const said =
    s.is === "approved"
      ? `<p><strong>You approved ${what}</strong> on ${day(s.by.at)}.</p>`
      : s.is === "asked"
        ? `<p><strong>You asked for a change</strong> on ${day(s.by.at)}. The <a href="/team">team</a> does it next.</p>`
        : last
          ? `<p><strong>This changed after your ${last.action === "approve" ? "approval" : "note"}</strong> of ${day(last.at)}.</p>`
          : "";
  // Every note on the same version, so adding one never hides the one before.
  const note = c.decisions
    .filter((d) => last?.action === "change" && d.show === c.show.id && d.section === section && d.action === "change" && d.print === last.print)
    .map((d) => `<blockquote${my(d.note)}>${esc(d.note)}</blockquote>`)
    .join("");
  const action = `/shows/${esc(c.show.id)}/decide`;
  const held = approvable && c.show.hold ? `<p><strong>You can approve this later.</strong> ${esc(c.show.hold)}</p>` : "";
  return `<div class="decide" id="decide">${held}${said}${note}
    <div class="act">${
      approvable && s.is !== "approved" && !c.show.hold
        ? `<form method="post" action="${action}">${hidden(c, section, s.print)}<button class="btn" name="action" value="approve">Approve ${what}</button></form>`
        : ""
    }<details><summary>${s.is === "asked" ? "Add to your note" : "Ask for a change"}</summary>
      <form method="post" action="${action}">${hidden(c, section, s.print)}
        <label for="note">What should be different?</label>
        <textarea id="note" name="note" rows="4" maxlength="2000" required></textarea>
        <button class="btn" name="action" value="change">Save the note</button>
      </form></details></div></div>`;
}

const chooseButton = (c: Pick<ShowCtx, "token">, id: string, label = "Choose this book"): string =>
  `<form method="post" action="/shows/${esc(id)}/decide"><input type="hidden" name="token" value="${esc(c.token)}"><button class="btn" name="action" value="choose">${label}</button></form>`;

const cover = (c: Pick<ShowCtx, "ws">, s: Show): string =>
  s.cover
    ? `<img src="${pic(c, s.id, s.cover)}" alt="" width="1280" height="720">`
    : `<span class="blank-cover"${my(s.titleMy || s.title)}>${esc(s.titleMy || s.title)}</span>`;

const titleBlock = (s: Show): string =>
  `<h1>${esc(s.title)}</h1><p class="kick">${s.titleMy ? `<span lang="my">${esc(s.titleMy)}</span> · ` : ""}${esc(s.author)} · ${esc(s.length)}</p>`;

/** The bar holds what is used every week. The rest opens from the plan. */
const BAR: Tab[] = ["book", "plan", "launch"];
const UNDER: Partial<Record<Tab, Tab | "">> = { why: "plan", inspiration: "plan", script: "" };

/** A book can have a test script before it has a plan. */
const hasTab = (c: ShowCtx, id: Tab): boolean => (id === "script" ? Boolean(c.show.plan) || c.scripts.size > 0 : Boolean(c.show[id]));

function tabs(c: ShowCtx, on: Tab | ""): string {
  const link = (href: string, label: string, active: boolean): string => `<a href="${href}"${active ? ' aria-current="page"' : ""}>${label}</a>`;
  on = on ? (UNDER[on] ?? on) : on;
  return `<div class="tabs" role="navigation" aria-label="This book">${link(c.chosen ? "/" : `/shows/${c.show.id}`, "Overview", on === "")}${TABS.filter(([id]) => hasTab(c, id) && (BAR.includes(id) || (id === "script" && !c.show.plan) || (!c.show.plan && id in UNDER)))
    .map(([id, label]) => link(`/shows/${c.show.id}/${id}`, label, on === id))
    .join("")}</div>`;
}

/** The book at a glance: what waits for you, and its parts. */
export function overviewPage(c: ShowCtx): string {
  const { show } = c;
  const next = nextStep(c);
  const turn = c.chosen
    ? `<p class="next">${esc(next.line)}</p>${next.href ? `<div class="act"><a class="btn" href="${next.href}">${next.label}</a></div>` : ""}`
    : `<p class="next">${esc(show.why.verdict)}</p>${show.hold ? `<p class="hint">${esc(show.hold)}</p>` : ""}<div class="act">${chooseButton(c, show.id)}</div>`;
  const parts = show.plan?.parts ?? [];
  return layout(
    show.title,
    `${tabs(c, "")}
     <section class="hero"><div class="shot">${cover(c, show)}</div><div>${titleBlock(show)}<p class="lead">${esc(show.pitch)}</p>${turn}</div></section>
     ${
       parts.length
         ? `<section><h2>The parts</h2><ol class="parts">${parts
             .map((p, i) => {
               const s = stateOf(c, `script-${i + 1}`);
               const pack = c.scripts.get(i + 1);
               return `<li><a href="${pack ? `/work/pack/${pack.id}` : `/shows/${show.id}/plan#part-${i + 1}`}">${p.art ? `<img src="${pic(c, show.id, p.art)}" alt="" width="1280" height="720" loading="lazy">` : ""}
                 <h3>${i + 1}. ${esc(p.title)}</h3></a><p>${s.is === "none" ? "Not written" : mark(s)}</p></li>`;
             })
             .join("")}</ol></section>`
         : ""
     }`,
    c.chosen ? "/" : "/shows"
  );
}

const partLink = (c: ShowCtx, n?: number): string => (n ? `<a href="/shows/${c.show.id}/plan#part-${n}">Part ${n}</a>` : "");

function whyTab(c: ShowCtx): string {
  const w = c.show.why;
  return `<p class="big">${esc(w.verdict)}</p>
    <div class="ideas">${w.reasons.map((r) => `<div><h3>${esc(r.title)}</h3><p>${esc(r.text)}</p></div>`).join("")}</div>
    ${w.listener ? `<section><h2>Who it is for</h2><p class="lead">${esc(w.listener)}</p></section>` : ""}
    ${w.careful.length ? `<section><h2>Be careful with</h2>${list(w.careful)}</section>` : ""}
    ${c.chosen ? "" : `<div class="act">${chooseButton(c, c.show.id)}</div>`}`;
}

function inspirationTab(c: ShowCtx): string {
  const x = c.show.inspiration!;
  return `<p class="big">${esc(x.question)}</p>${x.questionMy ? `<p class="my" lang="my">${esc(x.questionMy)}</p>` : ""}
    ${x.today ? `<p class="lead">${esc(x.today)}</p>` : ""}
    <section><h2>Moments people will remember</h2><div class="moments">${x.moments
      .map((m) => {
        const art = m.part ? c.show.plan?.parts[m.part - 1]?.art : undefined;
        return `<div>${art ? `<img src="${pic(c, c.show.id, art)}" alt="" width="1280" height="720" loading="lazy">` : ""}<div><h3>${esc(m.title)}</h3><p>${esc(m.text)}</p>${m.quote ? `<blockquote>“${esc(m.quote)}”</blockquote>` : ""}<p class="hint">${partLink(c, m.part)}</p></div></div>`;
      })
      .join("")}</div></section>
    ${x.voice.length ? `<section><h2>How to say it</h2>${list(x.voice)}</section>` : ""}
    ${reviewBar(c, "inspiration", "this", false)}`;
}

/** The original comes first: this tab is the book itself. The team's short version sits beside each chapter. */
function bookTab(c: ShowCtx): string {
  const b = c.show.book!;
  const original = originalOf(c.ws, c.show);
  const read = (n: number): string => `/shows/${c.show.id}/read/${n}`;
  const words = original?.reduce((n, x) => n + x.words, 0) ?? 0;
  return `${
    original
      ? `<p class="big">The complete original: ${original.length} chapters, ${words.toLocaleString("en-US")} words.</p>${b.source ? `<p class="hint">${esc(b.source)}</p>` : ""}<div class="act"><a class="btn" href="${read(1)}">Read from the beginning</a></div>`
      : `<p class="lead">The original book is not on file here. Below is the team’s short version.</p>${
          b.originalUrl ? `<div class="act"><a class="btn" href="${esc(b.originalUrl)}" target="_blank" rel="noopener noreferrer">Read the original online</a></div>${b.source ? `<p class="hint">${esc(b.source)}</p>` : ""}` : ""
        }`
  }
    <section><h2>${original ? "Chapters" : "The story, step by step"}</h2><ol class="chapters">${b.chapters.map((x, i) => `<li><h3>${original ? `<a href="${read(i + 1)}">${esc(x.title)}</a>` : esc(x.title)}</h3><p>${esc(x.text)}</p></li>`).join("")}</ol></section>
    <section><h2>The story in short</h2><p class="lead">${esc(b.short)}</p>${b.checked ? `<p class="hint">${esc(b.checked)}</p>` : ""}</section>
    ${b.people.length ? `<section><h2>The people</h2><div class="people">${b.people.map((p) => `<div><h3>${esc(p.name)}</h3>${p.my ? `<p lang="my">${esc(p.my)}</p>` : ""}<p>${esc(p.who)}</p></div>`).join("")}</div></section>` : ""}
    ${reviewBar(c, "book", "this", false)}`;
}

const originalText = (text: string): string => chapterHtml(text, []).replace(/_([^_<>]+)_/g, "<em>$1</em>");

/** What each scene retells, for reading beside the script full screen (app.js). */
export function sourceHtml(c: ShowCtx, pack: Pack): string {
  try {
    const scenes = passagesOf(c.ws, c.show, pack);
    if (!scenes) return "";
    return `<div class="source" hidden>${scenes
      .map((passages) => `<div>${passages
        .map((p) => `<h4>Chapter ${p.chapter} <a href="/shows/${c.show.id}/read/${p.chapter}" target="_blank" rel="noopener">Whole chapter</a></h4>${originalText(p.text)}`)
        .join("") || "<p>Nothing in the book stands behind this scene.</p>"}</div>`)
      .join("")}</div>`;
  } catch (err) {
    // The script itself is fine, so the page stays. The panel says what is wrong.
    const why = `<div><p>The original cannot be shown here: ${esc(err instanceof Error ? err.message : String(err))}.</p></div>`;
    return `<div class="source" hidden>${pack.parts.map(() => why).join("")}</div>`;
  }
}

/** One chapter of the original, word for word. Null = no such chapter. */
export function originalPage(c: ShowCtx, n: number): string | null {
  const all = originalOf(c.ws, c.show);
  const x = all?.[n - 1];
  if (!all || !x) return null;
  const go = (to: number, label: string): string => {
    const o = c.show.book!.chapters[to - 1];
    return o ? `<a href="/shows/${c.show.id}/read/${to}">${label} ${esc(o.title)}</a>` : `<a href="/shows/${c.show.id}/book">All chapters</a>`;
  };
  return layout(
    `${c.show.book!.chapters[n - 1]!.title}: ${c.show.title}`,
    `${tabs(c, "book")}${readBar()}<p class="kick">Chapter ${n} of ${all.length}, the original text</p><h1 class="original">${esc(x.heading.toLowerCase())}</h1>
     <article class="reader">${originalText(x.text)}</article>
     <nav class="turn" aria-label="Chapters">${go(n - 1, "←")}${go(n + 1, "Next:")}</nav>`,
    c.chosen ? "/" : "/shows"
  );
}

function planTab(c: ShowCtx): string {
  const p = c.show.plan!;
  // A total that leaves some parts out would mislead, so it needs every part measured.
  const total = p.parts.every((x) => x.minutes) ? p.parts.reduce((n, x) => n + x.minutes!, 0) : 0;
  return `<p class="big">${p.parts.length} parts, ${total ? `about ${total} minutes` : "not measured yet"}.</p>${p.rule ? `<p class="lead">${esc(p.rule)}</p>` : ""}
    <div class="planned">${p.parts
      .map(
        (x, i) => `<section id="part-${i + 1}">${x.art ? `<img src="${pic(c, c.show.id, x.art)}" alt="" width="1280" height="720" loading="lazy">` : ""}
        <div><h2>${i + 1}. ${esc(x.title)}</h2><p class="kick">${[
          x.titleMy ? `<span lang="my">${esc(x.titleMy)}</span>` : "",
          x.minutes ? `about ${x.minutes} minutes` : "",
          x.chapters.length ? `chapter${x.chapters.length > 1 ? "s" : ""} ${x.chapters.join(", ")}` : "",
        ]
          .filter(Boolean)
          .join(" · ")}</p>
        <dl><dt>Opens</dt><dd>${esc(x.opens)}</dd>${x.tells.length ? `<dt>Tells</dt><dd>${list(x.tells)}</dd>` : ""}<dt>Stops on</dt><dd>${esc(x.stops)}</dd></dl></div></section>`
      )
      .join("")}</div>
    ${p.openingMy ? `<section><h2>How it will sound</h2><p class="hint">The first lines of part 1, as a taste.</p><p class="sound" lang="my">${esc(p.openingMy)}</p></section>` : ""}
    ${reviewBar(c, "plan", "the plan")}`;
}

function scriptTab(c: ShowCtx): string {
  const parts = c.show.plan?.parts;
  const planOk = stateOf(c, "plan").is === "approved";
  const rows: Array<{ n: number; title: string; minutes?: number }> = parts
    ? parts.map((p, i) => ({ n: i + 1, title: p.title, minutes: p.minutes }))
    : [...c.scripts].sort(([a], [b]) => a - b).map(([n, p]) => ({ n, title: p.title }));
  return `<p class="big">${parts ? `${c.scripts.size} of ${parts.length} parts written.` : "Written before the plan, as a test."}</p>${
    !parts || planOk || c.scripts.size ? "" : `<p class="lead">The team starts part 1 after you approve <a href="/shows/${c.show.id}/plan">the plan</a>.</p>`
  }
    <div class="rows">${rows
      .map(({ n, title, minutes }) => {
        const pack = c.scripts.get(n);
        return `<div class="row"><div><h3${my(title)}>${n}. ${pack ? `<a href="/work/pack/${pack.id}">${esc(title)}</a>` : esc(title)}</h3>${minutes ? `<p>About ${minutes} minutes</p>` : ""}</div><div class="side">${mark(stateOf(c, `script-${n}`))}</div></div>`;
      })
      .join("")}</div>`;
}

/** The presenter says it, dm never does. A changed list has to be checked again. */
function rightsBar(c: ShowCtx): string {
  const s = stateOf(c, "rights");
  if (s.is === "none") return "";
  if (s.is === "approved") return `<p class="st st-approved">You said you checked these on ${day(s.by.at)}.</p>`;
  return c.show.hold ? "" : `<form class="act" method="post" action="/shows/${esc(c.show.id)}/decide">${hidden(c, "rights", s.print)}<button class="btn" name="action" value="approve">I have checked all of these</button></form>`;
}

function launchTab(c: ShowCtx): string {
  const l = c.show.launch!;
  return `<section class="hero"><div class="shot">${cover(c, c.show)}</div><div><h2>Titles to choose from</h2>${list(l.titles)}</div></section>
    ${l.descriptionMy ? `<section><h2>Description</h2><p class="sound"${my(l.descriptionMy)}>${esc(l.descriptionMy)}</p>${l.askMy ? `<h3>Question for the comments</h3><p class="my"${my(l.askMy)}>${esc(l.askMy)}</p>` : ""}</section>` : ""}
    <section><h2>When to put it out</h2>${list(l.order)}</section>
    ${l.clips.length ? `<section><h2>Short clips</h2><div class="ideas">${l.clips.map((x) => `<div><h3>${esc(x.title)}</h3><p>${esc(x.text)}</p><p class="hint">${partLink(c, x.part)}</p></div>`).join("")}</div></section>` : ""}
    ${l.rights.length ? `<section id="rights"><h2>Rights to check before publishing</h2><p class="hint">dm has not checked these. Ask Legal if you are unsure.</p>${list(l.rights)}${rightsBar(c)}</section>` : ""}
    ${reviewBar(c, "launch", "this")}`;
}

/** Beside the plan: what it was made from. */
function also(c: ShowCtx, tab: Tab): string {
  const group = (["plan", "why", "inspiration"] as Tab[]).filter((id) => hasTab(c, id));
  if (!c.show.plan || !group.includes(tab)) return "";
  return `<p class="pills">${group.map((id) => (id === tab ? "" : `<a href="/shows/${c.show.id}/${id}">${TABS.find(([x]) => x === id)![1]}</a>`)).join("")}</p>`;
}

export function tabPage(c: ShowCtx, tab: Tab): string | null {
  if (!hasTab(c, tab)) return null;
  const body = { why: whyTab, inspiration: inspirationTab, book: bookTab, plan: planTab, script: scriptTab, launch: launchTab }[tab](c);
  const label = TABS.find(([id]) => id === tab)![1];
  return layout(`${label}: ${c.show.title}`, `${tabs(c, tab)}<p class="kick">${esc(c.show.title)}</p><h1>${label}</h1>${also(c, tab)}<div class="show">${body}</div>`, c.chosen ? "/" : "/shows");
}

/** Every book the team suggests, best first. */
export function choosePage(ws: string, entries: ShowEntry[], chosen: string | null, token: string): string {
  const c = { ws, token };
  return layout(
    "Books",
    `<h1>${chosen ? "Books" : "Choose a book"}</h1>
     <div class="choices">${entries
       .map((e) =>
         "show" in e
           ? `<section><a class="shot" href="/shows/${e.id}" tabindex="-1" aria-hidden="true">${cover(c, e.show)}</a><div><h2><a href="/shows/${e.id}">${esc(e.show.title)}</a></h2><p class="kick">${esc(e.show.author)} · ${esc(e.show.length)}</p>
              <p>${esc(e.show.pitch)}</p><p class="hint">${esc(e.show.hold || e.show.why.verdict)}</p>
              <div class="act">${e.id === chosen ? `<span class="st st-approved">Your book now</span>` : chooseButton(c, e.id)}</div></div></section>`
           : `<section><div><h2>${esc(e.id)}</h2><p class="error">This book cannot be read. show.yaml: ${esc(e.error)}</p></div></section>`
       )
       .join("")}</div>
     <p class="more"><a href="/work">Search results and rights checks</a></p>`,
    "/shows"
  );
}

export const showCrumb = (c: ShowCtx, part: number): string =>
  crumb([c.chosen ? "/" : `/shows/${c.show.id}`, c.show.title], [`/shows/${c.show.id}/script`, `Script, part ${part}`]);
