/**
 * A company's client stories: Home, Stories and Enquiries. The buttons save an
 * answer, a decision or an enquiry, and nothing else: no job, no AI, no publishing.
 */
import { env } from "../config.js";
import {
  ENQUIRY_STATES,
  PIECES,
  addEnquiry,
  addLog,
  answerTo,
  becomes,
  contentOf,
  listStories,
  newAnswers,
  permission,
  pieceState,
  readEnquiries,
  readLog,
  setEnquiry,
  storyHome,
  type Enquiry,
  type LogEntry,
  type PieceId,
  type Story,
} from "../story/store.js";
import { EditRefused, newEdits, readVoice } from "../pack/edits.js";
import { drawPost, isPicture, picturesOf, savePostEdit, type Post } from "../story/posts.js";
import { shortReason } from "../render/renderer.js";
import { readTeam } from "../team/log.js";
import { loadTenant } from "../tenants/loader.js";
import type { Platform } from "../tenants/schemas.js";
import { copyBtn, errorPage, layout, safeLink } from "./html.js";
import { esc } from "./labels.js";
import { comingUp, toRead } from "./plan.js";
import { markdown } from "./markdown.js";

/** Who writes new sentences: the team only when its model is trusted with them. */
const WHO = env.TEAM_WRITES === "yes" ? "The team" : "Claude Code";

export interface StoryCtx {
  ws: string;
  token: string;
}
export type Page = { code: number; html: string };

const LABEL: Record<PieceId, string> = { website: "Website page", offer: "One-page offer", demo: "Demo" };
const USE: Record<PieceId, string> = {
  website: "To put on your website. Copy it into the page yourself.",
  offer: "To send when a company asks.",
  demo: "What to click and say in a meeting.",
};
const platforms = (ws: string): Platform[] => loadTenant(ws).platforms;
const platformOf = (ws: string, id: string): Platform | undefined => platforms(ws).find((p) => p.id === id);
export const nameOf = (ws: string, id: string): string => platformOf(ws, id)?.name ?? LABEL[id as PieceId];
/** The same name inside a sentence. */
const called = (ws: string, id: string): string => (platformOf(ws, id) ? `${nameOf(ws, id)} post` : LABEL[id as PieceId].toLowerCase());
const STATE = { none: "Not written", yours: "Your turn", approved: "Approved by you", asked: "Change asked" } as const;
const ENQUIRY: Record<Enquiry["state"], string> = { new: "New", talking: "Talking", won: "Won", lost: "Did not work out" };

export const my = (s: string): string => (/[\u1000-\u109F]/.test(s) ? ' lang="my"' : "");
export const day = (at: string): string => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
export const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
export const token = (c: StoryCtx): string => `<input type="hidden" name="token" value="${esc(c.token)}">`;
/** What Copy gives: the words, without the marks that make headings and bold. */
export const plain = (text: string): string => text.trim().replace(/^#{2,4} /gm, "").replace(/\*\*([^*]+)\*\*/g, "$1");
const pic = (c: StoryCtx, s: Story, p: NonNullable<Story["picture"]>): string =>
  `<img src="/assets/${encodeURIComponent(c.ws)}/stories/${s.id}/${p.file}" alt="${esc(p.alt)}">${p.note ? `<p class="hint">${esc(p.note)}</p>` : ""}`;

interface Step {
  line: string;
  label?: string;
  href?: string;
  /** The operator can act on it now. */
  yours: boolean;
}

/** The one step that waits for this story. */
export function nextStep(ws: string, s: Story, log: LogEntry[]): Step {
  const at = `/stories/${s.id}`;
  const ask = (line: string, label = "", href = ""): Step => ({ line, ...(label ? { label, href } : {}), yours: false });
  const open = s.questions.filter((q) => !answerTo(log, s.id, q.id)).length;
  if (open) return { line: `Answer ${count(open, "short question")}.`, label: "Answer the questions", href: `${at}#questions`, yours: true };
  if (permission(s, log) === "no") return { line: "You said you may not show this yet. Change that answer when you may.", label: "See your answers", href: `/stories/${s.gate.id}#questions`, yours: false };
  if (s.needs) return { line: s.needs, yours: true };
  if (newAnswers(s, log).length) return ask(`Your answers are saved. ${WHO} writes them into the posts next.`, "Open Team", "/team");
  for (const id of becomes(ws, s)) {
    const name = called(ws, id);
    const st = pieceState(s, log, id);
    if (st.is === "none") return ask(`${WHO} writes the ${name} next.`, "Open Team", "/team");
    if (st.is === "yours") return { line: `${st.after ? "This changed. Read it again" : "Read it, then approve it or change it"}: ${name}.`, label: `Read the ${name}`, href: `${at}/${id}`, yours: true };
    if (st.is === "asked") return ask(`You asked for a change to the ${name}. ${WHO} does it next.`, "See your note", `${at}/${id}`);
    if (s.posts[id] && !st.posted) return { line: `The ${name} is approved. Post it yourself, then say so here.`, label: `Open the ${name}`, href: `${at}/${id}`, yours: true };
  }
  return ask("Everything is approved. Write down who gets in touch.", "Open Enquiries", "/enquiries");
}

const act = (n: Step): string => (n.href ? `<div class="act"><a class="btn" href="${n.href}">${esc(n.label!)}</a></div>` : "");
export const stories = (ws: string): Story[] => listStories(ws).flatMap((e) => ("story" in e ? [e.story] : []));

function cards(c: StoryCtx, log: LogEntry[], enquiries: Enquiry[]): string {
  return `<div class="ideas">${listStories(c.ws)
    .filter((e) => !("story" in e && e.story.of))
    .map((e) => {
      if (!("story" in e)) return `<div><h3>${esc(e.id)}</h3><p class="error">This story cannot be read. ${esc(e.error)}</p></div>`;
      const s = e.story;
      const n = nextStep(c.ws, s, log);
      const came = enquiries.filter((q) => q.story === s.id).length;
      const out = Object.keys(s.posts).filter((id) => "posted" in pieceState(s, log, id) && (pieceState(s, log, id) as { posted?: LogEntry }).posted);
      const posted = out.length ? `<p>Posted on ${out.map((id) => esc(nameOf(c.ws, id))).join(", ")}. ${count(came, "enquiry", "enquiries")}.</p>` : came ? `<p>${count(came, "enquiry", "enquiries")}.</p>` : "";
      return `<div><h3><a href="/stories/${s.id}">${esc(s.title)}</a></h3><p>${esc(s.who)}</p>${posted}<p class="st${n.yours ? " st-yours" : ""}">${esc(n.line)}</p></div>`;
    })
    .join("")}</div>`;
}

export const stateOf = (st: ReturnType<typeof pieceState>): string =>
  `<span class="st st-${st.is}">${"posted" in st && st.posted ? `You posted it ${day(st.posted.at)}` : STATE[st.is]}</span>`;
export const shot = (c: StoryCtx, s: Story, file: string): string => `/assets/${encodeURIComponent(c.ws)}/stories/${s.id}/posts/${file}`;

/** Every platform's post at a glance: its first picture, its feel, where it stands. */
function gallery(c: StoryCtx, s: Story, log: LogEntry[]): string {
  return `<div class="posts">${platforms(c.ws)
    .filter((p) => !s.of || s.for.includes(p.id))
    .map((p) => {
      const post = s.posts[p.id];
      const first = post && picturesOf(c.ws, s.id, p, post)[0];
      const image = first?.exists ? `<img src="${shot(c, s, first.file)}" alt="${esc(first.alt)}">` : `<span>${post ? "Picture not drawn yet" : "Not written yet"}</span>`;
      const inner = `<div class="thumb">${image}</div><h3>${esc(p.name)}</h3>`;
      return `<div>${post ? `<a href="/stories/${s.id}/${p.id}">${inner}</a>` : inner}<p>${stateOf(pieceState(s, log, p.id))}</p></div>`;
    })
    .join("")}</div>`;
}

/** Everything that waits for the operator besides reading, one line each. */
function alsoWaiting(c: StoryCtx, log: LogEntry[]): string {
  const row = (href: string, title: string, what: string): string => `<a class="row" href="${href}"><div><h3>${esc(title)}</h3></div><div class="side"><p class="st st-yours">${esc(what)}</p></div></a>`;
  const every = stories(c.ws);
  const post = every.flatMap((s) => Object.keys(s.posts).map((id) => pieceState(s, log, id))).filter((st) => st.is === "approved" && !st.posted).length;
  const asks = every.flatMap((s) => {
    const open = s.questions.filter((q) => !answerTo(log, s.id, q.id)).length;
    return open ? [row(`/stories/${s.id}#questions`, s.title, `Answer ${count(open, "short question")}`)] : [];
  });
  const broken = listStories(c.ws).flatMap((e) => ("error" in e ? [`<p class="error">${esc(e.id)}: This story cannot be read. ${esc(e.error)}</p>`] : []));
  const going = readEnquiries(c.ws).filter((e) => e.state === "new" || e.state === "talking").length;
  const rows = [
    ...broken,
    ...(post ? [row("/ready", "Ready to post", `${count(post, "approved post")}`)] : []),
    ...(going ? [row("/enquiries", "Enquiries", `${going} still open`)] : []),
    ...asks,
    ...storyHome(c.ws).first.map((f) => `<details class="row-more"><summary>${esc(f.title)}</summary><p>${esc(f.text)}</p></details>`),
  ];
  return rows.length ? `<section><h2>Also waiting for you</h2><div class="rows">${rows.join("")}</div></section>` : "";
}

/** The goal, the next post to read, what else waits, and what goes out next. */
export function storyHomePage(c: StoryCtx): string {
  const home = storyHome(c.ws);
  const log = readLog(c.ws);
  const every = stories(c.ws);
  const all = every.filter((x) => !x.of);
  const queue = toRead(c.ws);
  const first = queue[0];
  const read = first && every.find((s) => s.id === first.story);
  const s = read ?? all.find((x) => nextStep(c.ws, x, log).yours) ?? all[0];
  const n = s && nextStep(c.ws, s, log);
  const p = first && platformOf(c.ws, first.on);
  const drawn = read && p && read.posts[p.id] ? picturesOf(c.ws, read.id, p, read.posts[p.id]!)[0] : undefined;
  const picture = read && drawn?.exists ? `<a href="/stories/${read.id}/${first!.on}"><img src="${shot(c, read, drawn.file)}" alt="${esc(drawn.alt)}"></a>` : s?.picture ? pic(c, s, s.picture) : "";
  const todo =
    first && read
      ? `<p class="next">${count(queue.length, "post")} to read</p><p>${esc(nameOf(c.ws, first.on))}: ${esc(read.title)}</p><div class="act"><a class="btn" href="/stories/${read.id}/${first.on}">Start reading</a></div>`
      : s && n
        ? `<p class="next">${esc(n.line)}</p>${act(n)}`
        : "";
  return layout(
    "Home",
    `<section class="hero desk"><div><h1>${esc(home.headline)}</h1>${todo}</div><div class="shot">${picture}</div></section>
     ${alsoWaiting(c, log)}
     ${comingUp(c, every, log)}`,
    "/"
  );
}

export const storiesPage = (c: StoryCtx): string =>
  layout("Projects", `<h1>Your projects</h1>${cards(c, readLog(c.ws), readEnquiries(c.ws))}<p class="more"><a href="/work">Older AI drafts and search results</a></p>`, "/plan");

function questions(c: StoryCtx, s: Story, log: LogEntry[]): string {
  if (!s.questions.length) return "";
  const said = s.questions.map((q) => answerTo(log, s.id, q.id));
  const form = `<form class="ask-form" method="post" action="/stories/${s.id}/answers">${token(c)}${s.questions
    .map((q, i) => {
      const a = said[i]?.note ?? "";
      const why = q.why ? `<p class="hint">${esc(q.why)}</p>` : "";
      if (!q.permission) return `<div><label for="q-${q.id}">${i + 1}. ${esc(q.ask)}</label>${why}<textarea id="q-${q.id}" name="q-${q.id}" rows="2" maxlength="2000"${my(a)}>${esc(a)}</textarea></div>`;
      const radio = (v: string, label: string): string => `<label class="pick"><input type="radio" name="q-${q.id}" value="${v}"${a === v ? " checked" : ""}> ${label}</label>`;
      return `<fieldset><legend>${i + 1}. ${esc(q.ask)}</legend>${why}${radio("yes", "Yes")}${radio("no", "No, or not yet")}</fieldset>`;
    })
    .join("")}<button class="btn">Save my answers</button><p class="hint">Leave out what you do not know. Do not write customer names or private figures.</p></form>`;
  const open = said.filter((a) => !a).length;
  if (open) return `<section class="decide" id="questions"><h2>Your answers</h2>${form}</section>`;
  return `<section class="decide" id="questions"><h2>Your answers</h2><dl class="kv">${s.questions
    .map((q, i) => `<dt>${esc(q.ask)}</dt><dd${my(said[i]!.note)}>${esc(q.permission ? (said[i]!.note === "yes" ? "Yes" : "No, or not yet") : said[i]!.note)}</dd>`)
    .join("")}</dl><details><summary>Change my answers</summary>${form}</details></section>`;
}

function tabs(ws: string, s: Story, on: string, log: LogEntry[]): string {
  const link = (href: string, label: string, active: boolean, waits = false): string =>
    `<a href="${href}"${active ? ' aria-current="page"' : ""}>${esc(label)}${waits ? '<i class="dot" title="Waits for you"></i>' : ""}</a>`;
  const has = becomes(ws, s).filter((id) => contentOf(s, id));
  return has.length ? `<div class="tabs" role="navigation" aria-label="This project">${link(`/stories/${s.id}`, "Overview", !on)}${has.map((id) => link(`/stories/${s.id}/${id}`, nameOf(ws, id), on === id, pieceState(s, log, id).is === "yours")).join("")}</div>` : "";
}

const list = (items: string[], links: string[] = []): string => `<ul>${items.map((x, i) => `<li>${links[i] ? `<a href="${links[i]}">${esc(x)}</a>` : esc(x)}</li>`).join("")}</ul>`;

function overview(c: StoryCtx, s: Story, log: LogEntry[]): string {
  const n = nextStep(c.ws, s, log);
  const more = stories(c.ws).filter((x) => x.of === s.id);
  return `<section class="hero"><div><h1>${esc(s.title)}</h1><p class="lead">${esc(s.line)}</p><p class="next">${esc(n.line)}</p>${act(n)}</div>${s.picture ? `<div class="shot">${pic(c, s, s.picture)}</div>` : ""}</section>
    ${Object.keys(s.posts).length ? `<section><h2>Posts</h2>${gallery(c, s, log)}</section>` : ""}
    ${
      PIECES.some((id) => s[id])
        ? `<section><h2>For the website and the meeting</h2><div class="rows">${PIECES.map(
            (id) => `<div class="row"><div><h3>${s[id] ? `<a href="/stories/${s.id}/${id}">${LABEL[id]}</a>` : LABEL[id]}</h3><p>${USE[id]}</p></div><div class="side">${stateOf(pieceState(s, log, id))}</div></div>`
          ).join("")}</div></section>`
        : ""
    }
    ${questions(c, s, log)}
    ${more.length ? `<section><h2>More about this project</h2>${list(more.map((x) => x.title), more.map((x) => `/stories/${x.id}`))}</section>` : ""}
    ${s.can.length || s.cannot.length ? `<details class="facts"><summary>What the posts may and may not say</summary><div class="two"><div><h3>May say</h3>${list(s.can)}</div>${s.cannot.length ? `<div><h3>Not yet</h3>${list(s.cannot)}</div>` : ""}</div>${s.why ? `<p class="hint">Why this one: ${esc(s.why)}</p>` : ""}</details>` : ""}`;
}

/** The post as it will look, in the order the platform shows it. Lines are edited in place by app.js. */
function postBody(c: StoryCtx, s: Story, p: Platform, post: Post): string {
  const drawn = picturesOf(c.ws, s.id, p, post);
  const texts = post.parts.filter((x) => !isPicture(x.title));
  const brand = loadTenant(c.ws).brand.name;
  let n = 0;
  const lines = (part: Post["parts"][number], scene: number, tools: string): string =>
    `<div data-tools="${tools}"${my(part.text)}>${markdown(part.text, (html, source, b) => `<div class="blk" data-s="${scene}" data-b="${b}" data-src="${esc(source)}">${html}</div>`)}</div>`;
  const picture = (part: Post["parts"][number], scene: number): string => {
    const d = drawn[n++]!;
    const which = drawn.length > 1 ? `Picture ${n}` : "The picture";
    return `<figure>${d.exists ? `<img src="${shot(c, s, d.file)}" alt="${esc(d.alt)}" width="${p.size[0]}" height="${p.size[1]}">` : `<div class="undrawn" style="aspect-ratio:${p.size[0]}/${p.size[1]}">Not drawn yet</div>`}
      <figcaption>${d.exists ? `<a href="${shot(c, s, d.file)}" download="${s.id}-${p.id}${drawn.length > 1 ? `-${n}` : ""}.png">Save ${which.toLowerCase()}</a>` : which}<div class="onpic"><p class="hint">Words on it</p>${lines(part, scene, "picture")}</div></figcaption></figure>`;
  };
  // Pictures that follow each other stand in one row, to swipe.
  const html: string[] = [];
  post.parts.forEach((part, i) => {
    if (isPicture(part.title)) {
      const before = i > 0 && isPicture(post.parts[i - 1]!.title);
      html.push(`${before ? "" : '<div class="strip">'}${picture(part, i)}${post.parts[i + 1] && isPicture(post.parts[i + 1]!.title) ? "" : "</div>"}`);
    } else {
      html.push(`<section class="words">${texts.length > 1 ? `<h2>${esc(part.title)}</h2>` : ""}${lines(part, i, "text")}<p class="get">${copyBtn(plain(part.text), texts.length > 1 ? `Copy the ${part.title.toLowerCase()}` : "Copy the text")}</p></section>`);
    }
  });
  const missing = drawn.some((d) => !d.exists);
  return `<article class="reader pack post post-${p.look}${drawn.length > 1 ? " many" : ""}" data-edit="/stories/${s.id}/${p.id}/edit" data-token="${esc(c.token)}">
    ${missing ? `<form class="draw" method="post" action="/stories/${s.id}/${p.id}">${token(c)}<p>A picture does not match its words yet.</p><button class="btn" name="action" value="draw">Draw it</button></form>` : ""}
    <div class="sheet"><p class="from">${esc(brand)}<span>${esc(p.name)}</span></p>${html.join("")}</div></article>`;
}

/** What the team follows for this platform. Folded: it is for the team first. */
function howWritten(c: StoryCtx, p: Platform): string {
  const voice = readVoice(c.ws, p.id);
  const waiting = newEdits(c.ws, p.id).length;
  const learned = voice ? markdown(voice.text) : waiting ? "" : "<p>Nothing learned from you yet. Switch Edit on and change a line.</p>";
  return `<details><summary>How the team writes for ${esc(p.name)}</summary><h3>${esc(p.feel)}</h3><ul>${p.rules.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
    <h3>Learned from your edits</h3>${learned}${waiting ? `<p>${count(waiting, "edit")} of yours not learned yet. The team learns first, then writes.</p>` : ""}</details>`;
}

/** The team wrote what stands here now: its last work on it is newer than any decision. */
function byTeam(ws: string, href: string, log: LogEntry[], story: string, on: string): boolean {
  const made = readTeam(ws).filter((d) => d.result === "done" && d.href === href).at(-1);
  return Boolean(made && !log.some((e) => e.story === story && e.on === on && e.at > made.at));
}

function pieceBody(c: StoryCtx, s: Story, log: LogEntry[], id: string): string {
  const platform = platformOf(c.ws, id);
  const post = s.posts[id];
  const st = pieceState(s, log, id);
  if (st.is === "none") return "";
  const last = st.is === "yours" ? st.after : st.by;
  const may = permission(s, log);
  const hidden = `${token(c)}<input type="hidden" name="print" value="${st.print}">`;
  const button = (action: string, label: string): string => `<form method="post" action="/stories/${s.id}/${id}">${hidden}<button class="btn" name="action" value="${action}">${label}</button></form>`;
  const posted = "posted" in st ? st.posted : undefined;
  const said =
    st.is === "approved"
      ? `<p><strong>You approved this</strong> on ${day(st.by.at)}.${posted ? ` ${posted.note ? `dm posted it on ${day(posted.at)}. ${safeLink(posted.note, "See it on your Page")}` : `You said you posted it on ${day(posted.at)}.`}` : platform ? ` It waits in <a href="/ready">Ready to post</a>.` : ""}</p>`
      : st.is === "asked"
        ? `<p><strong>You asked for a change</strong> on ${day(st.by.at)}. The <a href="/team">team</a> does it next.</p>`
        : last
          ? `<p><strong>This changed after your ${last.action === "approve" ? "approval" : "note"}</strong> of ${day(last.at)}.</p>`
          : "";
  const notes = log
    .filter((e) => last?.action === "change" && e.story === s.id && e.on === id && e.action === "change" && e.print === last.print)
    .map((e) => `<blockquote${my(e.note)}>${esc(e.note)}</blockquote>`)
    .join("");
  const held =
    may === "yes" || st.is === "approved" ? "" : `<p><strong>You can approve this later.</strong> ${may === "no" ? "You said you may not show this project yet." : "First say whether you may show this project."} <a href="/stories/${s.gate.id}#questions">Go to the question</a></p>`;
  // The ones after this first, then back to the start.
  const every = toRead(c.ws);
  const here = every.findIndex((x) => x.story === s.id && x.on === id);
  const queue = [...every.slice(here + 1), ...every.slice(0, Math.max(0, here))];
  const skip = queue[0] ? `<p class="skip">${count(queue.length, "more post")} to read. <a href="/stories/${queue[0].story}/${queue[0].on}">${st.is === "yours" ? "Skip this one" : "Read the next"}</a></p>` : "";
  const fill = post?.ask.length ? `<h2>Only you can fill in</h2><ul>${post.ask.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "";
  return `<div class="with-side">${platform && post ? postBody(c, s, platform, post) : textHead(c, s, id as PieceId)}
    <aside class="beside"><div class="decide" id="decide">${st.is === "yours" && byTeam(c.ws, `/stories/${s.id}/${id}`, log, s.id, id) ? `<p class="hint">${env.TEAM_WRITES === "yes" ? "Written by the team’s small model. Code checked its numbers, names and form. Whether each sentence is true, only you can say." : "Cut by the team, as you asked. No word was added. Check that it still reads well."}</p>` : ""}${held}${said}${notes}<div class="act">${st.is !== "approved" && may === "yes" ? button("approve", "Approve this") : ""}${st.is === "approved" && post && !posted && may === "yes" ? button("posted", "I posted it") : ""}
      <details><summary>${st.is === "asked" ? "Add to your note" : "Ask for a change"}</summary><form method="post" action="/stories/${s.id}/${id}">${hidden}<label for="note">What should be different?</label><textarea id="note" name="note" rows="4" maxlength="2000" required></textarea><button class="btn" name="action" value="change">Save the note</button></form></details></div>${skip}</div>${fill}${platform ? howWritten(c, platform) : ""}</aside></div>`;
}

const EDIT_BAR = `<div class="read-bar" hidden><button type="button" class="switch" role="switch" aria-checked="false" data-edit-mode>Edit</button></div>`;

function textHead(c: StoryCtx, s: Story, id: PieceId): string {
  const p = s[id]!;
  return `<div><p class="lead">${USE[id]}</p><div class="copytext"${my(p.text)}>${markdown(p.text)}</div>${p.picture ? `<div class="shot">${pic(c, s, p.picture)}</div>` : ""}
    <p class="act">${copyBtn(plain(p.text), "Copy the text")}${p.picture ? `<a href="/assets/${encodeURIComponent(c.ws)}/stories/${s.id}/${p.picture.file}" download>Save the picture</a>` : ""}</p></div>`;
}

export const missing = (): Page => ({ code: 404, html: errorPage(404, "Story not found", "There is no story at this address in this workspace.", "/plan", "Back to the plan") });

/** A story, or one of the things it became. */
export function storyPage(c: StoryCtx, id: string, piece = ""): Page {
  const e = listStories(c.ws).find((x) => x.id === id);
  if (!e) return missing();
  if (!("story" in e)) return { code: 500, html: errorPage(500, "This story cannot be read", `${id}: ${e.error}`, "/plan", "Back to the plan") };
  const s = e.story;
  if (piece && !contentOf(s, piece)) return missing();
  const on = piece;
  const log = readLog(c.ws);
  return { code: 200, html: layout(on ? `${nameOf(c.ws, on)}: ${s.title}` : s.title, `${on ? `<h1 class="small">${esc(s.title)}</h1>` : ""}${tabs(c.ws, s, on, log)}${s.posts[on] ? EDIT_BAR : ""}${on ? pieceBody(c, s, log, on) : overview(c, s, log)}`, "/plan") };
}

export function enquiriesPage(c: StoryCtx): string {
  const all = readEnquiries(c.ws).reverse();
  const names = new Map(stories(c.ws).map((s) => [s.id, s.title]));
  const from = (id: string): string => (id ? names.get(id) ?? id : "Not from a story");
  return layout(
    "Enquiries",
    `<h1>Enquiries</h1><p class="lead">Who got in touch, and which post brought them.</p>
     ${all.length ? `<section><h2>So far</h2><div class="rows">${all
       .map(
         (e) => `<div class="row"><div><h3${my(e.who)}>${esc(e.who)}</h3><p${my(e.wants)}>${esc(e.wants)}</p><p>${esc(from(e.story))}, ${day(e.at)}</p></div>
          <div class="side"><p class="st${e.state === "won" ? " st-approved" : ""}">${ENQUIRY[e.state]}</p><details><summary>Change</summary><form class="states" method="post" action="/enquiries/${esc(e.id)}">${token(c)}${ENQUIRY_STATES.filter((x) => x !== e.state)
            .map((x) => `<button class="copy" name="state" value="${x}">${ENQUIRY[x]}</button>`)
            .join("")}<button class="copy" name="state" value="remove">Remove for good</button></form></details></div></div>`
       )
       .join("")}</div></section>` : ""}
     <section class="decide"><h2>Write one down</h2><form class="ask-form" method="post" action="/enquiries">${token(c)}
      <div><label for="who">Company or first name</label><input id="who" name="who" maxlength="120" required autocomplete="off"><p class="hint">Keep phone numbers and addresses in your own contacts, not here.</p></div>
      <div><label for="wants">What do they need?</label><textarea id="wants" name="wants" rows="2" maxlength="1000" required></textarea></div>
      <div><label for="story">What brought them?</label><select id="story" name="story" required><option value="" disabled selected>Choose one</option>${[...names].map(([id, t]) => `<option value="${id}">${esc(t)}</option>`).join("")}<option value="none">Not from a story</option></select></div>
      <button class="btn">Save</button></form></section>`,
    "/enquiries"
  );
}

export type Saved = { to: string } | Page;
export const refuse = (code: number, title: string, why: string, back = "/stories"): Page => ({ code, html: errorPage(code, title, `Nothing was saved. ${why}`, back, "Go back") });

/** Save the answers that changed. An emptied box is not an answer, and never erases one. */
export function saveAnswers(ws: string, id: string, form: URLSearchParams): Saved {
  const e = listStories(ws).find((x) => x.id === id);
  if (!e || !("story" in e)) return missing();
  const log = readLog(ws);
  const back = `/stories/${id}#questions`;
  const fresh: Array<Omit<LogEntry, "at">> = [];
  for (const q of e.story.questions) {
    const note = (form.get(`q-${q.id}`) ?? "").replace(/\r\n?/g, "\n").trim();
    if (note.length > 2000) return refuse(413, "One answer is too long", "Keep each answer under 2,000 characters.", back);
    if (q.permission && note && note !== "yes" && note !== "no") return refuse(400, "That is not an answer", "Choose yes or no.", back);
    if (note && note !== answerTo(log, id, q.id)?.note) fresh.push({ story: id, action: "answer", on: q.id, note, print: "" });
  }
  if (!fresh.length) return refuse(400, "There is nothing new to save", "Answer at least one question. An empty box keeps your earlier answer.", back);
  addLog(ws, fresh);
  return { to: `/stories/${id}` };
}

export async function savePiece(ws: string, id: string, piece: string, form: URLSearchParams): Promise<Saved> {
  const e = listStories(ws).find((x) => x.id === id);
  if (!e || !("story" in e) || !contentOf(e.story, piece)) return missing();
  const log = readLog(ws);
  const st = pieceState(e.story, log, piece);
  if (st.is === "none") return missing();
  const back = `/stories/${id}/${piece}`;
  const action = form.get("action");
  const print = form.get("print") ?? "";
  const note = (form.get("note") ?? "").replace(/\r\n?/g, "\n").trim();
  const post = e.story.posts[piece];
  if (action === "draw" && post) {
    try {
      await drawPost(ws, id, piece);
    } catch (err) {
      return { code: 500, html: errorPage(500, "The picture could not be drawn", `The words are safe. ${shortReason(err)}`, back, "Go back") };
    }
    return { to: back };
  }
  if (action === "change") {
    if (!note) return refuse(400, "The note is empty", "Say what should be different.", back);
    if (note.length > 2000) return refuse(413, "That note is too long", "Keep it under 2,000 characters.", back);
    // A note on an older version is still welcome, so it is never thrown away.
    addLog(ws, [{ story: id, action, on: piece, note, print: /^[a-f0-9]{16}$/.test(print) ? print : st.print }]);
    return { to: `${back}#decide` };
  }
  if (action !== "approve" && action !== "posted") return refuse(400, "That cannot be decided here", "", back);
  if (permission(e.story, log) !== "yes") return refuse(409, "You have not said that you may show this project", "Answer that question first.", `/stories/${e.story.gate.id}#questions`);
  if (print !== st.print) return refuse(409, "It changed while you were reading", "Read the new version first.", back);
  if (post && picturesOf(ws, id, platformOf(ws, piece)!, post).some((d) => !d.exists)) return refuse(409, "A picture does not match its words yet", "Draw it first, then look at it.", back);
  if (action === "posted" && !(post && st.is === "approved")) return refuse(409, "This post is not approved", "Approve it first.", back);
  addLog(ws, [{ story: id, action, on: piece, note: "", print }]);
  if (action === "posted") return { to: "/ready" };
  // Straight on to the next one, so reading many posts is one flow.
  const next = toRead(ws)[0];
  return { to: next ? `/stories/${next.story}/${next.on}` : post ? "/ready" : `/stories/${id}` };
}

/** One line changed on the page. A picture is drawn again when its words changed. */
export async function savePostLine(ws: string, id: string, platform: string, at: { scene: number; block: number; before: string; after: string }): Promise<{ code: number; error?: string; warning?: string }> {
  const e = listStories(ws).find((x) => x.id === id);
  if (!e || !("story" in e) || !e.story.posts[platform]) return { code: 404, error: "There is no such post in this workspace." };
  let redraw: boolean;
  try {
    redraw = savePostEdit(ws, id, platform, at);
  } catch (err) {
    if (err instanceof EditRefused) return { code: 409, error: err.message };
    throw err;
  }
  if (!redraw) return { code: 200 };
  try {
    await drawPost(ws, id, platform);
    return { code: 200 };
  } catch (err) {
    console.error("[story] picture not drawn:", err);
    return { code: 200, warning: `Saved, but the picture could not be drawn. ${shortReason(err)}` };
  }
}

export function saveEnquiry(ws: string, id: string, form: URLSearchParams): Saved {
  if (id) {
    const state = form.get("state") ?? "";
    const known = ENQUIRY_STATES.find((x) => x === state);
    if (!known && state !== "remove") return refuse(400, "That cannot be changed here", "", "/enquiries");
    return setEnquiry(ws, id, known ?? null) ? { to: "/enquiries" } : refuse(404, "That enquiry is gone", "It was removed earlier.", "/enquiries");
  }
  const who = (form.get("who") ?? "").trim();
  const wants = (form.get("wants") ?? "").replace(/\r\n?/g, "\n").trim();
  const story = form.get("story") ?? "";
  if (!who || !wants) return refuse(400, "Something is empty", "Write who it is and what they need.", "/enquiries");
  if (who.length > 120 || wants.length > 1000) return refuse(413, "That is too long", "Keep it short.", "/enquiries");
  if (story !== "none" && !listStories(ws).some((e) => e.id === story)) return refuse(400, "Say what brought them", "Choose a story from the list, or “Not from a story”.", "/enquiries");
  addEnquiry(ws, { who, wants, story: story === "none" ? "" : story });
  return { to: "/enquiries" };
}
