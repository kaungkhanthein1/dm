import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import {
  approvals,
  competitorSnapshots,
  dossiers,
  intelRuns,
  jobs,
  publications,
  rankChecks,
  researchBriefs,
  sourceRegistry,
} from "../db/schema.js";
import { OUTPUT_ROOT, isFile } from "../render/renderer.js";
import { defaultTenantSlug, listTenants, loadTenant } from "../tenants/loader.js";
import { collectTopics } from "../jobs/scheduler.js";
import { budgetState, monthToDate, type BudgetState, type MonthSpend } from "../cost/usage.js";
import { shelfBooks } from "../channel/shelf.js";
import { computeReliability, type DomainDates, type ReliabilityReport } from "../dossier/reliability.js";
import type { Dossier } from "../dossier/pipeline.js";
import { loadIntelligence } from "../intel/config.js";
import { currentChecks, isOpen, postClaims, reviewOf } from "../checks/checks.js";
import type { PostText } from "../content/claims.js";
import { postSources, type PostSource } from "../content/post-sources.js";
import { hasQuotedEvidence, quotedEvidence } from "../research/evidence.js";
import {
  checkPassword,
  clearCookie,
  dashboardEnabled,
  readCookie,
  sessionCookie,
  verifySession,
} from "./auth.js";
import {
  KIND_LABEL,
  esc,
  errorPage,
  humanJobTitle,
  intelPage,
  jobPage,
  jobsPage,
  groupVersions,
  libraryPage,
  loginPage,
  researchDetailPage,
  researchListPage,
  setActiveTenant,
  type IntelView,
  type LibraryItem,
  type LibraryKind,
} from "./html.js";
import { bookDecision, bookPage, bookRow, booksPage, collectBooks, queueBooks, stillToDecide, type BookView } from "./books.js";
import { helpPage } from "./guide.js";
import { plannerPage, reviewBlock } from "./planner.js";
import { readerPage } from "./reader.js";
import { insidePage, type InsideData } from "./inside.js";
import { currentText, notesOf } from "../book/store.js";
import { env } from "../config.js";
import type { ItemState } from "./labels.js";
import { dossierDetailPage } from "./present.js";
import {
  draftDecision,
  claimProofs,
  draftEvidence,
  draftRow,
  todayPage,
  type Draft,
  type DraftEvidence,
  type TodayData,
  type TodayRow,
} from "./today.js";

/** Client script, read once at boot like styles.css. Served behind the session. */
const APP_JS = readFileSync(new URL("./app.js", import.meta.url), "utf8");

/**
 * Signature of everything Today and the Planner show from this workspace. The page embeds
 * it and app.js polls /api/pulse: a different value means "refresh".
 */
function pulseSig(ws: string): string {
  const row = db.get<Record<string, number | null>>(sql`select
    (select count(*) from jobs where tenant_slug = ${ws}) as jobs,
    (select max(updated_at) from jobs where tenant_slug = ${ws}) as touched,
    (select count(*) from publications p join jobs j on j.id = p.job_id where j.tenant_slug = ${ws}) as pubs,
    (select count(*) from dossiers d join jobs j on j.id = d.job_id where j.tenant_slug = ${ws}) as built,
    (select count(*) from dossiers d join jobs j on j.id = d.job_id where j.tenant_slug = ${ws} and d.reviewed_at is not null) as reviewed,
    (select count(*) from research_briefs b join jobs j on j.id = b.job_id where j.tenant_slug = ${ws}) as briefs,
    (select count(*) from rank_checks where tenant_slug = ${ws}) as ranks,
    (select max(updated_at) from books where tenant_slug = ${ws}) as books,
    (select count(*) from operator_checks where tenant_slug = ${ws}) as checks,
    (select count(*) from book_texts where tenant_slug = ${ws}) as texts,
    (select max(n.created_at) from book_notes n join book_texts t on t.id = n.text_id where t.tenant_slug = ${ws}) as notes`);
  return [ws, ...Object.values(row ?? {}).map((v) => v ?? 0)].join("-");
}

/** One palette row: title, kind, href, extra searchable text. */
interface SearchItem {
  t: string;
  k: string;
  h: string;
  s?: string;
}

/** Palette index for ONE workspace: library, research, books, then jobs. */
async function searchIndex(ws: string): Promise<SearchItem[]> {
  const [artefacts, briefs, jobRows] = await Promise.all([
    db
      .select({ id: dossiers.id, kind: dossiers.kind, topic: dossiers.topic, at: dossiers.createdAt })
      .from(dossiers)
      .innerJoin(jobs, eq(jobs.id, dossiers.jobId))
      .where(eq(jobs.tenantSlug, ws))
      .orderBy(desc(dossiers.createdAt))
      .limit(300),
    db
      .select({ id: researchBriefs.id, topic: researchBriefs.topic, at: researchBriefs.createdAt })
      .from(researchBriefs)
      .innerJoin(jobs, eq(jobs.id, researchBriefs.jobId))
      .where(eq(jobs.tenantSlug, ws))
      .orderBy(desc(researchBriefs.createdAt))
      .limit(300),
    db
      .select({ id: jobs.id, type: jobs.type, prompt: jobs.prompt, status: jobs.status, at: jobs.createdAt })
      .from(jobs)
      .where(eq(jobs.tenantSlug, ws))
      .orderBy(desc(jobs.createdAt))
      .limit(300),
  ]);
  // Standing topics repeat the same title every cadence: the date tells them apart.
  const dated = (kind: string, at: Date): string =>
    `${kind} · ${at.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}`;
  const isChannel = listTenants().includes(ws) && loadTenant(ws).kind === "channel";
  return [
    ...artefacts.map((a) => ({
      t: a.topic,
      k: dated(KIND_LABEL[a.kind as LibraryKind] ?? a.kind, a.at),
      h: `/dossiers/${a.id}`,
      s: a.id,
    })),
    ...briefs.map((b) => ({ t: b.topic, k: dated(KIND_LABEL.research, b.at), h: `/research/${b.id}`, s: b.id })),
    ...(isChannel
      ? (await booksOf(ws)).map((b) => ({ t: b.title, k: "Book", h: `/books/${b.key}`, s: b.author }))
      : []),
    ...jobRows.map((j) => ({
      t: humanJobTitle(j.prompt),
      k: dated("Job", j.at),
      h: `/jobs/${j.id}`,
      s: `${j.id} ${j.type} ${j.status.replace("_", " ")}`,
    })),
  ];
}

/** Compute recorded source_registry freshness dates for one workspace. */
async function domainDatesFor(ws: string): Promise<Record<string, DomainDates>> {
  const regRows = await db
    .select({
      domain: sourceRegistry.domain,
      firstSeen: sourceRegistry.firstSeen,
      lastSeen: sourceRegistry.lastSeen,
    })
    .from(sourceRegistry)
    .where(eq(sourceRegistry.tenantSlug, ws));
  const out: Record<string, DomainDates> = {};
  for (const r of regRows) {
    out[r.domain.trim().toLowerCase().replace(/^www\./, "")] = {
      firstSeen: r.firstSeen,
      lastSeen: r.lastSeen,
    };
  }
  return out;
}

/** Letters from a script that belongs in neither Burmese nor English text. */
function strayScript(p: Record<string, unknown>): string {
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const text = [
    p.summary,
    ...list(p.findings).map((f) => (f as { claim?: unknown }).claim),
    ...list(p.talkingPoints),
    ...list((p.samples as { items?: unknown } | undefined)?.items).map((x) => (x as { body?: unknown }).body),
  ].join(" ");
  return text.match(/[^\p{Script=Latin}\p{Script=Myanmar}\p{Script=Common}\p{Script=Inherited}]+/u)?.[0] ?? "";
}

/** What one saved artefact rests on and needs next. Never "ready": dm cannot know that. */
function stateOf(
  d: { id: string; kind: string; language: string; reviewedAt: Date | null; payloadJson: string },
  domainDates: Record<string, DomainDates>
): ItemState {
  if (d.kind === "scout") {
    return { proof: "unverified", text: "Rights unverified", next: "See each book under Books" };
  }
  if (d.kind === "episode") {
    return { proof: "unverified", text: "Needs your review", next: "Read the script draft and check the rights" };
  }
  const payload = parseJson<Record<string, unknown>>(d.payloadJson) ?? {};
  const rel = computeReliability(
    {
      findings: Array.isArray(payload.findings) ? (payload.findings as Dossier["findings"]) : [],
      references: Array.isArray(payload.references) ? (payload.references as Dossier["references"]) : [],
    },
    undefined,
    domainDates
  );
  const single = rel.singleSourceClaims
    ? `${rel.singleSourceClaims} of ${rel.totalClaims} claims rest on a single source.`
    : "";
  if (!hasQuotedEvidence(payload)) {
    return { proof: "missing", text: "Quotes missing", next: "Run the dossier again" };
  }
  if (d.language === "my" && !d.reviewedAt) {
    const stray = strayScript(payload);
    const note = [stray ? `Contains a word in another script: “${stray}”.` : "", single].filter(Boolean).join(" ");
    return {
      proof: "unverified",
      text: "Waiting for your review",
      next: "When you have read it, send",
      command: `/reviewed ${d.id}`,
      ...(note ? { note } : {}),
    };
  }
  if (rel.thin) {
    return {
      proof: "quoted",
      text: "Quoted, not cross-checked",
      next: single ? "Needs a second source" : "Needs more sources",
      note: single || `${rel.reasons.join("; ")}.`,
    };
  }
  return { proof: "quoted", text: "Quoted from source", next: "", ...(single ? { note: single } : {}) };
}

function briefState(briefJson: string): ItemState {
  return hasQuotedEvidence(parseJson(briefJson))
    ? { proof: "quoted", text: "Quoted from source", next: "" }
    : { proof: "missing", text: "Quotes missing", next: "Run the research again" };
}

/** This workspace's scouted books, one entry per title and author. */
async function booksOf(ws: string): Promise<BookView[]> {
  const rows = await db
    .select({ d: dossiers })
    .from(dossiers)
    .innerJoin(jobs, eq(jobs.id, dossiers.jobId))
    .where(and(eq(jobs.tenantSlug, ws), inArray(dossiers.kind, ["scout", "episode"])))
    .orderBy(desc(dossiers.createdAt), sql`dossiers.rowid DESC`);
  const saved = (kind: string) =>
    rows
      .filter((r) => r.d.kind === kind)
      .map((r) => ({
        id: r.d.id,
        jobId: r.d.jobId,
        createdAt: r.d.createdAt.getTime(),
        payload: parseJson<Record<string, unknown>>(r.d.payloadJson) ?? {},
      }));
  return collectBooks(
    saved("scout"),
    saved("episode"),
    shelfBooks(ws),
    loadTenant(ws).channel ?? null,
    (jobId) => jobImages(ws, jobId).find((i) => /cover/i.test(i.name))?.url ?? null,
    (key) => currentChecks(ws, "book", key)
  );
}

/** The research a post was written from, looked up the same way the job runner did. */
function evidenceFor(sources: PostSource[]): DraftEvidence | null {
  const found = sources.map((s): DraftEvidence => {
    const pages = s.kind === "brief" ? s.payload.sources : s.payload.references;
    return {
      kind: s.kind,
      href: `/${s.kind === "brief" ? "research" : "dossiers"}/${s.id}`,
      topic: s.topic,
      ...quotedEvidence(s.payload),
      pages: Array.isArray(pages) ? pages.length : 0,
      note: typeof s.payload.sourceNote === "string" ? s.payload.sourceNote : "",
    };
  });
  return found.find((e) => e.claims > 0) ?? found[0] ?? null;
}

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

/** Naive global throttle so the public login form can't be brute-forced. */
const loginFailures: number[] = [];
function loginBlocked(now = Date.now()): boolean {
  while (loginFailures.length > 0 && now - (loginFailures[0] as number) > 10 * 60_000) {
    loginFailures.shift();
  }
  return loginFailures.length >= 10;
}

function html(res: ServerResponse, code: number, body: string): void {
  res.writeHead(code, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-robots-tag": "noindex, nofollow",
  });
  res.end(body);
}

function json(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

function redirect(res: ServerResponse, to: string, cookie?: string): void {
  res.writeHead(302, {
    location: to,
    ...(cookie ? { "set-cookie": cookie } : {}),
    "cache-control": "no-store",
  });
  res.end();
}

/** Parse `req.url` safely (never throws on malformed input). */
function parseUrl(req: IncomingMessage): URL {
  try {
    return new URL(req.url ?? "/", "http://localhost");
  } catch {
    return new URL("/", "http://localhost");
  }
}

async function readBody(req: IncomingMessage, limit = 8192): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) break;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Serve a file from OUTPUT_ROOT, refusing anything that escapes it. */
function serveAsset(res: ServerResponse, relPath: string): void {
  const target = resolve(OUTPUT_ROOT, relPath);
  const rel = relative(OUTPUT_ROOT, target);
  if (rel.startsWith("..") || rel.startsWith(sep) || resolve(target) !== target) {
    json(res, 403, { error: "forbidden" });
    return;
  }
  if (!existsSync(target) || !statSync(target).isFile()) {
    json(res, 404, { error: "not found" });
    return;
  }
  const type = MIME[extname(target).toLowerCase()] ?? "application/octet-stream";
  res.writeHead(200, { "content-type": type, "cache-control": "public, max-age=3600" });
  res.end(readFileSync(target));
}

/** PNGs rendered for a job, from both the job dir and its published bundle. */
function jobImages(tenantSlug: string, jobId: string): Array<{
  name: string;
  url: string;
  size: number;
}> {
  const dirs = [
    join(OUTPUT_ROOT, tenantSlug, jobId),
    join(OUTPUT_ROOT, "published", jobId),
  ];
  const seen = new Map<string, { name: string; url: string; size: number }>();
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!/\.(png|jpe?g|webp)$/i.test(name)) continue;
      if (seen.has(name)) continue;
      const full = join(dir, name);
      try {
        const st = statSync(full);
        if (!st.isFile()) continue;
        seen.set(name, {
          name,
          url: `/assets/${relative(OUTPUT_ROOT, full).split(sep).join("/")}`,
          size: st.size,
        });
      } catch {
        /* file vanished mid-read — skip it */
      }
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function parseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null; // a corrupt row should not take the whole page down
  }
}

/** The newest posts waiting for a decision, with what stands behind each. */
async function draftsOf(ws: string): Promise<Draft[]> {
  const draftJobs = await db
    .select()
    .from(jobs)
    .where(and(eq(jobs.tenantSlug, ws), eq(jobs.status, "awaiting_approval")))
    .orderBy(desc(jobs.createdAt))
    .limit(5);
  return draftJobs.map((j) => {
    const pkg = parseJson<PostText & { quality?: { specFailures?: string[] } }>(j.outputJson);
    const sources = postSources(j);
    return {
      id: j.id,
      prompt: j.prompt,
      createdAt: j.createdAt.getTime(),
      captions: pkg?.channels ?? [],
      specFailures: pkg?.quality?.specFailures ?? [],
      images: jobImages(j.tenantSlug, j.id),
      evidence: evidenceFor(sources),
      claims: postClaims(j, pkg ?? {}),
    };
  });
}

/** Today: the one next decision, then what waits after it. */
async function today(ws: string): Promise<string> {
  // Taken before the reads: a change mid-render then triggers one extra
  // refresh instead of being missed.
  const sig = pulseSig(ws);
  const isChannel = listTenants().includes(ws) && loadTenant(ws).kind === "channel";
  const counts = (await db
    .select({
      total: sql<number>`(select count(*) from jobs where tenant_slug = ${ws})`,
      awaiting: sql<number>`(select count(*) from jobs where status = 'awaiting_approval' and tenant_slug = ${ws})`,
      failed: sql<number>`(select count(*) from jobs where status = 'failed' and tenant_slug = ${ws})`,
      approved: sql<number>`(select count(*) from jobs where status = 'approved' and tenant_slug = ${ws})`,
      // Truth rule: a job counts as live only if a real, error-free attempt
      // exists; it counts as a dry run only when every attempt was a dry run.
      dry: sql<number>`(select count(*) from jobs j
        where j.tenant_slug = ${ws}
          and exists (select 1 from publications p where p.job_id = j.id)
          and not exists (select 1 from publications p where p.job_id = j.id and p.adapter <> 'dryrun'))`,
      live: sql<number>`(select count(distinct p.job_id) from publications p
        join jobs j on j.id = p.job_id
        where j.tenant_slug = ${ws} and p.adapter <> 'dryrun' and p.error is null)`,
    })
    .from(sql`(select 1)`))[0]!;

  const drafts = await draftsOf(ws);
  const books = isChannel ? queueBooks(await booksOf(ws)) : [];

  // Only the newest version of a dossier can need anything.
  const domainDates = await domainDatesFor(ws);
  const dossierRows = await db
    .select({ d: dossiers })
    .from(dossiers)
    .innerJoin(jobs, eq(jobs.id, dossiers.jobId))
    .where(and(eq(jobs.tenantSlug, ws), eq(dossiers.kind, "dossier")))
    .orderBy(desc(dossiers.createdAt), sql`dossiers.rowid DESC`);
  const openDossiers: TodayRow[] = groupVersions(
    dossierRows.map(({ d }) => ({
      id: d.id,
      jobId: d.jobId,
      kind: "dossier" as const,
      topic: d.topic,
      language: d.language,
      state: stateOf(d, domainDates),
      createdAt: d.createdAt.getTime(),
    }))
  ).flatMap(({ latest, older }) => {
    const st = latest.state;
    if (!st?.next) return [];
    return [
      {
        href: `/dossiers/${latest.id}`,
        title: `${latest.topic}, dossier`,
        note: [older.length ? `Latest of ${older.length + 1} versions.` : "", st.note ?? ""].filter(Boolean).join(" "),
        state: { ...st, next: st.command ? `Read it, then send ${st.command}` : st.next },
      },
    ];
  });

  const awaiting = Number(counts.awaiting);
  const [book, ...otherBooks] = books;
  const leadDraft = book ? undefined : drafts[0];
  const waitingDrafts = drafts.filter((d) => d !== leadDraft);
  const SHOWN = 5;

  const sections: TodayData["sections"] = [
    {
      title: "After that",
      rows: [...waitingDrafts.map(draftRow), ...openDossiers.slice(0, SHOWN)],
      ...(awaiting > drafts.length
        ? { more: { href: "/jobs?status=awaiting_approval", text: `See all ${awaiting} drafts waiting` } }
        : openDossiers.length > SHOWN
          ? { more: { href: "/library", text: `${openDossiers.length - SHOWN} more in the Library` } }
          : {}),
    },
    {
      title: "Other scouted books",
      rows: otherBooks.slice(0, SHOWN).map(bookRow),
      ...(otherBooks.length > SHOWN ? { more: { href: "/books", text: `See all ${books.length} books` } } : {}),
    },
    ...(isChannel ? [] : [{ title: "Search visibility", rows: await visibilityRow(ws) }]),
  ];

  const s = (n: number, one: string, many: string): string => (n === 1 ? one : many.replace("#", String(n)));
  const [live, dry, failed, approved] = [counts.live, counts.dry, counts.failed, counts.approved].map(Number) as [
    number, number, number, number,
  ];
  const foot = [
    `${live ? s(live, "One post is live.", "# posts are live.") : "Nothing has been published live."}${
      dry ? ` ${s(dry, "One post ran as a dry run.", "# posts ran as dry runs.")}` : ""
    }`,
    isChannel
      ? "No channel income is shown because no income source is connected."
      : "Client leads are not shown because no source for them is connected.",
    ...(approved
      ? [
          `${s(approved, "One approved post was", "# approved posts were")} not fully published. Find the ID in <a href="/jobs?status=approved">Activity</a>, then send /retry in Telegram.`,
        ]
      : []),
    ...(failed ? [`${s(failed, "One failed job is", "# failed jobs are")} in <a href="/jobs?status=failed">Activity</a>.`] : []),
  ];

  return todayPage({
    decision: book
      ? bookDecision(book, `1 of ${books.length} book${books.length === 1 ? "" : "s"} scouted`)
      : leadDraft
        ? draftDecision(leadDraft, `1 of ${awaiting} draft${awaiting === 1 ? "" : "s"} waiting`)
        : null,
    quiet: Number(counts.total)
      ? "New drafts appear here as soon as a job finishes."
      : `No jobs have run yet. ${isChannel ? "Send /scout and a topic" : "Send a brief"} in Telegram to start.`,
    sections,
    foot,
    sig,
  });
}

/** Planner: the queue, then one book's stages. Null = no such book here. */
async function planner(ws: string, key: string | null): Promise<string | null> {
  const sig = pulseSig(ws); // before the reads, as on Today
  const tenant = listTenants().includes(ws) ? loadTenant(ws) : null;
  const isChannel = tenant?.kind === "channel";
  const all = isChannel ? await booksOf(ws) : [];
  const queued = queueBooks(all);
  const selected = key ? all.find((b) => b.key === key) : queued[0];
  if (key && !selected) return null;
  const withStatus = (status: "awaiting_approval" | "approved") =>
    db
      .select({ id: jobs.id, prompt: jobs.prompt })
      .from(jobs)
      .where(and(eq(jobs.tenantSlug, ws), eq(jobs.status, status)))
      .orderBy(desc(jobs.createdAt));
  const [drafts, awaiting, unpublished] = await Promise.all([
    draftsOf(ws),
    withStatus("awaiting_approval"),
    withStatus("approved"),
  ]);
  return plannerPage({
    channel: tenant?.channel ?? null,
    books: queued,
    done: all.filter((b) => !stillToDecide(b)),
    selected: selected ?? null,
    review: selected ? reviewOf(ws, selected.key, selected.plans[0]?.id ?? null, selected.checks) : null,
    inside: selected ? insideOf(ws, selected.key) : { text: null, notes: null },
    drafts,
    awaiting: awaiting.length,
    unpublished,
    topics: collectTopics([ws]),
    publisher: env.PUBLISHER,
    isChannel,
    sig,
  });
}

/** One line on where this workspace's site ranks, from the newest check of each search. */
async function visibilityRow(ws: string): Promise<TodayRow[]> {
  const checks = await db
    .select({ keyword: rankChecks.keyword, position: rankChecks.position, createdAt: rankChecks.createdAt })
    .from(rankChecks)
    .where(eq(rankChecks.tenantSlug, ws))
    .orderBy(desc(rankChecks.createdAt), sql`rowid DESC`)
    .limit(300);
  const latest = new Map<string, (typeof checks)[number]>();
  for (const c of checks) if (!latest.has(c.keyword)) latest.set(c.keyword, c);
  const all = [...latest.values()];
  if (!all.length) return [];
  const ranked = all.filter((c) => c.position !== null).sort((a, b) => a.position! - b.position!);
  const absent = all.filter((c) => c.position === null).map((c) => c.keyword);
  const n = all.length;
  const day = checks[0]!.createdAt.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
  return [
    {
      href: "/intel",
      title: ranked.length
        ? `In the top 10 for ${ranked.length} of ${n} tracked search${n === 1 ? "" : "es"}`
        : n === 1
          ? "Not in the top 10 for your tracked search"
          : `Not in the top 10 for any of your ${n} tracked searches`,
      note: `${[
        ...ranked.map((c) => `${c.keyword} (#${c.position})`),
        ...(ranked.length && absent.length ? [`not ranked: ${absent.join(", ")}`] : absent),
      ].join(", ")}.`,
      state: { proof: "record", text: "On record", next: `Checked ${day}` },
    },
  ];
}

async function jobsList(ws: string, filter: string, system: Record<string, unknown>): Promise<string> {
  // Order: needs you first, then failures, then the rest — newest first.
  const queue = sql<number>`case ${jobs.status} when 'awaiting_approval' then 0 when 'failed' then 1 else 2 end`;

  // The Published filter mirrors isDryRun(): a job whose every publication
  // is a dry run displays "dry run" and must not match this filter.
  const publishedTruth = sql`(
    not exists (select 1 from publications p where p.job_id = ${jobs.id})
    or exists (select 1 from publications p where p.job_id = ${jobs.id} and p.adapter <> 'dryrun')
  )`;

  // Workspace first: a filter can only ever narrow this workspace's jobs.
  const where =
    filter === "published"
      ? and(eq(jobs.tenantSlug, ws), eq(jobs.status, "published"), publishedTruth)
      : filter === "all"
        ? eq(jobs.tenantSlug, ws)
        : and(eq(jobs.tenantSlug, ws), eq(jobs.status, filter as never));
  const rows = await db
    .select()
    .from(jobs)
    .where(where)
    .orderBy(queue, desc(jobs.createdAt))
    .limit(300);

  // Publication facts for the displayed status (dry-run truth rule).
  const ids = rows.map((r) => r.id);
  const pubRows = ids.length
    ? await db
        .select({ jobId: publications.jobId, adapter: publications.adapter })
        .from(publications)
        .where(inArray(publications.jobId, ids))
    : [];
  const pubsByJob = new Map<string, Array<{ adapter: string }>>();
  for (const p of pubRows) {
    const arr = pubsByJob.get(p.jobId) ?? [];
    arr.push({ adapter: p.adapter });
    pubsByJob.set(p.jobId, arr);
  }

  const topics = collectTopics([ws]).map((t) => ({
    topic: t.topic,
    kind: t.kind,
    cadence: t.cadence,
    lastRunAt: t.lastRunAt,
    lastStatus: t.lastStatus,
    lastJobId: t.lastJobId,
    nextRunAt: t.nextRunAt,
    active: t.active,
  }));
  const spend = monthToDate();
  const budget = budgetState();

  return jobsPage(
    rows.map((j) => ({
      id: j.id,
      tenantSlug: j.tenantSlug,
      type: j.type,
      status: j.status,
      prompt: j.prompt,
      createdAt: j.createdAt.getTime(),
      updatedAt: j.updatedAt.getTime(),
      error: j.error,
      pubs: pubsByJob.get(j.id) ?? [],
    })),
    filter,
    { topics, spend, budget, system }
  );
}

async function jobDetail(ws: string, id: string): Promise<Detail> {
  const row = (await db.select().from(jobs).where(eq(jobs.id, id)).limit(1))[0];
  if (!row) return { kind: "missing" };
  if (row.tenantSlug !== ws) return { kind: "owner", slug: row.tenantSlug };

  const briefRow = (
    await db
      .select()
      .from(researchBriefs)
      .where(eq(researchBriefs.jobId, id))
      .limit(1)
  )[0];
  const approvalRows = await db
    .select()
    .from(approvals)
    .where(eq(approvals.jobId, id))
    .orderBy(approvals.decidedAt);
  const pubRows = await db.select().from(publications).where(eq(publications.jobId, id));

  const pkg = parseJson<Record<string, unknown>>(row.outputJson);
  const brief = parseJson<{ topic?: string }>(
    briefRow?.briefJson ?? (row.type === "research" ? row.outputJson : null)
  );

  return {
    kind: "page",
    html: jobPage({
      id: row.id,
      tenantSlug: row.tenantSlug,
      type: row.type,
      status: row.status,
      prompt: row.prompt,
      createdAt: row.createdAt.getTime(),
      updatedAt: row.updatedAt.getTime(),
      error: row.error,
      brief,
      ...(row.type === "create" && pkg ? {
            evidence: draftEvidence(evidenceFor(postSources(row))),
            claims: claimProofs(postClaims(row, pkg as PostText)),
            canCheck: postClaims(row, pkg as PostText).some(isOpen),
          } : {}),
      pkg: row.type === "create" ? pkg : null,
      images: jobImages(row.tenantSlug, row.id),
      approvals: approvalRows.map((a) => ({
        decision: a.decision,
        decidedByChatId: a.decidedByChatId,
        decidedAt: a.decidedAt.getTime(),
      })),
      publications: pubRows.map((p) => ({
        channel: p.channel,
        adapter: p.adapter,
        status: p.status,
        externalId: p.externalId,
        error: p.error,
        publishedAt: p.publishedAt?.getTime() ?? null,
      })),
    }),
  };
}

/** Research briefs belong to a workspace through their job. */
async function researchList(ws: string): Promise<string> {
  const rows = await db
    .select({ brief: researchBriefs })
    .from(researchBriefs)
    .innerJoin(jobs, eq(jobs.id, researchBriefs.jobId))
    .where(eq(jobs.tenantSlug, ws))
    .orderBy(desc(researchBriefs.createdAt))
    .limit(300);
  return researchListPage(
    rows.map((b) => ({
      id: b.brief.id,
      jobId: b.brief.jobId,
      topic: b.brief.topic,
      createdAt: b.brief.createdAt.getTime(),
      sourced: hasQuotedEvidence(parseJson(b.brief.briefJson)),
    }))
  );
}

/** Accepts either the brief id or the job id (job detail links to the latter). */
async function researchDetail(ws: string, id: string): Promise<Detail> {
  const row = (
    await db
      .select({ brief: researchBriefs, tenantSlug: jobs.tenantSlug })
      .from(researchBriefs)
      .innerJoin(jobs, eq(jobs.id, researchBriefs.jobId))
      .where(or(eq(researchBriefs.id, id), eq(researchBriefs.jobId, id)))
      .orderBy(desc(researchBriefs.createdAt))
      .limit(1)
  )[0];
  if (!row) return { kind: "missing" };
  if (row.tenantSlug !== ws) return { kind: "owner", slug: row.tenantSlug };
  const brief = parseJson<Record<string, unknown>>(row.brief.briefJson) ?? {};
  return {
    kind: "page",
    html: researchDetailPage(row.brief.id, row.brief.jobId, row.brief.createdAt.getTime(), brief),
  };
}

/** Library: this workspace's artefacts (dossier | scout | episode | research), newest first. */
async function libraryList(ws: string): Promise<string> {
  const [rows, briefRows, domainDates] = await Promise.all([
    db
      .select({ d: dossiers })
      .from(dossiers)
      .innerJoin(jobs, eq(jobs.id, dossiers.jobId))
      .where(eq(jobs.tenantSlug, ws))
      .orderBy(desc(dossiers.createdAt), sql`dossiers.rowid DESC`)
      .limit(300),
    db
      .select({ b: researchBriefs })
      .from(researchBriefs)
      .innerJoin(jobs, eq(jobs.id, researchBriefs.jobId))
      .where(eq(jobs.tenantSlug, ws))
      .orderBy(desc(researchBriefs.createdAt), sql`research_briefs.rowid DESC`)
      .limit(300),
    domainDatesFor(ws),
  ]);
  const items: LibraryItem[] = [
    ...rows.map((r) => ({
      id: r.d.id,
      jobId: r.d.jobId,
      kind: r.d.kind as LibraryKind,
      topic: r.d.topic,
      language: r.d.language,
      state: stateOf(r.d, domainDates),
      createdAt: r.d.createdAt.getTime(),
    })),
    ...briefRows.map((r) => ({
      id: r.b.id,
      jobId: r.b.jobId,
      kind: "research" as LibraryKind,
      topic: r.b.topic,
      language: "en" as const,
      state: briefState(r.b.briefJson),
      createdAt: r.b.createdAt.getTime(),
    })),
  ].sort((a, b) => b.createdAt - a.createdAt);
  return libraryPage(groupVersions(items));
}

/** Books: channel workspaces only. No key = the list. */
async function booksHtml(ws: string, key?: string): Promise<string | null> {
  if (loadTenant(ws).kind !== "channel") return null;
  const books = await booksOf(ws);
  if (!key) return booksPage(books);
  const book = books.find((b) => b.key === key);
  return book ? bookPage(book, loadTenant(ws).channel ?? null, insideOf(ws, book.key)) : null;
}

function insideOf(ws: string, key: string): InsideData {
  const text = currentText(ws, key);
  return { text, notes: text ? notesOf(text.id) : null };
}

/** One chapter of the operator's own file. Null = no such book, text or chapter here. */
async function readHtml(ws: string, key: string, chapter: number): Promise<string | null> {
  if (loadTenant(ws).kind !== "channel") return null;
  const book = (await booksOf(ws)).find((b) => b.key === key);
  return book ? readerPage(book, insideOf(ws, key), chapter) : null;
}

/** Chapter summaries and core concepts of one book. Null = no such book here. */
async function insideHtml(ws: string, key: string): Promise<string | null> {
  if (loadTenant(ws).kind !== "channel") return null;
  const sig = pulseSig(ws);
  const book = (await booksOf(ws)).find((b) => b.key === key);
  if (!book) return null;
  const inside = insideOf(ws, key);
  const review = reviewOf(ws, key, book.plans[0]?.id ?? null, book.checks);
  return insidePage(book, inside, inside.notes?.concepts ? reviewBlock("summary", key, review) : "", sig);
}

/** One artefact's present view — payload straight from the dossiers row. */
async function libraryDetail(ws: string, id: string): Promise<Detail> {
  const row = (
    await db
      .select({ d: dossiers, tenantSlug: jobs.tenantSlug })
      .from(dossiers)
      .innerJoin(jobs, eq(jobs.id, dossiers.jobId))
      .where(eq(dossiers.id, id))
      .limit(1)
  )[0];
  if (!row) return { kind: "missing" };
  if (row.tenantSlug !== ws) return { kind: "owner", slug: row.tenantSlug };
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(row.d.payloadJson) as Record<string, unknown>;
  } catch {
    payload = {};
  }
  let reliability: ReliabilityReport | undefined;
  const domainDates = await domainDatesFor(ws);
  if (row.d.kind === "dossier") {
    reliability = computeReliability(
      {
        findings: Array.isArray(payload.findings)
          ? (payload.findings as Dossier["findings"])
          : [],
        references: Array.isArray(payload.references)
          ? (payload.references as Dossier["references"])
          : [],
      },
      undefined,
      domainDates
    );
  }
  return {
    kind: "page",
    html: dossierDetailPage(
      {
        id: row.d.id,
        jobId: row.d.jobId,
        kind: row.d.kind as LibraryKind,
        topic: row.d.topic,
        language: row.d.language,
        reviewedAt: row.d.reviewedAt?.getTime() ?? null,
        state: stateOf(row.d, domainDates),
        fileReady: isFile(
          resolve(OUTPUT_ROOT, ws, row.d.jobId, row.d.kind === "episode" ? "cover.png" : "dossier.pdf")
        ),
        createdAt: row.d.createdAt.getTime(),
      },
      payload,
      reliability
    ),
  };
}

/** The PDF the factory wrote for a dossier job — path stays under OUTPUT_ROOT. */
function dossierPdf(res: ServerResponse, row: { tenantSlug: string; jobId: string }): void {
  const target = resolve(OUTPUT_ROOT, row.tenantSlug, row.jobId, "dossier.pdf");
  const rel = relative(OUTPUT_ROOT, target);
  if (rel.startsWith("..") || rel.startsWith(sep)) return json(res, 403, { error: "forbidden" });
  if (!existsSync(target) || !statSync(target).isFile())
    return json(res, 404, { error: "no PDF for this dossier" });
  res.writeHead(200, {
    "content-type": "application/pdf",
    "content-disposition": `attachment; filename="${row.tenantSlug}-${row.jobId}.pdf"`,
    "cache-control": "public, max-age=3600",
  });
  res.end(readFileSync(target));
}

export type SystemInfo = () => Record<string, unknown>;
/** Latest visibility state for ONE workspace — read-only over the intel tables. */
async function intelPageHtml(ws: string): Promise<string> {
  const views: IntelView[] = [];

  // Scoped: the switcher picks which workspace's monitoring you are reading.
  for (const slug of [ws]) {
    let cfg: ReturnType<typeof loadIntelligence> = null;
    try {
      cfg = loadIntelligence(slug);
    } catch (err) {
      console.warn(`[web] ${slug} intelligence config invalid:`, err);
    }

    const [snaps, checks, runs] = await Promise.all([
      db
        .select()
        .from(competitorSnapshots)
        .where(eq(competitorSnapshots.tenantSlug, slug))
        .orderBy(desc(competitorSnapshots.createdAt), sql`rowid DESC`)
        .limit(300),
      db
        .select()
        .from(rankChecks)
        .where(eq(rankChecks.tenantSlug, slug))
        .orderBy(desc(rankChecks.createdAt), sql`rowid DESC`)
        .limit(600),
      db
        .select()
        .from(intelRuns)
        .where(eq(intelRuns.tenantSlug, slug))
        .orderBy(desc(intelRuns.startedAt), sql`rowid DESC`)
        .limit(12),
    ]);

    // A tenant with neither config nor history is simply not monitored.
    if (!cfg && !snaps.length && !checks.length && !runs.length) continue;

    // Newest snapshot per URL = current state of each competitor.
    const latestByUrl = new Map<string, (typeof snaps)[number]>();
    for (const s of snaps) if (!latestByUrl.has(s.url)) latestByUrl.set(s.url, s);

    // Two newest checks per keyword = current position and the one before it.
    const byKeyword = new Map<string, Array<(typeof checks)[number]>>();
    for (const c of checks) {
      const arr = byKeyword.get(c.keyword) ?? [];
      if (arr.length < 2) arr.push(c);
      byKeyword.set(c.keyword, arr);
    }

    const ranks = [...byKeyword.entries()].map(([keyword, arr]) => {
      const cur = arr[0]!;
      const prev = arr[1];
      const position = cur.position;
      const previous = prev?.position ?? null;
      const hasPrev = Boolean(prev);
      const delta =
        hasPrev && previous !== null && position !== null && previous !== position
          ? previous - position
          : null;
      let top: Array<{ title: string; url: string }> = [];
      try {
        top = JSON.parse(cur.resultsJson ?? "[]") as typeof top;
      } catch {
        top = [];
      }
      return {
        keyword,
        position,
        previous,
        delta,
        entered: hasPrev && previous === null && position !== null,
        left: hasPrev && previous !== null && position === null,
        checkedAt: cur.createdAt.getTime(),
        top,
      };
    });
    ranks.sort((a, b) => {
      if (a.position === null) return b.position === null ? 0 : 1;
      if (b.position === null) return -1;
      return a.position - b.position;
    });

    views.push({
      tenantSlug: slug,
      site: cfg?.site ?? "",
      scheduleNote: "",
      ranks,
      competitors: [...latestByUrl.values()].map((s) => ({
        name: s.name,
        url: s.url,
        status: s.status,
        summary: s.summary,
        error: s.error,
        textLength: s.textLength,
        createdAt: s.createdAt.getTime(),
      })),
      changes: snaps
        .filter((s) => s.changed)
        .slice(0, 10)
        .map((s) => ({
          name: s.name,
          summary: s.summary,
          createdAt: s.createdAt.getTime(),
        })),
      runs: runs.map((r) => ({
        kind: r.kind,
        status: r.status,
        detail: r.detail ?? "",
        alerts: r.alerts,
        error: r.error,
        startedAt: r.startedAt.getTime(),
      })),
    });
  }

  return intelPage(views);
}

/** The workspace this browser asked for (set by /workspace/:slug). */
function readWorkspace(cookieHeader?: string): string {
  const raw = readCookie(cookieHeader, "dm_ws");
  try {
    return raw ? decodeURIComponent(raw) : "";
  } catch {
    return "";
  }
}

/**
 * Every read is scoped to ONE workspace: the session's switcher choice, or
 * the default tenant when nobody switched. Company and channel data must
 * never mix on a page — that is the whole point of the switcher.
 */
function activeWorkspace(cookieHeader?: string): string {
  const raw = readWorkspace(cookieHeader);
  if (raw) return raw;
  try {
    return defaultTenantSlug();
  } catch {
    return ""; // no tenants/ folder — pages render empty instead of crashing
  }
}

/** A detail view: the page, a missing row, or an item owned elsewhere. */
type Detail = { kind: "page"; html: string } | { kind: "missing" } | { kind: "owner"; slug: string };

/** "This belongs to <workspace>" — a clear answer, never the other workspace's data. */
function wrongWorkspace(owner: string, what: string): string {
  const canSwitch = listTenants().includes(owner);
  return errorPage(
    403,
    `Belongs to the ${owner} workspace`,
    `This ${what.toLowerCase()} was built in the "${owner}" workspace. You are viewing another one, so nothing is shown here — switch workspaces to see it.`,
    canSwitch ? `/workspace/${owner}` : "/",
    canSwitch ? `Switch to ${owner}` : "Back to Today"
  );
}

function sendDetail(
  res: ServerResponse,
  d: Detail,
  what: string,
  backHref: string,
  backLabel: string
): void {
  if (d.kind === "page") return html(res, 200, d.html);
  if (d.kind === "owner") return html(res, 403, wrongWorkspace(d.slug, what));
  return html(
    res,
    404,
    errorPage(404, `${what} not found`, `That ${what.toLowerCase()} isn't in the database.`, backHref, `Back to ${backLabel}`)
  );
}

/**
 * One handler for the whole box: Elastic Beanstalk's health check, the
 * dashboard, and the rendered PNGs. `/health` keeps returning the JSON
 * diagnostics used for debugging a machine this account cannot SSH into.
 */
export function createHandler(getSystem: SystemInfo) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = parseUrl(req);
    const path = url.pathname;
    const authed = verifySession(readCookie(req.headers.cookie, "dm_dash"));

    try {
      // ── Health (never authenticated; EB and my own probes use it) ──
      if (path === "/health") {
        json(res, 200, { ok: true, ...getSystem() });
        return;
      }

      // ── Auth ───────────────────────────────────────────────────────
      if (path === "/login" && req.method === "POST") {
        if (!dashboardEnabled()) return html(res, 404, loginPage("Dashboard is disabled."));
        if (loginBlocked()) {
          res.writeHead(429, { "retry-after": "600" });
          res.end("Too many attempts — try again in 10 minutes.");
          return;
        }
        const body = new URLSearchParams(await readBody(req));
        const password = body.get("password") ?? "";
        if (!checkPassword(password)) {
          loginFailures.push(Date.now());
          return html(res, 401, loginPage("Wrong password."));
        }
        loginFailures.length = 0;
        return redirect(res, "/", sessionCookie());
      }

      if (path === "/logout") {
        return redirect(res, "/", clearCookie());
      }

      // ── Static assets ──────────────────────────────────────────────
      if (path.startsWith("/assets/")) {
        if (!authed) return json(res, 401, { error: "unauthorized" });
        return serveAsset(res, decodeURIComponent(path.slice("/assets/".length)));
      }

      // ── Everything else requires a session ─────────────────────────
      if (!dashboardEnabled()) {
        // Preserve the original plain response so an unset password changes
        // nothing about how Elastic Beanstalk sees this instance.
        if (path === "/") return json(res, 200, { ok: true, ...getSystem() });
        return json(res, 404, { error: "dashboard disabled — set DASHBOARD_PASSWORD" });
      }

      if (!authed) {
        if (path === "/") return html(res, 200, loginPage());
        if (path.startsWith("/api/")) return json(res, 401, { error: "unauthorized" });
        return redirect(res, "/");
      }

      if (path === "/static/app.js" && req.method === "GET") {
        // no-cache: a redeploy must never pair new markup with an old script.
        res.writeHead(200, {
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "private, no-cache",
          "x-content-type-options": "nosniff",
        });
        res.end(APP_JS);
        return;
      }

      // Every page renders against the workspace this session switched to.
      const ws = activeWorkspace(req.headers.cookie);

      // JSON for app.js: same session, same workspace scope as the pages.
      if (path === "/api/pulse" && req.method === "GET") {
        return json(res, 200, { sig: pulseSig(ws) });
      }
      if (path === "/api/search" && req.method === "GET") {
        return json(res, 200, { items: await searchIndex(ws) });
      }

      setActiveTenant(ws);

      if (path === "/" && req.method === "GET") {
        return html(res, 200, await today(ws));
      }

      if (path === "/planner" && req.method === "GET") {
        const page = await planner(ws, url.searchParams.get("book"));
        return page
          ? html(res, 200, page)
          : html(
              res,
              404,
              errorPage(404, "Book not found", "No scouted book at this address in this workspace.", "/planner", "Back to the Planner")
            );
      }

      if (path === "/library" && req.method === "GET") {
        return html(res, 200, await libraryList(ws));
      }

      const bookMatch = path.match(/^\/books(?:\/([a-f0-9]+)(\/inside|\/read\/(\d{1,3}))?)?$/);
      if (bookMatch && req.method === "GET") {
        const page = bookMatch[3] ? await readHtml(ws, bookMatch[1]!, Number(bookMatch[3])) : bookMatch[2] ? await insideHtml(ws, bookMatch[1]!) : await booksHtml(ws, bookMatch[1]);
        return page
          ? html(res, 200, page)
          : html(
              res,
              404,
              bookMatch[1]
                ? errorPage(404, "Book not found", "No scouted book at this address in this workspace.", "/books", "Back to Books")
                : errorPage(404, "No books here", "Books belong to a channel workspace.")
            );
      }
      // Old addresses, still in bookmarks and earlier Telegram messages.
      if (path === "/shelf") return redirect(res, "/books");
      if (path === "/guide") return redirect(res, "/help");

      // Session-scoped workspace switch: read-only, just re-scopes the views.
      const wsMatch = path.match(/^\/workspace\/([A-Za-z0-9_-]+)$/);
      if (wsMatch && req.method === "GET") {
        const slug = wsMatch[1]!;
        if (!listTenants().includes(slug)) {
          return html(
            res,
            404,
            errorPage(404, "Workspace not found", "No tenant by that name.", "/library", "Back to Library")
          );
        }
        return redirect(res, "/", `dm_ws=${encodeURIComponent(slug)}; Path=/; HttpOnly; SameSite=Lax`);
      }

      const dossierMatch = path.match(/^\/dossiers\/([A-Za-z0-9_-]+)$/);
      if (dossierMatch && req.method === "GET") {
        return sendDetail(res, await libraryDetail(ws, dossierMatch[1]!), "Dossier", "/library", "Library");
      }

      const pdfMatch = path.match(/^\/dossiers\/([A-Za-z0-9_-]+)\/pdf$/);
      if (pdfMatch && req.method === "GET") {
        const row = (
          await db
            .select({ tenantSlug: jobs.tenantSlug, jobId: dossiers.jobId })
            .from(dossiers)
            .innerJoin(jobs, eq(jobs.id, dossiers.jobId))
            .where(eq(dossiers.id, pdfMatch[1]!))
            .limit(1)
        )[0];
        if (!row) return json(res, 404, { error: "not found" });
        if (row.tenantSlug !== ws)
          return json(res, 403, { error: `belongs to the ${row.tenantSlug} workspace` });
        return dossierPdf(res, row);
      }

      // Canonical library artefact route is /dossiers/:id — redirect /library/:id.
      const libRedirect = path.match(/^\/library\/([A-Za-z0-9_-]+)$/);
      if (libRedirect && req.method === "GET") {
        return redirect(res, `/dossiers/${libRedirect[1]!}`);
      }

      if (path === "/jobs" && req.method === "GET") {
        const filter = url.searchParams.get("status") ?? "all";
        return html(res, 200, await jobsList(ws, filter, getSystem()));
      }

      const jobMatch = path.match(/^\/jobs\/([A-Za-z0-9_-]+)$/);
      if (jobMatch && req.method === "GET") {
        return sendDetail(res, await jobDetail(ws, jobMatch[1]!), "Job", "/jobs", "Activity");
      }

      if (path === "/research" && req.method === "GET") {
        return html(res, 200, await researchList(ws));
      }

      const briefMatch = path.match(/^\/research\/([A-Za-z0-9_-]+)$/);
      if (briefMatch && req.method === "GET") {
        return sendDetail(res, await researchDetail(ws, briefMatch[1]!), "Brief", "/research", "Research");
      }

      if (path === "/intel" && req.method === "GET") {
        return html(res, 200, await intelPageHtml(ws));
      }

      if (path === "/help" && req.method === "GET") {
        return html(res, 200, helpPage(ws));
      }

      html(
        res,
        404,
        errorPage(404, "Page not found", "There's nothing at this address.", "/", "Back to Today")
      );
    } catch (err) {
      // A dashboard bug must never take down the health check the platform
      // uses to decide whether to restart the app.
      console.error(`[web] ${path} failed:`, err);
      if (!res.headersSent) {
        html(
          res,
          500,
          errorPage(
            500,
            "Something went wrong",
            err instanceof Error ? err.message : String(err),
            "/",
            "Back to Today"
          )
        );
      } else {
        res.end();
      }
    }
  };
}

// re-exported for convenience in tests
export { createServer };
