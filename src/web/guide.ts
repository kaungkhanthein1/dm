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
import { listTenants, loadTenant } from "../tenants/loader.js";
import { esc, layout, pageHead } from "./html.js";
import { proofLabel, type Proof } from "./labels.js";

/**
 * Help: one short page. What to do, what the labels mean, what dm cannot do.
 *
 * STEPS, LIMITS and FILES are a written judgement of the code. When a change
 * closes a gap or opens one, edit the line and REVIEWED_ON in the same change.
 * "Settings and state" comes from config and the database and needs no upkeep.
 */
const REVIEWED_ON = "2026-12-24";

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

const STEPS = {
  company: [
    ["Send a brief in Telegram", "dm researches it, then writes a post for each channel with images."],
    ["Open Today", "The next draft is on top, with what stands behind it and what you still have to check. Send /check and its ID to record what you find."],
    ["Check, then decide in Telegram", "Approve, regenerate or save as a draft with the buttons under the post."],
    ["For a client meeting", "Send /dossier and a topic. Copy its points or download the PDF from the Library."],
  ],
  channel: [
    ["Send /scout and a topic in Telegram", "dm ranks books and notes what it read about their rights."],
    ["Open Books", "Each book lists the six things to prove before you record it. Send /check and the book’s ID to record each one."],
    ["Send /episode with the scout’s ID and #1", "You get an episode plan, a Burmese script opening and a cover."],
    ["Read every Burmese draft yourself", "Then send /reviewed and the dossier’s ID. It stays a draft until you do."],
  ],
};

const LABELS: Array<[Proof, string]> = [
  ["quoted", "dm read a page and saved a passage from it. The passage is real. Whether it is right is still your call."],
  ["record", "A fact from dm’s database or your own files, such as a date, a count or a case study."],
  ["unverified", "Written by AI, or found once. The line says what to check."],
  ["missing", "Nothing on file."],
  ["you", "You checked it and recorded it with /check in Telegram. Your note, link and date are shown. It is your judgement, not legal clearance."],
];

const LIMITS = [
  "dm compares only the numbers and client names in a post with its quotes, your brief and your files. A match means the same text was found, not that the claim is true. Read every post before you approve it.",
  "Rights notes on books are AI-written and carry no quotes. Never record on the strength of one.",
  "Burmese drafts can contain a word from another script.",
  "Live posting has been tested against stand-in services only, never a real page. Facebook and LinkedIn get one image, X and Threads are copy and paste.",
  "The monthly budget warns you. It does not stop spending.",
  "The deploy setup has no HTTPS, so the dashboard password travels unencrypted. Backups stay on the same server and are lost with it.",
];

// ── Files behind each output ───────────────────────────────────────────

const FILES: Array<{ goal: string; files: string[]; how: string }> = [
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
  const c = jobCounts(ws);
  const channel = listTenants().includes(ws) && loadTenant(ws).kind === "channel";

  const body = `${pageHead("Help", "How to use dm, what its labels mean, and what it cannot do yet.")}
  <section><h2 id="use">Using ${channel ? "the audiobook desk" : "dm for marketing"}</h2>
  <ol class="steps">${STEPS[channel ? "channel" : "company"]
    .map(([what, why]) => `<li><strong>${esc(what)}.</strong> ${esc(why)}</li>`)
    .join("")}</ol></section>

  <section><h2 id="labels">What the labels mean</h2>
  <ul class="proofs">${LABELS.map(([k, text]) => `<li>${proofLabel(k)}<div><p>${esc(text)}</p></div></li>`).join("")}</ul></section>

  <section><h2 id="limits">What dm cannot do yet</h2>
  <ul>${LIMITS.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>
  <p class="hint">Written from the code on ${REVIEWED_ON}. It does not update itself.</p></section>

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
