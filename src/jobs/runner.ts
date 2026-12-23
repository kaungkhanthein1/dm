import { randomUUID } from "node:crypto";
import { db, initDb } from "../db/client.js";
import { jobs, researchBriefs, dossiers, tenants, type JobStatus, type JobType } from "../db/schema.js";
import { eq, desc } from "drizzle-orm";
import { loadTenant, listTenants, type Tenant } from "../tenants/loader.js";
import { runResearch, type ResearchBrief } from "../research/pipeline.js";
import { runCreate, type ContentPackage } from "../content/copywriter.js";
import { runDossier, type Dossier } from "../dossier/pipeline.js";
import { exportDossier } from "../dossier/export.js";

export type JobOutput = ResearchBrief | ContentPackage | Dossier;

export interface JobHandlers {
  /** Called when a job finishes (status + output already persisted). */
  onCompleted: (jobId: string, type: JobType, output: JobOutput) => void | Promise<void>;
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
          topic: dossier.topic,
          language: dossier.language,
          payloadJson: JSON.stringify(dossier, null, 2),
          createdAt: new Date(),
        })
        .run();
      // Markdown + PDF next to the job's other outputs.
      try {
        await exportDossier(dossier, tenant, job.id);
      } catch (err) {
        console.warn(
          `[jobs] ${id} dossier export failed:`,
          err instanceof Error ? err.message : err
        );
      }
      updateJob(id, { status: "completed", outputJson: JSON.stringify(dossier) });
      await handlers?.onCompleted(id, "dossier", dossier);
      return;
    }

    // type === "create": resolve the research brief that grounds this copy.
    // Priority: explicit link → parent job's brief (regenerate) → auto-research.

    let research: ResearchBrief | undefined;
    let source: "linked" | "auto" | "none" = "none";
    if (input.researchJobId) {
      research = findBrief(input.researchJobId as string);
      if (research) source = "linked";
    }
    if (!research && input.regenerateOf) {
      // A regenerated copy must keep the brief its parent was grounded on.
      research = findBrief(input.regenerateOf as string);
      if (research) source = "linked";
    }
    if (!research) {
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

    const pkg = await runCreate(job.prompt, tenant, research, { source });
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

/** Save a research brief row for a finished research job (used by /create linking). */
export function researchForJob(jobId: string): ResearchBrief | undefined {
  const row = db
    .select()
    .from(researchBriefs)
    .where(eq(researchBriefs.jobId, jobId))
    .get();
  return row ? (JSON.parse(row.briefJson) as ResearchBrief) : undefined;
}
