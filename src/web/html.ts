/**
 * Server-rendered dashboard views.
 *
 * House rules kept from the renderer: no external fonts, no CDN, no network
 * requests at all — the box is the only dependency. Every value that came
 * from the database, the LLM or a URL passes through esc() first: research
 * briefs and captions are model output, so they are untrusted input.
 *
 * Styling lives in styles.css (loaded from disk, still zero network). Brand
 * tokens come from the tenant YAML through the loader — never hardcoded.
 */
import { readFileSync } from "node:fs";
import { listTenants, loadTenant } from "../tenants/loader.js";

export function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Escape then turn a URL into a link — refuses anything that isn't http(s). */
function safeLink(url: string, label?: string): string {
  const trimmed = String(url ?? "").trim();
  if (!/^https?:\/\//i.test(trimmed)) return esc(label ?? trimmed);
  return `<a href="${esc(trimmed)}" target="_blank" rel="noopener noreferrer nofollow">${esc(
    label ?? trimmed
  )}</a>`;
}

/** Status → tone. Amber = needs you, red = failed, green = done, gray = idle. */
const STATUS_TONE: Record<string, "ok" | "wait" | "fail" | "idle"> = {
  queued: "idle",
  running: "wait",
  awaiting_approval: "wait",
  approved: "ok",
  published: "ok",
  draft: "idle",
  regenerating: "wait",
  completed: "ok",
  archived: "idle",
  failed: "fail",
  approve: "ok",
  regenerate: "wait",
};

function chip(label: string): string {
  const tone = STATUS_TONE[label] ?? "idle";
  return `<span class="chip chip-${tone}">${esc(label.replace(/_/g, " "))}</span>`;
}

function fmtDate(ms: number | null | undefined): string {
  if (!ms) return "—";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

const NAV = [
  ["/", "Today"],
  ["/jobs", "Work"],
  ["/research", "Research"],
  ["/intel", "Visibility"],
] as const;

/** What every job status means — shown wherever statuses appear. */
const STATUS_MEANINGS: Array<[string, string]> = [
  ["queued", "waiting for a free worker"],
  ["running", "research or writing in progress"],
  ["awaiting_approval", "finished — waiting for your tap in Telegram"],
  ["approved", "you approved it; publishing is next"],
  ["published", "posted to the channel"],
  ["completed", "finished — research briefs skip approval"],
  ["archived", "set aside, will not publish"],
  ["failed", "errored — the error is on the job page"],
];

function statusLegend(): string {
  return `<div class="glossary">${STATUS_MEANINGS.map(
    ([s, m]) => `<div>${chip(s)}<span>${esc(m)}</span></div>`
  ).join("")}</div>`;
}

/** Legend block for a page that shows statuses. */
function legendBlock(title: string): string {
  return `<div style="margin-top:14px;border-top:1px dotted var(--line);padding-top:12px">
    <span class="legend-title">${esc(title)}</span>${statusLegend()}</div>`;
}

/** Numbered pipeline steps — "how work moves through the agent". */
function flow(steps: Array<[string, string]>): string {
  return `<div class="flow">${steps
    .map(
      ([name, what], i) =>
        `<div class="step"><b>${String(i + 1).padStart(2, "0")} · ${esc(
          name
        )}</b><span>${esc(what)}</span></div>`
    )
    .join("")}</div>`;
}

/**
 * Brand tokens, read from tenant YAML through the loader (AGENT.md rule 1).
 * With exactly one tenant on disk the header carries its name and colors;
 * with several (or none) the header stays neutral so no tenant gets billing.
 */
function shell(): { label: string; kind: string; ink: string; accent: string } {
  try {
    const slugs = listTenants();
    if (slugs.length === 1) {
      const brand = loadTenant(slugs[0]!).brand;
      return {
        label: brand.name,
        kind: "growth desk",
        ink: brand.visual.colors.bg,
        accent: brand.visual.colors.primary,
      };
    }
  } catch {
    /* no tenant folder on disk — fall through to the neutral shell */
  }
  return { label: "Growth desk", kind: "", ink: "#14211C", accent: "#146C43" };
}

type Shell = ReturnType<typeof shell>;

const STYLES = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

function head(title: string, s: Shell): string {
  return `<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${esc(title)} · DM Agent</title>
<style>${STYLES}
:root{--ink:${esc(s.ink)};--accent:${esc(s.accent)}}</style>`;
}

function brandTag(s: Shell): string {
  const kind = s.kind ? ` <span class="brand-kind">${esc(s.kind)}</span>` : "";
  return `<span class="brand-dot"></span>${esc(s.label)}${kind}`;
}

export function layout(title: string, body: string, active = ""): string {
  const s = shell();
  const nav = NAV.map(
    ([href, label]) =>
      `<a href="${href}" class="${active === href ? "on" : ""}">${label}</a>`
  ).join("");
  return `<!doctype html>
<html lang="en">
<head>
${head(title, s)}
</head>
<body>
<header>
  <a class="brand" href="/">${brandTag(s)}</a>
  <nav>${nav}</nav>
  <div class="spacer"></div>
  <a class="signout" href="/logout">Sign out</a>
</header>
<main>${body}</main>
<footer><span>${esc(s.label)}${s.kind ? ` ${s.kind}` : ""} · read-only console</span><span>timestamps in UTC</span></footer>
</body>
</html>`;
}

/** 404 / 500 — same tokens, no nav (nothing to navigate yet). */
export function errorPage(
  code: number,
  title: string,
  message: string,
  backHref = "/",
  backLabel = "Back to Today"
): string {
  const s = shell();
  return `<!doctype html>
<html lang="en">
<head>
${head(title, s)}
</head>
<body>
<header><a class="brand" href="/">${brandTag(s)}</a></header>
<main class="error-page">
  <p class="code">${code}</p>
  <h1>${esc(title)}</h1>
  <p>${esc(message)}</p>
  <p><a href="${esc(backHref)}">${esc(backLabel)}</a></p>
</main>
</body>
</html>`;
}

// ── Login ────────────────────────────────────────────────────────────────
export function loginPage(error?: string): string {
  const s = shell();
  return `<!doctype html>
<html lang="en">
<head>
${head("Sign in", s)}
</head>
<body>
<form class="login" method="post" action="/login">
  <p class="head">${esc(s.label)}</p>
  <p class="tag">Read-only console — every action happens in Telegram.</p>
  ${error ? `<div class="err">${esc(error)}</div>` : ""}
  <label for="pw">Password</label>
  <input id="pw" name="password" type="password" autocomplete="current-password" autofocus required>
  <button type="submit">Sign in</button>
  <p class="foot">Research briefs, drafts, your approval queue, published results and
  visibility tracking — one place to see what the agent has done for you.</p>
</form>
</body>
</html>`;
}

// ── Overview ─────────────────────────────────────────────────────────────
export interface OverviewData {
  stats: Array<[string, number | string]>;
  statusCounts: Array<[string, number]>;
  recentJobs: Array<{
    id: string;
    tenantSlug: string;
    type: string;
    status: string;
    prompt: string;
    createdAt: number;
  }>;
  recentApprovals: Array<{ jobId: string; decision: string; decidedAt: number }>;
  publications: Array<{
    jobId: string;
    channel: string;
    adapter: string;
    status: string;
    publishedAt: number | null;
  }>;
  system: Record<string, unknown>;
}

export function overviewPage(d: OverviewData): string {
  const max = Math.max(1, ...d.statusCounts.map(([, n]) => n));
  const statusBars = d.statusCounts.length
    ? d.statusCounts
        .map(
          ([s, n]) => `<div style="margin-bottom:11px">
        <div style="display:flex;justify-content:space-between;font-size:13px">
          <span>${chip(s)}</span><span class="muted">${n}</span></div>
        <div class="bar"><i style="width:${Math.round((n / max) * 100)}%"></i></div>
      </div>`
        )
        .join("")
    : `<p class="muted">No jobs yet.</p>`;

  const stats = d.stats
    .map(
      ([label, n]) =>
        `<div class="card stat"><div class="n">${esc(n)}</div><div class="l">${esc(label)}</div></div>`
    )
    .join("");

  const jobs = d.recentJobs.length
    ? `<table><thead><tr><th>Prompt</th><th>Type</th><th>Status</th><th>Created</th></tr></thead><tbody>
      ${d.recentJobs
        .map(
          (j) => `<tr>
          <td><a class="rowlink" href="/jobs/${esc(j.id)}">${esc(j.prompt.slice(0, 72))}${
            j.prompt.length > 72 ? "…" : ""
          }</a><div class="mono">${esc(j.id)}</div></td>
          <td class="muted">${esc(j.type)}</td>
          <td>${chip(j.status)}</td>
          <td class="muted" style="white-space:nowrap">${fmtDate(j.createdAt)}</td>
        </tr>`
        )
        .join("")}
      </tbody></table>`
    : `<div class="empty">Nothing yet — send the bot <span class="mono">/create …</span> to run the first job.</div>`;

  const approvals = d.recentApprovals.length
    ? `<table><thead><tr><th>Job</th><th>Decision</th><th>When</th></tr></thead><tbody>
      ${d.recentApprovals
        .map(
          (a) => `<tr><td><a href="/jobs/${esc(a.jobId)}" class="mono">${esc(a.jobId)}</a></td>
          <td>${chip(a.decision)}</td><td class="muted">${fmtDate(a.decidedAt)}</td></tr>`
        )
        .join("")}</tbody></table>`
    : `<div class="empty">No decisions recorded yet.</div>`;

  const pubs = d.publications.length
    ? `<table><thead><tr><th>Job</th><th>Channel</th><th>Adapter</th><th>Status</th><th>Published</th></tr></thead><tbody>
      ${d.publications
        .map(
          (p) => `<tr><td><a href="/jobs/${esc(p.jobId)}" class="mono">${esc(p.jobId)}</a></td>
          <td>${esc(p.channel)}</td><td class="muted">${esc(p.adapter)}</td>
          <td>${chip(p.status)}</td><td class="muted">${fmtDate(p.publishedAt)}</td></tr>`
        )
        .join("")}</tbody></table>`
    : `<div class="empty">Nothing published — the publisher is set to <span class="mono">dryrun</span>.</div>`;

  const sys = Object.entries(d.system)
    .map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(
      typeof v === "object" ? JSON.stringify(v) : String(v)
    )}</dd>`)
    .join("");

  return layout(
    "Overview",
    `<h1>Overview</h1>
     <p class="sub">Read-only console for the DM agent — every research run, content package,
     approval and publication the Telegram bot has handled for Co-define, straight from its database.</p>
     <div class="grid stats">${stats}</div>
     ${flow([
       ["Telegram", "you send /create, /research or paste a brief"],
       ["Research", "live web search builds a sourced brief"],
       ["Content", "copy is written, scored and repaired until it passes"],
       ["Approval", "you approve, regenerate or save from inline buttons"],
       ["Publish", "posted to the channel — only after your approval"],
     ])}
     <div class="note"><strong>Nothing leaves your accounts unattended.</strong> The agent drafts
     and researches on its own; publishing always waits for your tap in Telegram.
     Failures alert you once, then stay quiet until they recover.</div>

     <h2>Pipeline by status</h2>
     <p class="purpose">Where every job sits in the lifecycle right now.</p>
     <div class="card">${statusBars}${legendBlock("Status key")}</div>

     <h2>Recent jobs</h2>
     <p class="purpose">Newest first — open a row for its scores, copy, rendered designs and full history.</p>
     ${jobs}

     <h2>Approval history</h2>
     <p class="purpose">Every decision you made from Telegram's inline buttons — approve, regenerate copy or design, save draft, archive.</p>
     ${approvals}

     <h2>Publications</h2>
     <p class="purpose">Per-channel delivery results with permalinks. The publisher is currently set to
     <span class="mono">dryrun</span>: attempts are recorded here, nothing is actually posted yet.</p>
     ${pubs}

     <h2>System</h2>
     <p class="purpose">Live process health from <span class="mono">/health</span> — bot connection, renderer, tenant list, uptime.</p>
     <div class="card"><dl class="kv">${sys}</dl></div>`,
    "/"
  );
}

// ── Jobs list ────────────────────────────────────────────────────────────
export function jobsPage(
  jobs: Array<{
    id: string;
    tenantSlug: string;
    type: string;
    status: string;
    prompt: string;
    createdAt: number;
    updatedAt: number;
    error: string | null;
  }>,
  filter: string
): string {
  const filters = ["all", "awaiting_approval", "completed", "published", "failed", "archived"]
    .map(
      (f) =>
        `<a href="/jobs${f === "all" ? "" : `?status=${f}`}" class="${
          filter === f ? "on" : ""
        }">${f.replace(/_/g, " ")}</a>`
    )
    .join("");

  const rows = jobs.length
    ? jobs
        .map(
          (j) => `<tr>
        <td><a class="rowlink" href="/jobs/${esc(j.id)}">${esc(j.prompt.slice(0, 80))}${
            j.prompt.length > 80 ? "…" : ""
          }</a><div class="mono">${esc(j.id)}</div></td>
        <td class="muted">${esc(j.tenantSlug)}</td>
        <td class="muted">${esc(j.type)}</td>
        <td>${chip(j.status)}${
            j.error ? `<div class="mono" style="color:#F87171;margin-top:5px">${esc(j.error.slice(0, 90))}</div>` : ""
          }</td>
        <td class="muted" style="white-space:nowrap">${fmtDate(j.createdAt)}</td>
      </tr>`
        )
        .join("")
    : "";

  return layout(
    "Jobs",
    `<h1>Jobs</h1>
     <p class="sub">${jobs.length} job${jobs.length === 1 ? "" : "s"}${
       filter === "all" ? "" : ` · filtered by ${esc(filter.replace(/_/g, " "))}`
     } — one row per request the bot accepted: <span class="mono">/create</span>,
     <span class="mono">/research</span>, a pasted brief, or the scheduled Tier A digest.</p>
     <div class="note"><strong>Lifecycle:</strong> queued → running → awaiting_approval →
     approved → published. Research briefs skip approval and end at
     <span class="mono">completed</span>. Failed jobs keep their error on the row —
     open one to see what went wrong.</div>
     <div class="filters">${filters}</div>
     <p class="purpose">Newest first. Click any prompt for the full package: scores, captions,
     designs, approvals and publication verdicts.</p>
     ${
       jobs.length
         ? `<table><thead><tr><th>Prompt</th><th>Tenant</th><th>Type</th><th>Status</th><th>Created</th></tr></thead><tbody>${rows}</tbody></table>${legendBlock("Status key")}`
         : `<div class="empty">No jobs match this filter.</div>`
     }`,
    "/jobs"
  );
}

// ── Job detail ───────────────────────────────────────────────────────────
export interface JobDetail {
  id: string;
  tenantSlug: string;
  type: string;
  status: string;
  prompt: string;
  createdAt: number;
  updatedAt: number;
  error: string | null;
  brief: { topic?: string } | null;
  pkg: Record<string, unknown> | null;
  images: Array<{ name: string; url: string; size: number }>;
  approvals: Array<{ decision: string; decidedByChatId: string; decidedAt: number }>;
  publications: Array<{
    channel: string;
    adapter: string;
    status: string;
    externalId: string | null;
    error: string | null;
    publishedAt: number | null;
  }>;
}

export function jobPage(j: JobDetail): string {
  const scores = (j.pkg?.scores ?? null) as Record<string, number> | null;
  const quality = (j.pkg?.quality ?? null) as Record<string, unknown> | null;
  const channels = (j.pkg?.channels ?? null) as
    | Array<{ channel: string; caption: string; charLimit?: number }>
    | null;
  const web = (j.pkg?.webSnippet ?? null) as
    | { title: string; metaDescription: string; headings: string[]; body: string }
    | null;
  const aeo = (j.pkg?.aeoReport ?? null) as
    | { answerBlock?: { question: string; answer: string } }
    | null;
  const communities = (j.pkg?.targetCommunities ?? null) as
    | Array<{ name: string; platform: string; why?: string; url?: string }>
    | null;
  const grounding = (j.pkg?.grounding ?? null) as
    | { source: string; topic: string }
    | null;

  const scoreCards = scores
    ? `<div class="grid stats">
        ${Object.entries(scores)
          .map(
            ([k, v]) =>
              `<div class="card stat"><div class="n">${esc(v)}</div><div class="l">${esc(k)}</div></div>`
          )
          .join("")}
      </div>`
    : "";

  const qualityRows = quality
    ? Object.entries(quality)
        .map(([k, v]) => {
          const val = Array.isArray(v)
            ? v.length
              ? v.map((x) => esc(String(x))).join("<br>")
              : "none"
            : String(v);
          return `<dt>${esc(k)}</dt><dd>${val}</dd>`;
        })
        .join("")
    : "";

  const channelBlocks = channels?.length
    ? `<h2>Channel captions</h2>
       <p class="purpose">One caption per channel, already trimmed to that platform's character
       limit — copy-paste ready, and what gets sent if you approve.</p>
       ${channels
        .map(
          (c) => `<div class="card" style="margin-bottom:12px">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:9px">
          <strong style="text-transform:uppercase;letter-spacing:.6px;font-size:13px">${esc(c.channel)}</strong>
          <span class="muted" style="font-size:13px">${c.caption.length}${
            c.charLimit ? ` / ${esc(c.charLimit)}` : ""
          } chars</span>
        </div>
        <div class="pre" style="white-space:pre-wrap">${esc(c.caption)}</div>
      </div>`
        )
        .join("")}`
    : "";

  const body = j.brief?.topic
    ? `<h2>Research</h2>
       <p class="purpose">The brief this content was grounded in — auto-attached so claims
       can be traced back to sources.</p>
       <div class="card"><div class="kv">
         <dt>Topic</dt><dd>${esc(j.brief.topic)}</dd>
         <dt>Brief</dt><dd><a href="/research/${esc(j.id)}">Open full brief →</a></dd>
       </div></div>`
    : "";

  const images = j.images.length
    ? `<h2>Rendered designs (${j.images.length})</h2>
       <p class="purpose">Deterministic HTML/CSS → PNG renders (no image model) — the exact
       creatives that publish when you approve. Click to open full size.</p>
       <div class="gallery">
        ${j.images
          .map(
            (img) =>
              `<figure><a href="${esc(img.url)}" target="_blank"><img src="${esc(
                img.url
              )}" loading="lazy" alt="${esc(img.name)}"></a><figcaption>${esc(
                img.name
              )} · ${fmtBytes(img.size)}</figcaption></figure>`
          )
          .join("")}
      </div>`
    : "";

  const approvalRows = j.approvals.length
    ? `<table><thead><tr><th>Decision</th><th>By chat</th><th>When</th></tr></thead><tbody>
        ${j.approvals
          .map(
            (a) =>
              `<tr><td>${chip(a.decision)}</td><td class="mono">${esc(
                a.decidedByChatId
              )}</td><td class="muted">${fmtDate(a.decidedAt)}</td></tr>`
          )
          .join("")}</tbody></table>`
    : `<div class="empty">Awaiting a decision in Telegram.</div>`;

  const pubRows = j.publications.length
    ? `<table><thead><tr><th>Channel</th><th>Adapter</th><th>Status</th><th>External ID</th><th>Published</th></tr></thead><tbody>
        ${j.publications
          .map(
            (p) =>
              `<tr><td>${esc(p.channel)}</td><td class="muted">${esc(p.adapter)}</td>
              <td>${chip(p.status)}</td><td class="mono">${esc(p.externalId ?? "—")}</td>
              <td class="muted">${fmtDate(p.publishedAt)}${
                p.error ? `<div class="mono" style="color:#F87171">${esc(p.error)}</div>` : ""
              }</td></tr>`
          )
          .join("")}</tbody></table>`
    : `<div class="empty">Not published.</div>`;

  const aeoBlock = aeo?.answerBlock
    ? `<h2>AEO answer block</h2>
        <p class="purpose">A direct question-and-answer pair written so ChatGPT, Perplexity and
        Google's AI overview can quote it verbatim.</p>
        <div class="card">
        <p style="margin-top:0"><strong>${esc(aeo.answerBlock.question)}</strong></p>
        <p class="muted" style="margin-bottom:0">${esc(aeo.answerBlock.answer)}</p></div>`
    : "";

  const commBlock = communities?.length
    ? `<h2>Target communities</h2>
        <p class="purpose">Where this content should be seeded first — the places your buyers
        already read. Chosen from the research brief, not guessed.</p>
        <ul>${communities
        .map(
          (c) =>
            `<li><strong>${esc(c.name)}</strong> <span class="muted">(${esc(c.platform)})</span>${
              c.url ? ` — ${safeLink(c.url)}` : ""
            }${c.why ? `<div class="muted" style="font-size:13px">${esc(c.why)}</div>` : ""}</li>`
        )
        .join("")}</ul>`
    : "";

  const TYPE_PURPOSE: Record<string, string> = {
    research: "Live web search → a structured brief with sources, angles and keywords. No approval needed.",
    content:
      "The writing pipeline: copy package, per-channel captions, deterministic scores and rendered designs — waiting for your approval before anything publishes.",
  };

  return layout(
    "Job",
    `<h1>${esc(j.prompt.slice(0, 110))}</h1>
     <p class="sub"><span class="mono">${esc(j.id)}</span> — ${esc(
       TYPE_PURPOSE[j.type] ?? "Pipeline job run by the agent."
     )}</p>
     <div class="kv" style="margin-bottom:22px">
       <dt>Status</dt><dd>${chip(j.status)}</dd>
       <dt>Tenant</dt><dd>${esc(j.tenantSlug)}</dd>
       <dt>Type</dt><dd>${esc(j.type)}</dd>
       <dt>Created</dt><dd>${fmtDate(j.createdAt)}</dd>
       <dt>Updated</dt><dd>${fmtDate(j.updatedAt)}</dd>
       ${grounding ? `<dt>Grounding</dt><dd>${esc(grounding.source)} · ${esc(grounding.topic)}</dd>` : ""}
       ${j.error ? `<dt>Error</dt><dd style="color:#F87171">${esc(j.error)}</dd>` : ""}
     </div>
     ${scoreCards}
     ${
       scores
         ? `<div class="note"><strong>What the numbers mean:</strong> deterministic 0–100 checks —
            <strong>substance</strong> (structure, facts, a real CTA), <strong>seo</strong> (on-page
            elements), <strong>aeo</strong> (answer-engine readiness), <strong>geo</strong>
            (generative-search citation readiness). <strong>overall</strong> weights substance at
            40% — a copy that converts beats a copy that merely scores.</div>`
         : ""
     }
     ${qualityRows ? `<h2>Quality details</h2><p class="purpose">The raw checks behind the scores — word counts, spec compliance, grounding and what the repair pass fixed.</p><div class="card"><dl class="kv">${qualityRows}</dl></div>` : ""}
     ${channelBlocks}
     ${
       web
         ? `<h2>Web snippet</h2>
            <p class="purpose">Ready-to-paste page copy for the site: title, meta description,
            headings and body — written to rank and to be quoted by answer engines.</p>
            <div class="card">
            <div class="kv">
              <dt>Title</dt><dd>${esc(web.title)}</dd>
              <dt>Meta description</dt><dd>${esc(web.metaDescription)}</dd>
              <dt>Headings</dt><dd>${web.headings.map(esc).join("<br>")}</dd>
            </div>
            <div class="pre" style="margin-top:12px">${esc(web.body)}</div></div>`
         : ""
     }
     ${aeoBlock}
     ${commBlock}
     ${body}
     ${images}
     <h2>Approvals</h2>
     <p class="purpose">Your Telegram decisions on this job — ✅ approve &amp; publish, 🔄 regenerate
     design, ✍️ regenerate copy, 💾 save draft. Decisions are recorded here with the chat they came from.</p>
     ${approvalRows}
     <h2>Publications</h2>
     <p class="purpose">What happened when each channel was attempted: verdict, permalink and error
     if any. Currently dry-run — recorded, not sent.</p>
     ${pubRows}
     <details><summary>Raw output JSON</summary><div class="pre" style="margin-top:12px">${esc(
       JSON.stringify(j.pkg ?? j.brief ?? {}, null, 2)
     )}</div></details>`,
    "/jobs"
  );
}

// ── Research ─────────────────────────────────────────────────────────────
export function researchListPage(
  briefs: Array<{ id: string; jobId: string; topic: string; createdAt: number }>
): string {
  const rows = briefs.length
    ? briefs
        .map(
          (b) => `<tr>
        <td><a class="rowlink" href="/research/${esc(b.id)}">${esc(b.topic)}</a></td>
        <td><a href="/jobs/${esc(b.jobId)}" class="mono">${esc(b.jobId)}</a></td>
        <td class="muted" style="white-space:nowrap">${fmtDate(b.createdAt)}</td>
      </tr>`
        )
        .join("")
    : "";

  return layout(
    "Research",
    `<h1>Research</h1>
     <p class="sub">${briefs.length} brief${briefs.length === 1 ? "" : "s"} — each grounded in
     <strong>live web search</strong>, every claim traceable to a listed source. These briefs are
     the raw material the content engine writes from.</p>
     <p class="purpose">Newest first — open one to see its sources, pain points, trending angles,
     keyword clusters and the communities to post in.</p>
     ${
       briefs.length
         ? `<table><thead><tr><th>Topic</th><th>Job</th><th>Created</th></tr></thead><tbody>${rows}</tbody></table>`
         : `<div class="empty">No briefs yet — run <span class="mono">/create …</span> in Telegram.</div>`
     }`,
    "/research"
  );
}

export function researchDetailPage(
  id: string,
  jobId: string,
  createdAt: number,
  brief: Record<string, unknown>
): string {
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
  const pain = list(brief.painPoints);
  const angles = list(brief.trendingAngles);
  const outreach = list(brief.outreachAngles);
  const ideas = list(brief.contentIdeas);
  const clusters = Array.isArray(brief.keywordClusters)
    ? (brief.keywordClusters as Array<{ cluster: string; keywords: string[] }>)
    : [];
  const communities = Array.isArray(brief.communities)
    ? (brief.communities as Array<{
        name: string;
        platform: string;
        why?: string;
        url?: string;
      }>)
    : [];
  const sources = Array.isArray(brief.sources)
    ? (brief.sources as Array<{ title: string; url: string }>)
    : [];

  const ul = (items: string[]): string =>
    items.length ? `<ul>${items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : `<p class="muted">None.</p>`;

  const sect = (title: string, purpose: string, content: string): string =>
    `<h2>${esc(title)}</h2><p class="purpose">${esc(purpose)}</p>${content}`;

  return layout(
    "Research brief",
    `<h1>${esc(String(brief.topic ?? "Research brief"))}</h1>
     <p class="sub"><span class="mono">${esc(id)}</span> · created ${fmtDate(createdAt)} ·
       <a href="/jobs/${esc(jobId)}">open job →</a></p>

     <div class="note"><strong>Objective.</strong> ${esc(String(brief.objective ?? ""))}</div>

     ${
       sources.length
         ? sect(
             `Sources (${sources.length})`,
             "The live pages this brief was built from — open any of them to verify a claim.",
             `<ul>${sources.map((s) => `<li>${safeLink(s.url, s.title)}</li>`).join("")}</ul>`
           )
         : ""
     }

     ${sect("Pain points", "What buyers complain about, in their own words — the raw material for copy that converts.", ul(pain))}
     ${sect("Trending angles", "Topics gaining heat in this market right now, worth riding while they last.", ul(angles))}
     ${sect("Outreach angles", "Openers that map onto the pain points above — for DMs and comment-section replies.", ul(outreach))}
     ${sect("Content ideas", "Draft posts and articles sized to the keyword clusters below.", ul(ideas))}

     ${sect(
       "Communities",
       "Where this topic is actually discussed — seed content here first instead of posting into the void.",
       communities.length
         ? `<ul>${communities
             .map(
               (c) =>
                 `<li><strong>${esc(c.name)}</strong> <span class="muted">(${esc(
                   c.platform
                 )})</span>${c.url ? ` — ${safeLink(c.url)}` : ""}${
                   c.why ? `<div class="muted" style="font-size:13px">${esc(c.why)}</div>` : ""
                 }</li>`
             )
             .join("")}</ul>`
         : `<p class="muted">None.</p>`
     )}

     ${sect(
       "Keyword clusters",
       "Grouped search terms — each cluster is one content target, not five separate posts.",
       clusters.length
         ? clusters
             .map(
               (c) => `<div class="card" style="margin-bottom:11px">
               <strong>${esc(c.cluster)}</strong>
               <div class="pill-row">${(c.keywords ?? [])
                 .map((k) => `<span class="pill">${esc(k)}</span>`)
                 .join("")}</div></div>`
             )
             .join("")
         : `<p class="muted">None.</p>`
     )}

     <details><summary>Raw brief JSON</summary><div class="pre" style="margin-top:12px">${esc(
       JSON.stringify(brief, null, 2)
     )}</div></details>`,
    "/research"
  );
}

// ── Tier A intelligence ──────────────────────────────────────────────────
export interface IntelRank {
  keyword: string;
  position: number | null;
  previous: number | null;
  delta: number | null;
  entered: boolean;
  left: boolean;
  checkedAt: number;
  top: Array<{ title: string; url: string }>;
}

export interface IntelCompetitor {
  name: string;
  url: string;
  status: string;
  summary: string | null;
  error: string | null;
  textLength: number;
  createdAt: number;
}

export interface IntelView {
  tenantSlug: string;
  site: string;
  scheduleNote: string;
  ranks: IntelRank[];
  competitors: IntelCompetitor[];
  changes: Array<{ name: string; summary: string | null; createdAt: number }>;
  runs: Array<{
    kind: string;
    status: string;
    detail: string;
    alerts: number;
    error: string | null;
    startedAt: number;
  }>;
}

function rankCell(r: IntelRank): string {
  if (r.entered) return `<span class="chip" style="color:#4ADE80;border-color:#4ADE8040;background:#4ADE8014">#${r.position ?? "?"} new</span>`;
  if (r.left) return `<span class="chip" style="color:#F87171;border-color:#F8717140;background:#F8717114">left top 10</span>`;
  if (r.position === null) return `<span class="muted">not in top 10</span>`;
  const move =
    r.delta === null
      ? `<span class="muted">—</span>`
      : r.delta > 0
        ? `<span style="color:#4ADE80">▲ ${r.delta}</span>`
        : `<span style="color:#FBBF24">▼ ${Math.abs(r.delta)}</span>`;
  return `<strong>#${r.position}</strong> <span class="muted" style="font-size:12px">was #${
    r.previous ?? "—"
  }</span> ${move}`;
}

export function intelPage(views: IntelView[]): string {
  if (!views.length) {
    return layout(
      "Intel",
      `<h1>Tier A intelligence</h1>
       <p class="sub">Competitor watch, rank tracking and the daily market digest.</p>
       <div class="empty">No tenant has an <span class="mono">intelligence.yaml</span> yet.<br>
       Add <span class="mono">tenants/&lt;slug&gt;/intelligence.yaml</span> to switch monitoring on.</div>`,
      "/intel"
    );
  }

  const blocks = views.map((v) => {
    const rankRows = v.ranks.length
      ? v.ranks
          .map(
            (r) => `<tr>
          <td>${esc(r.keyword)}</td>
          <td>${rankCell(r)}</td>
          <td class="muted" style="white-space:nowrap">${fmtDate(r.checkedAt)}</td>
          <td>${
            r.top.length
              ? `<details><summary class="muted">${r.top.length} ranked above</summary><ul>${r.top
                  .map((t) => `<li>${safeLink(t.url, t.title)}</li>`)
                  .join("")}</ul></details>`
              : `<span class="muted">—</span>`
          }</td>
        </tr>`
          )
          .join("")
      : `<tr><td colspan="4" class="muted">No rank checks yet — first sweep runs a minute after boot.</td></tr>`;

    const compRows = v.competitors.length
      ? v.competitors
          .map(
            (c) => `<tr>
          <td><strong>${esc(c.name)}</strong><div class="mono">${safeLink(c.url)}</div></td>
          <td>${chip(c.status)}${
            c.status === "error"
              ? `<div class="mono" style="color:#F87171;margin-top:5px">${esc(c.error ?? "")}</div>`
              : `<div class="muted" style="font-size:12px;margin-top:5px">${c.textLength.toLocaleString()} chars</div>`
          }</td>
          <td>${esc(c.summary ?? (c.status === "ok" ? "no change since last check" : ""))}</td>
          <td class="muted" style="white-space:nowrap">${fmtDate(c.createdAt)}</td>
        </tr>`
          )
          .join("")
      : `<tr><td colspan="4" class="muted">No competitors configured.</td></tr>`;

    const changeRows = v.changes.length
      ? v.changes
          .map(
            (c) => `<li><strong>${esc(c.name)}</strong> — ${esc(c.summary ?? "content changed")}
            <span class="muted" style="font-size:12px">· ${fmtDate(c.createdAt)}</span></li>`
          )
          .join("")
      : `<li class="muted">No changes detected yet.</li>`;

    const runRows = v.runs.length
      ? v.runs
          .map(
            (r) => `<tr>
          <td>${esc(r.kind)}</td>
          <td>${chip(r.status)}</td>
          <td>${esc(r.detail)}</td>
          <td class="muted" style="white-space:nowrap">${fmtDate(r.startedAt)}</td>
        </tr>`
          )
          .join("")
      : `<tr><td colspan="4" class="muted">No runs recorded yet.</td></tr>`;

    return `<h1 style="margin-top:8px">${esc(v.tenantSlug)} · Tier A</h1>
      <p class="sub">${safeLink(v.site)} · ${esc(v.scheduleNote)}</p>

      <div class="note"><strong>The early-warning system.</strong> Tier A is internal and
      read-only, tuned to this tenant: rival agencies are fetched and diffed daily, your own
      keywords are checked against live search, and a market digest is queued as a normal
      research job. Telegram only pings you when something actually moves — a real page change,
      a rank shift, or a task breaking (once, then silence until it recovers).</div>

      <h2>Rank tracking</h2>
      <p class="purpose">Where your domain sits in the top 10 for each primary keyword, checked
      every 24 h against live search. "Above us" lists exactly who you have to beat.</p>
      <table><thead><tr><th>Keyword</th><th>Position</th><th>Checked</th><th>Above us</th></tr></thead>
      <tbody>${rankRows}</tbody></table>

      <h2>Competitor watch</h2>
      <p class="purpose">Each rival's homepage fetched on schedule, stripped to text and compared
      byte-for-byte with the last stored copy — only real changes are kept and alerted, so the
      log stays signal, not noise.</p>
      <table><thead><tr><th>Site</th><th>Status</th><th>Last change</th><th>When</th></tr></thead>
      <tbody>${compRows}</tbody></table>

      <h2>Change log</h2>
      <p class="purpose">What actually changed on a rival's site, summarised in one line —
      the "why should I care" version for your morning scan.</p>
      <div class="card"><ul style="margin:0">${changeRows}</ul></div>

      <h2>Scheduler runs</h2>
      <p class="purpose">The 15-minute sweep's history: which task ran, whether it succeeded,
      how many alerts it sent. This is also where a silently broken task shows up first.</p>
      <table><thead><tr><th>Task</th><th>Status</th><th>Detail</th><th>Started</th></tr></thead>
      <tbody>${runRows}</tbody></table>`;
  });

  return layout("Intel", blocks.join('<hr style="border:none;border-top:1px solid var(--line);margin:34px 0">'), "/intel");
}
