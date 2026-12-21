import { randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { intelRuns, type IntelStatus } from "../db/schema.js";
import { listTenants } from "../tenants/loader.js";
import {
  isDue,
  loadIntelligence,
  shouldNotifyFailure,
  type IntelKind,
  type Intelligence,
} from "./config.js";
import { watchCompetitors, type CompetitorDeps, type WatchOutcome } from "./competitors.js";
import { digestEnabled, digestPrompt } from "./digest.js";
import { trackRanks, type RankDeps, type RankOutcome } from "./ranks.js";

/**
 * Tier A scheduler. One interval loop checks which tasks are due for each
 * tenant that has an intelligence.yaml and runs them one at a time — search
 * and LLM quotas are shared with the bot, so parallel sweeps would fight
 * with content jobs.
 */

export interface SchedulerDeps {
  /** Deliver an alert to the admin chat. */
  notify: (text: string) => Promise<void>;
  /** Queue the daily digest as a normal research job; returns its id. */
  runDigest: (tenantSlug: string, prompt: string) => Promise<string>;
  log?: (message: string) => void;
  /**
   * Test seams. Production leaves all three unset: the real page fetcher,
   * the real search provider and the real tenant config loader.
   */
  intel?: { competitors?: CompetitorDeps; ranks?: RankDeps };
  loadConfig?: (slug: string) => Intelligence | null;
  tenants?: string[];
}

export interface RunOutcome {
  status: IntelStatus;
  detail: string;
  alerts: number;
  error: string | null;
}

const TICK_MS = 15 * 60_000;
const FIRST_TICK_MS = 60_000;

function lastRun(tenantSlug: string, kind: IntelKind) {
  return db
    .select()
    .from(intelRuns)
    .where(and(eq(intelRuns.tenantSlug, tenantSlug), eq(intelRuns.kind, kind)))
    .orderBy(desc(intelRuns.startedAt), sql`rowid DESC`)
    .limit(1)
    .get();
}

function recordRun(
  tenantSlug: string,
  kind: IntelKind,
  outcome: RunOutcome,
  startedAt: Date
): void {
  db.insert(intelRuns)
    .values({
      id: randomUUID().slice(0, 8),
      tenantSlug,
      kind,
      status: outcome.status,
      detail: outcome.detail.slice(0, 500),
      alerts: outcome.alerts,
      error: outcome.error?.slice(0, 500) ?? null,
      startedAt,
      finishedAt: new Date(),
    })
    .run();
}

// ── task implementations ─────────────────────────────────────────────────

async function runCompetitors(
  tenantSlug: string,
  cfg: Intelligence,
  deps: SchedulerDeps
): Promise<RunOutcome> {
  const outcomes = await watchCompetitors(tenantSlug, cfg, deps.intel?.competitors ?? {});
  const changed = outcomes.filter((o) => o.changed);
  const errors = outcomes.filter((o) => o.status === "error");
  const firstSeen = outcomes.filter((o) => o.firstSeen);

  const status: IntelStatus = errors.length === outcomes.length ? "error" : "ok";
  const detail =
    `${outcomes.length} site(s) · ${changed.length} changed` +
    (errors.length ? ` · ${errors.length} failed` : "") +
    (firstSeen.length ? ` · ${firstSeen.length} baselined` : "");

  let alerts = 0;
  if (changed.length) {
    alerts = 1;
    await deps.notify(formatCompetitorAlert(changed));
  }
  return { status, detail, alerts, error: errors.map(describeWatchError).join("; ") || null };
}

function describeWatchError(o: WatchOutcome): string {
  return `${o.name}: ${o.error ?? "unknown error"}`;
}

export function formatCompetitorAlert(changed: WatchOutcome[]): string {
  const lines = changed.map((o) => {
    const summary = o.summary ?? "content changed";
    return `• ${o.name}: ${summary}\n  ${o.url}`;
  });
  return [`🔍 Competitor change${changed.length > 1 ? "s" : ""} (${changed.length})`, ...lines].join(
    "\n"
  );
}

async function runRanks(
  tenantSlug: string,
  cfg: Intelligence,
  deps: SchedulerDeps
): Promise<RunOutcome> {
  const outcomes = await trackRanks(tenantSlug, cfg, deps.intel?.ranks ?? {});
  const moved = outcomes.filter((o) => o.delta !== null || o.entered || o.left);
  const tracked = outcomes.length;
  const found = outcomes.filter((o) => o.position !== null).length;

  const status: IntelStatus = tracked === 0 ? "error" : "ok";
  const detail = `${tracked} keyword(s) · ${found} in top 10 · ${moved.length} moved`;

  let alerts = 0;
  if (moved.length) {
    alerts = 1;
    await deps.notify(formatRankAlert(moved));
  }
  return {
    status,
    detail,
    alerts,
    error: tracked === 0 ? "no rank keywords configured" : null,
  };
}

export function formatRankAlert(moved: RankOutcome[]): string {
  const lines = moved.map((o) => {
    if (o.entered) return `• "${o.keyword}" → #${o.position ?? "?"} (entered the top 10)`;
    if (o.left) return `• "${o.keyword}" → left the top 10 (was #${o.previous})`;
    const arrow = (o.delta ?? 0) > 0 ? "▲" : "▼";
    return `• "${o.keyword}" → #${o.position} (was #${o.previous}, ${arrow} ${Math.abs(o.delta ?? 0)})`;
  });
  return [`📈 Rank movement (${moved.length})`, ...lines].join("\n");
}

async function runDigest(
  tenantSlug: string,
  cfg: Intelligence,
  deps: SchedulerDeps
): Promise<RunOutcome> {
  if (!digestEnabled(cfg)) {
    return { status: "ok", detail: "digest disabled in intelligence.yaml", alerts: 0, error: null };
  }
  const jobId = await deps.runDigest(tenantSlug, digestPrompt(cfg));
  // The brief itself is delivered by the normal job handlers; this run only
  // records that the sweep fired.
  return { status: "ok", detail: `queued research job ${jobId}`, alerts: 0, error: null };
}

// ── orchestration ────────────────────────────────────────────────────────

export async function runTask(
  tenantSlug: string,
  cfg: Intelligence,
  kind: IntelKind,
  deps: SchedulerDeps
): Promise<RunOutcome> {
  const startedAt = new Date();
  let outcome: RunOutcome;
  try {
    outcome =
      kind === "competitors"
        ? await runCompetitors(tenantSlug, cfg, deps)
        : kind === "ranks"
          ? await runRanks(tenantSlug, cfg, deps)
          : await runDigest(tenantSlug, cfg, deps);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    outcome = { status: "error", detail: "threw", alerts: 0, error: message };
  }

  // Alert on the transition into failure, not on every repeat of it.
  const prev = lastRun(tenantSlug, kind);
  if (shouldNotifyFailure(prev?.status ?? null, outcome.status)) {
    try {
      await deps.notify(
        `⚠️ Tier A "${kind}" failing for ${tenantSlug}: ${outcome.error ?? "unknown error"}`
      );
    } catch (err) {
      deps.log?.(`[intel] failure alert could not be delivered: ${String(err)}`);
    }
  }

  recordRun(tenantSlug, kind, outcome, startedAt);
  deps.log?.(`[intel] ${tenantSlug}/${kind} → ${outcome.status} · ${outcome.detail}`);
  return outcome;
}

/**
 * Run every task that is due, one at a time. Returns how many ran.
 * Overlap is refused: a slow sweep must not run twice concurrently, or the
 * second pass would see the first pass's fresh snapshots and alert again.
 */
let sweeping = false;
export async function runDue(deps: SchedulerDeps, now = Date.now()): Promise<number> {
  if (sweeping) return 0;
  sweeping = true;
  try {
    return await runDueLocked(deps, now);
  } finally {
    sweeping = false;
  }
}

async function runDueLocked(deps: SchedulerDeps, now: number): Promise<number> {
  let ran = 0;
  const loadConfig = deps.loadConfig ?? loadIntelligence;
  for (const slug of deps.tenants ?? listTenants()) {
    let cfg: Intelligence | null;
    try {
      cfg = loadConfig(slug);
    } catch (err) {
      deps.log?.(`[intel] ${slug} config invalid: ${String(err)}`);
      continue;
    }
    if (!cfg) continue;

    for (const kind of ["competitors", "ranks", "digest"] as const) {
      const prev = lastRun(slug, kind);
      if (!isDue(prev?.startedAt.getTime() ?? null, kind, cfg, now)) continue;
      await runTask(slug, cfg, kind, deps);
      ran += 1;
    }
  }
  return ran;
}

let timer: NodeJS.Timeout | null = null;

/**
 * Start the loop. Safe to call once per process — a second call is ignored,
 * because two loops would double every alert.
 */
export function startScheduler(deps: SchedulerDeps): void {
  if (timer) return;
  const log = deps.log ?? ((m: string) => console.log(m));

  // Give the bot time to come up first: these sweeps share the LLM quota.
  const first = setTimeout(() => {
    void runDue(deps).catch((err) => log(`[intel] sweep failed: ${String(err)}`));
  }, FIRST_TICK_MS);
  first.unref();

  timer = setInterval(() => {
    void runDue(deps).catch((err) => log(`[intel] sweep failed: ${String(err)}`));
  }, TICK_MS);
  timer.unref();
  log(`🧠 Tier A scheduler: every ${TICK_MS / 60_000} min, first sweep in ${FIRST_TICK_MS / 1000}s`);
}

export function stopScheduler(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
