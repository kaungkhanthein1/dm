import { desc, eq, gte, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { db, initDb } from "../db/client.js";
import { budgetAlerts, llmUsage } from "../db/schema.js";
import { env } from "../config.js";

/**
 * Phase C: what the factory has spent this month, and a budget cap that
 * alerts exactly once.
 *
 * Prices are NEVER guessed — they come from env (`LLM_COST_USD_PER_1M_*`).
 * Until the operator fills them in the dashboard reports raw token counts
 * and says prices are unset, rather than printing a plausible-looking
 * number that was made up.
 *
 * `jobId` is recorded when the caller knows it; LLM calls made outside a
 * job (intent routing, intel) land with `jobId = null` and still count
 * towards the month — the budget is process-wide, like the bill.
 */

/** USD per 1M tokens. 0 = unset → cost is reported as "prices unset". */
export const INPUT_PRICE_PER_1M = () => env.LLM_COST_USD_PER_1M_INPUT;
export const OUTPUT_PRICE_PER_1M = () => env.LLM_COST_USD_PER_1M_OUTPUT;

/**
 * `initDb()` is idempotent but not free (it re-checks every migration), and
 * this module runs on every LLM call and every Today render — so boot once
 * per process instead.
 */
let ready = false;
function ensureTables(): void {
  if (ready) return;
  initDb();
  ready = true;
}

/** Pure: cost of one call in USD (0 when either price is unset). */
export function costUsd(
  promptTokens: number,
  completionTokens: number,
  inPer1M: number,
  outPer1M: number
): number {
  if (inPer1M <= 0 || outPer1M <= 0) return 0;
  return (promptTokens / 1_000_000) * inPer1M + (completionTokens / 1_000_000) * outPer1M;
}

/** Pure: UTC month key, e.g. "2026-12" — the budget alert's dedupe key. */
export function monthKey(now: Date): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Pure: the first instant of the UTC month containing `now`. */
export function monthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export interface MonthSpend {
  promptTokens: number;
  completionTokens: number;
  calls: number;
  /** 0 = prices unset in env (not "free"). */
  usd: number;
  priced: boolean;
}

/** Everything spent since the start of the current UTC month. */
export function monthToDate(now: Date = new Date()): MonthSpend {
  ensureTables();
  const row = db
    .select({
      promptTokens: sql<number>`coalesce(sum(prompt_tokens), 0)`,
      completionTokens: sql<number>`coalesce(sum(completion_tokens), 0)`,
      calls: sql<number>`count(*)`,
    })
    .from(llmUsage)
    .where(gte(llmUsage.createdAt, monthStart(now)))
    .get()!;
  const inPer1M = INPUT_PRICE_PER_1M();
  const outPer1M = OUTPUT_PRICE_PER_1M();
  return {
    promptTokens: Number(row.promptTokens),
    completionTokens: Number(row.completionTokens),
    calls: Number(row.calls),
    usd: costUsd(Number(row.promptTokens), Number(row.completionTokens), inPer1M, outPer1M),
    priced: inPer1M > 0 && outPer1M > 0,
  };
}

/** One LLM call's usage — called by the client right after a 200. */
export function recordUsage(input: {
  jobId?: string | null;
  model: string;
  promptTokens: number;
  completionTokens: number;
}): void {
  try {
    ensureTables();
    db.insert(llmUsage)
      .values({
        id: randomUUID().slice(0, 8),
        jobId: input.jobId ?? null,
        model: input.model,
        promptTokens: Math.max(0, Math.round(input.promptTokens)),
        completionTokens: Math.max(0, Math.round(input.completionTokens)),
        createdAt: new Date(),
      })
      .run();
  } catch (err) {
    // Cost tracking must never break a generation — the row is a nicety.
    console.warn(`[cost] usage not recorded: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export interface BudgetState {
  /** 0 = no cap configured (MONTHLY_BUDGET_USD unset or 0). */
  capUsd: number;
  spentUsd: number;
  /** 0..1+; null when prices are unset (percentage would be meaningless). */
  fraction: number | null;
  alertedThisMonth: boolean;
}

export function budgetState(now: Date = new Date()): BudgetState {
  const spend = monthToDate(now);
  const cap = env.MONTHLY_BUDGET_USD;
  const alerted = Boolean(
    db
      .select()
      .from(budgetAlerts)
      .where(eq(budgetAlerts.month, monthKey(now)))
      .get()
  );
  return {
    capUsd: cap,
    spentUsd: spend.usd,
    fraction: cap > 0 && spend.priced ? spend.usd / cap : null,
    alertedThisMonth: alerted,
  };
}

/**
 * True ONCE per month: the first call that crosses the cap claims the month
 * row (so concurrent calls can't double-alert) and returns the message to
 * send. The caller sends it and, if the send fails, calls
 * `releaseBudgetAlert()` so the next call retries — an alert that never
 * reached the operator must not be marked as delivered.
 */
export function claimBudgetAlert(now: Date = new Date()): { message: string } | null {
  const cap = env.MONTHLY_BUDGET_USD;
  if (cap <= 0) return null;
  const spend = monthToDate(now);
  if (!spend.priced || spend.usd < cap) return null;

  const month = monthKey(now);
  ensureTables();
  const claimed = db
    .insert(budgetAlerts)
    .values({ month, alertedAt: now })
    .onConflictDoNothing()
    .run();
  if (claimed.changes === 0) return null; // someone already claimed it

  return {
    message:
      `💸 MONTHLY BUDGET REACHED — $${spend.usd.toFixed(2)} of $${cap.toFixed(2)} ` +
      `used in ${month} (${spend.promptTokens} in / ${spend.completionTokens} out tokens, ` +
      `${spend.calls} LLM calls). Jobs keep running; raise MONTHLY_BUDGET_USD or stop the scheduler to slow down.`,
  };
}

/** The alert never went out — un-claim the month so it can fire again. */
export function releaseBudgetAlert(now: Date = new Date()): void {
  db.delete(budgetAlerts)
    .where(eq(budgetAlerts.month, monthKey(now)))
    .run();
}

/**
 * Delivery seam: `index.ts` registers the Telegram sender here, so the cost
 * module never imports the bot (and tests can register a fake).
 */
let notifier: ((text: string) => void | Promise<void>) | null = null;
export function setBudgetNotifier(fn: (text: string) => void | Promise<void>): void {
  notifier = fn;
}

/**
 * Called after every LLM call: if this call crossed the monthly cap, alert
 * the admin exactly once (the month row is the claim). A failed send is
 * un-claimed so the next call retries — silence is worse than a duplicate.
 */
export async function maybeAlertBudget(now: Date = new Date()): Promise<void> {
  // No sender registered (tests, web-only process) → don't claim the month,
  // or the alert would be marked delivered without ever reaching anyone.
  if (!notifier) return;
  const claim = claimBudgetAlert(now);
  if (!claim) return;
  try {
    await notifier(claim.message);
    console.log(`[cost] monthly budget alert delivered for ${monthKey(now)}`);
  } catch (err) {
    console.warn(
      `[cost] budget alert not delivered: ${err instanceof Error ? err.message : String(err)}`
    );
    releaseBudgetAlert(now);
  }
}

/** Newest usage rows — for the dashboard's cost line / debugging. */
export function recentUsage(limit = 20): Array<{
  model: string;
  promptTokens: number;
  completionTokens: number;
  createdAt: Date;
}> {
  return db
    .select({
      model: llmUsage.model,
      promptTokens: llmUsage.promptTokens,
      completionTokens: llmUsage.completionTokens,
      createdAt: llmUsage.createdAt,
    })
    .from(llmUsage)
    .orderBy(desc(llmUsage.createdAt))
    .limit(limit)
    .all();
}
