import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import { and, desc, eq, or, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { approvals, jobs, publications, researchBriefs } from "../db/schema.js";
import { OUTPUT_ROOT } from "../render/renderer.js";
import {
  checkPassword,
  clearCookie,
  dashboardEnabled,
  readCookie,
  sessionCookie,
  verifySession,
} from "./auth.js";
import {
  esc,
  jobPage,
  jobsPage,
  loginPage,
  overviewPage,
  researchDetailPage,
  researchListPage,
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

async function overview(system: Record<string, unknown>): Promise<string> {
  const statusCounts = (await db
    .select({ status: jobs.status, n: sql<number>`count(*)` })
    .from(jobs)
    .groupBy(jobs.status)
    .orderBy(desc(sql`count(*)`))) as Array<{ status: string; n: number }>;

  const totals = (await db
    .select({
      jobs: sql<number>`count(*)`,
      briefs: sql<number>`(select count(*) from research_briefs)`,
      approvals: sql<number>`(select count(*) from approvals)`,
      publications: sql<number>`(select count(*) from publications)`,
      awaiting: sql<number>`(select count(*) from jobs where status = 'awaiting_approval')`,
      published: sql<number>`(select count(*) from jobs where status = 'published')`,
      failed: sql<number>`(select count(*) from jobs where status = 'failed')`,
    })
    .from(jobs))[0]!;

  const recent = await db.select().from(jobs).orderBy(desc(jobs.createdAt)).limit(12);
  const recentApprovals = await db
    .select()
    .from(approvals)
    .orderBy(desc(approvals.decidedAt))
    .limit(10);
  const pubs = await db
    .select()
    .from(publications)
    .orderBy(desc(publications.publishedAt))
    .limit(10);

  return overviewPage({
    stats: [
      ["Jobs", totals.jobs],
      ["Awaiting approval", totals.awaiting],
      ["Research briefs", totals.briefs],
      ["Approvals", totals.approvals],
      ["Published", totals.published],
      ["Failed", totals.failed],
    ],
    statusCounts: statusCounts.map((r) => [r.status, Number(r.n)] as [string, number]),
    recentJobs: recent.map((j) => ({
      id: j.id,
      tenantSlug: j.tenantSlug,
      type: j.type,
      status: j.status,
      prompt: j.prompt,
      createdAt: j.createdAt.getTime(),
    })),
    recentApprovals: recentApprovals.map((a) => ({
      jobId: a.jobId,
      decision: a.decision,
      decidedAt: a.decidedAt.getTime(),
    })),
    publications: pubs.map((p) => ({
      jobId: p.jobId,
      channel: p.channel,
      adapter: p.adapter,
      status: p.status,
      publishedAt: p.publishedAt?.getTime() ?? null,
    })),
    system,
  });
}

async function jobsList(filter: string): Promise<string> {
  const rows =
    filter === "all"
      ? await db.select().from(jobs).orderBy(desc(jobs.createdAt)).limit(300)
      : await db
          .select()
          .from(jobs)
          .where(eq(jobs.status, filter as never))
          .orderBy(desc(jobs.createdAt))
          .limit(300);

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
    })),
    filter
  );
}

async function jobDetail(id: string): Promise<string | null> {
  const row = (await db.select().from(jobs).where(eq(jobs.id, id)).limit(1))[0];
  if (!row) return null;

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

  return jobPage({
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
  });
}

async function researchList(): Promise<string> {
  const rows = await db
    .select()
    .from(researchBriefs)
    .orderBy(desc(researchBriefs.createdAt))
    .limit(300);
  return researchListPage(
    rows.map((b) => ({
      id: b.id,
      jobId: b.jobId,
      topic: b.topic,
      createdAt: b.createdAt.getTime(),
    }))
  );
}

/** Accepts either the brief id or the job id (job detail links to the latter). */
async function researchDetail(id: string): Promise<string | null> {
  const row = (
    await db
      .select()
      .from(researchBriefs)
      .where(or(eq(researchBriefs.id, id), eq(researchBriefs.jobId, id)))
      .orderBy(desc(researchBriefs.createdAt))
      .limit(1)
  )[0];
  if (!row) return null;
  const brief = parseJson<Record<string, unknown>>(row.briefJson) ?? {};
  return researchDetailPage(row.id, row.jobId, row.createdAt.getTime(), brief);
}

export type SystemInfo = () => Record<string, unknown>;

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

      if (path === "/" && req.method === "GET") {
        return html(res, 200, await overview(getSystem()));
      }

      if (path === "/jobs" && req.method === "GET") {
        const filter = url.searchParams.get("status") ?? "all";
        return html(res, 200, await jobsList(filter));
      }

      const jobMatch = path.match(/^\/jobs\/([A-Za-z0-9_-]+)$/);
      if (jobMatch && req.method === "GET") {
        const page = await jobDetail(jobMatch[1]!);
        return page
          ? html(res, 200, page)
          : html(res, 404, `<h1>Job not found</h1><p><a href="/jobs">← Back</a></p>`);
      }

      if (path === "/research" && req.method === "GET") {
        return html(res, 200, await researchList());
      }

      const briefMatch = path.match(/^\/research\/([A-Za-z0-9_-]+)$/);
      if (briefMatch && req.method === "GET") {
        const page = await researchDetail(briefMatch[1]!);
        return page
          ? html(res, 200, page)
          : html(res, 404, `<h1>Brief not found</h1><p><a href="/research">← Back</a></p>`);
      }

      html(res, 404, `<h1>Not found</h1><p><a href="/">← Overview</a></p>`);
    } catch (err) {
      // A dashboard bug must never take down the health check the platform
      // uses to decide whether to restart the app.
      console.error(`[web] ${path} failed:`, err);
      if (!res.headersSent) {
        html(
          res,
          500,
          `<h1>Something went wrong</h1><p class="muted">${esc(
            err instanceof Error ? err.message : String(err)
          )}</p><p><a href="/">← Overview</a></p>`
        );
      } else {
        res.end();
      }
    }
  };
}

// re-exported for convenience in tests
export { createServer };
