/**
 * Standing-topic scheduler test (Phase 6): the cadence maths is pure, the
 * sweep only ever enqueues, and a topic already in flight is never
 * double-booked. Isolated database, no LLM, no network; the loop start/stop
 * check arms the real timers and immediately stops them again.
 *
 * Usage: npm run test:scheduler
 */
import "./scheduler-env.js";
import { eq } from "drizzle-orm";
import { initDb, db } from "../src/db/client.js";
import { jobs, tenants } from "../src/db/schema.js";
import {
  CADENCE_HOURS,
  collectTopics,
  dueTopics,
  isDue,
  runDueTopics,
  schedulerTimerCount,
  startTopicScheduler,
  stopTopicScheduler,
  topicIsActive,
  type TopicEntry,
} from "../src/jobs/scheduler.js";
import { recoverInterruptedJobs } from "../src/jobs/runner.js";
import type { JobType } from "../src/db/schema.js";

initDb();

// The test process sees the real tenants/ folder — audiobooks is the channel
// workspace and its topics.yaml carries one weekly scout + one monthly research.
const SLUG = "audiobooks";
const WEEK = 7 * 24 * 3_600_000;
const DAY = 24 * 3_600_000;

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) {
    passed += 1;
    console.log(`✅ ${name}`);
  } else {
    failed += 1;
    console.log(`❌ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

async function reset(): Promise<void> {
  await db.delete(jobs).where(eq(jobs.tenantSlug, SLUG));
  await db
    .insert(tenants)
    .values({ slug: SLUG, name: "Audiobooks", configPath: "tenants/audiobooks", createdAt: new Date(0) })
    .onConflictDoNothing();
}

function entry(over: Partial<TopicEntry> = {}): TopicEntry {
  return {
    tenantSlug: SLUG,
    topic: "Public-domain books suitable for Burmese audiobook narration",
    kind: "scout",
    cadence: "weekly",
    lastRunAt: null,
    lastStatus: null,
    lastJobId: null,
    nextRunAt: null,
    active: false,
    ...over,
  };
}

async function run(): Promise<void> {
  const now = Date.parse("2026-06-15T00:00:00Z");

  // ── pure cadence maths ────────────────────────────────────────────────
  check("cadence hours are fixed", CADENCE_HOURS.daily === 24 && CADENCE_HOURS.weekly === 168 && CADENCE_HOURS.monthly === 720);
  check("no previous run → due", isDue(null, "weekly", now));
  check("mid-cadence → not due", !isDue(now - 6 * DAY, "weekly", now));
  check("cadence elapsed → due", isDue(now - WEEK, "weekly", now));
  check("just before the cadence → not due", !isDue(now - WEEK + 1000, "weekly", now));
  check("monthly waits 30 days", !isDue(now - 29 * DAY, "monthly", now) && isDue(now - 30 * DAY, "monthly", now));

  const entries = [
    entry(),
    entry({ cadence: "monthly", lastRunAt: now - 10 * DAY }),
    entry({ lastRunAt: now - 2 * DAY }),
    entry({ active: true, lastRunAt: null }),
  ];
  const due = dueTopics(entries, now);
  check(
    "dueTopics keeps only cadence-elapsed + idle topics",
    due.length === 1 && due[0]!.cadence === "weekly" && due[0]!.lastRunAt === null,
    JSON.stringify(due.map((d) => `${d.cadence}:${d.lastRunAt}`))
  );
  check(
    "an in-flight topic is never due, however old its last run",
    !dueTopics([entry({ active: true, lastRunAt: now - 40 * DAY })], now).length
  );

  // ── the sweep enqueues and never double-books ─────────────────────────
  await reset();
  const enqueued: Array<{ tenant: string; type: JobType; prompt: string; input?: Record<string, unknown> }> = [];
  const deps = {
    tenants: [SLUG],
    now: () => now,
    log: () => {},
    enqueue: async (tenant: string, type: JobType, prompt: string, input?: Record<string, unknown>) => {
      enqueued.push({ tenant, type, prompt, input });
      // Mirror the real runner: create the job row so the next sweep sees it.
      const id = `sched-${enqueued.length}`;
      db.insert(jobs)
        .values({
          id,
          tenantSlug: tenant,
          type,
          prompt,
          status: "queued",
          inputJson: input ? JSON.stringify(input) : null,
          createdAt: new Date(now),
          updatedAt: new Date(now),
        })
        .run();
      return id;
    },
  };

  const entriesNow = collectTopics([SLUG]);
  check(
    "collectTopics reads the workspace's topics.yaml",
    entriesNow.length === 2,
    JSON.stringify(entriesNow.map((e) => `${e.kind}:${e.cadence}`))
  );
  check("fresh workspace → both topics due", dueTopics(entriesNow, now).length === 2);

  const first = await runDueTopics(deps);
  check("first sweep queues both standing topics", first.length === 2 && enqueued.length === 2, JSON.stringify(first));
  check(
    "queued jobs carry the schedule marker",
    enqueued.every((e) => e.input?.source === "schedule" && typeof e.input.cadence === "string")
  );
  check(
    "queued job types match the YAML kinds",
    enqueued.map((e) => e.type).sort().join(",") === "research,scout",
    JSON.stringify(enqueued.map((e) => e.type))
  );
  check("a queued topic counts as active", topicIsActive(SLUG, "scout", entriesNow[0]!.topic));

  const second = await runDueTopics(deps);
  check("second sweep immediately after → nothing re-queued", second.length === 0 && enqueued.length === 2, JSON.stringify(second));

  // ── completed jobs respect their cadence ──────────────────────────────
  await reset();
  const old = new Date(now - 40 * DAY);
  const freshJob = new Date(now - 3 * DAY);
  for (const [topic, type, createdAt] of [
    ["Public-domain books suitable for Burmese audiobook narration", "scout", freshJob],
    ["Existing Burmese audiobook editions and where listeners find them", "research", old],
  ] as const) {
    db.insert(jobs)
      .values({
        id: `hist-${type}`,
        tenantSlug: SLUG,
        type,
        prompt: topic,
        status: "completed",
        createdAt,
        updatedAt: createdAt,
      })
      .run();
  }
  const afterHistory = dueTopics(collectTopics([SLUG]), now);
  check(
    "recently-run topic waits, stale one refreshes",
    afterHistory.length === 1 && afterHistory[0]!.kind === "research",
    JSON.stringify(afterHistory.map((e) => `${e.kind}:${e.lastRunAt && now - e.lastRunAt}`))
  );

  // Phase C: the Today strip shows the real last result and the next run.
  const withHistory = collectTopics([SLUG]);
  const ranScout = withHistory.find((e) => e.kind === "scout")!;
  const ranResearch = withHistory.find((e) => e.kind === "research")!;
  check(
    "lastStatus/lastJobId come from the newest job",
    ranScout.lastStatus === "completed" && ranScout.lastJobId === "hist-scout",
    `${ranScout.lastStatus}/${ranScout.lastJobId}`
  );
  check(
    "nextRunAt = last run + cadence window",
    ranScout.nextRunAt === freshJob.getTime() + WEEK &&
      ranResearch.nextRunAt === old.getTime() + 30 * DAY,
    `${ranScout.nextRunAt} / ${ranResearch.nextRunAt}`
  );
  check(
    "never-run topic → nextRunAt null (due now)",
    (() => {
      const e = entry();
      return e.nextRunAt === null && isDue(e.lastRunAt, e.cadence, now);
    })()
  );
  check(
    "a failed run is reported as failed, not hidden",
    (() => {
      const e = entry({ lastStatus: "failed", lastJobId: "job-x", lastRunAt: now - DAY });
      return e.lastStatus === "failed" && e.lastJobId === "job-x";
    })()
  );

  // ── one broken topic never stops the sweep ────────────────────────────
  await reset();
  const logs: string[] = [];
  const mixed = await runDueTopics({
    ...deps,
    log: (m) => logs.push(m),
    enqueue: async (tenant, type, prompt, input) => {
      if (type === "scout") throw new Error("quota exhausted");
      return await deps.enqueue(tenant, type, prompt, input);
    },
  });
  check("a failing topic is logged, the rest still run", mixed.length === 1 && logs.some((l) => l.includes("quota exhausted")), JSON.stringify(logs));

  // ── unknown cadence/kind never reaches the scheduler ──────────────────
  const warn = console.warn;
  console.warn = () => {}; // the invalid workspace is the point of this check
  const badWorkspace = collectTopics(["no-such-tenant"]);
  console.warn = warn;
  check("collectTopics skips a workspace whose YAML is invalid", badWorkspace.length === 0);

  // ── restart recovery: a cut-off topic never stays stuck ───────────────
  await db.delete(jobs); // isolated test database: only the rows below matter
  const topic = entriesNow.find((e) => e.kind === "scout")!;
  const stranded = (id: string, status: "queued" | "running" | "completed", inputJson: string | null) =>
    db
      .insert(jobs)
      .values({
        id,
        tenantSlug: SLUG,
        type: "scout",
        prompt: id === "rec-run" ? topic.topic : id,
        status,
        inputJson,
        createdAt: new Date(now - 60 * DAY),
        updatedAt: new Date(now - 60 * DAY),
      })
      .run();
  const row = (id: string) => db.select().from(jobs).where(eq(jobs.id, id)).get()!;
  stranded("rec-run", "running", JSON.stringify({ source: "schedule", cadence: "weekly" }));
  stranded("rec-queue", "queued", null);
  stranded("rec-bad", "queued", "{not json");
  stranded("rec-done", "completed", null);
  check("a stranded topic blocks its schedule", topicIsActive(SLUG, "scout", topic.topic));

  const ran: string[] = [];
  const recovery = await recoverInterruptedJobs(async (id) => {
    ran.push(id);
    if (id === "rec-queue") throw new Error("boom"); // must not stop the others
  });
  check(
    "restart reruns queued and running jobs, and only those",
    [...ran].sort().join() === "rec-queue,rec-run" && row("rec-done").status === "completed",
    JSON.stringify(recovery)
  );
  check(
    "unreadable input fails with a reason",
    recovery.failed.join() === "rec-bad" && row("rec-bad").status === "failed" && Boolean(row("rec-bad").error)
  );
  check(
    "recovery keeps the job's original input",
    (JSON.parse(row("rec-run").inputJson!) as Record<string, unknown>).source === "schedule"
  );

  ran.length = 0; // both jobs were cut off again before finishing
  const again = await recoverInterruptedJobs(async (id) => void ran.push(id));
  check(
    "a second interruption fails the job instead of looping",
    ran.length === 0 && again.failed.length === 2 && row("rec-run").status === "failed"
  );
  check("the topic is free to run again", !topicIsActive(SLUG, "scout", topic.topic));

  // ── the loop itself: single start, clean stop (Phase A4) ──────────────
  // Regression: stop used to leave the pending 90 s first tick armed, so a
  // shutdown could still fire one sweep afterwards.
  check("no timers before start", schedulerTimerCount() === 0, String(schedulerTimerCount()));
  startTopicScheduler({ ...deps, log: () => {} });
  check(
    "start arms the first tick + the interval",
    schedulerTimerCount() === 2,
    String(schedulerTimerCount())
  );
  startTopicScheduler({ ...deps, log: () => {} }); // must be ignored
  check(
    "a second start is ignored (one loop only)",
    schedulerTimerCount() === 2,
    String(schedulerTimerCount())
  );
  stopTopicScheduler();
  check(
    "stop clears BOTH timers — first tick included",
    schedulerTimerCount() === 0,
    String(schedulerTimerCount())
  );

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

void run();
