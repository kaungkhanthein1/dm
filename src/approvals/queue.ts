import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { jobs, approvals, publications, type Job } from "../db/schema.js";
import { activeAdapters, publishAssets, type PublishResult } from "../publishers/index.js";
import { loadTenant } from "../tenants/loader.js";
import type { ContentPackage } from "../content/copywriter.js";

export type Decision = "approve" | "regenerate" | "draft";

export class ApprovalError extends Error {}

function requireJob(jobId: string): Job {
  const job = db.select().from(jobs).where(eq(jobs.id, jobId)).get();
  if (!job) throw new ApprovalError(`Unknown job "${jobId}"`);
  return job;
}

export function recordApproval(jobId: string, decision: Decision, chatId: number): void {
  db.insert(approvals)
    .values({
      id: randomUUID().slice(0, 8),
      jobId,
      decision,
      decidedByChatId: String(chatId),
      decidedAt: new Date(),
    })
    .run();
}

function setStatus(jobId: string, status: Job["status"]): void {
  db.update(jobs).set({ status, updatedAt: new Date() }).where(eq(jobs.id, jobId)).run();
}

export interface ApproveOutcome {
  job: Job;
  results: PublishResult[];
  published: boolean;
}

/** Jobs publishing right now, so a retry can never overlap the first attempt. */
const publishing = new Set<string>();

/**
 * Run the enabled adapters except `skip`, recording each attempt. The row is
 * written as failed BEFORE the call and corrected after it: if the process
 * dies mid-post, the attempt stays visible as "outcome unknown".
 */
async function publishJob(
  job: Job,
  pkg: ContentPackage,
  imagePaths: string[],
  skip: ReadonlySet<string>
): Promise<{ results: PublishResult[]; ok: boolean }> {
  publishing.add(job.id);
  try {
    let rowId = "";
    return await publishAssets(
      { job, tenant: loadTenant(job.tenantSlug), pkg, imagePaths },
      {
        skip,
        onStart: (adapter) => {
          rowId = randomUUID().slice(0, 8);
          db.insert(publications)
            .values({
              id: rowId,
              jobId: job.id,
              channel: pkg.channels.map((c) => c.channel).join(","),
              adapter,
              status: "failed",
              error: "interrupted, outcome unknown: check the page before retrying",
            })
            .run();
        },
        onResult: (r) => {
          db.update(publications)
            .set({
              status: r.ok ? "published" : "failed",
              externalId: r.externalId ?? null,
              payloadJson: JSON.stringify({ detail: r.detail }),
              error: r.ok ? null : r.detail,
              publishedAt: r.ok ? new Date() : null,
            })
            .where(eq(publications.id, rowId))
            .run();
        },
      }
    );
  } finally {
    publishing.delete(job.id);
  }
}

/**
 * ✅ Approve & Publish
 * awaiting_approval → approved → published. If any adapter fails the job
 * stays `approved`, and `retryPublish` picks it up from there.
 */
export async function approveAndPublish(
  jobId: string,
  chatId: number,
  pkg: ContentPackage,
  imagePaths: string[]
): Promise<ApproveOutcome> {
  const job = requireJob(jobId);
  if (job.status !== "awaiting_approval") {
    throw new ApprovalError(
      `Job ${jobId} is "${job.status}", expected "awaiting_approval"`
    );
  }

  recordApproval(jobId, "approve", chatId);
  setStatus(jobId, "approved");

  const { results, ok } = await publishJob(job, pkg, imagePaths, new Set());
  if (ok) setStatus(jobId, "published");
  return { job: requireJob(jobId), results, published: ok };
}

/**
 * 🔁 Retry an approved job whose publish failed or was interrupted.
 * Adapters that already succeeded are never run again, so nothing is posted
 * twice. The job is `published` only once no failed adapter is left.
 */
export async function retryPublish(
  jobId: string,
  pkg: ContentPackage,
  imagePaths: string[]
): Promise<ApproveOutcome> {
  const job = requireJob(jobId);
  if (job.status !== "approved") {
    throw new ApprovalError(
      `Job ${jobId} is "${job.status}", only an approved job with a failed publish can be retried`
    );
  }
  if (publishing.has(jobId)) {
    throw new ApprovalError(`Job ${jobId} is still publishing, wait for its result`);
  }

  const rows = db.select().from(publications).where(eq(publications.jobId, jobId)).all();
  const done = new Set(rows.filter((r) => r.status === "published").map((r) => r.adapter));
  const enabled = activeAdapters();
  // Failed earlier but switched off since: cannot be retried, must not be
  // reported as published either.
  const blocked = [...new Set(rows.map((r) => r.adapter))].filter(
    (a) => !done.has(a) && !enabled.includes(a)
  );
  if (blocked.length > 0 && enabled.every((a) => done.has(a))) {
    throw new ApprovalError(
      `Job ${jobId}: ${blocked.join(", ")} failed earlier and is switched off now. Check PUBLISHER and its tokens, then retry.`
    );
  }

  const { results, ok } = await publishJob(job, pkg, imagePaths, done);
  const published = ok && blocked.length === 0;
  if (published) setStatus(jobId, "published");
  return { job: requireJob(jobId), results, published };
}

/** 💾 Save Draft — archived locally, never published. */
export function saveDraft(jobId: string, chatId: number): Job {
  const job = requireJob(jobId);
  if (job.status !== "awaiting_approval") {
    throw new ApprovalError(
      `Job ${jobId} is "${job.status}", expected "awaiting_approval"`
    );
  }
  recordApproval(jobId, "draft", chatId);
  setStatus(jobId, "archived");
  return requireJob(jobId);
}

/** Read/write the design-set rotation stored on the job. */
export function getDesignVersion(job: Job): number {
  try {
    const input = job.inputJson ? JSON.parse(job.inputJson) : {};
    return typeof input.designVersion === "number" ? input.designVersion : 0;
  } catch {
    return 0;
  }
}

export function setDesignVersion(jobId: string, version: number): void {
  const job = requireJob(jobId);
  const input = job.inputJson ? JSON.parse(job.inputJson) : {};
  input.designVersion = version;
  db.update(jobs)
    .set({ inputJson: JSON.stringify(input), updatedAt: new Date() })
    .where(eq(jobs.id, jobId))
    .run();
}

/**
 * 🔄 Regenerate Copy — spawns a child job carrying the same brief +
 * research link + current design version; parent is marked regenerating.
 * Returns the child job id.
 */
export function regenerateCopy(jobId: string): string {
  const job = requireJob(jobId);
  if (!["awaiting_approval", "regenerating"].includes(job.status)) {
    throw new ApprovalError(
      `Job ${jobId} is "${job.status}" — only awaiting content can be regenerated`
    );
  }
  const childId = randomUUID().slice(0, 8);
  const now = new Date();
  let input: Record<string, unknown> = {};
  try {
    input = job.inputJson ? JSON.parse(job.inputJson) : {};
  } catch {
    input = {};
  }
  input.regenerateOf = job.id;
  delete input.recovered; // the child gets its own restart recovery

  db.insert(jobs)
    .values({
      id: childId,
      tenantSlug: job.tenantSlug,
      type: "create",
      prompt: job.prompt,
      status: "queued",
      inputJson: JSON.stringify(input),
      parentJobId: job.id,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  setStatus(jobId, "regenerating");
  return childId;
}

export function loadPackage(job: Job): ContentPackage | null {
  if (!job.outputJson) return null;
  try {
    return JSON.parse(job.outputJson) as ContentPackage;
  } catch {
    return null;
  }
}
