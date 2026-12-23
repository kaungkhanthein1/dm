/**
 * Live Tier A check: runs the competitor watch and rank tracking against the
 * real sites and the real search provider, without waiting for the schedule.
 * Uses the real local database (not a test one) so history accumulates here
 * the same way it will on the server. The digest is not run here — it costs a
 * full research job and the scheduler delivers it anyway.
 *
 * Usage: npm run intel:check
 */
import { initDb, db } from "../src/db/client.js";
import { tenants } from "../src/db/schema.js";
import { loadIntelligence, trackedKeywords } from "../src/intel/config.js";
import { watchCompetitors } from "../src/intel/competitors.js";
import { trackRanks } from "../src/intel/ranks.js";
import { searchEnabled } from "../src/research/search.js";

async function main(): Promise<void> {
  const slug = process.argv[2] ?? "co-define";
  const cfg = loadIntelligence(slug);
  if (!cfg) {
    console.log(`No active intelligence config for "${slug}".`);
    return;
  }

  initDb();
  db.insert(tenants)
    .values({ slug, name: slug, configPath: `tenants/${slug}`, createdAt: new Date() })
    .onConflictDoNothing()
    .run();

  console.log(`\n👁  Competitor watch — ${cfg.competitors.length} site(s)\n`);
  const watch = await watchCompetitors(slug, cfg);
  for (const w of watch) {
    const mark = w.status === "error" ? "❌" : w.firstSeen ? "🆕" : w.changed ? "🔔" : "  ";
    console.log(
      `${mark} ${w.name.padEnd(18)} ${w.status === "error" ? w.error : `${w.textLength} chars`}` +
        (w.summary ? `\n      ${w.summary}` : "")
    );
  }

  if (!searchEnabled()) {
    console.log("\n(no search provider configured — skipping ranks)");
    return;
  }

  console.log(
    `\n📈 Rank tracking — ${trackedKeywords(cfg).length} keyword(s) for ${cfg.site}\n`
  );
  const ranks = await trackRanks(slug, cfg);
  for (const r of ranks) {
    const pos = r.position === null ? "not in top 10" : `#${r.position}`;
    const move = r.entered
      ? "🆕 entered"
      : r.left
        ? "🔻 left"
        : r.delta === null
          ? ""
          : r.delta > 0
            ? ` ▲${r.delta}`
            : ` ▼${Math.abs(r.delta)}`;
    console.log(`  ${pos.padEnd(14)}${move.padEnd(10)} ${r.keyword}`);
  }
  console.log("");
}

main().catch((err) => {
  console.error("intel:check failed:", err);
  process.exit(1);
});
