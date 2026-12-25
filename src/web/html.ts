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
import { defaultTenantSlug, listTenants, loadTenant } from "../tenants/loader.js";
import { myanmarFaceCss } from "../render/fonts.js";
import { listShows } from "../show/store.js";
import { listStories } from "../story/store.js";
import { hasQuotedEvidence } from "../research/evidence.js";
import { esc, proofLabel, proofLegend, proofList, type ItemState, type ProofItem } from "./labels.js";
import { copyFrom, mayView, viewOnly } from "./view.js";

export { esc };

/**
 * The workspace the session is looking at (server sets it per request from
 * the session before rendering). Falls back to the default tenant — the
 * dashboard stays read-only, this only scopes what pages show.
 */
let activeSlug = "";
export function setActiveTenant(slug: string): void {
  activeSlug = slug;
}
export function activeTenantSlug(): string {
  try {
    if (activeSlug && listTenants().includes(activeSlug)) return activeSlug;
  } catch {
    /* no tenants on disk */
  }
  return defaultTenantSlug();
}


/** Escape then turn a URL into a link — refuses anything that isn't http(s). */
/** How to record a check, with the ID ready to copy. */
export const checkHint = (id: string): string =>
  `<p class="hint">Checked one? Send this in Telegram with the item’s number, what you found and a link: <code class="cmd">/check ${esc(id)}</code>${copyBtn(`/check ${id}`, "Copy")}</p>`;

export function safeLink(url: string, label?: string): string {
  const trimmed = String(url ?? "").trim();
  if (!/^https?:\/\//i.test(trimmed)) return esc(label ?? trimmed);
  return `<a href="${esc(trimmed)}" target="_blank" rel="noopener noreferrer nofollow">${esc(
    label ?? trimmed
  )}</a>`;
}

/**
 * A copy button — no inline handler: the same-origin app.js copies the
 * literal text in data-copy (escaped like any other attribute value).
 */
export function copyBtn(text: string, label = "Copy", cls = "copy"): string {
  return `<button type="button" class="${esc(cls)}" data-copy="${esc(text)}">${esc(label)}</button>`;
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

/** Three places: what needs you, what you make, and everything behind it. */
const NAV: Array<[string, string]> = [
  ["/", "Desk"],
  ["/work", "Work"],
  ["/library", "Archive"],
];
/** A channel with books from the team is about one book at a time (src/web/show.ts). */
const SHOW_NAV: typeof NAV = [
  ["/", "This book"],
  ["/shows", "Books"],
  ["/ready", "Ready to post"],
  ["/team", "Team"],
];

/** A company with client stories is about winning the next client (src/web/story.ts). */
const STORY_NAV: typeof NAV = [
  ["/", "Home"],
  ["/plan", "Plan"],
  ["/ready", "Ready to post"],
  ["/enquiries", "Enquiries"],
  ["/team", "Team"],
];

/** "5 days ago" — exact UTC rides along in the title attribute. */
function ago(ms: number): string {
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d} day${d === 1 ? "" : "s"} ago`;
  const mo = Math.floor(d / 30);
  return `${mo} month${mo === 1 ? "" : "s"} ago`;
}

export function timeTag(ms: number): string {
  return `<time datetime="${esc(new Date(ms).toISOString())}" title="${esc(
    fmtDate(ms)
  )}">${esc(ago(ms))}</time>`;
}

/**
 * For times in the FUTURE (the factory strip's "next run"): `ago()` clamps
 * to "just now", which would read as if the run was overdue when it is a
 * week away. Phase C.
 */
function until(ms: number): string {
  const s = Math.max(0, Math.floor((ms - Date.now()) / 1000));
  if (s < 60) return "in under a minute";
  const m = Math.floor(s / 60);
  if (m < 60) return `in ${m} minute${m === 1 ? "" : "s"}`;
  const h = Math.floor(m / 60);
  if (h < 24) return `in ${h} hour${h === 1 ? "" : "s"}`;
  const d = Math.floor(h / 24);
  if (d < 30) return `in ${d} day${d === 1 ? "" : "s"}`;
  const mo = Math.floor(d / 30);
  return `in ${mo} month${mo === 1 ? "" : "s"}`;
}

function humanUptime(sec: number): string {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d} d ${h} h`;
  if (h > 0) return `${h} h ${m} m`;
  return `${m} m`;
}

function typeLabel(type: string): string {
  if (type === "research") return "Research brief";
  if (type === "dossier") return "Dossier";
  if (type === "scout") return "Book scout";
  if (type === "episode") return "Episode plan";
  return "Content draft";
}

/**
 * The service a prompt belongs to — matched against the tenant's own
 * services.yaml (exact name first, then ≥2 distinctive shared words).
 * Nothing matched means nothing shown: never guess a service.
 */
function serviceFor(prompt: string, tenantSlug: string): string | null {
  try {
    const tenant = loadTenant(tenantSlug);
    const p = prompt.toLowerCase();
    const norm = (s: string): string =>
      s.toLowerCase().replace(/&/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
    for (const svc of tenant.services) {
      const n = norm(svc.name);
      if (n && p.includes(n)) return svc.name;
    }
    for (const svc of tenant.services) {
      const tokens = norm(svc.name).split(" ").filter((t) => t.length >= 4);
      if (tokens.length >= 2 && tokens.every((t) => p.includes(t))) return svc.name;
    }
  } catch {
    /* unknown tenant — no service to name */
  }
  return null;
}

// ── Truth: one place decides what a status means on screen ────────────────
// A job whose every publication is a dry run never actually posted: it
// shows "dry run", never "published". The Published filter in server.ts
// mirrors isDryRun, so the list and the chip can never disagree.

export interface PubFact {
  adapter: string;
}

/** True when a job says published but every recorded attempt was a dry run. */
export function isDryRun(status: string, pubs: ReadonlyArray<PubFact>): boolean {
  return status === "published" && pubs.length > 0 && pubs.every((p) => p.adapter === "dryrun");
}

/** The status chip — the same words the Published filter agrees on. */
export function jobChip(status: string, pubs: ReadonlyArray<PubFact> = []): string {
  if (isDryRun(status, pubs)) return `<span class="chip chip-idle">dry run</span>`;
  return chip(status);
}

/** What happens next — shown beside the status on the job page. */
export function nextStep(status: string, pubs: ReadonlyArray<PubFact>): string {
  if (isDryRun(status, pubs)) return "dry run — nothing was posted";
  switch (status) {
    case "queued":
      return "waiting for a free worker";
    case "running":
      return "research or writing in progress";
    case "awaiting_approval":
      return "approve in Telegram to publish";
    case "approved":
      return "not fully published: send /retry with this job id in Telegram";
    case "draft":
      return "saved as a draft in Telegram";
    case "regenerating":
      return "regenerating in Telegram";
    case "completed":
      return "done — research briefs skip approval";
    case "archived":
      return "set aside — it will not publish";
    case "failed":
      return "rerun the command in Telegram to try again";
    case "published":
      return "posted to its channels";
    default:
      return "";
  }
}

/** Result of one publication attempt — same dry-run truth as the chip. */
function pubState(adapter: string, error: string | null): { label: string; cls: string } {
  if (adapter === "dryrun") return { label: "Dry run, not posted", cls: "dry" };
  if (error) return { label: "Failed", cls: "fail" };
  return { label: "Live", cls: "live" };
}

/**
 * Brand tokens, read from tenant YAML through the loader (AGENT.md rule 1).
 * With tenants on disk the header carries the default (company) workspace's
 * name and colors; with none it stays neutral so no tenant gets billing.
 */
function shell(): { label: string; channel: boolean; head: string; accent: string } {
  try {
    const slugs = listTenants();
    if (slugs.length >= 1) {
      const brand = loadTenant(activeTenantSlug()).brand;
      return {
        label: brand.name,
        channel: brand.kind === "channel",
        head: brand.visual.colors.bg,
        accent: brand.visual.colors.primary,
      };
    }
  } catch {
    /* no tenant folder on disk — fall through to the neutral shell */
  }
  return { label: "dm", channel: false, head: "#14211C", accent: "#4ADE80" };
}

type Shell = ReturnType<typeof shell>;

const STYLES = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

/**
 * Dark or light, set before the first paint so a dark page never flashes white.
 * Until the Dark switch is used (app.js), the page follows the computer's own setting.
 */
const THEME = `<script>(function(){var d=null;try{d=localStorage.getItem("dm-dark")}catch(e){}document.documentElement.classList.toggle("dark",d?d==="on":matchMedia("(prefers-color-scheme: dark)").matches)})()</script>`;

function head(title: string, s: Shell, burmese = false): string {
  return `<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${esc(title)} · DM Agent</title>
<style>${STYLES}
${burmese ? myanmarFaceCss() : ""}:root{--head:${esc(s.head)};--accent:${esc(s.accent)}}</style>
${THEME}`;
}

/** The dark header every page shares: workspaces, that workspace's pages, search. */
function headerBar(s: Shell, active: string, signedIn: boolean): string {
  const on = (yes: boolean): string => (yes ? ' class="on"' : "");
  // Companies first, then channels. A switch is a plain link: it only
  // changes which workspace this browser is reading.
  const spaces = listTenants()
    .map((slug) => ({ slug, brand: loadTenant(slug).brand }))
    .sort((a, b) => Number(a.brand.kind === "channel") - Number(b.brand.kind === "channel"));
  const switcher = signedIn && spaces.length
    ? spaces
        .map(
          ({ slug, brand }) =>
            `<a href="/workspace/${esc(slug)}"${
              slug === activeTenantSlug() ? ' class="on" aria-current="true"' : ""
            }>${esc(brand.name)}</a>`
        )
        .join("")
    : `<a href="/" class="on">${esc(s.label)}</a>`;
  const nav = (listStories(activeTenantSlug()).length ? STORY_NAV : listShows(activeTenantSlug()).length ? SHOW_NAV : NAV)
    .filter(([href]) => !viewOnly() || mayView("GET", href))
    .map(([href, label]) => `<a href="${href}"${on(active === href)}>${label}</a>`)
    .join("");
  return `<header><div class="wrap">
  <div class="spaces" role="group" aria-label="Workspace">${switcher}</div>
  ${
    signedIn
      ? `<nav aria-label="Main">${nav}</nav>
  <button type="button" class="find" data-palette aria-label="Search">Search <kbd>/</kbd></button>
  <button type="button" class="find switch" role="switch" aria-checked="false" data-dark hidden>Dark</button>`
      : ""
  }
</div></header>`;
}

/**
 * Reading mode: a dark, quiet page for long reading, with its own text size.
 * app.js remembers both in this browser and shows the bar, which does nothing without it.
 */
export const readBar = (edit = false): string =>
  `<div class="read-bar" hidden>${edit ? `<button type="button" class="switch" role="switch" aria-checked="false" data-edit-mode>Edit</button>` : ""}<span class="sizes" role="group" aria-label="Text size"><button type="button" data-size="-1" aria-label="Smaller text">A−</button><button type="button" data-size="1" aria-label="Larger text">A+</button></span><button type="button" class="switch" role="switch" aria-checked="false" data-reading>Reading mode</button></div>`;

function viewLine(): string {
  const at = copyFrom();
  if (!at) return "";
  const when = new Date(at).toLocaleString("en-GB", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
  return `<p class="hint view-only">A copy to read, sent ${esc(when)}. Approve and edit on your Mac.</p>`;
}

export function layout(title: string, body: string, active = "", bodyClass = ""): string {
  const s = shell();
  // The Myanmar subset is 150 KB — only ship it when the page has Burmese.
  const burmese = /[\u1000-\u109F]/.test(body);
  // On a reading page the script runs before the first paint, so a dark page never flashes white.
  const reads = body.includes(" data-reading");
  const script = (attr: string): string => `<script src="/static/app.js"${attr}></script>`;
  const classes = [s.channel ? "channel" : "", bodyClass].filter(Boolean).join(" ");
  return `<!doctype html>
<html lang="en">
<head>
${head(title, s, burmese)}${reads ? `\n${script("")}` : ""}
</head>
<body${classes ? ` class="${esc(classes)}"` : ""}>
${headerBar(s, active, true)}
<main class="wrap">${viewOnly() ? viewLine() : ""}${body}</main>
<footer class="wrap">${body.includes('class="proof ') ? proofLegend() : ""}
  <p class="foot-links">${viewOnly() ? "" : `<a href="/help">Help</a> <a href="/library">Archive</a> <a href="/jobs">Activity</a> `}<a href="/logout">Sign out</a> <span>Times are UTC</span></p>
</footer>
${reads ? "" : script(" defer")}
</body>
</html>`;
}

/** Warning for a brief no quoted passage stands behind (or with gaps). */
function sourceWarning(brief: Record<string, unknown>): string {
  const note = typeof brief.sourceNote === "string" ? brief.sourceNote : "";
  if (hasQuotedEvidence(brief)) return note ? `<div class="draft">${esc(note)}</div>` : "";
  const pages = Array.isArray(brief.sources) ? brief.sources.length : 0;
  return `<div class="draft"><strong>No quoted sources.</strong> ${esc(
    note ||
      (pages
        ? `This brief lists ${pages} web page${pages === 1 ? "" : "s"}, but quotes none of them.`
        : "Nothing in this brief was traced to a source.")
  )} Treat everything here as the AI's general knowledge. Do not quote it as fact.</div>`;
}

/** The way back up, above a page title. */
export const crumb = (...steps: Array<[string, string]>): string =>
  `<p class="kick">${steps.map(([href, label]) => `<a href="${esc(href)}">${esc(label)}</a>`).join(" / ")}</p>`;

/** The page head every content page shares: serif title, one line, hairline. */
export function pageHead(title: string, line: string, extra = ""): string {
  return `<div class="pagehead"><h1>${title}</h1>${line ? `<p class="sub">${line}</p>` : ""}${extra}</div>`;
}

/** 404 / 500 — same shell, same tokens. */
export function errorPage(
  code: number,
  title: string,
  message: string,
  backHref = "/",
  backLabel = "Back to the Desk"
): string {
  const s = shell();
  const burmese = /[\u1000-\u109F]/.test(`${title}${message}`);
  return `<!doctype html>
<html lang="en">
<head>
${head(title, s, burmese)}
</head>
<body${s.channel ? ' class="channel"' : ""}>
${headerBar(s, "", true)}
<main class="wrap error-page">
  <p class="code">${code}</p>
  <h1>${esc(title)}</h1>
  <p>${esc(message)}</p>
  <p><a href="${esc(backHref)}">${esc(backLabel)}</a></p>
</main>
<script src="/static/app.js" defer></script>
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
<body${s.channel ? ' class="channel"' : ""}>
${headerBar(s, "", false)}
<form class="login" method="post" action="/login">
  <p class="head">${esc(s.label)}</p>
  ${error ? `<div class="err">${esc(error)}</div>` : ""}
  <label for="pw">Password</label>
  <input id="pw" name="password" type="password" autocomplete="current-password" autofocus required>
  <button type="submit">Sign in</button>
</form>
</body>
</html>`;
}

/** Short human topic title from a raw job prompt or linked brief topic. */
export function humanJobTitle(prompt: string, briefTopic?: string | null): string {
  if (briefTopic && briefTopic.trim()) return briefTopic.trim();
  const cleaned = prompt
    .replace(/^\/[a-z]+\s+/i, "")
    .replace(/--(?:research|dossier)\s+\S+/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > 72 ? `${cleaned.slice(0, 72)}…` : cleaned || "Untitled job";
}

// ── Activity (operator area: jobs, Factory schedule, cost, system health) ─
export interface ActivityExtras {
  /** Every standing topic of this workspace: last result, next run. */
  topics: Array<{
    topic: string;
    kind: string;
    cadence: string;
    lastRunAt: number | null;
    lastStatus: string | null;
    lastJobId: string | null;
    nextRunAt: number | null;
    active: boolean;
  }>;
  /** Month-to-date LLM spend (tokens always; USD when priced). */
  spend: {
    promptTokens: number;
    completionTokens: number;
    calls: number;
    usd: number;
    priced: boolean;
  };
  /** The monthly cap from env. 0 = no cap configured. */
  budget: {
    capUsd: number;
    spentUsd: number;
    fraction: number | null;
    alertedThisMonth: boolean;
  };
  system: Record<string, unknown>;
}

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
    pubs: Array<{ adapter: string }>;
  }>,
  filter: string,
  extras?: ActivityExtras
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
        .map((j) => {
          const service = serviceFor(j.prompt, j.tenantSlug) ?? typeLabel(j.type);
          return `<tr>
        <td data-label="Title"><a class="rowlink" href="/jobs/${esc(j.id)}">${esc(
            humanJobTitle(j.prompt)
          )}</a>${j.status === "failed" ? `<p class="why">${esc(j.error ?? "No error was recorded.")}</p>` : ""}</td>
        <td data-label="Service" class="muted">${esc(service)}</td>
        <td data-label="Status">${jobChip(j.status, j.pubs)}</td>
        <td data-label="When" class="muted nw">${timeTag(j.createdAt)}</td>
      </tr>`;
        })
        .join("")
    : "";

  const head = `${jobs.length} job${jobs.length === 1 ? "" : "s"}${
    filter === "all" ? "" : ` matching “${esc(filter.replace(/_/g, " "))}”`
  }.`;

  let factoryStrip = "";
  let costBlock = "";
  let sysLine = "";
  if (extras) {
    const topicRows = extras.topics
      .map((t) => {
        const status = t.active
          ? `<span class="st-run">running now</span>`
          : t.lastStatus === "failed"
            ? `<a class="st-fail" href="/jobs/${esc(t.lastJobId ?? "")}">failed</a>`
            : t.lastStatus
              ? `<span class="st-ok">${esc(t.lastStatus)}</span>`
              : `<span class="st-new">never run</span>`;
        const last = t.lastRunAt ? timeTag(t.lastRunAt) : `<span class="t-dim">due now</span>`;
        const next = t.active
          ? `<span class="t-dim">in progress</span>`
          : t.nextRunAt === null
            ? `<span class="t-due">now</span>`
            : t.nextRunAt <= Date.now()
              ? `<span class="t-due">due</span>`
              : `<time datetime="${esc(new Date(t.nextRunAt).toISOString())}" title="${esc(
                  fmtDate(t.nextRunAt)
                )}">${esc(until(t.nextRunAt))}</time>`;
        return `<li class="tp-row">
          <span class="tp-topic" title="${esc(t.topic)}">${esc(t.topic)}</span>
          <span class="tp-kind">${esc(t.kind)} · ${esc(t.cadence)}</span>
          <span class="tp-last">${last} ${status}</span>
          <span class="tp-next">next ${next}</span>
        </li>`;
      })
      .join("");
    if (topicRows) {
      factoryStrip = `<section class="factory"><h2>Factory schedule</h2><ul class="topics">${topicRows}</ul></section>`;
    }

    const s = extras.spend;
    const money = s.priced ? `$${s.usd.toFixed(2)}` : "cost not priced";
    const costLine = `<p class="cost-line">
      <span class="cost-num">${money}</span> month to date ·
      ${s.calls} LLM call${s.calls === 1 ? "" : "s"} ·
      ${s.promptTokens.toLocaleString("en-GB")} in / ${s.completionTokens.toLocaleString("en-GB")} out tokens
    </p>`;
    const budgetLine =
      extras.budget.capUsd > 0
        ? `<p class="cost-line ${extras.budget.alertedThisMonth ? "over" : ""}">
            Budget $${extras.budget.capUsd.toFixed(2)}/month —
            ${
              extras.budget.fraction === null
                ? `<span class="t-dim">prices unset</span>`
                : `${Math.round(extras.budget.fraction * 100)}% used${
                    extras.budget.alertedThisMonth ? " · <strong>alert sent</strong>" : ""
                  }`
            }
          </p>`
        : `<p class="cost-line t-dim">No monthly budget set (<code>MONTHLY_BUDGET_USD</code>).</p>`;
    costBlock = `<section><h2>Cost &amp; budget</h2>${costLine}${budgetLine}</section>`;

    const sys = extras.system;
    const tenants = Array.isArray(sys.tenants) ? sys.tenants : [];
    const bot = sys.bot === "online" ? "online" : String(sys.bot ?? "unknown");
    const renderer = sys.chromium === "present" ? "ready" : String(sys.chromium ?? "unknown");
    const uptime = humanUptime(Number(sys.uptimeSec ?? 0));
    sysLine = `<p class="sysline">Bot ${esc(bot)} · renderer ${esc(renderer)} · ${tenants.length} tenant${
      tenants.length === 1 ? "" : "s"
    } · up ${esc(uptime)}</p>`;
  }

  return layout(
    "Activity",
    `${pageHead("Activity", head)}
     <div class="filters">${filters}</div>
     ${
       jobs.length
         ? `<table><thead><tr><th>Title</th><th>Service</th><th>Status</th><th>When</th></tr></thead><tbody>${rows}</tbody></table>`
         : `<div class="empty">No jobs match this filter.</div>`
     }
     ${factoryStrip}
     ${costBlock}
     ${sysLine}`,
    "/jobs");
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
  /** Posts only: the line saying what stands behind this draft, read from the research itself. */
  evidence?: ProofItem;
  claims?: ProofItem[];
  /** True while a number or name still needs the operator. */
  canCheck?: boolean;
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
    | { source: string; topic: string; note?: string }
    | null;
  // Read from the research now, not from the flag stored with the post: older
  // posts were marked grounded on nothing more than a list of web pages.
  const groundingWarning = j.evidence
    ? `<div class="evidence">${proofList([j.evidence])}</div>${
        j.claims ? `<h2 id="claims">Numbers and client names</h2>${proofList(j.claims)}${j.canCheck ? checkHint(j.id) : ""}` : ""
      }`
    : j.type === "research" && j.brief
      ? sourceWarning(j.brief as Record<string, unknown>)
      : "";

  const scoreStrip = scores
    ? `<div class="scores">
        ${Object.entries(scores)
          .map(
            ([k, v]) =>
              `<div class="sc"><div class="n">${esc(v)}</div><div class="l">${esc(k)}</div></div>`
          )
          .join("")}
      </div>`
    : "";

  const qualityRows = quality
    ? Object.entries(quality)
        .filter(([k]) => k !== "grounded")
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
       <div class="caps">
       ${channels
        .map(
          (c) => `<div class="cap">
        <div class="cap-head"><span class="cap-name">${esc(c.channel)}</span><span class="muted">${
          c.caption.length
        }${c.charLimit ? ` / ${esc(c.charLimit)}` : ""} chars</span></div>
        <p class="cap-text">${esc(c.caption)}</p>
      </div>`
        )
        .join("")}</div>`
    : "";

  const researchLink = j.brief?.topic
    ? `<h2>Research</h2>
       <p><a href="/research/${esc(j.id)}">${esc(j.brief.topic)} →</a></p>`
    : "";

  const images = j.images.length
    ? `<h2>Rendered designs (${j.images.length})</h2>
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

  // Approvals apply only while a decision is pending or already recorded.
  const approvalsApply = j.approvals.length > 0 || j.status === "awaiting_approval";
  const approvalRows = j.approvals.length
    ? `<h3>Approvals</h3><table><thead><tr><th>Decision</th><th>By chat</th><th>When</th></tr></thead><tbody>
        ${j.approvals
          .map(
            (a) =>
              `<tr><td data-label="Decision">${chip(
                a.decision
              )}</td><td data-label="By chat" class="mono">${esc(
                a.decidedByChatId
              )}</td><td data-label="When" class="muted nw">${fmtDate(a.decidedAt)}</td></tr>`
          )
          .join("")}</tbody></table>`
    : j.status === "awaiting_approval"
      ? `<h3>Approvals</h3><p class="hint">Awaiting a decision in Telegram.</p>`
      : "";

  // Publications apply only when something was actually attempted.
  const pubRows = j.publications.length
    ? `<h3>Publications</h3><table><thead><tr><th>Channel</th><th>Result</th><th>External ID</th><th>When</th></tr></thead><tbody>
        ${j.publications
          .map((p) => {
            const st = pubState(p.adapter, p.error);
            const chans = p.channel
              .split(",")
              .map((c) => c.trim())
              .filter(Boolean)
              .map((c) => `<span class="chan">${esc(c)}</span>`)
              .join("");
            return `<tr>
              <td data-label="Channel">${chans}</td>
              <td data-label="Result"><span class="state ${st.cls}">${esc(st.label)}</span>
                <span class="mono">via ${esc(p.adapter)}</span>${
                  p.error ? `<div class="mono">${esc(p.error)}</div>` : ""
                }</td>
              <td data-label="External ID" class="mono">${esc(p.externalId ?? "—")}</td>
              <td data-label="When" class="muted nw">${
                p.publishedAt ? fmtDate(p.publishedAt) : "—"
              }</td>
            </tr>`;
          })
          .join("")}</tbody></table>`
    : "";

  const aeoBlock = aeo?.answerBlock
    ? `<details><summary>AEO answer block</summary>
        <p style="margin:0"><strong>${esc(aeo.answerBlock.question)}</strong></p>
        <p class="muted" style="margin:8px 0 0">${esc(aeo.answerBlock.answer)}</p></details>`
    : "";

  const commBlock = communities?.length
    ? `<details><summary>Target communities</summary><ul>${communities
        .map(
          (c) =>
            `<li><strong>${esc(c.name)}</strong> <span class="muted">(${esc(
              c.platform
            )})</span>${c.url ? ` — ${safeLink(c.url)}` : ""}${
              c.why ? `<div class="muted sm">${esc(c.why)}</div>` : ""
            }</li>`
        )
        .join("")}</ul></details>`
    : "";

  const errBox = j.error
    ? `<div class="errbox"><strong>Failed:</strong> ${esc(j.error)}</div>`
    : "";

  const shortTitle = humanJobTitle(j.prompt, j.brief?.topic);
  const step = nextStep(j.status, j.publications);
  const meta = `<p class="job-meta">${jobChip(j.status, j.publications)}${
    step ? `<span>Next: ${esc(step)}</span>` : ""
  }${timeTag(j.createdAt)}</p>`;

  const scoresBlock = scores
    ? `<h2>Writing scores</h2><p class="hint">Automatic scores for structure and specifics. They do not measure whether the post is true.</p>${scoreStrip}`
    : "";

  const webBlock = web
    ? `<details><summary>Web snippet</summary>
         <dl class="kv">
           <dt>Title</dt><dd>${esc(web.title)}</dd>
           <dt>Meta description</dt><dd>${esc(web.metaDescription)}</dd>
           <dt>Headings</dt><dd>${web.headings.map(esc).join("<br>")}</dd>
         </dl>
         <div class="pre" style="margin-top:16px">${esc(web.body)}</div></details>`
    : "";

  const history =
    approvalsApply || j.publications.length > 0
      ? `<details><summary>History</summary>${approvalRows}${pubRows}</details>`
      : "";

  const technicalDetails = `<details><summary>Technical details</summary>
    <h3>Full request</h3>
    <p class="req">${esc(j.prompt)}</p>
    <h3>Identifiers</h3>
    <dl class="kv">
      <dt>Job</dt><dd class="mono">${esc(j.id)}</dd>
      <dt>Tenant</dt><dd class="mono">${esc(j.tenantSlug)}</dd>
      <dt>Type</dt><dd>${esc(typeLabel(j.type))}</dd>
      <dt>Created</dt><dd>${fmtDate(j.createdAt)}</dd>
      <dt>Updated</dt><dd>${fmtDate(j.updatedAt)}</dd>
      ${
        grounding
          ? `<dt>Grounding</dt><dd>${esc(grounding.source)} · ${esc(grounding.topic)}</dd>`
          : ""
      }
      ${qualityRows}
    </dl>
    <h3>Raw output JSON</h3>
    <div class="pre" style="margin-top:8px">${esc(
      JSON.stringify(j.pkg ?? j.brief ?? {}, null, 2)
    )}</div>
  </details>`;

  return layout(
    "Job",
    `${pageHead(esc(shortTitle), typeLabel(j.type), meta)}
     ${errBox}
     ${groundingWarning}
     ${images}
     ${channelBlocks}
     ${scoresBlock}
     ${researchLink}
     ${webBlock}
     ${aeoBlock}
     ${commBlock}
     ${history}
     ${technicalDetails}`,
    "/jobs");
}

// ── Library (presenter's studio — includes Research briefs) ──────────────
export type LibraryKind = "dossier" | "scout" | "episode" | "research";

export interface LibraryItem {
  id: string;
  jobId: string;
  kind: LibraryKind;
  topic: string;
  language: "en" | "my";
  /** Narrator-review flag (Phase A3): null = still a draft. */
  reviewedAt?: number | null;
  /** Detail page only: is the PDF (dossier) or cover (episode) on disk? */
  fileReady?: boolean;
  /** What it rests on and what it needs next, in label terms. */
  state?: ItemState;
  createdAt: number;
}

export const KIND_LABEL: Record<LibraryKind, string> = {
  dossier: "Dossier",
  scout: "Book scout",
  episode: "Episode plan",
  research: "Research",
};

/** One piece of work: its newest version, and the earlier ones behind it. */
export interface LibraryGroup {
  latest: LibraryItem;
  older: LibraryItem[];
}

/** Repeats of the same kind and topic collapse under the newest. Input is newest first. */
export function groupVersions(items: LibraryItem[]): LibraryGroup[] {
  const groups = new Map<string, LibraryGroup>();
  for (const i of items) {
    const key = `${i.kind}|${i.topic.trim().replace(/\s+/g, " ").toLowerCase()}`;
    const g = groups.get(key);
    if (g) g.older.push(i);
    else groups.set(key, { latest: i, older: [] });
  }
  return [...groups.values()];
}

const itemHref = (i: LibraryItem): string => `/${i.kind === "research" ? "research" : "dossiers"}/${esc(i.id)}`;

export function libraryPage(groups: LibraryGroup[]): string {
  const rows = groups
    .map(({ latest: i, older }) => {
      const kind = KIND_LABEL[i.kind];
      const st = i.state;
      const versions = older.length
        ? `<details class="older"><summary>Latest of ${older.length + 1} versions</summary><ul>${older
            .map((o) => `<li><a href="${itemHref(o)}">${timeTag(o.createdAt)}</a></li>`)
            .join("")}</ul></details>`
        : "";
      return `<div class="row lib-row" data-kind="${esc(i.kind)}" data-search="${esc(
        `${i.topic} ${kind} ${st?.text ?? ""}`.toLowerCase()
      )}"><div>
        <h3><a href="${itemHref(i)}">${esc(i.topic)}</a></h3>
        <p>${esc(kind)}, ${i.language === "my" ? "Burmese" : "English"}, ${timeTag(i.createdAt)}${
          st?.note ? `. ${esc(st.note)}` : ""
        }</p>${versions}
      </div><div class="side">${
        st
          ? `${proofLabel(st.proof, st.text)}<p>${esc(st.next)}${
              st.command ? ` <code class="cmd">${esc(st.command)}</code>${copyBtn(st.command)}` : ""
            }</p>`
          : ""
      }</div></div>`;
    })
    .join("");

  const kinds = [...new Set(groups.map((g) => g.latest.kind))];
  const controls =
    groups.length > 1
      ? `<div class="lib-controls" role="group" aria-label="Filter the Archive">
          <input id="lib-q" class="lib-search" type="search" placeholder="Filter by title" aria-label="Filter by title">
          ${
            kinds.length > 1
              ? `<button type="button" class="lib-chip on" data-filter-kind="all" aria-pressed="true">All</button>${kinds
                  .map(
                    (k) =>
                      `<button type="button" class="lib-chip" data-filter-kind="${esc(k)}" aria-pressed="false">${esc(KIND_LABEL[k])}</button>`
                  )
                  .join("")}`
              : ""
          }
          <span id="lib-count" class="muted" aria-live="polite"></span>
        </div>`
      : "";

  return layout(
    "Archive",
    `${pageHead("Archive", groups.length ? "The research and drafts behind your work. Repeats sit under the latest version." : "")}
     ${controls}
     ${
       groups.length
         ? `<div class="rows">${rows}</div>`
         : `<div class="empty">Nothing built yet. Send <span class="mono">/dossier</span>, <span class="mono">/scout</span> or <span class="mono">/research</span> in Telegram.</div>`
     }`,
    "/library"
  );
}

export function researchListPage(
  briefs: Array<{ id: string; jobId: string; topic: string; createdAt: number; sourced: boolean }>
): string {
  const rows = briefs.length
    ? briefs
        .map(
          (b) => `<tr>
        <td data-label="Topic"><a class="rowlink" href="/research/${esc(b.id)}">${esc(b.topic)}</a></td>
        <td data-label="State" class="nw">${
          b.sourced ? proofLabel("quoted") : proofLabel("missing", "Quotes missing")
        }</td>
        <td data-label="Date" class="muted nw">${timeTag(b.createdAt)}</td>
      </tr>`
        )
        .join("")
    : "";

  return layout(
    "Research",
    `${pageHead(
      "Research",
      `${briefs.length} brief${briefs.length === 1 ? "" : "s"}, newest first.`
    )}
     ${
       briefs.length
         ? `<table><thead><tr><th>Topic</th><th>State</th><th>Date</th></tr></thead><tbody>${rows}</tbody></table>`
         : `<div class="empty">No briefs yet — run <span class="mono">/create …</span> in Telegram.</div>`
     }`,
    "/library");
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
    items.length ? `<ul>${items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : "";

  /** A section — shown only when it has content; headings carry themselves. */
  const sect = (title: string, content: string): string =>
    content ? `<h2>${esc(title)}</h2>${content}` : "";

  return layout(
    "Research brief",
    `${pageHead(
      esc(String(brief.topic ?? "Research brief")),
      `Created ${timeTag(createdAt)} · <a href="/jobs/${esc(jobId)}">open the job →</a>`
    )}

     ${sourceWarning(brief)}
     <div class="note"><strong>Objective.</strong> ${esc(String(brief.objective ?? ""))}</div>

     ${sect("Pain points", ul(pain))}
     ${sect("Content ideas", ul(ideas))}
     ${sect("Trending angles", ul(angles))}
     ${sect("Outreach angles", ul(outreach))}

     ${sect(
       "Communities",
       communities.length
         ? `<ul>${communities
             .map(
               (c) =>
                 `<li><strong>${esc(c.name)}</strong> <span class="muted">(${esc(
                   c.platform
                 )})</span>${c.url ? ` — ${safeLink(c.url)}` : ""}${
                   c.why ? `<div class="muted sm">${esc(c.why)}</div>` : ""
                 }</li>`
             )
             .join("")}</ul>`
         : ""
     )}

     ${sect(
       `Sources (${sources.length})`,
       sources.length
         ? `<ul>${sources.map((s) => `<li>${safeLink(s.url, s.title)}</li>`).join("")}</ul>`
         : ""
     )}

     ${sect(
       "Keyword clusters",
       clusters.length
         ? clusters
             .map(
               (c) => `<div class="cluster">
               <strong>${esc(c.cluster)}</strong>
               <div class="pill-row">${(c.keywords ?? [])
                 .map((k) => `<span class="pill">${esc(k)}</span>`)
                 .join("")}</div></div>`
             )
             .join("")
         : ""
     )}

     <details><summary>Raw brief JSON</summary>
       <p class="mono" style="margin:0 0 8px">Brief ${esc(id)}</p>
       <div class="pre">${esc(JSON.stringify(brief, null, 2))}</div></details>`,
    "/library");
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
  if (r.entered) return `<span class="chip chip-ok">#${r.position ?? "?"} new</span>`;
  if (r.left) return `<span class="chip chip-fail">left top 10</span>`;
  if (r.position === null) return `<span class="muted">not in top 10</span>`;
  const move =
    r.delta === null
      ? `<span class="muted">—</span>`
      : r.delta > 0
        ? `<span class="state live">▲ ${r.delta}</span>`
        : `<span class="state warn">▼ ${Math.abs(r.delta)}</span>`;
  return `<strong>#${r.position}</strong> <span class="muted sm">was #${
    r.previous ?? "—"
  }</span> ${move}`;
}

/** Tenant display name for headings — falls back to the slug if unknown. */
function tenantName(slug: string): string {
  try {
    return loadTenant(slug).brand.name;
  } catch {
    return slug;
  }
}

export function intelPage(views: IntelView[]): string {
  if (!views.length) {
    const slug = activeTenantSlug();
    return layout(
      "Visibility",
      `<div class="pagehead"><h1>Visibility</h1>
        <p class="sub">Competitor watch, rank tracking and the daily market digest.</p></div>
       <div class="empty"><strong>Tier A intelligence</strong> is off for <span class="mono">${esc(
         slug || "this workspace"
       )}</span>.<br>
       Add <span class="mono">tenants/${esc(slug)}/intelligence.yaml</span> to switch monitoring on — other workspaces keep their own file.</div>`,
      "/library");
  }

  const blocks = views.map((v) => {
    const rankRows = v.ranks.length
      ? v.ranks
          .map(
            (r) => `<tr>
          <td data-label="Keyword">${esc(r.keyword)}</td>
          <td data-label="Position">${rankCell(r)}</td>
          <td data-label="Checked" class="muted nw">${fmtDate(r.checkedAt)}</td>
          <td data-label="Above us">${
            r.top.length
              ? `<details><summary class="muted">${r.top.length} ranked above</summary><ul>${r.top
                  .map((t) => `<li>${safeLink(t.url, t.title)}</li>`)
                  .join("")}</ul></details>`
              : `<span class="muted">—</span>`
          }</td>
        </tr>`
          )
          .join("")
      : `<tr><td colspan="4" class="muted">No rank checks yet — first check runs a minute after boot.</td></tr>`;

    const compRows = v.competitors.length
      ? v.competitors
          .map(
            (c) => `<tr>
          <td data-label="Site"><strong>${esc(c.name)}</strong><div class="mono">${safeLink(c.url)}</div></td>
          <td data-label="Status">${chip(c.status)}${
            c.status === "error"
              ? `<div class="mono">${esc(c.error ?? "")}</div>`
              : `<div class="mono">${c.textLength.toLocaleString()} chars</div>`
          }</td>
          <td data-label="Last change">${esc(
            c.summary ?? (c.status === "ok" ? "no change since last check" : "")
          )}</td>
          <td data-label="When" class="muted nw">${fmtDate(c.createdAt)}</td>
        </tr>`
          )
          .join("")
      : `<tr><td colspan="4" class="muted">No competitors configured.</td></tr>`;

    const changeRows = v.changes.length
      ? v.changes
          .map(
            (c) => `<li><strong>${esc(c.name)}</strong> — ${esc(c.summary ?? "content changed")}
            <span class="muted sm">· ${fmtDate(c.createdAt)}</span></li>`
          )
          .join("")
      : `<li class="muted">No changes detected yet.</li>`;

    const runRows = v.runs.length
      ? v.runs
          .map(
            (r) => `<tr>
          <td data-label="Task">${esc(r.kind)}</td>
          <td data-label="Status">${chip(r.status)}</td>
          <td data-label="Detail">${esc(r.detail)}</td>
          <td data-label="Started" class="muted nw">${fmtDate(r.startedAt)}</td>
        </tr>`
          )
          .join("")
      : `<tr><td colspan="4" class="muted">No runs recorded yet.</td></tr>`;

    const head = `${esc(tenantName(v.tenantSlug))} · Visibility`;
    const line = v.site ? safeLink(v.site) : "";

    return `${pageHead(head, line)}
      <h2>Rank tracking</h2>
      <table><thead><tr><th>Keyword</th><th>Position</th><th>Checked</th><th>Above us</th></tr></thead>
      <tbody>${rankRows}</tbody></table>

      <h2>Competitor changes</h2>
      <ul class="changes">${changeRows}</ul>

      <details><summary>Monitoring details</summary>
        <h3>Site status</h3>
        <table><thead><tr><th>Site</th><th>Status</th><th>Last change</th><th>When</th></tr></thead>
        <tbody>${compRows}</tbody></table>

        <h3>Scheduler runs</h3>
        <table><thead><tr><th>Task</th><th>Status</th><th>Detail</th><th>Started</th></tr></thead>
        <tbody>${runRows}</tbody></table>
      </details>`;
  });

  return layout(
    "Visibility",
    blocks.join('<hr class="tenant-sep">'),
    "/library");
}
