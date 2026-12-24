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
import type { NextStep } from "../channel/shelf.js";
import { formatTiers, type ReliabilityReport } from "../dossier/reliability.js";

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

/**
 * Phase D: the Shelf is a channel-workspace view — company workspaces never
 * see the link (and /shelf 404s there anyway, so the nav can't lie).
 */
function navEntries(channel: boolean): Array<[string, string]> {
  const entries: Array<[string, string]> = [
    ["/", "Today"],
    ["/library", "Library"],
  ];
  if (channel) entries.push(["/shelf", "Shelf"]);
  entries.push(["/jobs", "Work"], ["/intel", "Visibility"]);
  return entries;
}

/** Small numbers as words in the headline ("Two drafts…"), digits in the sub-line. */
const NUM_WORD = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
function word(n: number): string {
  return n >= 0 && n < 10 ? NUM_WORD[n]! : String(n);
}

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

function timeTag(ms: number): string {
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
      return "publishing is next";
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
function shell(): { label: string; kind: string; channel: boolean; ink: string; accent: string } {
  try {
    const slugs = listTenants();
    if (slugs.length >= 1) {
      const brand = loadTenant(activeTenantSlug()).brand;
      return {
        label: brand.name,
        kind: "growth desk",
        channel: brand.kind === "channel",
        ink: brand.visual.colors.bg,
        accent: brand.visual.colors.primary,
      };
    }
  } catch {
    /* no tenant folder on disk — fall through to the neutral shell */
  }
  return { label: "Growth desk", kind: "", channel: false, ink: "#14211C", accent: "#146C43" };
}

type Shell = ReturnType<typeof shell>;

const STYLES = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

function head(title: string, s: Shell, burmese = false): string {
  return `<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${esc(title)} · DM Agent</title>
<style>${STYLES}
${burmese ? myanmarFaceCss() : ""}:root{--ink:${esc(s.ink)};--accent:${esc(s.accent)}}</style>`;
}

function brandTag(s: Shell): string {
  const kind = s.kind ? ` <span class="brand-kind">${esc(s.kind)}</span>` : "";
  return `<span class="brand-dot"></span>${esc(s.label)}${kind}`;
}

/** The dark header every page shares (rule: one shell) + tenant switcher. */
function headerBar(s: Shell, active: string, withSignout: boolean): string {
  const nav = navEntries(s.channel)
    .map(
      ([href, label]) =>
        `<a href="${href}" class="${active === href ? "on" : ""}">${label}</a>`
    )
    .join("");
  const slugs = listTenants();
  // Session-scoped, read-only: just switches the active workspace.
  const switcher =
    slugs.length > 1
      ? `<select class="switch" onchange="location='/workspace/'+this.value" aria-label="Active workspace">
  ${slugs
    .map(
      (slug) =>
        `<option value="${esc(slug)}"${slug === activeTenantSlug() ? " selected" : ""}>${esc(
          loadTenant(slug).brand.name
        )}</option>`
    )
    .join("")}
</select>`
      : `<span class="switch-flat">${esc(s.label)}</span>`;
  return `<header>
  <a class="brand" href="/">${brandTag(s)}</a>
  ${switcher}
  <nav>${nav}</nav>
  <div class="spacer"></div>
  ${withSignout ? `<a class="signout" href="/logout">Sign out</a>` : ""}
</header>`;
}

export function layout(
  title: string,
  body: string,
  active = "",
  band = false,
  bodyClass = ""
): string {
  const s = shell();
  // The Myanmar subset is 150 KB — only ship it when the page has Burmese.
  const burmese = /[\u1000-\u109F]/.test(body);
  return `<!doctype html>
<html lang="en">
<head>
${head(title, s, burmese)}
</head>
<body${band ? ` class="today"` : bodyClass ? ` class="${esc(bodyClass)}"` : ""}>
${headerBar(s, active, true)}
<main${band ? ` class="flush"` : ""}>${body}</main>
<footer><span>${esc(s.label)}${s.kind ? ` ${s.kind}` : ""} · read-only console</span><span>timestamps in UTC</span></footer>
</body>
</html>`;
}

/** The page head every content page shares: serif title, one line, hairline. */
function pageHead(title: string, line: string, extra = ""): string {
  return `<div class="pagehead"><h1>${title}</h1><p class="sub">${line}</p>${extra}</div>`;
}

/** 404 / 500 — same shell, same tokens. */
export function errorPage(
  code: number,
  title: string,
  message: string,
  backHref = "/",
  backLabel = "Back to Today"
): string {
  const s = shell();
  const burmese = /[\u1000-\u109F]/.test(`${title}${message}`);
  return `<!doctype html>
<html lang="en">
<head>
${head(title, s, burmese)}
</head>
<body>
${headerBar(s, "", true)}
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
${headerBar(s, "", false)}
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

// ── Today: the morning briefing ─────────────────────────────────────────
export interface TodayItem {
  id: string;
  tenantSlug: string;
  type: string;
  prompt: string;
  error: string | null;
  createdAt: number;
  thumb: { url: string; name: string } | null;
}

export interface OverviewData {
  awaiting: TodayItem[]; // up to 4, newest first
  awaitingTotal: number;
  failed: TodayItem[]; // up to 3
  failedTotal: number;
  briefs: number; // research briefs on file
  approved: number; // jobs approved from Telegram
  live: number; // jobs actually posted somewhere
  dry: number; // jobs recorded as a dry run only
  ranks: Array<{ keyword: string; position: number | null }>;
  sent: Array<{
    jobId: string;
    prompt: string;
    channels: string[];
    adapter: string;
    error: string | null;
    publishedAt: number | null;
  }>;
  /** Phase C: every standing topic of this workspace — last result, next run. */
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
  /** Phase C: the five newest artefacts in this workspace's Library. */
  newInLibrary: Array<{
    id: string;
    kind: string;
    topic: string;
    language: string;
    reviewedAt: number | null;
    createdAt: number;
  }>;
  /** Phase C: Burmese dossiers waiting for /reviewed — a real needs-you item. */
  needsReview: Array<{ id: string; topic: string; createdAt: number }>;
  /** Phase C: month-to-date LLM spend (tokens always; USD when priced). */
  spend: {
    promptTokens: number;
    completionTokens: number;
    calls: number;
    usd: number;
    priced: boolean;
  };
  /** Phase C: the monthly cap from env — 0 = no cap configured. */
  budget: {
    capUsd: number;
    spentUsd: number;
    fraction: number | null;
    alertedThisMonth: boolean;
  };
  system: Record<string, unknown>;
}

export function overviewPage(d: OverviewData): string {
  // ── Headline: one plain sentence built from the real numbers ──
  let headline: string;
  if (d.awaitingTotal > 0) {
    headline = `${word(d.awaitingTotal)} draft${
      d.awaitingTotal === 1 ? " is" : "s are"
    } waiting for your approval.`;
  } else if (d.failedTotal > 0) {
    headline = `${word(d.failedTotal)} job${d.failedTotal === 1 ? "" : "s"} failed.`;
  } else {
    headline = "Nothing needs you this morning.";
  }

  const nothingYet =
    d.awaitingTotal + d.failedTotal + d.briefs + d.approved + d.live + d.dry === 0;

  // The headline already states failures on its own — never say it twice.
  const sub = nothingYet
    ? "No jobs have run yet."
    : [
        ...(d.awaitingTotal > 0 && d.failedTotal > 0
          ? [`<span class="bad">${d.failedTotal} job${d.failedTotal === 1 ? "" : "s"} failed</span>`]
          : []),
        [
          d.dry > 0 ? `${d.dry} job${d.dry === 1 ? "" : "s"} ran as a dry run` : "",
          d.live > 0
            ? `${d.live} post${d.live === 1 ? " is" : "s are"} live`
            : "nothing is live yet",
        ]
          .filter(Boolean)
          .join("; "),
      ]
        .filter(Boolean)
        .join(". ") + ".";

  // ── Pipeline: three job counts on one hairline; briefs counted apart ──
  const pipe = (
    [
      ["Waiting for you", d.awaitingTotal],
      ["Ready to send", d.approved],
      ["Live", d.live],
    ] as Array<[string, number]>
  )
    .map(
      ([label, n], i) =>
        `${i > 0 ? `<span class="prule"></span>` : ""}<span class="pstep"><span class="plabel">${esc(
          label
        )}</span><span class="pnum">${n}</span></span>`
    )
    .join("");

  const briefsLine =
    d.briefs > 0
      ? `<p class="band-briefs">${d.briefs} research brief${d.briefs === 1 ? "" : "s"} on file</p>`
      : "";

  // ── Needs you ──
  const awaitingItems = d.awaiting
    .map((j) => {
      const service = serviceFor(j.prompt, j.tenantSlug) ?? typeLabel(j.type);
      const thumb = j.thumb
        ? `<a class="thumb" href="/jobs/${esc(j.id)}"><img src="${esc(
            j.thumb.url
          )}" alt="" loading="lazy"></a>`
        : `<span class="thumb empty">no render</span>`;
      return `<li class="qitem">
        ${thumb}
        <div class="qbody">
          <a class="qtitle" href="/jobs/${esc(j.id)}">${esc(j.prompt.slice(0, 120))}${
            j.prompt.length > 120 ? "…" : ""
          }</a>
          <p class="qmeta">${esc(service)} · ${timeTag(j.createdAt)}</p>
          <p class="qhint">Approve in Telegram</p>
        </div>
      </li>`;
    })
    .join("");

  const failedItems = d.failed
    .map(
      (j) => `<li class="qitem is-failed">
        <div class="qbody">
          <a class="qtitle" href="/jobs/${esc(j.id)}">${esc(j.prompt.slice(0, 120))}${
            j.prompt.length > 120 ? "…" : ""
          }</a>
          <p class="qerr">${esc(j.error ?? "Unknown error")}</p>
          <p class="qnext">Next: <a href="/jobs/${esc(j.id)}">open the job</a> for the full
          error, then rerun the command in Telegram.</p>
          <p class="qmeta">${timeTag(j.createdAt)}</p>
        </div>
      </li>`
    )
    .join("");

  // Phase C: Burmese dossiers that only the narrator can clear — the copy
  // is the exact Telegram command, so the fix is one tap away.
  const reviewItems = d.needsReview
    .map(
      (r) => `<li class="qitem is-review">
        <div class="qbody">
          <a class="qtitle" href="/library/${esc(r.id)}">${esc(r.topic)}</a>
          <p class="qerr">Draft: needs narrator review</p>
          <p class="qnext">Next: send <code>/reviewed ${esc(r.id)}</code> in Telegram once the
          narration is checked — the banner drops from the page and the PDF.</p>
          <p class="qmeta">${timeTag(r.createdAt)}</p>
        </div>
      </li>`
    )
    .join("");

  const needsYou =
    awaitingItems || failedItems || reviewItems
      ? `<ul class="queue">${awaitingItems}${failedItems}${reviewItems}</ul>`
      : `<p class="t-empty">Nothing needs you. Drafts appear here as soon as a job finishes.</p>`;

  // ── Visibility ──
  const rankRows = d.ranks.length
    ? d.ranks
        .map((r) => {
          const pos =
            r.position === null
              ? `<span class="rk-pos none">not in top 10</span>`
              : `<span class="rk-scale"><i style="left:${Math.min(
                  95,
                  Math.max(5, r.position * 10 - 5)
                )}%"></i></span><span class="rk-pos">#${r.position}</span>`;
          return `<li class="rk-row"><span class="rk-word">${esc(r.keyword)}</span>${pos}</li>`;
        })
        .join("")
    : "";

  const sentRows = d.sent
    .map((p) => {
      const st = pubState(p.adapter, p.error);
      const chans = p.channels.map((c) => `<span class="chan">${esc(c)}</span>`).join("");
      const title = esc(p.prompt.slice(0, 90)) + (p.prompt.length > 90 ? "…" : "");
      return `<li>
        ${
          p.jobId
            ? `<a class="sent-title" href="/jobs/${esc(p.jobId)}">${title}</a>`
            : `<span class="sent-title">${title}</span>`
        }
        <p class="sent-meta">${chans}<span class="state ${st.cls}">${esc(st.label)}</span>${
          p.publishedAt ? timeTag(p.publishedAt) : ""
        }</p>
      </li>`;
    })
    .join("");

  // ── Phase C: the factory strip — every standing topic, honest result ──
  const topicRows = d.topics
    .map((t) => {
      const status = t.active
        ? `<span class="st-run">running now</span>`
        : t.lastStatus === "failed"
          ? `<a class="st-fail" href="/jobs/${esc(t.lastJobId ?? "")}">failed</a>`
          : t.lastStatus
            ? `<span class="st-ok">${esc(t.lastStatus)}</span>`
            : `<span class="st-new">never run</span>`;
      const last = t.lastRunAt
        ? timeTag(t.lastRunAt)
        : `<span class="t-dim">due now</span>`;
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

  const factoryStrip = topicRows
    ? `<section class="factory">
        <h2>Factory</h2>
        <p class="sec-note">Standing topics from <code>topics.yaml</code> — what ran, what it
        produced, and when it refreshes next. The scheduler only queues; you still approve.</p>
        <ul class="topics">${topicRows}</ul>
      </section>`
    : "";

  // ── Phase C: New in your Library ─────────────────────────────────────
  const KIND_WORD: Record<string, string> = {
    dossier: "Dossier",
    scout: "Book scout",
    episode: "Episode plan",
  };
  const newItems = d.newInLibrary
    .map((i) => {
      const draft =
        i.kind === "dossier" && i.language === "my" && i.reviewedAt === null
          ? ` <span class="chip chip-wait">needs review</span>`
          : i.reviewedAt !== null
            ? ` <span class="chip chip-ok">reviewed</span>`
            : "";
      return `<li>
        <a class="sent-title" href="/library/${esc(i.id)}">${esc(i.topic)}</a>
        <p class="sent-meta"><span class="chan">${esc(KIND_WORD[i.kind] ?? i.kind)}</span>${draft}
        ${timeTag(i.createdAt)}</p>
      </li>`;
    })
    .join("");

  const libraryStrip = newItems
    ? `<section class="newlib">
        <h2>New in your Library</h2>
        <ul class="sent">${newItems}</ul>
        <p class="t-more"><a href="/library">Open the Library →</a></p>
      </section>`
    : "";

  // ── Phase C: month-to-date cost + budget cap ─────────────────────────
  const s = d.spend;
  const money = s.priced ? `$${s.usd.toFixed(2)}` : "cost not priced";
  const costLine = `<p class="cost-line">
    <span class="cost-num">${money}</span> month to date ·
    ${s.calls} LLM call${s.calls === 1 ? "" : "s"} ·
    ${s.promptTokens.toLocaleString("en-GB")} in / ${s.completionTokens.toLocaleString("en-GB")} out tokens
    ${s.priced ? "" : `<span class="t-dim">(set LLM_COST_USD_PER_1M_INPUT/OUTPUT for $)</span>`}
  </p>`;
  const budgetLine =
    d.budget.capUsd > 0
      ? `<p class="cost-line ${d.budget.alertedThisMonth ? "over" : ""}">
          Budget $${d.budget.capUsd.toFixed(2)}/month —
          ${
            d.budget.fraction === null
              ? `<span class="t-dim">prices unset, percentage unavailable</span>`
              : `${Math.round(d.budget.fraction * 100)}% used${
                  d.budget.alertedThisMonth ? " · <strong>alert sent</strong>" : ""
                }`
          }
        </p>`
      : `<p class="cost-line t-dim">No monthly budget set (<code>MONTHLY_BUDGET_USD</code>).</p>`;

  // ── One footer line of system health ──
  const sys = d.system;
  const tenants = Array.isArray(sys.tenants) ? sys.tenants : [];
  const bot = sys.bot === "online" ? "online" : String(sys.bot ?? "unknown");
  const renderer =
    sys.chromium === "present" ? "ready" : String(sys.chromium ?? "unknown");
  const uptime = humanUptime(Number(sys.uptimeSec ?? 0));

  const now = new Date();
  const dateLine = `${now.toLocaleDateString("en-GB", {
    weekday: "long",
    timeZone: "UTC",
  })}, ${now.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  })}`;

  return layout(
    "Today",
    `<div class="band">
      <div class="band-inner">
        <p class="band-date">${esc(dateLine)}</p>
        <h1 class="headline">${esc(headline)}</h1>
        <p class="band-sub">${sub}</p>
        <div class="pipeline">${pipe}</div>
        ${briefsLine}
      </div>
    </div>

    <div class="today-inner">
      <div class="today-grid">
        <section>
          <h2>Needs you</h2>
          <p class="sec-note">Approvals and fixes happen in Telegram — this page never acts on its own.</p>
          ${needsYou}
        </section>

        <aside class="vis">
          <h2>Visibility</h2>
          <p class="sec-note">Where clients can find you in search.</p>
          ${
            rankRows
              ? `<ul class="ranks">${rankRows}</ul>`
              : `<p class="t-empty">Not checked yet — the first check runs after boot.</p>`
          }

          <h3>Recently sent</h3>
          ${
            sentRows
              ? `<ul class="sent">${sentRows}</ul>`
              : `<p class="t-empty">Nothing sent yet.</p>`
          }
        </aside>
      </div>

      ${costLine}
      ${budgetLine}
      ${factoryStrip}
      ${libraryStrip}

      <p class="sysline">Bot ${esc(bot)} · renderer ${esc(renderer)} · ${tenants.length} tenant${
        tenants.length === 1 ? "" : "s"
      } · up ${esc(uptime)}</p>
    </div>`,
    "/",
    true
  );
}

// ── Work list ────────────────────────────────────────────────────────────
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
        .map((j) => {
          const service = serviceFor(j.prompt, j.tenantSlug) ?? typeLabel(j.type);
          return `<tr>
        <td data-label="Title"><a class="rowlink" href="/jobs/${esc(j.id)}">${esc(
            j.prompt.slice(0, 80)
          )}${j.prompt.length > 80 ? "…" : ""}</a></td>
        <td data-label="Service" class="muted">${esc(service)}</td>
        <td data-label="Status">${jobChip(j.status, j.pubs)}</td>
        <td data-label="When" class="muted nw">${timeTag(j.createdAt)}</td>
      </tr>`;
        })
        .join("")
    : "";

  const head = `${jobs.length} job${jobs.length === 1 ? "" : "s"}${
    filter === "all" ? "" : ` matching “${esc(filter.replace(/_/g, " "))}”`
  } — every request the bot accepted. Needs you first, then failures, then the rest.`;

  return layout(
    "Work",
    `${pageHead("Work", head)}
     <div class="filters">${filters}</div>
     ${
       jobs.length
         ? `<table><thead><tr><th>Title</th><th>Service</th><th>Status</th><th>When</th></tr></thead><tbody>${rows}</tbody></table>`
         : `<div class="empty">No jobs match this filter.</div>`
     }`,
    "/jobs",
    false,
    "detail"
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
       <p class="purpose">Copy-paste ready — one caption per channel, trimmed to that platform's character limit.</p>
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
       <p class="purpose">Grounded in “${esc(j.brief.topic)}” —
       <a href="/research/${esc(j.id)}">open the full brief →</a></p>`
    : "";

  const images = j.images.length
    ? `<h2>Rendered designs (${j.images.length})</h2>
       <p class="purpose">The exact creatives that publish when you approve — click to open full size.</p>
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
      ? `<h3>Approvals</h3><p class="purpose">Awaiting a decision in Telegram.</p>`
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

  const TYPE_PURPOSE: Record<string, string> = {
    research: "Live web search → a structured brief with sources, angles and keywords. No approval needed.",
    create:
      "The writing pipeline: copy package, per-channel captions, scores and rendered designs — waiting for your approval before anything publishes.",
  };

  const errBox = j.error
    ? `<div class="errbox"><strong>Failed:</strong> ${esc(j.error)}</div>`
    : "";

  const shortTitle = j.prompt.length > 100 ? `${j.prompt.slice(0, 100)}…` : j.prompt;
  const step = nextStep(j.status, j.publications);
  const meta = `<p class="job-meta">${jobChip(j.status, j.publications)}${
    step ? `<span>Next: ${esc(step)}</span>` : ""
  }${timeTag(j.createdAt)}</p>`;

  const request = `<h2>Original request</h2><p class="req">${esc(j.prompt)}</p>`;

  const scoresBlock = scores
    ? `<h2>Scores</h2>${scoreStrip}
       <p class="purpose">0–100 checks — overall weights substance at 40%.</p>`
    : "";

  const qualityBlock =
    quality || grounding
      ? `<details><summary>Quality checks</summary>
         <dl class="kv">${qualityRows}${
           grounding
             ? `<dt>Grounding</dt><dd>${esc(grounding.source)} · ${esc(grounding.topic)}</dd>`
             : ""
         }</dl></details>`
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

  const identifiers = `<details><summary>Identifiers</summary>
    <dl class="kv">
      <dt>Job</dt><dd class="mono">${esc(j.id)}</dd>
      <dt>Tenant</dt><dd class="mono">${esc(j.tenantSlug)}</dd>
      <dt>Type</dt><dd>${esc(typeLabel(j.type))}</dd>
      <dt>Created</dt><dd>${fmtDate(j.createdAt)}</dd>
      <dt>Updated</dt><dd>${fmtDate(j.updatedAt)}</dd>
    </dl></details>`;

  const rawJson = `<details><summary>Raw output JSON</summary><div class="pre" style="margin-top:16px">${esc(
    JSON.stringify(j.pkg ?? j.brief ?? {}, null, 2)
  )}</div></details>`;

  return layout(
    "Job",
    `${pageHead(
      esc(shortTitle),
      esc(TYPE_PURPOSE[j.type] ?? "Pipeline job run by the agent."),
      meta
    )}
     ${errBox}
     ${request}
     ${images}
     ${channelBlocks}
     ${scoresBlock}
     ${researchLink}
     ${qualityBlock}
     ${webBlock}
     ${aeoBlock}
     ${commBlock}
     ${history}
     ${identifiers}
     ${rawJson}`,
    "/jobs",
    false,
    "detail"
  );
}

// ── Library (presenter's studio) ─────────────────────────────────────────
export type LibraryKind = "dossier" | "scout" | "episode";

export interface LibraryItem {
  id: string;
  jobId: string;
  kind: LibraryKind;
  topic: string;
  language: "en" | "my";
  /** Narrator-review flag (Phase A3): null = still a draft. */
  reviewedAt?: number | null;
  /** Optional copyable next Telegram command (Phase E, channel workspace). */
  nextCommand?: string;
  createdAt: number;
}

const KIND_LABEL: Record<LibraryKind, string> = {
  dossier: "Dossier",
  scout: "Book scout",
  episode: "Episode plan",
};

const KIND_CHIP: Record<LibraryKind, string> = {
  dossier: "chip-idle",
  scout: "chip-wait",
  episode: "chip-ok",
};

export function libraryPage(items: LibraryItem[], showNext = false): string {
  const withNext = showNext || items.some((i) => Boolean(i.nextCommand));
  const byKind = (kind: LibraryKind): LibraryItem[] => items.filter((i) => i.kind === kind);
  const section = (kind: LibraryKind): string => {
    const rows = byKind(kind);
    if (!rows.length) return "";
    return `<h2>${KIND_LABEL[kind]} <span class="muted">(${rows.length})</span></h2>
    <table><thead><tr><th>Topic</th><th>Lang</th><th>Built</th>${withNext ? "<th>Next step</th>" : ""}</tr></thead><tbody>
    ${rows
      .map(
        (i) => `<tr>
        <td data-label="Topic"><a class="rowlink" href="/dossiers/${esc(i.id)}">${esc(i.topic)}</a></td>
        <td data-label="Lang" class="muted nw">${i.language === "my" ? "မြန်မာ" : "EN"}</td>
        <td data-label="Built" class="muted nw">${timeTag(i.createdAt)}</td>
        ${
          withNext
            ? `<td data-label="Next step" class="next">${
                i.nextCommand
                  ? `<code class="cmd" title="${esc(i.nextCommand)}">${esc(i.nextCommand)}</code>
                 <button class="copy" type="button"
                   onclick="navigator.clipboard.writeText(this.previousElementSibling.textContent);this.textContent='copied'">copy</button>`
                  : `<span class="t-dim">—</span>`
              }</td>`
            : ""
        }
      </tr>`
      )
      .join("")}
    </tbody></table>`;
  };
  const researchLink = `<p class="muted sm">Research briefs live in <a href="/research">Research →</a>.</p>`;

  return layout(
    "Library",
    `${pageHead(
      "Library",
      `${items.length} built artefact${items.length === 1 ? "" : "s"} — every one traceable to the job that made it.`
    )}
     ${items.length ? `${section("dossier")}${section("scout")}${section("episode")}` : `<div class="empty">Nothing built yet — start with <span class="mono">/dossier …</span>, <span class="mono">/scout …</span> in Telegram.</div>`}
     ${researchLink}`,
    "/library",
    false,
    "detail"
  );
}

// ── Book Shelf (Phase D, channel workspaces only) ────────────────────────
export interface ShelfItem {
  id: string;
  title: string;
  author: string;
  stage: string;
  sourceUrl: string;
  scoutRank: number;
  /** Effective rights status (aged to `unknown` when verification is stale). */
  rightsStatus: string;
  mode: "full-reading" | "commentary-only";
  /** One deterministic line from the code gate — the reason, verbatim. */
  reason: string;
  next: NextStep;
  /** Optional link to the dossier/scout/episode detail page for this book. */
  artefactLink?: { href: string; label: string };
  /** Optional link to the rendered cover image under /assets/. */
  coverUrl?: string;
  updatedAt: number;
}

const STAGE_ORDER = [
  "scouted",
  "shortlisted",
  "episode_plan",
  "script_ready",
  "recorded",
  "published",
] as const;
const STAGE_LABEL: Record<string, string> = {
  scouted: "Scouted",
  shortlisted: "Shortlisted",
  episode_plan: "Episode plan",
  script_ready: "Script ready",
  recorded: "Recorded",
  published: "Published",
};

export function shelfPage(items: ShelfItem[], tenantName: string): string {
  const groups = STAGE_ORDER.map((stage) => ({
    stage,
    rows: items.filter((i) => i.stage === stage),
  })).filter((g) => g.rows.length > 0);

  const groupHtml = groups
    .map(({ stage, rows }) => {
      const rowsHtml = rows
        .map((i) => {
          const rightsChip =
            i.mode === "full-reading"
              ? `<span class="chip chip-ok">full reading eligible</span>`
              : `<span class="chip chip-wait">commentary only</span>`;
          const nextHtml =
            i.next.kind === "command"
              ? `<code class="cmd" title="${esc(i.next.command)}">${esc(i.next.command)}</code>
                 <button class="copy" type="button"
                   onclick="navigator.clipboard.writeText(this.previousElementSibling.textContent);this.textContent='copied'">copy</button>`
              : i.next.kind === "blocked"
                ? `<span class="blocked">⛔ ${esc(i.next.reason)}</span>`
                : `<span class="t-dim">published — nothing left to do</span>`;
          const src = i.sourceUrl.replace(/^https?:\/\//, "").replace(/\/$/, "");
          const rankTag = i.scoutRank > 0 ? `<span class="muted sm">#${i.scoutRank}</span> ` : "";
          const links: string[] = [
            `<a href="${esc(i.sourceUrl)}" rel="noreferrer noopener">${esc(src)}</a>`,
          ];
          if (i.artefactLink) {
            links.push(
              `<a href="${esc(i.artefactLink.href)}">${esc(i.artefactLink.label)}</a>`
            );
          }
          if (i.coverUrl) {
            links.push(`<a href="${esc(i.coverUrl)}" rel="noreferrer noopener">cover</a>`);
          }
          return `<tr>
            <td data-label="Book">${rankTag}<strong>${esc(i.title)}</strong>
              <span class="muted"> — ${esc(i.author)}</span></td>
            <td data-label="Rights">${rightsChip}
              <span class="muted sm"> ${esc(i.rightsStatus.replace("_", " "))}</span>
              <div class="reason">${esc(i.reason)}</div></td>
            <td data-label="Links">${links.join(" · ")}</td>
            <td data-label="Next step" class="next">${nextHtml}</td>
          </tr>`;
        })
        .join("");
      return `<h2>${STAGE_LABEL[stage] ?? esc(stage)} <span class="muted">(${rows.length})</span></h2>
      <table class="shelf"><thead><tr>
        <th>Book</th><th>Rights</th><th>Links</th><th>Next step</th>
      </tr></thead><tbody>${rowsHtml}</tbody></table>`;
    })
    .join("");

  const empty = `<div class="empty">No books on the Shelf yet — run
    <span class="mono">/scout &lt;topic&gt;</span> in Telegram; every book with a
    verified source lands here as <strong>Scouted</strong>.</div>`;

  const ladder = `<p class="muted sm">Stage ladder
    <span class="mono">scouted → shortlisted → episode_plan → script_ready → recorded → published</span>
    — forward only. Books whose rights are unknown or in copyright stay
    <strong>commentary only</strong> and can never reach
    <span class="mono">script_ready</span>; a re-scout refreshes rights but
    never resets a stage.</p>`;

  return layout(
    "Shelf",
    `${pageHead(
      "Book Shelf",
      `${items.length} book${items.length === 1 ? "" : "s"} on ${esc(
        tenantName
      )}'s shelf — read-only. Stage changes happen in Telegram via
      <span class="mono">/stage</span> and are rights-gated in code.`
    )}
     ${items.length ? groupHtml : empty}
     ${ladder}`,
    "/shelf",
    false,
    "detail"
  );
}

/** The present view: one artefact, full width, ready to read from. */
export function dossierDetailPage(
  item: LibraryItem,
  payload: Record<string, unknown>,
  reliability?: ReliabilityReport
): string {
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
  const isBurmese = item.language === "my";

  let body = "";

  if (item.kind === "dossier") {
    const findings = Array.isArray(payload.findings)
      ? (payload.findings as Array<{
          claim: string;
          evidence: Array<{ url: string; excerpt: string }>;
          confidence: string;
          singleSource: boolean;
        }>)
      : [];
    const references = Array.isArray(payload.references)
      ? (payload.references as Array<{
          rank: number;
          url: string;
          title: string;
          domain: string;
          tier: string;
          authorityScore: number;
          why: string;
        }>)
      : [];
    const samples = (payload.samples ?? {}) as {
      kind?: string;
      items?: Array<{ title: string; body: string }>;
    };
    const sect = (title: string, content: string): string =>
      content ? `<h2>${esc(title)}</h2>${content}` : "";
    const ul = (items: string[]): string =>
      items.length ? `<ul>${items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : "";

    body = `
      <div class="note"><strong>Summary.</strong> ${esc(String(payload.summary ?? ""))}</div>
      ${sect(
        `Findings (${findings.length})`,
        findings.length
          ? `<ol class="findings">${findings
              .map(
                (f) => `<li>
              <div class="claim">${esc(f.claim)}</div>
              <div class="muted sm">${esc(f.evidence[0]?.excerpt ?? "")}${
                  f.evidence[0] ? ` — ${safeLink(f.evidence[0].url, "source")}` : ""
                }</div>
              <div class="pill-row">
                <span class="pill">${esc(f.confidence)} confidence</span>
                ${f.singleSource ? `<span class="pill">single source</span>` : ""}
              </div>
            </li>`
              )
              .join("")}</ol>`
          : ""
      )}
      ${sect("Talking points", ul(list(payload.talkingPoints)))}
      ${sect(
        `References (${references.length})`,
        references.length
          ? `<ol class="refs">${references
              .map(
                (r) => `<li>
              <div><strong>${esc(r.title)}</strong> <span class="muted">(${esc(r.domain)} · ${esc(
                  r.tier
                )} · ${r.authorityScore})</span></div>
              <div class="muted sm">${esc(r.why)} — ${safeLink(r.url, "open")}</div>
            </li>`
              )
              .join("")}</ol>`
          : ""
      )}
      ${sect(
        "Samples",
        (samples.items ?? []).length
          ? (samples.items ?? [])
              .map(
                (s) => `<div class="sample"><strong>${esc(s.title)}</strong><p>${esc(s.body)}</p></div>`
              )
              .join("")
          : ""
      )}
      ${sect("Do not claim", payload.notes ? `<p>${esc(String(payload.notes))}</p>` : "")}`;
  } else if (item.kind === "scout") {
    const books = Array.isArray(payload.books)
      ? (payload.books as Array<{
          rank: number;
          title: string;
          author: string;
          summary: string;
          whyFit: string;
          compositeScore: number;
          reading: { mode: string; allowed: boolean; reason: string; status: string };
          source: { title: string; url: string };
        }>)
      : [];
    body = books.length
      ? `<ol class="books">${books
          .map(
            (b) => `<li>
          <div class="claim">#${b.rank} · ${esc(b.title)} <span class="muted">— ${esc(b.author)}</span></div>
          <div class="muted sm">${esc(b.summary)}</div>
          <div class="pill-row">
            <span class="pill">score ${b.compositeScore.toFixed(1)}</span>
            <span class="pill">${b.reading.mode === "full-reading" ? "✅ full reading" : "⚠️ commentary only"}</span>
            <span class="pill">rights: ${esc(b.reading.status)}</span>
          </div>
          <div class="muted sm">${esc(b.reading.reason)} — ${safeLink(b.source.url, "source")}</div>
        </li>`
          )
          .join("")}</ol>`
      : `<div class="empty">Nothing verified for this scout — no books are shipped without a source.</div>`;
  } else {
    const episodes = Array.isArray(payload.episodes)
      ? (payload.episodes as Array<{ n: number; title: string; summary: string; minutes: number; verbatim: boolean }>)
      : [];
    const book = (payload.book ?? {}) as { title?: string; author?: string };
    const titles = (payload.titles ?? {}) as { my?: string; en?: string };
    const keywords = (payload.keywords ?? {}) as { my?: string[]; en?: string[] };
    const mode = String(payload.mode ?? "");
    body = `
      <div class="note"><strong>${mode === "full-reading" ? "✅ Full reading" : "⚠️ Commentary only"}.</strong>
        ${esc(book.title ?? "")} ${book.author ? `— ${esc(book.author)}` : ""}
        ${payload.needsNarratorReview ? `<br><span class="muted">Draft — needs the narrator's review before recording.</span>` : ""}
      </div>
      <h2>Episodes (${episodes.length})</h2>
      <table><thead><tr><th>#</th><th>Title</th><th>Summary</th><th>Min</th><th>Kind</th></tr></thead><tbody>
      ${episodes
        .map(
          (e) => `<tr>
        <td data-label="#" class="nw">${e.n}</td>
        <td data-label="Title">${esc(e.title)}</td>
        <td data-label="Summary" class="muted">${esc(e.summary)}</td>
        <td data-label="Min" class="nw">${e.minutes}</td>
        <td data-label="Kind" class="nw">${e.verbatim ? "verbatim" : "commentary"}</td>
      </tr>`
        )
        .join("")}
      </tbody></table>
      ${payload.scriptOpening ? `<h2>Script opening (draft)</h2><p class="script">${esc(String(payload.scriptOpening))}</p>` : ""}
      ${
        (keywords.my ?? []).length || (keywords.en ?? []).length
          ? `<h2>Titles & keywords</h2>
      <div class="pill-row">${[...list(titles.my), ...list(titles.en)].map((t) => `<span class="pill">${esc(t)}</span>`).join("")}
      ${[...(keywords.my ?? []), ...(keywords.en ?? [])].map((k) => `<span class="pill">${esc(k)}</span>`).join("")}</div>`
          : ""
      }
      ${payload.notes ? `<h2>Notes</h2><p>${esc(String(payload.notes))}</p>` : ""}`;
  }

  const pdfLink = `<a class="btn" href="/dossiers/${esc(item.id)}/pdf">Download PDF</a>`;
  const jobLink = `<a href="/jobs/${esc(item.jobId)}">open the job →</a>`;

  // Phase A3: a Burmese dossier is a draft until the narrator says otherwise.
  const draftBanner =
    item.kind === "dossier" && item.language === "my"
      ? item.reviewedAt
        ? `<div class="draft reviewed">✅ Reviewed ${timeTag(item.reviewedAt)} — no longer a draft.</div>`
        : `<div class="draft">⚠️ <strong>Draft: needs narrator review.</strong> Not presentation-ready until the narrator approves it — clear with <span class="mono">/reviewed ${esc(
            item.id
          )}</span>.</div>`
      : "";

  // Phase F: reliability panel + "thin" gate (never presentation-ready when thin).
  const reliabilityBanner =
    item.kind === "dossier" && reliability?.thin
      ? `<div class="draft">⚠️ <strong>Thin — not presentation-ready.</strong> ${esc(
          reliability.reasons.join("; ")
        )}.</div>`
      : "";
  const reliabilityPanel =
    item.kind === "dossier" && reliability
      ? `<section class="note reliability${reliability.thin ? " is-thin" : ""}">
        <strong>Reliability.</strong>
        <span class="pill-row">
          <span class="pill">${reliability.independentDomains} independent domain${reliability.independentDomains === 1 ? "" : "s"}</span>
          <span class="pill">tiers: ${esc(formatTiers(reliability.sourcesByTier))}</span>
          <span class="pill">freshness: ${esc(reliability.freshnessRange.label)}</span>
          <span class="pill">single-source: ${Math.round(reliability.singleSourceShare * 100)}% (${reliability.singleSourceClaims}/${reliability.totalClaims})</span>
          <span class="pill">${reliability.thin ? "thin" : "meets threshold"}</span>
        </span>
      </section>`
      : "";

  return layout(
    KIND_LABEL[item.kind],
    `${pageHead(
      esc(item.topic),
      `${KIND_LABEL[item.kind]} · ${item.language === "my" ? "မြန်မာ" : "English"} · built ${timeTag(
        item.createdAt
      )} · ${jobLink}`
    )}
     ${draftBanner}
     ${reliabilityBanner}
     ${reliabilityPanel}
     <div class="present-actions">${item.kind === "dossier" ? pdfLink : ""}</div>
     <div class="present${isBurmese ? " burmese" : ""}">${body}</div>`,
    "/library",
    false,
    "detail present-page"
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
        <td data-label="Topic"><a class="rowlink" href="/research/${esc(b.id)}">${esc(b.topic)}</a></td>
        <td data-label="Date" class="muted nw">${timeTag(b.createdAt)}</td>
      </tr>`
        )
        .join("")
    : "";

  return layout(
    "Research",
    `${pageHead(
      "Research",
      `${briefs.length} brief${briefs.length === 1 ? "" : "s"} — newest first, every claim traceable to a listed source.`
    )}
     ${
       briefs.length
         ? `<table><thead><tr><th>Topic</th><th>Date</th></tr></thead><tbody>${rows}</tbody></table>`
         : `<div class="empty">No briefs yet — run <span class="mono">/create …</span> in Telegram.</div>`
     }`,
    "/research",
    false,
    "detail"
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
    "/research",
    false,
    "detail"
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
      "/intel",
      false,
      "detail"
    );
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
    const line = [v.site ? safeLink(v.site) : "", esc(v.scheduleNote)]
      .filter(Boolean)
      .join(" · ");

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
    "/intel",
    false,
    "detail"
  );
}
