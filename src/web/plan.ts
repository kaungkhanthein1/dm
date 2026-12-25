/**
 * The plan of a company's content: what goes out next, on which day, and where
 * every post stands. The buttons choose a day or set something aside, and that is
 * all: nothing is published from here, and nothing goes out by itself.
 */
import { addLog, becomes, isDay, listStories, permission, pieceState, planOf, readLog, type LogEntry, type Story } from "../story/store.js";
import { picturesOf } from "../story/posts.js";
import { loadTenant } from "../tenants/loader.js";
import { layout } from "./html.js";
import { esc } from "./labels.js";
import { count, missing, my, nameOf, nextStep, refuse, shot, stories, token, type Saved, type StoryCtx } from "./story.js";

const DAY = { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" } as const;
const dayName = (day: string): string => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", DAY);
/** Today where dm runs, as 2027-01-05. */
const today = (): string => new Date().toLocaleDateString("en-CA");

interface Item {
  s: Story;
  day: string;
  chosen: boolean;
  aside: boolean;
  /** The posts that are written, in platform order. */
  posts: Array<{ id: string; st: ReturnType<typeof pieceState> }>;
  out: boolean;
}

function items(ws: string, all: Story[], log: LogEntry[]): Item[] {
  const names = loadTenant(ws).platforms.map((p) => p.id);
  return all
    .map((s) => {
      const posts = becomes(ws, s)
        .filter((id) => names.includes(id) && (s.of || s.posts[id]))
        .map((id) => ({ id, st: pieceState(s, log, id) }));
      return { s, ...planOf(s, log), posts, out: posts.length > 0 && posts.every((p) => "posted" in p.st && p.st.posted) };
    })
    .sort((a, b) => (a.day || "9999").localeCompare(b.day || "9999") || a.s.rank - b.s.rank);
}
const written = (i: Item): boolean => i.posts.some((p) => p.st.is !== "none");
const late = (i: Item): boolean => Boolean(i.day) && i.day < today();
const when = (i: Item): string => (i.chosen ? dayName(i.day) : i.day && !late(i) ? `${dayName(i.day)}, suggested` : "No day yet");

/** The posts nobody has read yet, in the order they go out. */
export function toRead(ws: string): Array<{ story: string; on: string }> {
  const log = readLog(ws);
  return items(ws, stories(ws), log)
    .filter((i) => !i.aside && permission(i.s, log) === "yes")
    .flatMap((i) => i.posts.filter((p) => p.st.is === "yours").map((p) => ({ story: i.s.id, on: p.id })));
}

function thumb(c: StoryCtx, s: Story): string {
  const p = loadTenant(c.ws).platforms.find((x) => s.posts[x.id]);
  const first = p && picturesOf(c.ws, s.id, p, s.posts[p.id]!)[0];
  return `<a class="thumb" href="/stories/${s.id}" tabindex="-1" aria-hidden="true">${first?.exists ? `<img src="${shot(c, s, first.file)}" alt="">` : ""}</a>`;
}

/** One sentence for the whole set, then a link to each post. A dot marks the ones that wait. */
function where(c: StoryCtx, i: Item): string {
  const has = (is: string): number => i.posts.filter((p) => p.st.is === is && !("posted" in p.st && p.st.posted)).length;
  const said = [
    [has("yours"), "to read"], [has("asked"), "being changed"], [has("approved"), "ready to post"], [has("none"), "not written"],
    [i.posts.filter((p) => "posted" in p.st && p.st.posted).length, "posted"],
  ].filter(([n]) => n).map(([n, what]) => `${n} ${what}`);
  return `<p class="st${has("yours") ? " st-yours" : ""}">${said.join(", ")}</p><p class="pills">${i.posts
    .map((p) => (p.st.is === "none" ? `<span>${esc(nameOf(c.ws, p.id))}</span>` : `<a href="/stories/${i.s.id}/${p.id}">${esc(nameOf(c.ws, p.id))}${p.st.is === "yours" ? '<i class="dot" title="Waits for you"></i>' : ""}</a>`))
    .join("")}</p>`;
}

function row(c: StoryCtx, i: Item): string {
  const { s } = i;
  const form = (inner: string): string => `<form method="post" action="/plan/${s.id}">${token(c)}${inner}</form>`;
  const missed = i.chosen && late(i) && !i.out ? `<p class="st st-yours">This day has passed. Choose another.</p>` : "";
  const manage = i.aside
    ? form(`<button class="copy" name="action" value="back">Put it back in the plan</button>`)
    : i.out
      ? ""
      : `<details><summary>Change the plan</summary><div class="move">${form(`<label for="day-${s.id}">Day</label><input type="date" id="day-${s.id}" name="day" value="${late(i) ? "" : i.day}" min="${today()}" required><button class="copy" name="action" value="day">Save the day</button>`)}${form(`<button class="copy" name="action" value="aside">Set it aside</button>`)}</div></details>`;
  return `<article class="slot" id="${s.id}">${thumb(c, s)}<div><p class="kick">${i.aside ? "Set aside" : when(i)}</p>
    <h3><a href="/stories/${s.id}">${esc(s.title)}</a></h3><p${my(s.line)}>${esc(s.line)}</p>${missed}${manage}</div>
    <div class="where">${where(c, i)}</div></article>`;
}

export function planPage(c: StoryCtx): string {
  const log = readLog(c.ws);
  const all = items(c.ws, stories(c.ws), log);
  const live = all.filter((i) => !i.aside);
  const ready = live.filter((i) => written(i) && !i.out);
  const part = (title: string, hint: string, list: Item[], body = (i: Item): string => row(c, i)): string =>
    list.length ? `<section><h2>${title}</h2>${hint ? `<p class="hint">${hint}</p>` : ""}${list.map(body).join("")}</section>` : "";
  const broken = listStories(c.ws).flatMap((e) => ("error" in e ? [`<p class="error">${esc(e.id)} cannot be read. ${esc(e.error)}</p>`] : []));
  return layout(
    "Plan",
    `<h1>Plan</h1>${broken.join("")}
     ${part("Going out next", "", ready)}
     ${part("Projects waiting for your answers", "", live.filter((i) => !written(i)), (i) => {
       const n = nextStep(c.ws, i.s, log);
       return `<article class="slot bare"><div><h3><a href="/stories/${i.s.id}">${esc(i.s.title)}</a></h3><p>${esc(i.s.line)}</p><p class="st${n.yours ? " st-yours" : ""}">${esc(n.line)}</p></div></article>`;
     })}
     ${part("Posted", "", live.filter((i) => i.out))}
     ${part("Set aside", "", all.filter((i) => i.aside))}
     <p class="more"><a href="/stories">All your projects</a></p>`,
    "/plan"
  );
}

/** The next three, for Home. */
export function comingUp(c: StoryCtx, all: Story[], log: LogEntry[]): string {
  const next = items(c.ws, all, log).filter((i) => !i.aside && !i.out && written(i));
  if (!next.length) return "";
  return `<section><h2>Going out next</h2><div class="rows">${next
    .slice(0, 3)
    .map((i) => {
      const toRead = i.posts.filter((p) => p.st.is === "yours").length;
      return `<a class="row" href="/plan#${i.s.id}"><div><h3>${esc(i.s.title)}</h3></div><div class="side"><p>${when(i)}</p><p class="st${toRead ? " st-yours" : ""}">${toRead ? `${count(toRead, "post")} to read` : "Read"}</p></div></a>`;
    })
    .join("")}</div><p class="more"><a href="/plan">See the whole plan</a></p></section>`;
}

/** Choose a day, set it aside, or put it back. */
export function savePlan(ws: string, id: string, form: URLSearchParams): Saved {
  const e = listStories(ws).find((x) => x.id === id);
  if (!e || !("story" in e)) return missing();
  const action = form.get("action");
  const day = form.get("day") ?? "";
  if (action === "day") {
    if (!isDay(day)) return refuse(400, "That is not a day", "Choose one from the calendar.", "/plan");
    if (day < today()) return refuse(400, "That day has passed", "Choose today or later.", "/plan");
  } else if (action !== "aside" && action !== "back") return refuse(400, "That cannot be changed here", "", "/plan");
  addLog(ws, [{ story: id, action, on: "plan", note: action === "day" ? day : "", print: "" }]);
  return { to: `/plan#${id}` };
}
