import { randomUUID } from "node:crypto";
import { db, initDb } from "../db/client.js";
import { jobs, researchBriefs, dossiers, tenants, type JobStatus, type JobType } from "../db/schema.js";
import { eq, desc, and, or, inArray } from "drizzle-orm";
import { loadTenant, listTenants, type Tenant } from "../tenants/loader.js";
import { runResearch, type ResearchBrief } from "../research/pipeline.js";
import { runCreate, type ContentPackage } from "../content/copywriter.js";
import { runDossier, type Dossier } from "../dossier/pipeline.js";
import { exportDossier } from "../dossier/export.js";
import { runScout, type ScoutReport, type ScoutBook } from "../channel/scout.js";
import { runEpisode, type EpisodePlan } from "../channel/episode.js";
import { renderCover } from "../channel/cover.js";
import { shortReason } from "../render/renderer.js";
import { shelveReport, findByTitle, setStage, stageIndex } from "../channel/shelf.js";

export type JobOutput = ResearchBrief | ContentPackage | Dossier | ScoutReport | EpisodePlan;

export interface JobHandlers {
  /**
   * Called when a job finishes (status + output already persisted).
   * `fileError` is why its PDF or cover could not be built; the text is fine.
   */
  onCompleted: (
    jobId: string,
    type: JobType,
    output: JobOutput,
    fileError?: string
  ) => void | Promise<void>;
  onFailed: (jobId: string, error: string) => void | Promise<void>;
}

let handlers: JobHandlers | null = null;

export function setJobHandlers(h: JobHandlers): void {
  handlers = h;
}

/** Register tenants in the DB (idempotent). */
export function syncTenants(): void {
  initDb();
  const now = new Date();
  for (const slug of listTenants()) {
    const t = loadTenant(slug);
    db.insert(tenants)
      .values({ slug: t.slug, name: t.brand.name, configPath: t.dir, createdAt: now })
      .onConflictDoNothing()
      .run();
  }
}

export function createJob(
  tenantSlug: string,
  type: JobType,
  prompt: string,
  input?: Record<string, unknown>
): string {
  const id = randomUUID().slice(0, 8);
  const now = new Date();
  db.insert(jobs)
    .values({
      id,
      tenantSlug,
      type,
      prompt,
      status: "queued",
      inputJson: input ? JSON.stringify(input) : null,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return id;
}

export function getJob(id: string) {
  return db.select().from(jobs).where(eq(jobs.id, id)).get();
}

export function recentJobs(limit = 10) {
  return db.select().from(jobs).orderBy(desc(jobs.createdAt), desc(jobs.id)).limit(limit).all();
}

function updateJob(
  id: string,
  patch: Partial<{
    status: JobStatus;
    outputJson: string | null;
    error: string | null;
    parentJobId: string | null;
  }>
): void {
  db.update(jobs)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(jobs.id, id))
    .run();
}

/** Resolve a dossier by dossier id or job id within the same workspace. */
function findDossier(
  id: string,
  tenantSlug: string
): { id: string; jobId: string; dossier: Dossier } | undefined {
  const row = db
    .select({
      id: dossiers.id,
      jobId: dossiers.jobId,
      payloadJson: dossiers.payloadJson,
    })
    .from(dossiers)
    .innerJoin(jobs, eq(jobs.id, dossiers.jobId))
    .where(
      and(
        eq(jobs.tenantSlug, tenantSlug),
        eq(dossiers.kind, "dossier"),
        or(eq(dossiers.id, id), eq(dossiers.jobId, id))
      )
    )
    .orderBy(desc(dossiers.createdAt))
    .limit(1)
    .get();
  if (!row) return undefined;
  return { id: row.id, jobId: row.jobId, dossier: JSON.parse(row.payloadJson) as Dossier };
}

/**
 * Execute a queued job. Fire-and-forget: results are delivered via the
 * registered JobHandlers (Telegram messages).
 */
export async function runJob(id: string): Promise<void> {
  const job = getJob(id);
  if (!job) return;
  updateJob(id, { status: "running" });

  try {
    const tenant: Tenant = loadTenant(job.tenantSlug);
    const input = job.inputJson ? JSON.parse(job.inputJson) : {};
    // Research brief linked to a job (explicit link, regenerate, dossier).
    const findBrief = (jobId: string): ResearchBrief | undefined => {
      const row = db
        .select()
        .from(researchBriefs)
        .where(eq(researchBriefs.jobId, jobId))
        .get();
      return row ? (JSON.parse(row.briefJson) as ResearchBrief) : undefined;
    };

    if (job.type === "research") {
      const brief = await runResearch(job.prompt, tenant);
      db.insert(researchBriefs)
        .values({
          id: randomUUID().slice(0, 8),
          jobId: job.id,
          topic: brief.topic,
          briefJson: JSON.stringify(brief, null, 2),
          createdAt: new Date(),
        })
        .run();
      updateJob(id, { status: "completed", outputJson: JSON.stringify(brief) });
      await handlers?.onCompleted(id, "research", brief);
      return;
    }

    // type === "dossier": reuse the linked brief, else research first,
    // then build + export the presentation dossier (Phase 3).
    if (job.type === "dossier") {
      let brief = input.researchJobId
        ? findBrief(input.researchJobId as string)
        : undefined;
      if (!brief) {
        brief = await runResearch(job.prompt, tenant);
        db.insert(researchBriefs)
          .values({
            id: randomUUID().slice(0, 8),
            jobId: job.id,
            topic: brief.topic,
            briefJson: JSON.stringify(brief, null, 2),
            createdAt: new Date(),
          })
          .run();
      }
      const language: "en" | "my" =
        input.language === "my" || input.language === "en"
          ? input.language
          : (tenant.channel?.language ?? "en");
      const dossier = await runDossier({
        topic: job.prompt || brief.topic,
        brief,
        tenant,
        language,
      });
      db.insert(dossiers)
        .values({
          id: randomUUID().slice(0, 8),
          jobId: job.id,
          kind: "dossier",
          topic: dossier.topic,
          language: dossier.language,
          payloadJson: JSON.stringify(dossier, null, 2),
          createdAt: new Date(),
        })
        .run();
      // Markdown + PDF next to the job's other outputs.
      let fileError: string | undefined;
      try {
        await exportDossier(dossier, tenant, job.id);
      } catch (err) {
        fileError = shortReason(err);
        console.warn(
          `[jobs] ${id} dossier export failed:`,
          err instanceof Error ? err.message : err
        );
      }
      updateJob(id, { status: "completed", outputJson: JSON.stringify(dossier) });
      await handlers?.onCompleted(id, "dossier", dossier, fileError);
      return;
    }

    // type === "scout": rank candidate books with the rights gate applied.
    if (job.type === "scout") {
      const report = await runScout(job.prompt, tenant);
      db.insert(dossiers)
        .values({
          id: randomUUID().slice(0, 8),
          jobId: job.id,
          kind: "scout",
          topic: report.topic,
          language: report.language,
          payloadJson: JSON.stringify(report, null, 2),
          createdAt: new Date(),
        })
        .run();
      // Phase D: the shelf is channel-only — every verified book lands
      // there (existing rows keep their stage; rights/rank refresh).
      if (tenant.brand.kind === "channel") {
        const { created, updated } = shelveReport(report, job.tenantSlug, job.id);
        if (created + updated > 0) {
          console.log(`[shelf] scout ${job.id}: ${created} new, ${updated} refreshed`);
        }
      }
      updateJob(id, { status: "completed", outputJson: JSON.stringify(report) });
      await handlers?.onCompleted(id, "scout", report);
      return;
    }

    // type === "episode": plan episodes for a scouted book (or a book
    // passed directly), gate on rights, render cover + thumbnail.
    if (job.type === "episode") {
      let book: ScoutBook | undefined;
      if (input.scoutJobId) {
        const row = db
          .select()
          .from(dossiers)
          .where(eq(dossiers.jobId, String(input.scoutJobId)))
          .get();
        if (row?.kind !== "scout") {
          throw new Error(
            `No scout report for job ${input.scoutJobId} — run /scout first`
          );
        }
        const report = JSON.parse(row.payloadJson) as ScoutReport;
        const rank =
          typeof input.rank === "number" && Number.isInteger(input.rank)
            ? input.rank
            : 1;
        book = report.books.find((b) => b.rank === rank) ?? report.books[0];
        if (!book) throw new Error("Scout report has no books to plan from");
      } else if (input.book && typeof input.book === "object") {
        // Direct book (Library / dashboard entry point) — same shape the
        // scout produces, so the rights gate reads it identically.
        book = input.book as ScoutBook;
        if (!book.title || !book.author || !book.rights || !book.source) {
          throw new Error("Direct episode input needs title, author, rights and source");
        }
      } else {
        throw new Error("Episode needs a scout job id or a book (/episode <scoutJobId> [#n])");
      }

      const language: "en" | "my" =
        input.language === "my" || input.language === "en"
          ? input.language
          : undefined;
      const plan = await runEpisode({ book, tenant, language });
      db.insert(dossiers)
        .values({
          id: randomUUID().slice(0, 8),
          jobId: job.id,
          kind: "episode",
          topic: plan.book.title,
          language: plan.language,
          payloadJson: JSON.stringify(plan, null, 2),
          createdAt: new Date(),
        })
        .run();
      // Cover + thumbnail through the existing render pipeline.
      let fileError: string | undefined;
      try {
        await renderCover(tenant, job.id, plan);
      } catch (err) {
        fileError = shortReason(err);
        console.warn(
          `[jobs] ${id} cover render failed:`,
          err instanceof Error ? err.message : err
        );
      }
      // Phase D: a finished plan moves the shelf book to `episode_plan`
      // (forward only — a re-plan never demotes a recorded book).
      if (tenant.brand.kind === "channel") {
        const shelfBook = findByTitle(job.tenantSlug, plan.book.title, plan.book.author);
        if (shelfBook && stageIndex(shelfBook.stage) < stageIndex("episode_plan")) {
          setStage(shelfBook.id, "episode_plan", job.id);
          console.log(`[shelf] ${shelfBook.id} → episode_plan (job ${job.id})`);
        }
      }
      updateJob(id, { status: "completed", outputJson: JSON.stringify(plan) });
      await handlers?.onCompleted(id, "episode", plan, fileError);
      return;
    }

    // type === "create": resolve the research brief that grounds this copy.
    // Priority: explicit link → parent job's brief (regenerate) → auto-research.

    let research: ResearchBrief | undefined;
    let dossier: Dossier | undefined;
    let dossierId: string | undefined;
    let source: "linked" | "auto" | "none" = "none";

    if (input.dossierId) {
      const found = findDossier(String(input.dossierId), job.tenantSlug);
      if (!found) {
        throw new Error(
          `No dossier "${String(input.dossierId)}" found in workspace "${job.tenantSlug}".`
        );
      }
      dossier = found.dossier;
      dossierId = found.id;
      source = "linked";
      // Reuse the dossier's underlying research brief when no explicit --research was given.
      if (!input.researchJobId) {
        research = findBrief(found.jobId);
      }
    }
    if (input.researchJobId) {
      research = findBrief(input.researchJobId as string);
      if (research) source = "linked";
    }
    if (!research && input.regenerateOf) {
      // A regenerated copy must keep the brief its parent was grounded on.
      research = findBrief(input.regenerateOf as string);
      if (research) source = "linked";
    }
    if (!research && !dossier) {
      // Grounding is mandatory: never let the copywriter invent communities
      // or angles. A research failure degrades to "no brief" (empty
      // communities) rather than failing the whole content job.
      try {
        research = await runResearch(job.prompt, tenant);
        db.insert(researchBriefs)
          .values({
            id: randomUUID().slice(0, 8),
            jobId: job.id,
            topic: research.topic,
            briefJson: JSON.stringify(research, null, 2),
            createdAt: new Date(),
          })
          .run();
        source = "auto";
      } catch (err) {
        console.warn(
          `[jobs] ${id} auto-research failed, creating ungrounded:`,
          err instanceof Error ? err.message : err
        );
        research = undefined;
        source = "none";
      }
    }

    const pkg = await runCreate(job.prompt, tenant, research, {
      source,
      ...(dossier ? { dossier, dossierId } : {}),
    });
    updateJob(id, { status: "awaiting_approval", outputJson: JSON.stringify(pkg) });
    await handlers?.onCompleted(id, "create", pkg);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[jobs] ${id} failed:`, err);
    updateJob(id, { status: "failed", error: message });
    await handlers?.onFailed(id, message);
  }
}

/** Queue and immediately run a job; returns the job id. */
export async function enqueue(
  tenantSlug: string,
  type: JobType,
  prompt: string,
  input?: Record<string, unknown>
): Promise<string> {
  const id = createJob(tenantSlug, type, prompt, input);
  void runJob(id); // fire and forget — handler delivers to Telegram
  return id;
}

/**
 * Startup only: jobs run inside this process, so anything still `queued` or
 * `running` in the database was cut off by the last shutdown. Left alone it
 * never finishes, and a standing topic with such a job is never due again.
 *
 * Each job is rerun ONCE. If it is interrupted a second time it fails
 * instead, so a job that crashes the process cannot loop forever.
 */
export async function recoverInterruptedJobs(
  run: (id: string) => Promise<void> = runJob
): Promise<{ rerun: string[]; failed: string[] }> {
  const stranded = db
    .select()
    .from(jobs)
    .where(inArray(jobs.status, ["queued", "running"]))
    .orderBy(jobs.createdAt)
    .all();
  const rerun: string[] = [];
  const failed: string[] = [];
  const error = "Interrupted by a restart twice, so it was not run again. Send the command again to retry.";

  // All rows are settled before the first await: jobs created after startup
  // are never mistaken for stranded ones.
  for (const job of stranded) {
    let input: Record<string, unknown> | null;
    try {
      input = job.inputJson ? (JSON.parse(job.inputJson) as Record<string, unknown>) : {};
    } catch {
      input = null; // unreadable input cannot be rerun
    }
    if (!input || input.recovered) {
      updateJob(job.id, { status: "failed", error });
      failed.push(job.id);
      continue;
    }
    db.update(jobs)
      .set({
        status: "queued",
        inputJson: JSON.stringify({ ...input, recovered: true }),
        updatedAt: new Date(),
      })
      .where(eq(jobs.id, job.id))
      .run();
    rerun.push(job.id);
  }

  // One at a time: the box is small and these all restart together.
  for (const id of failed) {
    try {
      await handlers?.onFailed(id, error);
    } catch (err) {
      console.error(`[jobs] ${id} failure notice not delivered:`, err);
    }
  }
  for (const id of rerun) {
    try {
      await run(id);
    } catch (err) {
      console.error(`[jobs] ${id} recovery failed:`, err);
    }
  }
  return { rerun, failed };
}

/** Save a research brief row for a finished research job (used by /create linking). */
export function researchForJob(jobId: string): ResearchBrief | undefined {
  const row = db
    .select()
    .from(researchBriefs)
    .where(eq(researchBriefs.jobId, jobId))
    .get();
  return row ? (JSON.parse(row.briefJson) as ResearchBrief) : undefined;
}
