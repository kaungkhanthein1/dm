/**
 * Team: who does the daily work, what waits for them, and what they did. One button
 * starts them. What they make waits for the operator's yes like everything else.
 */
import { env } from "../config.js";
import { netEdits, editsOf, readEdits, readVoice } from "../pack/edits.js";
import { listStories } from "../story/store.js";
import { jobsOf, runTeam, type Who } from "../team/crew.js";
import { engineState } from "../team/engine.js";
import { askStop, atWork, isDaily, readTeam, setDaily, type Done } from "../team/log.js";
import { loadTenant } from "../tenants/loader.js";
import { errorPage, layout } from "./html.js";
import { esc } from "./labels.js";
import { markdown } from "./markdown.js";
import { count, day, token, type Saved, type StoryCtx } from "./story.js";

const writes = env.TEAM_WRITES === "yes";
const ROLES = (company: boolean): Array<[Who | "Checker", string]> => [
  ["Learner", "Reads every line you change and keeps a short guide of how you like it. Three edits that agree become a rule."],
  ...(company ? [["Planner", "Adds the next idea when the plan runs low. Only from facts about your real projects."] as [Who, string]] : []),
  ["Writer", company && writes ? "Writes each platform’s post in its own form, and does what your notes ask." : company ? "Makes a post shorter when you ask, by leaving out whole sentences. It never writes new ones: the model on this Mac is too small to be trusted with your meaning, so new posts are written in Claude Code." : writes ? "Writes the next part from the original book, scene by scene, after you approve the plan and the part before it." : "Resting. The model on this Mac is too small to retell a book truthfully. Scripts are written in Claude Code."],
  ["Checker", `${company ? "Refuses ideas with numbers or names that no fact proves, and cuts that leave too little." : "Refuses English letters, repeated lines and scenes that leave too much out."} A draft goes back twice at most. Then the team stops and tells you why.`],
];

const minutes = (s: number): string => (s < 60 ? `${s} seconds` : count(Math.round(s / 60), "minute"));
const RESULT = { done: ["st-approved", "Done"], stopped: ["st-yours", "Stopped by the Checker"], failed: ["st-yours", "Did not work"] } as const;
const doneRow = (d: Done): string =>
  `<div class="row"><div><h3>${d.result === "done" && d.href ? `<a href="${esc(d.href)}">${esc(d.what)}</a>` : esc(d.what)}</h3><p>${esc(d.why)}</p></div><div class="side"><p class="st ${RESULT[d.result][0]}">${RESULT[d.result][1]}</p><p class="hint">${d.who}, ${day(d.at)}, ${minutes(d.seconds)}</p></div></div>`;

function learned(ws: string, company: boolean): string {
  const guides = (company ? loadTenant(ws).platforms.map((p) => ({ id: p.id, name: p.name })) : [{ id: "", name: "Scripts" }]).map((g) => ({ ...g, voice: readVoice(ws, g.id), edits: netEdits(editsOf(readEdits(ws), g.id)).length }));
  const some = guides.filter((g) => g.voice || g.edits);
  if (!some.length) return `<p>Nothing yet. Open a ${company ? "post" : "script"}, switch Edit on and change a line. The team learns from it before it writes the next one.</p>`;
  return some.map((g) => `<details><summary>${esc(g.name)}, ${count(g.edits, "edit")}</summary>${g.voice ? markdown(g.voice.text) : "<p>Not learned yet.</p>"}</details>`).join("");
}

export async function teamPage(c: StoryCtx): Promise<string> {
  const company = listStories(c.ws).length > 0;
  const { jobs, aside } = jobsOf(c.ws);
  const engine = await engineState();
  const busy = atWork();
  const button = (action: string, label: string, cls = "btn"): string => `<form method="post" action="/team">${token(c)}<button class="${cls}" name="action" value="${action}">${label}</button></form>`;
  const top = busy
    ? `<p class="next" role="status">Working now: ${esc(busy.what)}${busy.ws === c.ws ? "" : ` (${esc(loadTenant(busy.ws).brand.name)})`}</p><p class="hint">You can leave this page. It shows the result when you come back.</p><div class="act">${button("stop", "Stop after this job")}</div>`
    : jobs.length
      ? `<p class="next">${count(jobs.length, "job")} waiting</p><div class="act">${engine.ok ? button("start", "Do the work") : ""}</div>`
      : `<p class="next">Nothing waits for the team.</p>`;
  const past = readTeam(c.ws).reverse();
  return layout(
    "Team",
    `<h1>Team</h1><p class="lead">${esc(engine.line)}</p>${top}
     ${jobs.length ? `<section><h2>Next</h2><div class="rows">${jobs.map((j) => `<div class="row"><div><h3>${esc(j.what)}</h3></div><div class="side"><p>${j.who}</p></div></div>`).join("")}</div></section>` : ""}
     ${aside.length ? `<section><h2>Not now</h2><div class="rows">${aside.map((a) => `<div class="row"><div><h3>${esc(a.what)}</h3><p>${esc(a.why)}</p></div></div>`).join("")}</div></section>` : ""}
     ${past.length ? `<section><h2>Finished</h2><div class="rows">${past.slice(0, 8).map(doneRow).join("")}</div>${past.length > 8 ? `<details><summary>Older</summary><div class="rows">${past.slice(8, 60).map(doneRow).join("")}</div></details>` : ""}</section>` : ""}
     <section id="learned"><h2>Learned from you</h2>${learned(c.ws, company)}</section>
     <section><h2>Who does what</h2><dl class="roles">${ROLES(company).map(([who, what]) => `<div><dt>${who}</dt><dd>${what}</dd></div>`).join("")}</dl>
       <p class="hint">They never approve, never post, and never change a line you approved unless you ask.</p>
       ${engine.ok ? button("daily", isDaily(c.ws) ? "Stop working every morning" : "Work every morning", "copy") : ""}${isDaily(c.ws) ? `<p class="hint">Starts after 8, on days when this dashboard is open on your Mac.</p>` : ""}</section>`,
    "/team",
    busy ? "at-work" : ""
  );
}

export async function saveTeam(ws: string, form: URLSearchParams): Promise<Saved> {
  const refuse = (code: number, title: string, why: string): Saved => ({ code, html: errorPage(code, title, why, "/team", "Back to Team") });
  switch (form.get("action")) {
    case "start": {
      const engine = await engineState();
      if (!engine.ok) return refuse(409, "The team cannot work now", engine.line);
      if (atWork()) return { to: "/team" };
      // It goes on after this page is answered. Every job writes its own result.
      void runTeam(ws).catch((err) => console.error("[team] stopped:", err));
      return { to: "/team" };
    }
    case "stop":
      if (atWork()) askStop();
      return { to: "/team" };
    case "daily":
      setDaily(ws, !isDaily(ws));
      return { to: "/team" };
    default:
      return refuse(400, "That cannot be done here", "Nothing was started.");
  }
}
