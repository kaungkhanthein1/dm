import { existsSync, readdirSync } from "node:fs";
import { and, count, eq, inArray, lt } from "drizzle-orm";
import { env } from "../config.js";
import { db } from "../db/client.js";
import { defaultBackupDir } from "../db/backup.js";
import { jobs } from "../db/schema.js";
import { activeAdapters } from "../publishers/index.js";
import { LinkedInPublisher } from "../publishers/linkedin.js";
import { MetaPublisher } from "../publishers/meta.js";
import { searchEnabled } from "../research/search.js";
import { listShows } from "../show/store.js";
import { listStories } from "../story/store.js";
import { listTenants, loadTenant } from "../tenants/loader.js";
import { esc, layout, pageHead } from "./html.js";
import { proofLabel, type Proof } from "./labels.js";

/**
 * Help: the whole of dm in a few diagrams, for the person who presents it.
 * Each part is also a slide, so "Present" walks through the same page.
 *
 * The diagrams, LABELS, LIMITS and FILES are a written judgement of the code. When a change
 * closes a gap or opens one, edit the line and REVIEWED_ON in the same change.
 * "Settings and state" comes from config and the database and needs no upkeep.
 */
const REVIEWED_ON = "2026-12-25";

/** Before this moment = left over from an earlier run of the app. */
const BOOTED_AT = new Date(Date.now() - process.uptime() * 1000);

type Tone = "ok" | "wait" | "fail" | "idle";
const chip = (tone: Tone, label: string): string =>
  `<span class="chip chip-${tone}">${esc(label)}</span>`;

const table = (heads: string[], rows: string[][]): string =>
  `<table><thead><tr>${heads.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows
    .map(
      (r) => `<tr>${r.map((c, i) => `<td data-label="${esc(heads[i])}">${c}</td>`).join("")}</tr>`
    )
    .join("")}</tbody></table>`;

// ── Diagrams: plain HTML lists, so they fold to one column and read aloud in order ──

type Who = "you" | "dm";
interface Step {
  who: Who;
  name: string;
  text: string;
  command?: string;
}

const flow = (steps: Step[], end = ""): string =>
  `<ol class="flow">${steps
    .map(
      (s) =>
        `<li class="by-${s.who}"><p class="who">${s.who === "you" ? "You" : "dm"}</p><h4>${esc(s.name)}</h4><p>${esc(s.text)}</p>${
          s.command ? `<p><code class="cmd">${esc(s.command)}</code></p>` : ""
        }</li>`
    )
    .join("")}${end}</ol>`;

/** The end of a diagram that splits in two. */
const fork = (yes: [string, string], no: [string, string]): string =>
  `<li class="fork"><div><h4>✓ ${esc(yes[0])}</h4><p>${esc(yes[1])}</p></div><div><h4>✕ ${esc(no[0])}</h4><p>${esc(no[1])}</p></div></li>`;

const JOURNEY: Record<"company" | "channel", Array<{ name: string; steps: Step[] }>> = {
  channel: [
    {
      name: "First, understand the book",
      steps: [
        { who: "you", name: "Ask for books", text: "Name a topic. dm suggests books.", command: "/scout <topic>" },
        { who: "you", name: "Check the rights", text: "Six checks. Start with the exact edition.", command: "/check <id>" },
        { who: "you", name: "Send the book", text: "A .txt file with this caption. Look at the chapters and the estimate, then add run.", command: "/book <id>" },
        { who: "dm", name: "Summarize it", text: "The full book in short, its core concepts and every chapter, each point with a quote." },
      ],
    },
    {
      name: "Then, make the episode",
      steps: [
        { who: "dm", name: "Draft the episode", text: "A plan, a Burmese opening and a cover. The book’s page shows the exact command.", command: "/episode" },
        { who: "you", name: "Read and correct", text: "Read the draft against the book. Then mark it as read.", command: "/reviewed <id>" },
        { who: "you", name: "Record", text: "Outside dm, and only when all six rights checks are done." },
        { who: "you", name: "Tell dm", text: "Move the book on, so Work stays right.", command: "/stage <book> recorded" },
      ],
    },
  ],
  company: [
    {
      name: "From a brief to a post",
      steps: [
        { who: "you", name: "Send a brief", text: "One message in Telegram, in your own words.", command: "/create <brief>" },
        { who: "dm", name: "Research and draft", text: "A post for each channel, with images." },
        { who: "you", name: "Check the claims", text: "The Desk shows what is still open.", command: "/check <id>" },
        { who: "you", name: "Decide", text: "Approve, regenerate or save, with the buttons under the post." },
        { who: "dm", name: "Post it", text: "Only where a channel is connected and posting is on. See the settings below." },
      ],
    },
  ],
};

/** A channel with books from the team (src/web/show.ts): the only journey its Help shows. Telegram /help still lists the scouting commands. */
const SHOW_JOURNEY: { name: string; steps: Step[] } = {
  name: "From a book to the channel",
  steps: [
    { who: "you", name: "Choose a book", text: "Books shows what the team suggests, best first." },
    { who: "you", name: "Approve the plan", text: "Or ask for a change with a note. Both are on the page." },
    { who: "dm", name: "Write the script", text: "One part at a time, in Claude Code. It learns from your edits first." },
    { who: "you", name: "Read, then record", text: "Approve each script and check the rights. Record it with any app." },
    { who: "you", name: "Add it, then post", text: "Ready to post makes the video and holds the title, description and thumbnail. You upload it yourself." },
  ],
};
const SHOW_PAGES: string[][] = [
  ["What needs me now?", '<a href="/">This book</a>'],
  ["What can I put on the channel?", '<a href="/ready">Ready to post</a>'],
  ["Where do I add my channel?", '<a href="/connect">Your pages</a>'],
  ["What is the team doing?", '<a href="/team">Team</a>'],
  ["Which books could I make?", '<a href="/shows">Books</a>'],
  ["Where are the search results and rights checks?", '<a href="/work">Work</a>, also linked under Books'],
  ["Where is that older draft?", '<a href="/library">Archive</a>'],
  ["What ran, and what failed?", '<a href="/jobs">Activity</a>'],
];

/** A company with client stories (src/web/story.ts). */
const STORY_JOURNEY: { name: string; steps: Step[] } = {
  name: "From a project to a client",
  steps: [
    { who: "you", name: "Answer the questions", text: "A few short ones about a real project, and whether you may show it." },
    { who: "dm", name: "Write the story", text: "One post for each platform, a website page and an offer. New posts come from Claude Code. Team learns from your edits, plans ideas and shortens." },
    { who: "you", name: "Approve, then post", text: "Change any line yourself, on the page or on the picture. Approve it, then post it yourself from Ready to post." },
    { who: "you", name: "Write down who calls", text: "Enquiries shows which story brought them." },
  ],
};
const STORY_PAGES: string[][] = [
  ["What needs me now?", '<a href="/">Home</a>'],
  ["What goes out next, and when?", '<a href="/plan">Plan</a>'],
  ["What can I post now?", '<a href="/ready">Ready to post</a>'],
  ["What is the team doing?", '<a href="/team">Team</a>'],
  ["Where are all my projects?", '<a href="/stories">Your projects</a>, also linked under Plan'],
  ["How do I connect my pages?", '<a href="/connect">Your pages</a>'],
  ["What can I show a client?", '<a href="/stories">Stories</a>'],
  ["Who got in touch?", '<a href="/enquiries">Enquiries</a>'],
  ["Where are the older AI drafts and search results?", '<a href="/work">Work</a>, also linked under Stories'],
  ["Where is that older research?", '<a href="/library">Archive</a>'],
  ["What ran, and what failed?", '<a href="/jobs">Activity</a>'],
];

/** How dm decides what may carry a quote. */
const PROOF_FLOW = {
  channel: {
    title: "Where a summary point comes from",
    html: flow(
      [
        { who: "dm", name: "Split", text: "Your file is cut into its chapters. No AI." },
        { who: "dm", name: "Read", text: "The AI writes a point and copies the words behind it." },
        { who: "dm", name: "Look it up", text: "Code searches for those words in that same chapter." },
      ],
      fork(["Found", "The point is kept, with its quote."], ["Not found", "The point is dropped, and counted."])
    ),
    yours: "So the passage is real. Whether the point reads it correctly is for you to judge: follow “See it in the book”.",
  },
  company: {
    title: "How a claim in a post is checked",
    html: flow(
      [
        { who: "dm", name: "Draft", text: "The AI writes the post." },
        { who: "dm", name: "Pick out", text: "Code lists its numbers and client names." },
        { who: "dm", name: "Look it up", text: "Code searches your brief, your files and the saved quotes." },
      ],
      fork(["Found", "The matching words are shown beside it."], ["Not found", "It is flagged for you to check."])
    ),
    yours: "So the same words exist. Whether the claim is true is for you to judge. Other claims are not checked at all.",
  },
};

const LABELS: Array<[Proof, string, string]> = [
  ["you", "Yes.", "You checked it with /check. Your note and date are shown. It is your judgement, not legal clearance."],
  ["record", "Yes, as a fact from your own records.", "A date, a count or a case study from dm’s database or your files."],
  ["quoted", "Read the quote first. Then say where it comes from.", "The passage is real. Whether it is right is your call."],
  ["unverified", "Not yet.", "Written by AI, or found only once. The line says what to check."],
  ["missing", "No.", "Nothing is on file. Leave it out."],
];

const PAGES: Record<"company" | "channel", string[][]> = {
  channel: [
    ["What needs me now?", '<a href="/">Desk</a>'],
    ["What am I making, and what is next for each book?", '<a href="/work">Work</a>'],
    ["What is this book about? Can I read it?", '<a href="/work">Work</a>, the book, then stage 2'],
    ["Where is that older draft?", '<a href="/library">Archive</a>'],
    ["What ran, and what failed?", '<a href="/jobs">Activity</a>'],
  ],
  company: [
    ["What needs me now?", '<a href="/">Desk</a>'],
    ["Which posts are on their way? Is the site being found?", '<a href="/work">Work</a>'],
    ["Where is that dossier?", '<a href="/library">Archive</a>'],
    ["What can I show in a client meeting?", 'Send /dossier and a topic, then open it in the <a href="/library">Archive</a>'],
    ["What ran, and what failed?", '<a href="/jobs">Activity</a>'],
  ],
};

const LIMITS: Array<[string, string[]]> = [
  [
    "Always check these yourself",
    [
      "Every post, before you approve it. A match means the same words were found, not that a claim is true.",
      "Rights notes on books. They are AI-written and carry no quotes. Never record on the strength of one.",
      "Burmese drafts. They can contain a word from another script.",
      "Summaries. The quote is real, but the point beside it can still be wrong.",
    ],
  ],
  [
    "Not built yet",
    [
      "dm does not make a finished Pack by itself yet. One sample was made by hand.",
      "Episode plans do not use the book’s summaries or full text yet.",
      "Books and posts have no planned date. Only scheduled topics have one.",
      "Facebook and LinkedIn get one image. X and Threads are copy and paste.",
      "Live posting has been tested against stand-in services only, never a real page.",
    ],
  ],
  [
    "Take care",
    [
      "The monthly budget warns you. It does not stop spending. Only a book run has a hard limit.",
      "The deploy setup has no HTTPS, so the dashboard password travels unencrypted.",
      "Backups stay on the same server and are lost with it.",
    ],
  ],
];

/** The five stages of a book: what is wired to real data, and what needs building. */
const STAGE_GAPS = [
  ["Rights and edition", "Your six checks and dm’s own rule.", "Nothing."],
  ["Source and translation", "The scout’s page, your edition check, the full book, and summaries with quotes.", "Recording a Burmese translation, its translator and its licence."],
  ["Episodes and narration", "The plan, script opening, narrator notes and your own script checks.", "A full script, and saving your corrections to a draft."],
  ["Cover", "The draft cover, your own cover checks, and a warning while its badge is not cleared.", "A badge that follows your checks."],
  ["Publish and export", "The stage you set and the publishing mode.", "Storing audio, exporting an audiobook and publishing it."],
];

// ── Files behind each output ───────────────────────────────────────────

const FILES: Array<{ goal: string; files: string[]; how: string }> = [
  {
    goal: "What each workspace makes",
    files: ["tenants/audiobooks/work.yaml", "tenants/co-define/work.yaml", "docs/CONCEPT.md"],
    how: "The product lines on the Work page: name, promise, rules, active or paused. The concept explains why.",
  },
  {
    goal: "Tone of voice",
    files: ["tenants/co-define/brand.yaml", "tenants/audiobooks/brand.yaml"],
    how: "Tone, do and don't lists, colours. Start here: no code involved.",
  },
  {
    goal: "Offers and proof",
    files: [
      "tenants/co-define/services.yaml",
      "tenants/co-define/case-studies.yaml",
      "tenants/co-define/seo-aeo.yaml",
    ],
    how: "Concrete services, results and buyer questions. Vague entries here give vague posts.",
  },
  {
    goal: "Book taste and Burmese search",
    files: ["tenants/audiobooks/channel.yaml"],
    how: "Audience, what to look for or avoid, Burmese search phrases, rights rules.",
  },
  {
    goal: "Which sources count",
    files: ["tenants/co-define/sources.yaml", "tenants/audiobooks/sources.yaml"],
    how: "Trusted and blocked sites. Better sources mean more claims confirmed twice.",
  },
  {
    goal: "Post structure and length",
    files: ["src/content/copywriter.ts", "src/content/specs.ts", "src/content/raw.ts"],
    how: "Writing instructions, the hard rules each post must pass, and character limits.",
  },
  {
    goal: "Dossier wording and layout",
    files: ["src/dossier/pipeline.ts", "src/dossier/export.ts"],
    how: "The first sets what is written, the second how the PDF and Markdown look.",
  },
  {
    goal: "Post images",
    files: ["src/render/design.ts", "src/render/templates.ts"],
    how: "The first picks and trims the words, the second sets the slide layout.",
  },
  {
    goal: "Your script, cover and summary checks",
    files: ["tenants/audiobooks/review-checks.yaml"],
    how: "The list a book’s page and /check show after the six rights checks. No restart needed for this one.",
  },
  {
    goal: "Episode plans and covers",
    files: ["src/channel/episode.ts", "src/channel/cover.ts"],
    how: "Plan sections and script opening, then cover and thumbnail design.",
  },
  {
    goal: "Telegram messages",
    files: ["src/telegram/format.ts"],
    how: "Order, length and labels of every result you read on your phone.",
  },
  {
    goal: "Dashboard reading view",
    files: ["src/web/present.ts", "src/web/styles.css"],
    how: "Detail pages, Present mode and shared styles.",
  },
];

// ── Settings and state (live) ──────────────────────────────────────────

const MODE_MEANING: Record<typeof env.PUBLISHER, string> = {
  dryrun: "Nothing is posted. Approved work is saved as a local bundle.",
  webhook: "Approved work goes to the webhook, and to Facebook and LinkedIn if connected.",
  live: "Approved work posts to Facebook and LinkedIn if connected.",
};

function channelRows(): string[][] {
  const active = new Set(activeAdapters());
  const row = (name: string, adapter: string, configured: boolean): string[] => [
    esc(name),
    active.has(adapter)
      ? chip("ok", "Will post")
      : configured
        ? chip("wait", `Connected, off in ${env.PUBLISHER} mode`)
        : chip("idle", "Not connected"),
  ];
  return [
    row("Facebook page", "meta", MetaPublisher.isConfigured()),
    row("LinkedIn page", "linkedin", LinkedInPublisher.isConfigured()),
    row("Webhook", "webhook", Boolean(env.PUBLISHER_WEBHOOK_URL)),
  ];
}

function newestBackup(): string {
  const dir = defaultBackupDir();
  const days = existsSync(dir)
    ? readdirSync(dir).flatMap((f) => f.match(/^dm-agent-(\d{4}-\d{2}-\d{2})\.db$/)?.[1] ?? [])
    : [];
  const newest = days.sort().at(-1);
  return newest ? `${esc(newest)}, local copy` : chip("wait", "None found");
}

function jobCounts(ws: string): { failed: number; interrupted: number; unpublished: number } {
  const n = (where: ReturnType<typeof and>): number =>
    db.select({ n: count() }).from(jobs).where(and(eq(jobs.tenantSlug, ws), where)).get()?.n ?? 0;
  return {
    failed: n(eq(jobs.status, "failed")),
    // Unfinished and untouched since before this process started.
    interrupted: n(and(inArray(jobs.status, ["queued", "running"]), lt(jobs.updatedAt, BOOTED_AT))),
    unpublished: n(eq(jobs.status, "approved")),
  };
}

const countChip = (n: number, tone: Tone): string => chip(n > 0 ? tone : "ok", String(n));

export function helpPage(ws: string): string {
  const shows = listShows(ws).length > 0;
  const stories = listStories(ws).length > 0;
  const c = jobCounts(ws);
  const channel = listTenants().includes(ws) && loadTenant(ws).kind === "channel";

  const kind = channel ? "channel" : "company";
  const proof = PROOF_FLOW[kind];
  const slide = (id: string, title: string, html: string): string =>
    `<section data-slide data-title="How dm works"><h2 id="${id}">${esc(title)}</h2>${html}</section>`;

  const body = `${pageHead("Help", "dm finds and drafts. You check and decide.", `<div class="act"><button type="button" class="btn" data-present>Present this page</button></div>`)}
  <div class="present wide">
  ${(stories ? [STORY_JOURNEY] : shows ? [SHOW_JOURNEY] : JOURNEY[kind])
    .map((j, i) =>
      slide(i ? `use-${i + 1}` : "use", j.name, `${flow(j.steps)}<p class="hint">Filled steps are yours. Outlined steps are dm’s.</p>`)
    )
    .join("")}
  ${slide("labels", "Can I say this out loud?", `<ul class="proofs">${LABELS.map(
    ([k, answer, text]) => `<li>${proofLabel(k)}<div><p><strong>${esc(answer)}</strong></p><p class="do">${esc(text)}</p></div></li>`
  ).join("")}</ul>`)}
  ${slide("proof", proof.title, `${proof.html}<p class="hint">${esc(proof.yours)}</p>`)}
  ${slide("pages", "Which page do I open?", `<dl class="kv ask">${(stories ? STORY_PAGES : shows ? SHOW_PAGES : PAGES[kind]).map(([q, where]) => `<dt>${esc(q!)}</dt><dd>${where}</dd>`).join("")}</dl>`)}
  ${slide("limits", "What dm cannot do for you", `<div class="three">${LIMITS.map(
    ([name, items]) => `<div><h3>${esc(name)}</h3><ul>${items.map((l) => `<li>${esc(l)}</li>`).join("")}</ul></div>`
  ).join("")}</div>`)}
  </div>
  <p class="hint">Written from the code on ${REVIEWED_ON}. It does not update itself.</p>

  ${channel ? `<details><summary id="stages">The five stages of a book: what works and what needs a rebuild</summary>
  ${table(["Stage", "Works now", "Needs a rebuild"], STAGE_GAPS.map((r) => r.map(esc)))}</details>` : ""}

  <section><h2 id="now">Settings and state</h2>
  <dl class="kv">
    <dt>Publishing mode</dt><dd><strong>${esc(env.PUBLISHER)}</strong>: ${esc(MODE_MEANING[env.PUBLISHER])}</dd>
    <dt>Web search</dt><dd>${
      searchEnabled()
        ? `${chip("ok", "On")} ${esc(env.SEARCH_PROVIDER)}`
        : `${chip("fail", "Off")} Research will finish with no quoted sources.`
    }</dd>
    <dt>Newest backup</dt><dd>${newestBackup()}</dd>
  </dl>
  <h3>Jobs in this workspace</h3>
  <dl class="kv">
    <dt><a href="/jobs?status=failed">Failed</a></dt><dd data-count="failed">${countChip(c.failed, "fail")}</dd>
    <dt>Interrupted by a restart</dt><dd data-count="interrupted">${countChip(c.interrupted, "wait")}</dd>
    <dt>Approved, not fully published</dt><dd data-count="unpublished">${countChip(c.unpublished, "wait")}</dd>
  </dl>
  <h3>Publishing channels</h3>
  ${table(["Channel", "State"], channelRows())}</section>

  <details><summary>Files to edit when you want different output</summary>
  <p class="hint">Edit the workspace files first, then the templates. Restart the app to apply a change.</p>
  ${table(
    ["To improve", "Edit", "What it controls"],
    FILES.map((l) => [
      `<strong>${esc(l.goal)}</strong>`,
      l.files.map((f) => `<code class="mono">${esc(f)}</code>`).join("<br>"),
      esc(l.how),
    ])
  )}</details>`;

  return layout("Help", body, "/help");
}
