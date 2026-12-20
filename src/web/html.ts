/**
 * Server-rendered dashboard views.
 *
 * House rules kept from the renderer: no external fonts, no CDN, no network
 * requests at all — the box is the only dependency. Every value that came
 * from the database, the LLM or a URL passes through esc() first: research
 * briefs and captions are model output, so they are untrusted input.
 */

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

const STATUS_COLOR: Record<string, string> = {
  queued: "#A3B3AC",
  running: "#4ADE80",
  awaiting_approval: "#FBBF24",
  approved: "#4ADE80",
  published: "#4ADE80",
  draft: "#A3B3AC",
  regenerating: "#FBBF24",
  completed: "#4ADE80",
  archived: "#A3B3AC",
  failed: "#F87171",
  approve: "#4ADE80",
  regenerate: "#FBBF24",
};

function chip(label: string): string {
  const color = STATUS_COLOR[label] ?? "#A3B3AC";
  return `<span class="chip" style="color:${color};border-color:${color}40;background:${color}14">${esc(
    label.replace(/_/g, " ")
  )}</span>`;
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
  ["/", "Overview"],
  ["/jobs", "Jobs"],
  ["/research", "Research"],
  ["/intel", "Intel"],
] as const;

export function layout(title: string, body: string, active = ""): string {
  const nav = NAV.map(
    ([href, label]) =>
      `<a href="${href}" class="${active === href ? "on" : ""}">${label}</a>`
  ).join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${esc(title)} · DM Agent</title>
<style>
:root{--bg:#0E1512;--panel:#16201B;--line:#22302A;--acc:#4ADE80;--txt:#FFFFFF;--mut:#A3B3AC}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--txt);font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
a{color:var(--acc);text-decoration:none}
a:hover{text-decoration:underline}
header{display:flex;align-items:center;gap:24px;padding:14px 28px;border-bottom:1px solid var(--line);background:var(--panel);position:sticky;top:0;z-index:5}
.brand{font-weight:700;letter-spacing:-.2px}
.brand span{color:var(--acc)}
nav{display:flex;gap:18px;margin-left:8px}
nav a{color:var(--mut);font-size:14px}
nav a.on,nav a:hover{color:var(--txt);text-decoration:none}
.spacer{flex:1}
.logout{font-size:13px;color:var(--mut)}
main{max-width:1180px;margin:0 auto;padding:28px}
h1{font-size:24px;margin:0 0 4px;letter-spacing:-.4px}
h2{font-size:16px;margin:32px 0 12px;color:var(--mut);font-weight:600;text-transform:uppercase;letter-spacing:.7px}
h3{font-size:15px;margin:20px 0 8px}
.sub{color:var(--mut);font-size:14px;margin:0 0 24px}
.grid{display:grid;gap:14px}
.stats{grid-template-columns:repeat(auto-fit,minmax(150px,1fr))}
.card{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:18px 20px}
.stat .n{font-size:30px;font-weight:700;letter-spacing:-1px}
.stat .l{color:var(--mut);font-size:13px}
table{width:100%;border-collapse:collapse;background:var(--panel);border:1px solid var(--line);border-radius:16px;overflow:hidden}
th{text-align:left;font-size:12px;text-transform:uppercase;letter-spacing:.6px;color:var(--mut);padding:12px 16px;border-bottom:1px solid var(--line);font-weight:600}
td{padding:12px 16px;border-bottom:1px solid var(--line);vertical-align:top;font-size:14px}
tr:last-child td{border-bottom:none}
tbody tr:hover{background:#1a2621}
.chip{display:inline-block;padding:2px 9px;border:1px solid;border-radius:999px;font-size:12px;white-space:nowrap}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;color:var(--mut)}
.muted{color:var(--mut)}
.pre{background:#0B110F;border:1px solid var(--line);border-radius:12px;padding:14px;overflow:auto;font-family:ui-monospace,Menlo,monospace;font-size:12.5px;white-space:pre-wrap;word-break:break-word;color:#D7E3DE}
.gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:14px}
.gallery figure{margin:0;background:var(--panel);border:1px solid var(--line);border-radius:16px;overflow:hidden}
.gallery img{width:100%;display:block;background:#0B110F}
.gallery figcaption{padding:9px 12px;font-size:12px;color:var(--mut);word-break:break-all}
.kv{display:grid;grid-template-columns:170px 1fr;gap:8px 18px;font-size:14px}
.kv dt{color:var(--mut)}
.kv dd{margin:0}
ul{margin:8px 0;padding-left:20px}
li{margin:5px 0}
.pill-row{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
.pill{background:#1a2621;border:1px solid var(--line);border-radius:999px;padding:4px 11px;font-size:13px;color:#CFE0D9}
form.login{max-width:340px;margin:70px auto;background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:28px}
form.login label{display:block;font-size:13px;color:var(--mut);margin-bottom:7px}
input[type=password]{width:100%;padding:11px 13px;border-radius:10px;border:1px solid var(--line);background:#0B110F;color:var(--txt);font-size:15px}
input[type=password]:focus{outline:none;border-color:var(--acc)}
button{background:var(--acc);color:#08120D;border:0;border-radius:10px;padding:11px 18px;font-size:15px;font-weight:600;cursor:pointer;margin-top:16px;width:100%}
button:hover{filter:brightness(1.08)}
.err{background:#F8717118;border:1px solid #F8717144;color:#FCA5A5;padding:10px 13px;border-radius:10px;font-size:14px;margin-bottom:14px}
.empty{background:var(--panel);border:1px dashed var(--line);border-radius:16px;padding:34px;text-align:center;color:var(--mut)}
.filters{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px}
.filters a{font-size:13px;padding:5px 12px;border:1px solid var(--line);border-radius:999px;color:var(--mut)}
.filters a.on{border-color:var(--acc);color:var(--acc);background:#4ADE8014}
.bar{height:7px;border-radius:999px;background:#0B110F;overflow:hidden;margin-top:7px}
.bar i{display:block;height:100%;background:var(--acc)}
details{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:14px 18px;margin-top:14px}
summary{cursor:pointer;font-weight:600;font-size:14px}
a.rowlink{color:inherit}
</style>
</head>
<body>
<header>
  <div class="brand">DM <span>Agent</span></div>
  <nav>${nav}</nav>
  <div class="spacer"></div>
  <a class="logout" href="/logout">Sign out</a>
</header>
<main>${body}</main>
</body>
</html>`;
}

// ── Login ────────────────────────────────────────────────────────────────
export function loginPage(error?: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Sign in · DM Agent</title>
<style>
body{margin:0;background:#0E1512;color:#fff;font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
form{max-width:340px;margin:70px auto;background:#16201B;border:1px solid #22302A;border-radius:16px;padding:28px}
h1{font-size:20px;margin:0 0 4px;letter-spacing:-.3px}
h1 span{color:#4ADE80}
p.s{color:#A3B3AC;font-size:13px;margin:0 0 22px}
label{display:block;font-size:13px;color:#A3B3AC;margin-bottom:7px}
input{width:100%;padding:11px 13px;border-radius:10px;border:1px solid #22302A;background:#0B110F;color:#fff;font-size:15px}
input:focus{outline:none;border-color:#4ADE80}
button{background:#4ADE80;color:#08120D;border:0;border-radius:10px;padding:11px 18px;font-size:15px;font-weight:600;cursor:pointer;margin-top:16px;width:100%}
.e{background:#F8717118;border:1px solid #F8717144;color:#FCA5A5;padding:10px 13px;border-radius:10px;font-size:14px;margin-bottom:14px}
</style></head><body>
<form method="post" action="/login">
  <h1>DM <span>Agent</span></h1>
  <p class="s">Research, content and approvals.</p>
  ${error ? `<div class="e">${esc(error)}</div>` : ""}
  <label for="pw">Password</label>
  <input id="pw" name="password" type="password" autocomplete="current-password" autofocus required>
  <button type="submit">Sign in</button>
</form>
</body></html>`;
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
     <p class="sub">Everything the agent has researched, written and shipped.</p>
     <div class="grid stats">${stats}</div>
     <h2>Pipeline by status</h2>
     <div class="card">${statusBars}</div>
     <h2>Recent jobs</h2>
     ${jobs}
     <h2>Approval history</h2>
     ${approvals}
     <h2>Publications</h2>
     ${pubs}
     <h2>System</h2>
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
     }</p>
     <div class="filters">${filters}</div>
     ${
       jobs.length
         ? `<table><thead><tr><th>Prompt</th><th>Tenant</th><th>Type</th><th>Status</th><th>Created</th></tr></thead><tbody>${rows}</tbody></table>`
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
    ? channels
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
        .join("")
    : "";

  const body = j.brief?.topic
    ? `<h2>Research</h2><div class="card"><div class="kv">
         <dt>Topic</dt><dd>${esc(j.brief.topic)}</dd>
         <dt>Brief</dt><dd><a href="/research/${esc(j.id)}">Open full brief →</a></dd>
       </div></div>`
    : "";

  const images = j.images.length
    ? `<h2>Rendered designs (${j.images.length})</h2><div class="gallery">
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
    ? `<h2>AEO answer block</h2><div class="card">
        <p style="margin-top:0"><strong>${esc(aeo.answerBlock.question)}</strong></p>
        <p class="muted" style="margin-bottom:0">${esc(aeo.answerBlock.answer)}</p></div>`
    : "";

  const commBlock = communities?.length
    ? `<h2>Target communities</h2><ul>${communities
        .map(
          (c) =>
            `<li><strong>${esc(c.name)}</strong> <span class="muted">(${esc(c.platform)})</span>${
              c.url ? ` — ${safeLink(c.url)}` : ""
            }${c.why ? `<div class="muted" style="font-size:13px">${esc(c.why)}</div>` : ""}</li>`
        )
        .join("")}</ul>`
    : "";

  return layout(
    "Job",
    `<h1>${esc(j.prompt.slice(0, 110))}</h1>
     <p class="sub"><span class="mono">${esc(j.id)}</span></p>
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
     ${qualityRows ? `<h2>Quality</h2><div class="card"><dl class="kv">${qualityRows}</dl></div>` : ""}
     ${channelBlocks}
     ${
       web
         ? `<h2>Web snippet</h2><div class="card">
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
     <h2>Approvals</h2>${approvalRows}
     <h2>Publications</h2>${pubRows}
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
     <p class="sub">${briefs.length} brief${briefs.length === 1 ? "" : "s"} grounded in live web search.</p>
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

  return layout(
    "Research brief",
    `<h1>${esc(String(brief.topic ?? "Research brief"))}</h1>
     <p class="sub"><span class="mono">${esc(id)}</span> · created ${fmtDate(createdAt)} ·
       <a href="/jobs/${esc(jobId)}">open job →</a></p>

     <div class="card"><p style="margin:0">${esc(String(brief.objective ?? ""))}</p></div>

     ${sources.length ? `<h2>Sources (${sources.length})</h2><ul>${sources
       .map((s) => `<li>${safeLink(s.url, s.title)}</li>`)
       .join("")}</ul>` : ""}

     <h2>Pain points</h2>${ul(pain)}
     <h2>Trending angles</h2>${ul(angles)}
     <h2>Outreach angles</h2>${ul(outreach)}
     <h2>Content ideas</h2>${ul(ideas)}

     <h2>Communities</h2>
     ${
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
     }

     <h2>Keyword clusters</h2>
     ${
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
     }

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

      <h2>Rank tracking</h2>
      <table><thead><tr><th>Keyword</th><th>Position</th><th>Checked</th><th>Above us</th></tr></thead>
      <tbody>${rankRows}</tbody></table>

      <h2>Competitor watch</h2>
      <table><thead><tr><th>Site</th><th>Status</th><th>Last change</th><th>When</th></tr></thead>
      <tbody>${compRows}</tbody></table>

      <h2>Change log</h2>
      <div class="card"><ul style="margin:0">${changeRows}</ul></div>

      <h2>Scheduler runs</h2>
      <table><thead><tr><th>Task</th><th>Status</th><th>Detail</th><th>Started</th></tr></thead>
      <tbody>${runRows}</tbody></table>`;
  });

  return layout("Intel", blocks.join('<hr style="border:none;border-top:1px solid var(--line);margin:34px 0">'), "/intel");
}
