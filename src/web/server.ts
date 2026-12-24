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
import { OUTPUT_ROOT } from "../render/renderer.js";
import { defaultTenantSlug, listTenants, loadTenant } from "../tenants/loader.js";
import { collectTopics } from "../jobs/scheduler.js";
import { budgetState, monthToDate, type BudgetState, type MonthSpend } from "../cost/usage.js";
import { shelfBooks, nextStep } from "../channel/shelf.js";
import { readingDecision } from "../channel/rights.js";
import { computeReliability, type DomainDates, type ReliabilityReport } from "../dossier/reliability.js";
import type { Dossier } from "../dossier/pipeline.js";
import { loadIntelligence } from "../intel/config.js";
import {
  checkPassword,
  clearCookie,
  dashboardEnabled,
  readCookie,
  sessionCookie,
  verifySession,
} from "./auth.js";
import {
  dossierDetailPage,
  esc,
  errorPage,
  intelPage,
  jobPage,
  jobsPage,
  libraryPage,
  loginPage,
  overviewPage,
  researchDetailPage,
  researchListPage,
  setActiveTenant,
  shelfPage,
  type IntelView,
  type LibraryItem,
  type LibraryKind,
  type ShelfItem,
  type TodayItem,
} from "./html.js";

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
  res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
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

async function overview(ws: string, system: Record<string, unknown>): Promise<string> {
  const counts = (await db
    .select({
      awaiting: sql<number>`(select count(*) from jobs where status = 'awaiting_approval' and tenant_slug = ${ws})`,
      failed: sql<number>`(select count(*) from jobs where status = 'failed' and tenant_slug = ${ws})`,
      briefs: sql<number>`(select count(*) from research_briefs rb join jobs j on j.id = rb.job_id where j.tenant_slug = ${ws})`,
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
    .from(jobs))[0]!;

  const awaitingRows = await db
    .select()
    .from(jobs)
    .where(and(eq(jobs.tenantSlug, ws), eq(jobs.status, "awaiting_approval")))
    .orderBy(desc(jobs.createdAt))
    .limit(4);

  const failedRows = await db
    .select()
    .from(jobs)
    .where(and(eq(jobs.tenantSlug, ws), eq(jobs.status, "failed")))
    .orderBy(desc(jobs.createdAt))
    .limit(3);

  type JobRow = (typeof awaitingRows)[number];
  const toItem = (j: JobRow): TodayItem => ({
    id: j.id,
    tenantSlug: j.tenantSlug,
    type: j.type,
    prompt: j.prompt,
    error: j.error,
    createdAt: j.createdAt.getTime(),
    thumb: jobImages(j.tenantSlug, j.id)[0] ?? null,
  });

  // Latest position per keyword in THIS workspace — newest check wins.
  const checks = await db
    .select({
      keyword: rankChecks.keyword,
      position: rankChecks.position,
      createdAt: rankChecks.createdAt,
    })
    .from(rankChecks)
    .where(eq(rankChecks.tenantSlug, ws))
    .orderBy(desc(rankChecks.createdAt), sql`rowid DESC`)
    .limit(300);
  const latestByKeyword = new Map<string, { keyword: string; position: number | null }>();
  for (const c of checks) {
    if (!latestByKeyword.has(c.keyword)) {
      latestByKeyword.set(c.keyword, { keyword: c.keyword, position: c.position });
    }
  }
  const ranks = [...latestByKeyword.values()]
    .sort((a, b) => {
      if (a.position === null) return b.position === null ? 0 : 1;
      if (b.position === null) return -1;
      return a.position - b.position;
    })
    .slice(0, 5);

  const sentRows = await db
    .select({
      jobId: publications.jobId,
      channel: publications.channel,
      adapter: publications.adapter,
      error: publications.error,
      publishedAt: publications.publishedAt,
      prompt: jobs.prompt,
    })
    .from(publications)
    .leftJoin(jobs, eq(jobs.id, publications.jobId))
    .where(eq(jobs.tenantSlug, ws))
    .orderBy(desc(publications.publishedAt), sql`publications.rowid DESC`)
    .limit(5);

  // ── Phase C: the factory strip ──────────────────────────────────────
  // Every standing topic of THIS workspace: last result + next run.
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

  // New in your Library — the five newest artefacts, newest first.
  const libRows = await db
    .select({ d: dossiers })
    .from(dossiers)
    .innerJoin(jobs, eq(jobs.id, dossiers.jobId))
    .where(eq(jobs.tenantSlug, ws))
    .orderBy(desc(dossiers.createdAt))
    .limit(5);

  // Burmese dossiers still waiting for the narrator (Phase A3) — a real
  // "needs you" item, because /reviewed is the only way to clear it.
  const reviewRows = await db
    .select({ d: dossiers })
    .from(dossiers)
    .innerJoin(jobs, eq(jobs.id, dossiers.jobId))
    .where(
      and(
        eq(jobs.tenantSlug, ws),
        eq(dossiers.kind, "dossier"),
        eq(dossiers.language, "my"),
        sql`${dossiers.reviewedAt} IS NULL`
      )
    )
    .orderBy(desc(dossiers.createdAt))
    .limit(4);

  // Month-to-date spend (global — the LLM bill is not per-workspace).
  const spend = monthToDate();
  const budget = budgetState();

  return overviewPage({
    awaiting: awaitingRows.map(toItem),
    awaitingTotal: Number(counts.awaiting),
    failed: failedRows.map(toItem),
    failedTotal: Number(counts.failed),
    briefs: Number(counts.briefs),
    approved: Number(counts.approved),
    live: Number(counts.live),
    dry: Number(counts.dry),
    ranks,
    sent: sentRows.map((p) => ({
      jobId: p.jobId,
      prompt: p.prompt ?? "(job no longer in the database)",
      channels: p.channel
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean),
      adapter: p.adapter,
      error: p.error,
      publishedAt: p.publishedAt?.getTime() ?? null,
    })),
    topics,
    newInLibrary: libRows.map((r) => ({
      id: r.d.id,
      kind: r.d.kind as LibraryKind,
      topic: r.d.topic,
      language: r.d.language,
      reviewedAt: r.d.reviewedAt?.getTime() ?? null,
      createdAt: r.d.createdAt.getTime(),
    })),
    needsReview: reviewRows.map((r) => ({
      id: r.d.id,
      topic: r.d.topic,
      createdAt: r.d.createdAt.getTime(),
    })),
    spend,
    budget,
    system,
  });
}

async function jobsList(ws: string, filter: string): Promise<string> {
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
    filter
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

/** Library: this workspace's artefacts (dossier | scout | episode), newest first. */
async function libraryList(ws: string): Promise<string> {
  const tenant = loadTenant(ws);
  const isChannel = tenant.brand.kind === "channel";
  const channel = tenant.channel ?? null;
  const now = new Date();
  const rows = await db
    .select({ d: dossiers })
    .from(dossiers)
    .innerJoin(jobs, eq(jobs.id, dossiers.jobId))
    .where(eq(jobs.tenantSlug, ws))
    .orderBy(desc(dossiers.createdAt))
    .limit(300);

  const bookByJob = new Map<string, ReturnType<typeof shelfBooks>[number]>();
  if (isChannel) {
    for (const b of shelfBooks(ws)) {
      if (b.jobId && !bookByJob.has(b.jobId)) bookByJob.set(b.jobId, b);
    }
  }

  const items: LibraryItem[] = rows.map((r) => {
    let nextCommand: string | undefined;
    if (isChannel) {
      if (r.d.kind === "dossier" && r.d.language === "my" && !r.d.reviewedAt) {
        nextCommand = `/reviewed ${r.d.id}`;
      } else if (r.d.kind === "scout") {
        nextCommand = `/episode ${r.d.jobId} #1`;
      } else if (r.d.kind === "episode") {
        const book = bookByJob.get(r.d.jobId);
        if (book) {
          const step = nextStep(book, channel, now);
          if (step.kind === "command") nextCommand = step.command;
        }
      }
    }
    return {
      id: r.d.id,
      jobId: r.d.jobId,
      kind: r.d.kind as LibraryKind,
      topic: r.d.topic,
      language: r.d.language,
      reviewedAt: r.d.reviewedAt?.getTime() ?? null,
      ...(nextCommand ? { nextCommand } : {}),
      createdAt: r.d.createdAt.getTime(),
    };
  });
  return libraryPage(items, isChannel);
}

/** Phase D: the Book Shelf — channel workspaces only, read-only. */
async function shelfList(ws: string): Promise<string> {
  const tenant = loadTenant(ws);
  const channel = tenant.channel ?? null;
  const now = new Date();
  const rows = shelfBooks(ws);

  // Scoped artefact lookup (dossier/scout/episode) for links on the shelf.
  const artefactRows = await db
    .select({ id: dossiers.id, jobId: dossiers.jobId, kind: dossiers.kind })
    .from(dossiers)
    .innerJoin(jobs, eq(jobs.id, dossiers.jobId))
    .where(eq(jobs.tenantSlug, ws))
    .orderBy(desc(dossiers.createdAt));
  const artefactByJob = new Map<string, { id: string; kind: string }>();
  for (const r of artefactRows) {
    if (!artefactByJob.has(r.jobId)) {
      artefactByJob.set(r.jobId, { id: r.id, kind: r.kind });
    }
  }

  const items: ShelfItem[] = rows.map((b) => {
    // Recomputed here, not read from a stored flag: stale verification
    // ages the book back to `unknown` between visits (amendment 2).
    const decision = readingDecision(b.rights, channel, now);
    const artefact = b.jobId ? artefactByJob.get(b.jobId) : undefined;
    const assets = b.jobId ? jobImages(ws, b.jobId) : [];
    const cover = assets.find((a) => /cover/i.test(a.name)) ?? assets[0];
    return {
      id: b.id,
      title: b.title,
      author: b.author,
      stage: b.stage,
      sourceUrl: b.sourceUrl,
      scoutRank: b.scoutRank,
      rightsStatus: decision.status,
      mode: decision.mode,
      reason: decision.reason,
      next: nextStep(b, channel, now),
      ...(artefact
        ? { artefactLink: { href: `/dossiers/${artefact.id}`, label: artefact.kind } }
        : {}),
      ...(cover ? { coverUrl: cover.url } : {}),
      updatedAt: b.updatedAt.getTime(),
    };
  });
  return shelfPage(items, tenant.brand.name);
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
  if (row.d.kind === "dossier") {
    const regRows = await db
      .select({
        domain: sourceRegistry.domain,
        firstSeen: sourceRegistry.firstSeen,
        lastSeen: sourceRegistry.lastSeen,
      })
      .from(sourceRegistry)
      .where(eq(sourceRegistry.tenantSlug, ws));
    const domainDates: Record<string, DomainDates> = {};
    for (const r of regRows) {
      domainDates[r.domain.trim().toLowerCase().replace(/^www\./, "")] = {
        firstSeen: r.firstSeen,
        lastSeen: r.lastSeen,
      };
    }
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
      scheduleNote: cfg
        ? `competitors every ${cfg.schedule.competitorsHours}h · ranks every ${cfg.schedule.ranksHours}h · digest every ${cfg.schedule.digestHours}h`
        : "intelligence.yaml missing — showing recorded data only",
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
        return redirect(res, "/");
      }

      // Every page renders against the workspace this session switched to.
      const ws = activeWorkspace(req.headers.cookie);
      setActiveTenant(ws);

      if (path === "/" && req.method === "GET") {
        return html(res, 200, await overview(ws, getSystem()));
      }

      if (path === "/library" && req.method === "GET") {
        return html(res, 200, await libraryList(ws));
      }

      // Phase D: the Book Shelf — channel workspaces only (404 elsewhere).
      if (path === "/shelf" && req.method === "GET") {
        try {
          const tenant = loadTenant(ws);
          if (tenant.brand.kind !== "channel") {
            return html(
              res,
              404,
              errorPage(
                404,
                "No Shelf here",
                "The Book Shelf belongs to a channel workspace (brand kind: channel).",
                "/",
                "Back to Today"
              )
            );
          }
          return html(res, 200, await shelfList(ws));
        } catch (err) {
          console.error(`[web] /shelf failed:`, err);
          return html(
            res,
            500,
            errorPage(500, "Shelf unavailable", "The shelf could not be read — see the server log.", "/", "Back to Today")
          );
        }
      }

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

      if (path === "/jobs" && req.method === "GET") {
        const filter = url.searchParams.get("status") ?? "all";
        return html(res, 200, await jobsList(ws, filter));
      }

      const jobMatch = path.match(/^\/jobs\/([A-Za-z0-9_-]+)$/);
      if (jobMatch && req.method === "GET") {
        return sendDetail(res, await jobDetail(ws, jobMatch[1]!), "Job", "/jobs", "Work");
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
