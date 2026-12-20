import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { jobs, approvals, publications, type Job } from "../db/schema.js";
import { publishAssets, type PublishResult } from "../publishers/index.js";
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

/**
 * ✅ Approve & Publish
 * awaiting_approval → approved → published (or back to approved with errors).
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
  const tenant = loadTenant(job.tenantSlug);

  recordApproval(jobId, "approve", chatId);
  setStatus(jobId, "approved");

  const { results, ok } = await publishAssets({
    job,
    tenant,
    pkg,
    imagePaths,
  });

  for (const r of results) {
    db.insert(publications)
      .values({
        id: randomUUID().slice(0, 8),
        jobId,
        channel: pkg.channels.map((c) => c.channel).join(","),
        adapter: r.adapter,
        status: r.ok ? "published" : "failed",
        externalId: r.externalId ?? null,
        payloadJson: JSON.stringify({ detail: r.detail }),
        error: r.ok ? null : r.detail,
        publishedAt: r.ok ? new Date() : null,
      })
      .run();
  }

  setStatus(jobId, ok ? "published" : "approved");
  return { job: requireJob(jobId), results, published: ok };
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
