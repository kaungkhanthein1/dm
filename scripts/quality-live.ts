/**
 * Live quality check against the REAL LLM (uses .env credentials).
 * No DB writes: runs research → content directly and prints what the
 * user would actually receive, so copy quality can be judged by eye.
 *
 * Run: npx tsx scripts/quality-live.ts ["topic"]
 */
import { loadTenant } from "../src/tenants/loader.js";
import { runResearch } from "../src/research/pipeline.js";
import { runCreate } from "../src/content/copywriter.js";
import { scoreSubstance } from "../src/content/substance.js";

const topic = process.argv[2] ?? "QR ordering for cafes";
const tenant = loadTenant("co-define");

const t0 = Date.now();
console.log(`\n🔎 researching: ${topic}`);
const brief = await runResearch(topic, tenant);
console.log(`   ${brief.communities.length} communities · ${brief.painPoints.length} pain points`);
console.log(
  `   sources from live search: ${brief.sources.length}` +
    (brief.sources.length ? "" : "  ← NO LIVE HITS (model knowledge only)")
);
for (const s of brief.sources.slice(0, 6)) console.log(`     · ${s.title} — ${s.url}`);

console.log(`✍️  creating content (draft → repair → editor, only as needed)…`);
const pkg = await runCreate(`LinkedIn post about ${topic}`, tenant, brief, {
  source: "linked",
});
const secs = ((Date.now() - t0) / 1000).toFixed(1);

console.log(`\n${"═".repeat(72)}`);
console.log(`service: ${pkg.serviceSlug}   (${secs}s)`);
console.log(
  `scores — SEO ${pkg.scores.seo} · AEO ${pkg.scores.aeo} · GEO ${pkg.scores.geo} · SUBSTANCE ${pkg.scores.substance} · overall ${pkg.scores.total}`
);
console.log(
  `quality — grounded: ${pkg.quality.grounded} · repaired: ${pkg.quality.repaired} · editor: ${pkg.quality.editorApplied}`
);
console.log(`spec failures: ${pkg.quality.specFailures.length ? pkg.quality.specFailures.join(" | ") : "none"}`);
console.log(`substance issues: ${pkg.quality.substanceIssues.length ? pkg.quality.substanceIssues.join(" | ") : "none"}`);

for (const c of pkg.channels) {
  const sub = scoreSubstance(c.caption, tenant, "caption");
  console.log(
    `\n── ${c.channel.toUpperCase()} (${c.caption.length}/${c.charLimit} chars, substance ${sub.score}) ${"─".repeat(20)}`
  );
  console.log(c.caption);
}

console.log(`\n── WEB BODY (${pkg.webSnippet.body.split(/\s+/).length} words) ${"─".repeat(40)}`);
console.log(pkg.webSnippet.title);
console.log(pkg.webSnippet.metaDescription);
console.log(pkg.webSnippet.headings.map((h) => `  ## ${h}`).join("\n"));
console.log(pkg.webSnippet.body.slice(0, 600) + "…");

console.log(`\n── AEO ANSWER ${"─".repeat(50)}`);
console.log(`Q: ${pkg.aeoReport.answerBlock.question}`);
console.log(pkg.aeoReport.answerBlock.answer);

console.log(`\n── TARGET COMMUNITIES (from brief only) ${"─".repeat(30)}`);
for (const c of pkg.targetCommunities) console.log(`  • ${c.name} (${c.platform}) — ${c.why}`);

console.log(`\n${"═".repeat(72)}\n`);
