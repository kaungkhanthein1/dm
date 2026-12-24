import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "../db/client.js";
import { jobs, type JobStatus, type JobType } from "../db/schema.js";
import { listTenants, loadTenant } from "../tenants/loader.js";
import type { StandingTopic } from "../tenants/schemas.js";

/**
 * Standing-topic scheduler (Phase 6): `tenants/<slug>/topics.yaml` decides
 * what the factory refreshes on cadence, and this loop only decides WHEN.
 *
 * Three rules hold here:
 *  - never invent a topic (it comes from YAML, never from the model),
 *  - never double-book one (a topic with a queued/running job is skipped),
 *  - never run LLM work on the tick itself — it just enqueues a normal job,
 *    so Telegram delivery, approvals and history behave exactly as if the
 *    operator had typed the command.
 */

export const CADENCE_HOURS: Record<StandingTopic["cadence"], number> = {
  daily: 24,
  weekly: 24 * 7,
  monthly: 24 * 30,
};

/** Pure: has a cadence elapsed since the last run? No previous run → due. */
export function isDue(
  lastRunAt: number | null,
  cadence: StandingTopic["cadence"],
  now: number
): boolean {
  if (lastRunAt === null) return true;
  return now - lastRunAt >= CADENCE_HOURS[cadence] * 3_600_000;
}

export interface TopicEntry {
  tenantSlug: string;
  topic: string;
  kind: StandingTopic["kind"];
  cadence: StandingTopic["cadence"];
  /** Newest job of this kind for this topic, whatever triggered it. */
  lastRunAt: number | null;
  /** Status + id of that newest job — the strip shows the real result. */
  lastStatus: JobStatus | null;
  lastJobId: string | null;
  /**
   * When the cadence next makes this topic due (Phase C): the last run plus
   * the cadence window. null when never run — it is due right now.
   */
  nextRunAt: number | null;
  /** A job for this topic is still queued or running. */
  active: boolean;
}

/** Pure: due = cadence elapsed AND nothing already in flight. */
export function dueTopics(entries: readonly TopicEntry[], now: number): TopicEntry[] {
  return entries.filter((e) => !e.active && isDue(e.lastRunAt, e.cadence, now));
}

/** Every standing topic across every workspace, with its job history. */
export function collectTopics(tenantSlugs: string[] = listTenants()): TopicEntry[] {
  const entries: TopicEntry[] = [];

  for (const slug of tenantSlugs) {
    let topics: StandingTopic[] = [];
    try {
      topics = loadTenant(slug).topics;
    } catch (err) {
      console.warn(`[schedule] ${slug} topics unreadable:`, err);
      continue;
    }

    for (const t of topics) {
      const history = db
        .select({ id: jobs.id, createdAt: jobs.createdAt, status: jobs.status })
        .from(jobs)
        .where(and(eq(jobs.tenantSlug, slug), eq(jobs.type, t.kind), eq(jobs.prompt, t.topic)))
        .orderBy(desc(jobs.createdAt))
        .limit(1)
        .all();
      // "In flight" is any queued/running job, not just the newest one —
      // an older job can still be running while a newer one finished.
      const active = topicIsActive(slug, t.kind, t.topic);
      const lastRunAt = history[0]?.createdAt.getTime() ?? null;

      entries.push({
        tenantSlug: slug,
        topic: t.topic,
        kind: t.kind,
        cadence: t.cadence,
        lastRunAt,
        lastStatus: history[0]?.status ?? null,
        lastJobId: history[0]?.id ?? null,
        // Never run → due now (isDue treats null as due); otherwise the
        // cadence window measured from the newest run.
        nextRunAt:
          lastRunAt === null ? null : lastRunAt + CADENCE_HOURS[t.cadence] * 3_600_000,
        active,
      });
    }
  }

  return entries;
}

export interface StandingDeps {
  /** Queue a normal job — same path as the Telegram commands. */
  enqueue: (
    tenantSlug: string,
    type: JobType,
    prompt: string,
    input?: Record<string, unknown>
  ) => Promise<string>;
  /** Test seam: defaults to every workspace on disk. */
  tenants?: string[];
  now?: () => number;
  log?: (message: string) => void;
}

/**
 * One sweep: enqueue every due standing topic. Returns the job ids it
 * created (empty when everything is on cadence) — the caller logs, this
 * function stays free of delivery concerns.
 */
export async function runDueTopics(deps: StandingDeps): Promise<string[]> {
  const now = deps.now?.() ?? Date.now();
  const log = deps.log ?? ((m: string) => console.log(m));
  const entries = collectTopics(deps.tenants);
  const due = dueTopics(entries, now);
  const started: string[] = [];

  for (const t of due) {
    try {
      const id = await deps.enqueue(t.tenantSlug, t.kind, t.topic, {
        source: "schedule",
        cadence: t.cadence,
      });
      started.push(id);
      log(`🗓  scheduled ${t.kind} · ${t.tenantSlug} · "${t.topic}" → job ${id} (${t.cadence})`);
    } catch (err) {
      // One bad topic must not stop the sweep for the others.
      log(`⚠️ schedule failed for "${t.topic}": ${String(err)}`);
    }
  }

  if (!due.length && entries.length) log(`🗓  schedule: ${entries.length} topic(s) on cadence`);
  return started;
}

const TICK_MS = 30 * 60_000;
const FIRST_TICK_MS = 90_000;

let timer: NodeJS.Timeout | null = null;
/** The pending first tick — cleared by stop, or it fires once after shutdown. */
let firstTimer: NodeJS.Timeout | null = null;

/**
 * Start the loop. Safe to call once per process — a second call is ignored,
 * because two loops would double-book every standing topic.
 */
export function startTopicScheduler(deps: StandingDeps): void {
  if (timer) return;
  const log = deps.log ?? ((m: string) => console.log(m));

  // Give the bot and the intel loop time to come up first: they share the
  // LLM and search quotas with whatever these topics produce.
  firstTimer = setTimeout(() => {
    firstTimer = null;
    void runDueTopics(deps).catch((err) => log(`[schedule] sweep failed: ${String(err)}`));
  }, FIRST_TICK_MS);
  firstTimer.unref();

  timer = setInterval(() => {
    void runDueTopics(deps).catch((err) => log(`[schedule] sweep failed: ${String(err)}`));
  }, TICK_MS);
  timer.unref();
  log(`🗓  standing-topic scheduler: every ${TICK_MS / 60_000} min, first sweep in ${FIRST_TICK_MS / 1000}s`);
}

export function stopTopicScheduler(): void {
  if (firstTimer) clearTimeout(firstTimer);
  if (timer) clearInterval(timer);
  firstTimer = null;
  timer = null;
}

/** How many scheduler timers are armed (0 = stopped). Test/ops seam. */
export function schedulerTimerCount(): number {
  return (firstTimer ? 1 : 0) + (timer ? 1 : 0);
}

/** Test helper: are any jobs for this topic already in flight? */
export function topicIsActive(tenantSlug: string, kind: JobType, topic: string): boolean {
  const rows = db
    .select({ status: jobs.status })
    .from(jobs)
    .where(
      and(
        eq(jobs.tenantSlug, tenantSlug),
        eq(jobs.type, kind),
        eq(jobs.prompt, topic),
        inArray(jobs.status, ["queued", "running"])
      )
    )
    .limit(1)
    .all();
  return rows.length > 0;
}
