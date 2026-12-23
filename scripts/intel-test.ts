/**
 * Tier A test: page extraction, diffing, rank maths, the failure-alert
 * transition rule and a full offline scheduler sweep. No network, no LLM —
 * the fetcher, search provider and config loader are all injected.
 */
import "./intel-env.js";
import { eq } from "drizzle-orm";
import { initDb, db } from "../src/db/client.js";
import {
  competitorSnapshots,
  intelRuns,
  rankChecks,
  tenants,
} from "../src/db/schema.js";
import {
  decodeEntities,
  diffLines,
  hashLines,
  htmlToText,
  watchCompetitors,
} from "../src/intel/competitors.js";
import { intelligenceSchema, isDue, shouldNotifyFailure, trackedKeywords } from "../src/intel/config.js";
import { positionOf, movement, trackRanks } from "../src/intel/ranks.js";
import {
  formatCompetitorAlert,
  formatRankAlert,
  runDue,
  runTask,
  type SchedulerDeps,
} from "../src/intel/scheduler.js";
import { intelPage } from "../src/web/html.js";
import type { SearchHit } from "../src/research/search.js";

initDb();

const SLUG = "intel-test";

const cfg = intelligenceSchema.parse({
  site: "https://co-define.example",
  competitors: [{ name: "Rival Co", url: "https://rival.test/" }],
  rankKeywords: ["alpha keyword", "beta keyword"],
  rankKeywordsMy: ["မြန်မာစာအုပ်"],
  digest: {
    enabled: true,
    topic: "Weekly market digest for a software & product agency covering demand shifts.",
  },
});

async function resetTenant(): Promise<void> {
  await db.delete(competitorSnapshots).where(eq(competitorSnapshots.tenantSlug, SLUG));
  await db.delete(rankChecks).where(eq(rankChecks.tenantSlug, SLUG));
  await db.delete(intelRuns).where(eq(intelRuns.tenantSlug, SLUG));
}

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

async function main(): Promise<void> {
  db.insert(tenants)
    .values({ slug: SLUG, name: "Intel Test", configPath: "test", createdAt: new Date() })
    .onConflictDoNothing()
    .run();
  await resetTenant();

  // ── extraction & diffing ───────────────────────────────────────────────
  const html = `<html><head><title>Ignore me</title><style>.a{color:red}</style></head>
    <body><script>alert(1)</script>
    <h1>Ship faster &amp; cheaper</h1>
    <p>Price: $10&nbsp;per seat</p>
    <p>Price: $10&nbsp;per seat</p>
    <p>Second line</p></body></html>`;
  const lines = htmlToText(html);
  check("htmlToText drops head/script/style", !lines.join(" ").includes("alert(1)") && !lines.join(" ").includes("color:red"));
  check("htmlToText decodes entities", lines.includes("Ship faster & cheaper"), JSON.stringify(lines));
  check("htmlToText collapses consecutive duplicates", lines.filter((l) => l.startsWith("Price:")).length === 1);

  check("decodeEntities handles numeric refs", decodeEntities("&#65;&#x42;") === "AB");
  check("decodeEntities decodes &amp; last", decodeEntities("&amp;lt;") === "&lt;");

  const h1 = hashLines(["a", "b"]);
  check("hashLines is stable", h1 === hashLines(["a", "b"]));
  check("hashLines changes with content", h1 !== hashLines(["a", "c"]));

  const d = diffLines(["keep", "old one"], ["keep", "new one"]);
  check("diffLines finds both sides", d.added.length === 1 && d.removed.length === 1 && d.added[0] === "new one");

  // ── rank maths ─────────────────────────────────────────────────────────
  const hits: SearchHit[] = [
    { title: "Other", url: "https://other.test/x", snippet: "" },
    { title: "Co-define", url: "https://co-define.example/", snippet: "" },
    { title: "Sub", url: "https://www.co-define.example/page", snippet: "" },
  ];
  check("positionOf finds the site", positionOf(hits, "https://co-define.example") === 2);
  check("positionOf matches subdomains", positionOf(hits.slice(1), "https://co-define.example") === 1);
  check("positionOf returns null when absent", positionOf(hits.slice(0, 1), "https://co-define.example") === null);
  check("positionOf survives a bad url in results", positionOf([{ title: "x", url: "not a url", snippet: "" }], "https://co-define.example") === null);

  check("movement: absent → ranked is an entrance", movement(null, 4).entered === true);
  check("movement: ranked → absent is a drop-out", movement(4, null).left === true);
  check("movement: up is positive delta", movement(9, 4).delta === 5);
  check("movement: no change is null delta", movement(4, 4).delta === null);

  // ── scheduling rules ───────────────────────────────────────────────────
  const DAY = 24 * 3_600_000;
  check("isDue: never run → due", isDue(null, "ranks", cfg, 0) === true);
  check("isDue: 1h old → not due", isDue(DAY - 3_600_000, "ranks", cfg, DAY) === false);
  check("isDue: 25h old → due", isDue(1_000, "ranks", cfg, 1_000 + DAY + 3_600_000) === true);
  check("failure alert: first failure notifies", shouldNotifyFailure(null, "error") === true);
  check("failure alert: recovery then failure notifies", shouldNotifyFailure("ok", "error") === true);
  check("failure alert: repeated failure stays quiet", shouldNotifyFailure("error", "error") === false);
  check("failure alert: success never notifies", shouldNotifyFailure("ok", "ok") === false);

  // ── competitor watch ───────────────────────────────────────────────────
  let page = ["Hero headline", "Pricing: from $5k"];
  const summarizeCalls: string[] = [];
  const fetchFail = { fail: false };

  const compDeps = {
    fetchPage: async (): Promise<string[]> => {
      if (fetchFail.fail) throw new Error("HTTP 404");
      return [...page];
    },
    summarize: async (_name: string, diff: { added: string[]; removed: string[] }): Promise<string> => {
      summarizeCalls.push(diff.added.join("|"));
      return "pricing section rewritten";
    },
  };

  const first = await watchCompetitors(SLUG, cfg, compDeps);
  check("first watch is a silent baseline", first[0]?.firstSeen === true && first[0]?.changed === false);
  check("baseline stored", (await db.select().from(competitorSnapshots).where(eq(competitorSnapshots.tenantSlug, SLUG))).length === 1);

  const unchanged = await watchCompetitors(SLUG, cfg, compDeps);
  check("unchanged page stores nothing new", unchanged[0]?.changed === false &&
    (await db.select().from(competitorSnapshots).where(eq(competitorSnapshots.tenantSlug, SLUG))).length === 1);

  page = ["Hero headline", "Pricing: from $7k", "New: enterprise tier"];
  const changed = await watchCompetitors(SLUG, cfg, compDeps);
  check("changed page is flagged", changed[0]?.changed === true);
  check("change is summarised", changed[0]?.summary === "pricing section rewritten" && summarizeCalls.length === 1);
  check("change stored with page text", (await db.select().from(competitorSnapshots).where(eq(competitorSnapshots.tenantSlug, SLUG))).length === 2);

  fetchFail.fail = true;
  const errored = await watchCompetitors(SLUG, cfg, compDeps);
  check("fetch failure recorded as error", errored[0]?.status === "error" && errored[0]?.error === "HTTP 404");
  const afterError = await db.select().from(competitorSnapshots).where(eq(competitorSnapshots.tenantSlug, SLUG));
  check("identical failure is not stored twice", afterError.filter((s) => s.status === "error").length === 1);

  fetchFail.fail = false;
  const recovered = await watchCompetitors(SLUG, cfg, compDeps);
  check("recovery is recorded", recovered[0]?.status === "ok" && recovered[0]?.summary === "reachable again",
    JSON.stringify(recovered[0]));

  // ── rank tracking ──────────────────────────────────────────────────────
  await resetTenant();
  let rankMode: "high" | "low" | "absent" = "low";
  const rankDeps = {
    search: async (query: string): Promise<SearchHit[]> => {
      const ours: SearchHit = { title: "Co-define", url: "https://co-define.example", snippet: "" };
      const filler = (n: number): SearchHit[] =>
        Array.from({ length: n }, (_, i) => ({ title: `Other ${i}`, url: `https://other.test/${i}`, snippet: "" }));
      if (query === "alpha keyword") {
        if (rankMode === "absent") return filler(10);
        return rankMode === "high" ? [ours, ...filler(9)] : [...filler(6), ours, ...filler(3)];
      }
      return filler(10);
    },
  };

  const r1 = await trackRanks(SLUG, cfg, rankDeps);
  check("rank recorded", r1.find((r) => r.keyword === "alpha keyword")?.position === 7);
  check("first check has no delta", r1.find((r) => r.keyword === "alpha keyword")?.delta === null);
  check("first check never claims an entrance", r1.find((r) => r.keyword === "alpha keyword")?.entered === false);

  rankMode = "high";
  const r2 = await trackRanks(SLUG, cfg, rankDeps);
  check("improvement is a positive delta", r2.find((r) => r.keyword === "alpha keyword")?.delta === 6);

  rankMode = "absent";
  const r3 = await trackRanks(SLUG, cfg, rankDeps);
  check("dropping out is flagged", r3.find((r) => r.keyword === "alpha keyword")?.left === true);

  const stored = await db.select().from(rankChecks).where(eq(rankChecks.tenantSlug, SLUG));
  check("every check is kept for history", stored.length === 9, `got ${stored.length}`);
  check("top results are stored", JSON.parse(stored[0]!.resultsJson ?? "[]").length === 10);

  // Burmese keyword set: tracked alongside the English one, own row, own history.
  const myRow = r3.find((r) => r.keyword === "မြန်မာစာအုပ်");
  check("Burmese keyword row tracked", myRow !== undefined, JSON.stringify(r3.map((r) => r.keyword)));
  check("Burmese keyword has no position in the fixture", myRow?.position === null);
  const storedMy = stored.filter((r) => r.keyword === "မြန်မာစာအုပ်");
  check("Burmese checks stored separately", storedMy.length === 3, `got ${storedMy.length}`);
  const trackedAll = trackedKeywords(cfg);
  check(
    "both keyword sets tracked, English first",
    trackedAll.length === 3 && trackedAll[0] === "alpha keyword" && trackedAll[2] === "မြန်မာစာအုပ်"
  );

  // ── failure transition alerts ──────────────────────────────────────────
  await resetTenant();
  const notifications: string[] = [];
  const failing: SchedulerDeps = {
    notify: async (t) => {
      notifications.push(t);
    },
    runDigest: async () => "unused",
    intel: { competitors: { fetchPage: async () => { throw new Error("HTTP 500"); } } },
  };

  await runTask(SLUG, cfg, "competitors", failing);
  check("entering failure notifies once", notifications.length === 1 && notifications[0]?.includes("failing"));
  await runTask(SLUG, cfg, "competitors", failing);
  await runTask(SLUG, cfg, "competitors", failing);
  check("staying failed does not spam", notifications.length === 1, `got ${notifications.length}`);

  // ── full sweep ─────────────────────────────────────────────────────────
  await resetTenant();
  notifications.length = 0;
  const digests: string[] = [];

  const sweep: SchedulerDeps = {
    notify: async (t) => {
      notifications.push(t);
    },
    runDigest: async (_slug, prompt) => {
      digests.push(prompt);
      return "jobfeed01";
    },
    loadConfig: () => cfg,
    tenants: [SLUG],
    intel: { competitors: compDeps, ranks: rankDeps },
  };

  // Establish history first — an alert needs something to compare against.
  page = ["Hero headline", "Pricing: from $5k"];
  rankMode = "low";
  await watchCompetitors(SLUG, cfg, compDeps);
  await trackRanks(SLUG, cfg, rankDeps);

  // Now move both, and let the scheduler notice.
  page = ["Hero headline", "Pricing: from $7k", "New: enterprise tier"];
  rankMode = "high";

  const base = Date.now();
  const ran1 = await runDue(sweep, base);
  check("sweep runs all three tasks", ran1 === 3, `ran ${ran1}`);
  check("digest queued as a research job", digests.length === 1 && digests[0]!.includes("market digest"));
  check("rank movement alerted", notifications.some((n) => n.includes("Rank movement")));
  check("competitor change alerted", notifications.some((n) => n.includes("Competitor change")));
  check("rank alert names the keyword", notifications.some((n) => n.includes("alpha keyword")));

  const ran2 = await runDue(sweep, base + 60_000);
  check("immediately after a sweep nothing is due", ran2 === 0, `ran ${ran2}`);

  const before = notifications.length;
  const ran3 = await runDue(sweep, base + 25 * 3_600_000);
  check("25h later everything is due again", ran3 === 3, `ran ${ran3}`);
  if (notifications.length !== before) {
    console.log("   unexpected:", JSON.stringify(notifications.slice(before)));
  }
  check("a quiet sweep sends nothing", notifications.length === before, `+${notifications.length - before}`);

  const runs = await db.select().from(intelRuns).where(eq(intelRuns.tenantSlug, SLUG));
  check("runs are recorded for the dashboard", runs.length === 6 && runs.every((r) => r.status === "ok"), `got ${runs.length}`);

  // ── overlap guard ──────────────────────────────────────────────────────
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const slow: SchedulerDeps = {
    ...sweep,
    intel: {
      competitors: {
        fetchPage: async () => {
          await gate;
          return [...page];
        },
      },
      ranks: rankDeps,
    },
  };
  const firstSweep = runDue(slow, base + 50 * 3_600_000);
  await new Promise((r) => setTimeout(r, 20));
  const overlapping = await runDue(slow, base + 50 * 3_600_000);
  check("a sweep already running refuses a second one", overlapping === 0, `ran ${overlapping}`);
  release();
  const finished = await firstSweep;
  check("the first sweep still completes", finished === 3, `ran ${finished}`);

  // ── alert formatting ───────────────────────────────────────────────────
  const compAlert = formatCompetitorAlert([
    { name: "Rival Co", url: "https://rival.test/", status: "ok", changed: true, firstSeen: false, summary: "new pricing page", textLength: 100 },
  ]);
  check("competitor alert is readable", compAlert.includes("Rival Co") && compAlert.includes("new pricing page"));

  const rankAlert = formatRankAlert([
    { keyword: "alpha keyword", position: 2, previous: 9, delta: 7, entered: false, left: false, top: [] },
    { keyword: "beta keyword", position: null, previous: 5, delta: null, entered: false, left: true, top: [] },
  ]);
  check("rank alert shows direction", rankAlert.includes("▲ 7") && rankAlert.includes("left the top 10"));

  // ── dashboard escaping ─────────────────────────────────────────────────
  const htmlOut = intelPage([
    {
      tenantSlug: SLUG,
      site: "https://co-define.example",
      scheduleNote: "competitors every 24h",
      ranks: [
        {
          keyword: '<script>alert("kw")</script>',
          position: 3,
          previous: 8,
          delta: 5,
          entered: false,
          left: false,
          checkedAt: Date.now(),
          top: [{ title: "Rival", url: "https://rival.test/" }],
        },
      ],
      competitors: [
        {
          name: "<img src=x onerror=alert(1)>",
          url: "https://rival.test/",
          status: "error",
          summary: null,
          error: "HTTP 500",
          textLength: 0,
          createdAt: Date.now(),
        },
      ],
      changes: [{ name: "Rival Co", summary: "pricing rewritten", createdAt: Date.now() }],
      runs: [{ kind: "ranks", status: "ok", detail: "2 keywords", alerts: 1, error: null, startedAt: Date.now() }],
    },
  ]);
  check("intel page escapes model/config output", !htmlOut.includes("<script>alert") && !htmlOut.includes("<img src=x"));
  check("intel page shows the keyword", htmlOut.includes("&lt;script&gt;"));
  check("intel page renders rank movement", htmlOut.includes("▲ 5"));

  const empty = intelPage([]);
  check("no monitored tenant → instructions, not a crash", empty.includes("intelligence.yaml"));

  console.log(`\n🧠 TIER A TEST ${failed === 0 ? "PASSED" : "FAILED"} — ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error("intel test crashed:", err);
  process.exit(1);
});
