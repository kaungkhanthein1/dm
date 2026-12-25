/**
 * Ready to post: only what the operator approved, with everything one post needs
 * in one place. The operator posts it, or presses "Post now" where a page is
 * connected (src/web/connect.ts). Nothing goes out by itself.
 */
import { artOf, clock, makeVideo, readTimes, recordingOf, videoOf, type Recording, type Video } from "../show/recording.js";
import { addDecision, sectionState, type Show } from "../show/store.js";
import type { Pack } from "../pack/store.js";
import { isPicture, picturesOf } from "../story/posts.js";
import { permission, pieceState, planOf, readLog } from "../story/store.js";
import { loadTenant } from "../tenants/loader.js";
import { copyBtn, errorPage, layout, safeLink } from "./html.js";
import { esc } from "./labels.js";
import type { ShowCtx } from "./show.js";
import { postingOff } from "../connect/facebook.js";
import { pageOf, platformsOf } from "../connect/pages.js";
import { count, day, my, plain, shot, stories, token, type Saved, type StoryCtx } from "./story.js";

const button = (to: string, c: { token: string }, action: string, label: string, more = ""): string =>
  `<form method="post" action="${to}"><input type="hidden" name="token" value="${esc(c.token)}">${more}<button class="btn" name="action" value="${action}">${label}</button></form>`;
const LEAD = "Everything here is approved by you. Nothing goes out by itself.";

/** Which of the operator's pages dm knows. */
function yourPages(ws: string): string {
  const all = platformsOf(ws).map((f) => ({ f, p: pageOf(ws, f.id) }));
  return `<p class="pages">${all.map(({ f, p }) => `<a href="/connect#${f.id}">${f.name}</a> <span class="st ${p.address || p.page ? "st-approved" : "st-none"}">${p.page ? "connected" : p.address ? "added" : "not added"}</span>`).join("")}</p>`;
}

// ── A company's posts ────────────────────────────────────────────────────
export function readyPosts(c: StoryCtx): string {
  const log = readLog(c.ws);
  const all = stories(c.ws)
    .map((s) => ({ s, plan: planOf(s, log) }))
    .filter((x) => !x.plan.aside)
    .sort((a, b) => (a.plan.day || "9999").localeCompare(b.plan.day || "9999") || a.s.rank - b.s.rank);
  const pieces = all.flatMap(({ s, plan }) => loadTenant(c.ws).platforms.flatMap((p) => (s.posts[p.id] ? [{ s, plan, p, post: s.posts[p.id]!, st: pieceState(s, log, p.id) }] : [])));
  const ready = pieces.filter((x) => x.st.is === "approved" && !x.st.posted && permission(x.s, log) === "yes");
  const toRead = pieces.filter((x) => x.st.is === "yours").length;
  const kit = ({ s, plan, p, post, st }: (typeof ready)[number]): string => {
    const drawn = picturesOf(c.ws, s.id, p, post);
    const facts = platformsOf(c.ws).find((f) => f.id === p.id);
    const mine = pageOf(c.ws, p.id);
    const at = `/stories/${s.id}/${p.id}`;
    const texts = post.parts.filter((x) => !isPicture(x.title));
    const head = `<p class="kick">${esc(p.name)}${plan.day ? ` · ${plan.chosen ? "planned for" : "suggested for"} ${day(plan.day)}` : ""}</p><h2><a href="${at}">${esc(s.title)}</a></h2>`;
    if (drawn.some((d) => !d.exists)) return `<section class="kit">${head}<p class="error">A picture is missing. <a href="${at}">Open the post and draw it.</a></p></section>`;
    return `<section class="kit" id="${s.id}-${p.id}">${head}
      <div class="pics">${drawn.map((d, i) => `<a href="${shot(c, s, d.file)}" download="${s.id}-${p.id}${drawn.length > 1 ? `-${i + 1}` : ""}.png" title="Save this picture"><img src="${shot(c, s, d.file)}" alt="${esc(d.alt)}" width="${p.size[0]}" height="${p.size[1]}" loading="lazy"></a>`).join("")}</div>
      ${mine.page && !postingOff() && st.is === "approved" ? `<div class="act"><form method="post" action="/connect/facebook/post" data-confirm="Post this to ${esc(mine.page.name)} now? Everyone can see it.">${token(c)}<input type="hidden" name="story" value="${s.id}"><input type="hidden" name="print" value="${st.print}"><button class="btn">Post to ${esc(mine.page.name)} now</button></form></div><p class="hint">Or post it yourself:</p>` : ""}
      <ol class="todo"><li><button type="button" class="copy" data-save-all hidden>Save ${drawn.length > 1 ? `all ${drawn.length} pictures` : "the picture"}</button><noscript>Click each picture to save it.</noscript></li>
        <li>${texts.map((t) => copyBtn(plain(t.text), texts.length > 1 ? `Copy the ${t.title.toLowerCase()}` : "Copy the text")).join(" ")}</li>
        <li>${safeLink((facts?.postOnPage && mine.address) || p.open, `Open ${facts?.postOnPage && mine.address ? `your ${facts.thing}` : p.name}`)}</li>
        <li>${button(at, c, "posted", "I posted it", `<input type="hidden" name="print" value="${st.is === "approved" ? st.print : ""}"><input type="hidden" name="back" value="ready">`)}</li></ol>
      ${post.ask.length ? `<p><strong>Only you can fill in:</strong> ${post.ask.map(esc).join(" ")}</p>` : ""}
      <details><summary>How to post it</summary><ol>${p.steps.map((x) => `<li>${esc(x)}</li>`).join("")}</ol></details></section>`;
  };
  return layout(
    "Ready to post",
    `<h1>Ready to post</h1><p class="lead">${ready.length ? LEAD : "Nothing is waiting to be posted."}</p>${yourPages(c.ws)}
     ${ready.map(kit).join("")}
     ${toRead ? `<p class="more">${count(toRead, "post")} ${toRead === 1 ? "waits" : "wait"} for you to read. <a href="/">Start reading</a></p>` : ""}`,
    "/ready"
  );
}

// ── A channel's recordings ───────────────────────────────────────────────
const YOUTUBE = "https://www.youtube.com/upload";
interface Part {
  n: number;
  pack: Pack;
  recording: Recording | null;
  video: Video | null;
  times: number[] | null;
  posted: string;
  script: boolean;
  launch: boolean;
  rights: boolean;
}

function partOf(c: ShowCtx, n: number, pack: Pack): Part {
  const ok = (section: string): boolean => !c.show.hold && sectionState(c.show, c.scripts, c.decisions, section).is === "approved";
  const recording = recordingOf(c.ws, c.show.id, n);
  const video = videoOf(c.ws, c.show, n);
  const mine = c.decisions.filter((d) => d.show === c.show.id && d.section === `video-${n}`);
  const typed = mine.filter((d) => d.action === "times").at(-1);
  // Times belong to one recording and one set of scenes.
  const times = typed && recording && typed.print === recording.print ? typed.note.split(" ").map(Number) : null;
  return {
    n, pack, recording, video,
    times: times?.length === pack.parts.length ? times : null,
    posted: mine.filter((d) => d.action === "posted").at(-1)?.at ?? "",
    script: ok(`script-${n}`), launch: ok("launch"), rights: ok("rights"),
  };
}
const partsOf = (c: ShowCtx): Part[] => [...c.scripts].sort(([a], [b]) => a - b).map(([n, pack]) => partOf(c, n, pack));
const complete = (p: Part): boolean => p.script && p.launch && p.rights && Boolean(p.video);

/** The words under the video, all from what was approved. */
export function descriptionOf(show: Show, p: Pick<Part, "pack" | "times">): string {
  return [
    show.launch!.descriptionMy.trim(),
    p.times ? p.pack.parts.map((x, i) => `${clock(p.times![i]!)} ${x.title}`).join("\n") : "",
    show.launch!.askMy.trim(),
    `${show.title}, ${show.author}`,
  ].filter(Boolean).join("\n\n");
}

/** What YouTube would refuse. */
function tooMuch(title: string, description: string): string[] {
  return [
    ...(title.length > 100 ? [`The title has ${title.length} characters. YouTube takes 100.`] : []),
    ...(Buffer.byteLength(description) > 5000 ? ["The description is too long for YouTube. Ask for a shorter one."] : []),
    ...(/[<>]/.test(title + description) ? ["YouTube does not take < or > in the title or the description."] : []),
  ];
}

const upload = (c: ShowCtx, p: Part): string =>
  `<form class="upload" data-upload="/ready/${c.show.id}/${p.n}/recording" data-token="${esc(c.token)}" hidden><label class="copy">${p.recording ? "Replace the recording" : "Add your recording"}<input type="file" accept=".m4a,.mp3,.wav"></label><span class="hint" role="status">${p.recording ? "The old one is kept." : "m4a, mp3 or wav"}</span></form><noscript>Adding a recording needs JavaScript.</noscript>`;

/** What is done, and the one thing to do next. */
function steps(c: ShowCtx, p: Part): string {
  const at = `/shows/${c.show.id}`;
  const all: Array<[boolean, string, string]> = [
    [p.script, "Script approved", `<a class="btn" href="/work/pack/${p.pack.id}">Read the script</a>`],
    [p.launch, "Title and description approved", c.show.launch ? `<a class="btn" href="${at}/launch">Read them</a>` : "The team has not written them yet."],
    [p.rights, "Rights checked by you", c.show.launch?.rights.length ? `<a class="btn" href="${at}/launch#rights">See what to check</a>` : "The team has not listed what to check yet."],
    [Boolean(p.recording), "Recording added", upload(c, p)],
    [Boolean(p.video), "Video made", button(`/ready/${c.show.id}/${p.n}`, c, "video", "Make the video")],
  ];
  const next = all.findIndex(([done]) => !done);
  return `<ol class="todo needs">${all.map(([done, name, how], i) => `<li><span class="st ${done ? "st-approved" : i === next ? "st-yours" : "st-none"}">${done ? "✓ " : ""}${name}</span>${i === next ? `<div>${how}</div>` : ""}</li>`).join("")}</ol>`;
}

function chapters(c: ShowCtx, p: Part): string {
  const scenes = p.pack.parts;
  if (scenes.length < 3) return "";
  return `<details${p.times ? "" : " open"}><summary>${p.times ? "Change the chapter times" : "Add chapters (you can leave this out)"}</summary>
    <form class="times" method="post" action="/ready/${c.show.id}/${p.n}"><input type="hidden" name="token" value="${esc(c.token)}"><p class="hint">When does each scene start in your recording? Write it like 4:30.</p>
    ${scenes.map((x, i) => `<label><input name="t" value="${i === 0 ? "0:00" : p.times ? clock(p.times[i]!) : ""}"${i === 0 ? " readonly" : ""} inputmode="numeric" placeholder="4:30" required><span${my(x.title)}>${esc(x.title)}</span></label>`).join("")}
    <button class="copy" name="action" value="times">Save the times</button></form></details>`;
}

function kit(c: ShowCtx, p: Part): string {
  const title = p.pack.title;
  const description = descriptionOf(c.show, p);
  const wrong = tooMuch(title, description);
  const files = `/assets/${encodeURIComponent(c.ws)}/shows/${c.show.id}`;
  const name = `${c.show.id}-part-${p.n}`;
  const art = artOf(c.show, p.n)!;
  return `${wrong.map((x) => `<p class="error">${esc(x)}</p>`).join("")}
    <div class="with-side"><div><h3>Title</h3><p class="my"${my(title)}>${esc(title)}</p>${copyBtn(title, "Copy the title")}
      <h3>Description</h3><p class="my written"${my(description)}>${esc(description)}</p>${copyBtn(description, "Copy the description")}${chapters(c, p)}</div>
    <aside class="beside"><img src="${files}/${art}" alt="" width="1280" height="720"><p class="hint">${clock(p.video!.seconds)} long</p>
      <ol class="todo"><li><a class="copy" href="${files}/audio/${p.video!.file}" download="${name}.mp4">Save the video</a></li>
        <li><a class="copy" href="${files}/${art}" download="${name}${art.slice(art.lastIndexOf("."))}">Save the thumbnail</a></li>
        <li>${safeLink(YOUTUBE, "Open YouTube upload")}</li>
        <li>${button(`/ready/${c.show.id}/${p.n}`, c, "posted", "I posted it")}</li></ol>
      <p>YouTube also asks whether it is made for children, and whether anything realistic was made or changed with AI. Only you can answer.</p>
      <details><summary>Something wrong with the recording?</summary>${upload(c, p)}</details></aside></div>`;
}

export function readyParts(c: ShowCtx): string {
  const parts = partsOf(c);
  const open = parts.filter((p) => !p.posted);
  const done = parts.filter((p) => p.posted);
  const lead = open.some(complete) ? LEAD : "Nothing is ready yet. Here is what each part still needs.";
  return layout(
    "Ready to post",
    `<h1>Ready to post</h1><p class="lead">${open.length ? lead : parts.length ? "Everything written so far is posted." : "No script is written yet."}</p>${yourPages(c.ws)}
     <p class="kick"><a href="/shows/${c.show.id}">${esc(c.show.title)}</a></p>${c.show.hold ? `<p class="error">${esc(c.show.hold)}</p>` : ""}
     ${open.map((p) => `<section class="kit" id="part-${p.n}"><h2>Part ${p.n}: ${esc(c.show.plan?.parts[p.n - 1]?.title ?? p.pack.title)}</h2>${complete(p) ? kit(c, p) : steps(c, p)}</section>`).join("")}
     ${done.length ? `<section><h2>Posted</h2><ul>${done.map((p) => `<li>Part ${p.n}: ${esc(c.show.plan?.parts[p.n - 1]?.title ?? p.pack.title)}, ${day(p.posted)}</li>`).join("")}</ul></section>` : ""}`,
    "/ready"
  );
}

/** The part to record or post next, for the book's own page. */
export const nextPart = (c: ShowCtx): number | null => partsOf(c).find((p) => !p.posted)?.n ?? null;

/** Make the video, keep the chapter times, or say it is posted. */
export async function saveReady(c: ShowCtx, n: number, form: URLSearchParams): Promise<Saved> {
  const back = `/ready#part-${n}`;
  const refuse = (code: number, title: string, why: string): Saved => ({ code, html: errorPage(code, title, why, back, "Go back") });
  const pack = c.scripts.get(n);
  if (!pack) return refuse(404, "Part not found", "This book has no script for that part.");
  const p = partOf(c, n, pack);
  const action = form.get("action");
  if (action === "video") {
    try {
      await makeVideo(c.ws, c.show, n);
    } catch (err) {
      return refuse(500, "The video was not made", `Your recording is safe. ${err instanceof Error ? err.message : String(err)}`);
    }
    return { to: back };
  }
  if (action === "times") {
    if (!p.recording || !p.video) return refuse(409, "There is no video yet", "Nothing was saved. Make the video first.");
    try {
      if (form.getAll("t").length !== pack.parts.length) throw new Error("The script changed since this page opened. Open it again.");
      addDecision(c.ws, { show: c.show.id, section: `video-${n}`, action, note: readTimes(form.getAll("t"), p.video.seconds).join(" "), print: p.recording.print });
    } catch (err) {
      return refuse(400, "The times do not work", `Nothing was saved. ${err instanceof Error ? err.message : String(err)}`);
    }
    return { to: back };
  }
  if (action !== "posted") return refuse(400, "That cannot be done here", "Nothing was saved.");
  if (!complete(p)) return refuse(409, "This part is not ready", "Nothing was saved. Something changed since this page opened.");
  addDecision(c.ws, { show: c.show.id, section: `video-${n}`, action, note: "", print: p.recording!.print });
  return { to: "/ready" };
}
