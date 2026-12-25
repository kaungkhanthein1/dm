/**
 * The team: which jobs wait, in which order, and doing them one after another. The list
 * comes from the files alone, so the same state always gives the same jobs. The team
 * never approves, never answers the permission question and never posts: what it makes
 * waits for the operator like everything else.
 */
import { env } from "../config.js";
import { newEdits, readEdits } from "../pack/edits.js";
import { chosenId, listShows, readDecisions, scriptsOf, sectionState } from "../show/store.js";
import { answerTo, listStories, newAnswers, permission, pieceState, planOf, readLog, type LogEntry, type Story } from "../story/store.js";
import { loadTenant } from "../tenants/loader.js";
import { EngineError, openEngine, type Engine } from "./engine.js";
import { learn } from "./learn.js";
import { addTeam, freeLock, nowDoing, stopAsked, takeLock } from "./log.js";
import { cutPost, ONLY_CUTS, factsOf, freshFacts, markUsed, planIdea, Stopped, writePiece, writePost, type Made } from "./posts.js";
import { changeScript, writePart } from "./scripts.js";

export type Who = "Learner" | "Planner" | "Writer";
export interface Job {
  /** It only leaves sentences out. */
  cuts?: boolean;
  id: string;
  who: Who;
  what: string;
  /** Where the result is read. */
  href: string;
  run: (e: Engine, tell: (what: string) => void) => Promise<Made & { href?: string }>;
}
/** Work the small model is not trusted with, or that waits for something else. */
export interface Aside {
  what: string;
  why: string;
}

/** Fewer sets than this still to be posted, and the Planner adds one. */
const ENOUGH = 4;

const noteOf = (log: LogEntry[], s: Story, on: string, print: string): string =>
  log.filter((e) => e.story === s.id && e.on === on && e.action === "change" && e.print === print).map((e) => e.note).join("\n");

const writes = (): boolean => env.TEAM_WRITES === "yes";
const HELD = "It needs new sentences. Ask for it in Claude Code: the small model changed what was meant when it was tried.";

function companyJobs(ws: string): { jobs: Job[]; aside: Aside[] } {
  const jobs: Job[] = [], aside: Aside[] = [];
  const platforms = loadTenant(ws).platforms;
  const log = readLog(ws);
  const all = listStories(ws).flatMap((e) => ("story" in e ? [e.story] : []));
  const edits = readEdits(ws);
  // What was learned first makes everything after it better.
  for (const p of platforms) {
    if (newEdits(ws, p.id).length) jobs.push({ id: `learn-${p.id}`, who: "Learner", what: `Learn from your ${p.name} edits`, href: "/team#learned", run: async (e) => ({ said: await learn(e, ws, p.id, p.name), drafts: 1 }) });
  }
  const live = all.filter((s) => permission(s, log) === "yes" && !planOf(s, log).aside);
  const fresh = (id: string): Story => {
    const e = listStories(ws).find((x) => x.id === id);
    if (!e || !("story" in e)) throw new Error("This story can no longer be read.");
    return e.story;
  };
  // Your notes.
  for (const s of live) {
    for (const p of platforms) {
      const st = pieceState(s, log, p.id);
      if (st.is === "asked") jobs.push({ id: `change-${s.id}-${p.id}`, who: "Writer", what: `Your note on ${s.title}, ${p.name}`, href: `/stories/${s.id}/${p.id}`, run: (e) => (writes() ? writePost(e, ws, fresh(s.id), p, readLog(ws), { note: noteOf(log, s, p.id, st.print), keep: true }) : cutPost(e, ws, fresh(s.id), p, noteOf(log, s, p.id, st.print))), cuts: ONLY_CUTS.test(noteOf(log, s, p.id, st.print)) });
    }
    for (const id of ["website", "offer", "demo"] as const) {
      const st = pieceState(s, log, id);
      const name = { website: "website page", offer: "one-page offer", demo: "demo" }[id];
      if (st.is === "asked") jobs.push({ id: `change-${s.id}-${id}`, who: "Writer", what: `Your note on ${s.title}, ${name}`, href: `/stories/${s.id}/${id}`, run: (e) => writePiece(e, ws, fresh(s.id), id, readLog(ws), noteOf(log, s, id, st.print)) });
    }
  }
  // Your answers. A post you approved or edited keeps its words.
  for (const s of live.filter((x) => !x.of && newAnswers(x, log).length)) {
    const answers = newAnswers(s, log);
    const mine = (id: string): boolean => log.some((e) => e.story === s.id && e.on === id && e.action === "approve") || edits.some((e) => e.pack === `${s.id}/${id}`);
    const open = platforms.filter((p) => s.posts[p.id] && !mine(p.id));
    jobs.push({
      id: `answers-${s.id}`, who: "Writer", what: `Work your answers into ${s.title}`, href: `/stories/${s.id}`,
      run: async (e, tell) => {
        const note = `Use what these answers add, where it fits this platform. Leave out what does not help the reader.\n${answers.map((a) => `${s.questions.find((q) => q.id === a.on)!.ask} ${a.note}`).join("\n")}`;
        let n = 0;
        for (const p of open) {
          tell(`Your answers into ${s.title}, ${p.name}`);
          n += (await writePost(e, ws, fresh(s.id), p, readLog(ws), { note, keep: true })).drafts;
        }
        markUsed(ws, s.id, answers.map((a) => a.at).sort().at(-1)!);
        const kept = platforms.filter((p) => s.posts[p.id] && mine(p.id)).map((p) => p.name);
        return { said: `${open.length} ${open.length === 1 ? "post" : "posts"} changed.${kept.length ? ` Left as you approved or edited: ${kept.join(", ")}.` : ""}`, drafts: n };
      },
    });
  }
  // What is still missing.
  for (const s of live) {
    if (s.needs || s.questions.some((q) => !answerTo(log, s.id, q.id)) || !factsOf(ws, s, log).length) continue;
    for (const p of platforms.filter((x) => !s.of || s.for.includes(x.id))) {
      if (!s.posts[p.id]) jobs.push({ id: `write-${s.id}-${p.id}`, who: "Writer", what: `${s.title}, ${p.name}`, href: `/stories/${s.id}/${p.id}`, run: (e) => writePost(e, ws, fresh(s.id), p, readLog(ws), null) });
    }
    if (s.of) continue;
    for (const id of ["website", "offer"] as const) {
      if (!s[id]) jobs.push({ id: `write-${s.id}-${id}`, who: "Writer", what: `${s.title}, ${id === "website" ? "website page" : "one-page offer"}`, href: `/stories/${s.id}/${id}`, run: (e) => writePiece(e, ws, fresh(s.id), id, readLog(ws), "") });
    }
    if (!s.demo) aside.push({ what: `The demo for ${s.title}`, why: "Someone has to run the product first. Ask for it in Claude Code." });
  }
  // New sentences are not the small model's work.
  if (!writes()) {
    for (const j of jobs.filter((x) => x.who === "Writer" && !x.cuts)) aside.push({ what: j.what, why: HELD });
    jobs.splice(0, jobs.length, ...jobs.filter((x) => x.who !== "Writer" || x.cuts));
  }
  // The next idea, only when the plan runs low.
  const sets = live.filter((s) => (s.of ? s.for : platforms.map((p) => p.id)).some((id) => { const st = pieceState(s, log, id); return !("posted" in st && st.posted); }));
  const projects = live.filter((s) => !s.of);
  const project = projects.filter((s) => freshFacts(ws, s, log).length).sort((a, b) => all.filter((x) => x.of === a.id).length - all.filter((x) => x.of === b.id).length)[0];
  if (projects.length && sets.length >= ENOUGH) aside.push({ what: "New ideas", why: `The plan holds ${sets.length} that are not posted yet. The Planner adds more when fewer than ${ENOUGH} are left.` });
  else if (project) {
    jobs.push({ id: "plan", who: "Planner", what: "One new idea for the plan", href: "/plan", run: async (e) => { const m = await planIdea(e, ws, fresh(project.id), readLog(ws)); return { ...m, href: `/stories/${m.id}` }; } });
  }
  else if (projects.length) aside.push({ what: "New ideas", why: "Every fact already has its posts. Answer a question on a project, and there is something new to say." });
  return { jobs, aside };
}

function channelJobs(ws: string): { jobs: Job[]; aside: Aside[] } {
  const jobs: Job[] = [], aside: Aside[] = [];
  if (newEdits(ws).length) jobs.push({ id: "learn", who: "Learner", what: "Learn from your script edits", href: "/team#learned", run: async (e) => ({ said: await learn(e, ws, "", ""), drafts: 1 }) });
  const decisions = readDecisions(ws);
  const entry = listShows(ws).find((e) => e.id === chosenId(decisions));
  if (!entry || !("show" in entry)) return { jobs, aside };
  const show = entry.show;
  const scripts = scriptsOf(ws, show.id);
  const state = (section: string) => sectionState(show, scripts, decisions, section);
  const noteFor = (section: string, print: string): string => decisions.filter((d) => d.show === show.id && d.section === section && d.action === "change" && d.print === print).map((d) => d.note).join("\n");
  for (const section of ["why", "inspiration", "book", "plan", "launch"]) {
    if (state(section).is === "asked") aside.push({ what: `Your note on ${section === "launch" ? "the channel page" : `the ${section} page`} of ${show.title}`, why: "It decides the whole book, so it is not left to the small model. Ask for it in Claude Code." });
  }
  let waiting = 0;
  for (const [n, pack] of [...scripts].sort(([a], [b]) => a - b)) {
    const st = state(`script-${n}`);
    if (st.is === "yours") waiting = waiting || n;
    if (st.is === "asked" && !writes()) aside.push({ what: `Your note on part ${n}`, why: HELD });
    else if (st.is === "asked") jobs.push({ id: `change-script-${n}`, who: "Writer", what: `Your note on part ${n}`, href: `/work/pack/${pack.id}`, run: (e) => changeScript(e, ws, show, pack, noteFor(`script-${n}`, st.print)) });
  }
  const next = show.plan?.parts.findIndex((_, i) => !scripts.has(i + 1)) ?? -1;
  if (next < 0) return { jobs, aside };
  const what = `Part ${next + 1} of ${show.title}`;
  if (show.hold) aside.push({ what, why: show.hold });
  else if (state("plan").is !== "approved") aside.push({ what, why: "Approve the plan first." });
  else if (waiting) aside.push({ what, why: `Read part ${waiting} first. What you change there is how the next one gets better.` });
  else if (!writes()) aside.push({ what, why: HELD });
  else if (!jobs.some((j) => j.id.startsWith("change-script"))) {
    jobs.push({ id: `script-${next + 1}`, who: "Writer", what, href: `/shows/${show.id}/script`, run: async (e, tell) => { const m = await writePart(e, ws, show, next + 1, tell); return { ...m, href: `/work/pack/${scriptsOf(ws, show.id).get(next + 1)!.id}` }; } });
  }
  return { jobs, aside };
}

/** What waits for the team now, in the order it will be done. */
export function jobsOf(ws: string): { jobs: Job[]; aside: Aside[] } {
  return listStories(ws).length ? companyJobs(ws) : channelJobs(ws);
}

/** False = the team is already at work, here or in another window. Otherwise it works until nothing waits. */
export async function runTeam(ws: string, say: (line: string) => void = () => undefined): Promise<boolean> {
  if (!takeLock(ws)) return false;
  let engine: Engine | null = null;
  const tried = new Set<string>();
  try {
    for (;;) {
      // Asked again after every job: a new idea needs its posts, a new guide changes the next draft.
      const job = jobsOf(ws).jobs.find((j) => !tried.has(j.id));
      if (!job || stopAsked()) return true;
      tried.add(job.id);
      nowDoing(ws, job.what);
      say(`${job.who}: ${job.what}`);
      const began = Date.now();
      const line = { who: job.who, what: job.what, href: job.href };
      const seconds = (): number => Math.round((Date.now() - began) / 1000);
      try {
        engine ??= await openEngine();
        const made = await job.run(engine, (what) => { nowDoing(ws, what); say(`  ${what}`); });
        addTeam(ws, { ...line, href: made.href ?? job.href, result: "done", why: made.said, seconds: seconds(), drafts: made.drafts });
        say(`  done: ${made.said}`);
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        addTeam(ws, { ...line, result: err instanceof Stopped ? "stopped" : "failed", why, seconds: seconds(), drafts: err instanceof Stopped ? err.drafts : 0 });
        say(`  ${err instanceof Stopped ? "stopped" : "failed"}: ${why}`);
        if (err instanceof EngineError) return true; // no model, so the next job would fail the same way
      }
    }
  } finally {
    engine?.close();
    freeLock();
  }
}
