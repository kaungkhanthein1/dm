/**
 * Phase 1 smoke test — verifies everything that doesn't need live
 * LLM/Telegram credentials:
 *   1. tenant YAML loads + validates
 *   2. DB bootstrap + job CRUD
 *   3. deterministic SEO/AEO/GEO scorers
 *   4. message formatting + 4096 splitting
 *   5. job state machine (research path mocked)
 *
 * Run: npx tsx scripts/smoke.ts
 */
import "./smoke-env.js"; // must be first: injects dummy env before config loads
import { strict as assert } from "node:assert";

const results: string[] = [];
function ok(step: string, detail = ""): void {
  results.push(`✅ ${step}${detail ? ` — ${detail}` : ""}`);
}

// ── 1. Tenants ─────────────────────────────────────────────────────────
import { listTenants, loadTenant, defaultTenantSlug } from "../src/tenants/loader.js";
import { env } from "../src/config.js";

const slugs = listTenants();
assert.deepEqual(slugs, ["audiobooks", "co-define"], "expected both workspaces on disk");
const tenant = loadTenant("co-define");
assert.equal(tenant.brand.slug, "co-define");
assert.equal(tenant.kind, "company");
assert.equal(tenant.brand.visual.colors.primary, "#4ADE80");
assert.equal(tenant.brand.visual.colors.bg, "#0E1512");
assert.equal(tenant.services.length, 4);
assert.equal(tenant.caseStudies.length, 3);
assert.ok(tenant.seoAeo.buyerQuestions.length >= 5);
assert.ok(tenant.sources.tiers.length > 0, "co-define has a source policy");
assert.ok(tenant.topics.length > 0, "co-define has standing topics");
assert.equal(defaultTenantSlug(), "co-define", "default stays the company workspace");
ok("tenant YAML", `4 services, ${tenant.caseStudies.length} case studies, ${tenant.seoAeo.buyerQuestions.length} Q&A`);

// Channel workspace: loads with no offerings, Burmese config intact.
const channel = loadTenant("audiobooks");
assert.equal(channel.kind, "channel");
assert.equal(channel.services.length, 0, "channel has no offerings");
assert.equal(channel.caseStudies.length, 0, "channel has no case studies");
assert.equal(channel.channel?.language, "my");
assert.equal(channel.channel?.rights.defaultStatus, "unknown");
assert.ok(channel.topics.length > 0, "channel has standing topics");
assert.ok(channel.sources.tiers.length > 0, "channel has a source policy");
ok("channel workspace", `kind=channel, language=my, ${channel.topics.length} standing topics`);

// Invalid tenant must fail loudly
import { tenantSchema } from "../src/tenants/schemas.js";
const bad = tenantSchema.safeParse({ brand: {}, services: {}, caseStudies: {}, seoAeo: {} });
assert.equal(bad.success, false);
ok("schema rejects invalid tenant config", `${bad.success ? "?" : bad.error.issues.length} issues caught`);

// ── 2. Database ────────────────────────────────────────────────────────
import { syncTenants, createJob, getJob, recentJobs } from "../src/jobs/runner.js";
import { initDb } from "../src/db/client.js";

initDb();
syncTenants();
const researchJob = createJob("co-define", "research", "custom POS for cafes");
const createJobId = createJob("co-define", "create", "LinkedIn post about Mingalar Menu");
assert.equal(getJob(researchJob)?.status, "queued");
assert.equal(getJob(researchJob)?.type, "research");
assert.ok(recentJobs(10).length >= 2);
ok("sqlite job store", `jobs: ${researchJob}, ${createJobId}`);

// ── 3. Scorers ─────────────────────────────────────────────────────────
import { scoreSocial, scoreWebSnippet } from "../src/content/seo.js";
import { scoreAeo } from "../src/content/aeo.js";
import { scoreGeo, buildJsonLd, jsonLdScript } from "../src/content/geo.js";

const goodCaption = `Most cafes replace paper menus with QR ordering in under a week.

At Co-define we built Mingalar Menu on Next.js + PostgreSQL — scan, browse, order, all from one dashboard.

Drop a comment if your menu still lives on paper — I'll send you the build breakdown.`;
const social = scoreSocial(goodCaption, tenant);
assert.ok(social.score >= 60, `good caption scored ${social.score}/100 (expected ≥60)`);

const weakCaption = "We are the world-class best agency. Synergy solutions!!";
const weak = scoreSocial(weakCaption, tenant);
assert.ok(weak.score < social.score, "weak caption must score lower than strong caption");
ok("social SEO scorer", `strong ${social.score}/100 vs weak ${weak.score}/100`);

// ── 2b. Substance scorer (vague-but-form-perfect copy) ────────────────
import { scoreSubstance, SUBSTANCE_PASS_SCORE } from "../src/content/substance.js";
import { validateSpecs } from "../src/content/specs.js";
import type { ResearchBrief } from "../src/research/pipeline.js";

const fakeBrief: ResearchBrief = {
  topic: "custom POS for cafes",
  objective: "Test objective",
  painPoints: ["p1", "p2"],
  trendingAngles: ["a1"],
  keywordClusters: [{ cluster: "pos", keywords: ["pos system", "qr ordering"] }],
  communities: [{ name: "r/restaurateur", platform: "Reddit", url: "https://reddit.com/r/restaurateur", why: "owners" }],
  outreachAngles: ["share a build breakdown"],
  contentIdeas: ["case study post"],
  sources: [{ title: "src", url: "https://co-define.vercel.app" }],
  findings: [],
  references: [],
};

// Form-perfect but says nothing: has hook, CTA, line breaks, a digit.
const vagueCaption = `In today's fast-paced world, running a cafe is harder than ever.

Our team empowers operators to unlock their potential and take their business to the next level with seamless solutions.

Reach out to learn more about what we can do for you.`;
const vagueSub = scoreSubstance(vagueCaption, tenant, "caption");
assert.ok(
  vagueSub.score < SUBSTANCE_PASS_SCORE,
  `vague caption scored ${vagueSub.score}/100 — must be below pass score ${SUBSTANCE_PASS_SCORE}`
);
assert.ok(vagueSub.issues.length >= 2, `expected ≥2 substance issues, got ${vagueSub.issues.length}: ${vagueSub.issues.join(" | ")}`);
assert.ok(
  vagueSub.issues.some((i) => /filler|clichéd|corporate/i.test(i)),
  `expected a filler/opening issue, got: ${vagueSub.issues.join(" | ")}`
);

const goodSub = scoreSubstance(goodCaption, tenant, "caption");
assert.ok(
  goodSub.score >= SUBSTANCE_PASS_SCORE,
  `good caption substance ${goodSub.score}/100 (issues: ${goodSub.issues.join(" | ") || "none"})`
);

// Boilerplate splice: a claimable fact as its own line = soup.
const splicedCaption = `Most cafes still lose orders to paper menus.

Co-define is a full-stack software & product agency.

Comment POS and I'll send the breakdown.`;
const spliceSub = scoreSubstance(splicedCaption, tenant, "caption");
assert.ok(
  spliceSub.issues.some((i) => /boilerplate/i.test(i)),
  `expected a boilerplate-splice issue, got: ${spliceSub.issues.join(" | ") || "none"}`
);
ok(
  "substance scorer",
  `vague ${vagueSub.score} · good ${goodSub.score} · splice caught — pass score ${SUBSTANCE_PASS_SCORE}`
);

// Body: a claimable fact is fine, a fact standing alone as its own sentence is soup.
const wovenBody =
  "Cafe owners scan a QR code at the counter before they ever talk to a barista.\n\n" +
  "Co-define is a full-stack software & product agency that shipped Mingalar Menu on Next.js, so we know the integration work first-hand.\n\n" +
  "Every phase is scoped fixed before anyone writes code — 2 weeks each: https://co-define.vercel.app";
const dumpBody =
  "Cafe owners scan a QR code at the counter before they ever talk to a barista.\n\n" +
  "Co-define is a full-stack software & product agency.\n\n" +
  "Every phase is scoped fixed before anyone writes code: https://co-define.vercel.app";
const wovenSub = scoreSubstance(wovenBody, tenant, "body");
const dumpSub = scoreSubstance(dumpBody, tenant, "body");
assert.ok(
  dumpSub.issues.some((i) => /naked fact/i.test(i)),
  `expected a naked-fact issue, got: ${dumpSub.issues.join(" | ") || "none"}`
);
assert.ok(
  !wovenSub.issues.some((i) => /naked fact/i.test(i)),
  `a fact with context must pass, got: ${wovenSub.issues.join(" | ")}`
);
assert.ok(
  dumpSub.score < wovenSub.score,
  `naked fact ${dumpSub.score} must score below woven fact ${wovenSub.score}`
);
ok(
  "body fact grounding",
  `naked ${dumpSub.score} vs woven ${wovenSub.score}`
);

// ── 2c. Hard-spec validator ───────────────────────────────────────────
const snippet = {
  title: "Custom POS System Development for Cafes | Co-define",
  metaDescription:
    "Co-define builds custom POS and QR ordering systems for cafes — fixed-scope phases, PostgreSQL-backed, live in weeks. See our POS portfolio.",
  headings: [
    "Why cafes outgrow off-the-shelf POS",
    "How a custom POS gets built in phases",
    "QR ordering integrated with payments",
    "What Co-define ships",
  ],
  body: `A custom POS system for a cafe starts with ordering and payments, then grows into inventory and reporting.\n\nCo-define built Mingalar Menu on Next.js with PostgreSQL, deployed with Docker: https://co-define.vercel.app\n\nEvery phase is scoped fixed — you know the timeline before we start.`,
};

const specBad = {
  serviceSlug: "pos-saas-solutions",
  channelVariants: [
    { channel: "linkedin" as const, caption: "One single paragraph with no breaks and no next step at all." },
  ],
  shortFormScript: "no hook no cta",
  webSnippet: {
    title: "Too short",
    metaDescription: "way under seventy chars",
    headings: ["one heading only"],
    body: "Only a handful of words here.",
  },
  answerBlock: { question: "Is this a question", answer: "Too short." },
  targetCommunities: [{ name: "Invented Group", platform: "Slack", why: "not in brief" }],
};
const specFails = validateSpecs(specBad as never, tenant, fakeBrief);
assert.ok(specFails.length >= 8, `expected ≥8 spec failures, got ${specFails.length}: ${specFails.map((f) => f.field).join(", ")}`);
assert.ok(
  specFails.some((f) => /400–1200/.test(f.problem)),
  "must catch the undersized body"
);
assert.ok(
  specFails.some((f) => /not in the research brief/.test(f.problem)),
  "must catch invented communities"
);
const LONG_BODY = Array.from(
  { length: 6 },
  () =>
    "Coffee shops usually replace paper menus with QR ordering in under a week. Co-define built Mingalar Menu on Next.js and PostgreSQL, deployed with Docker, so staging matches production exactly. Phase one covers scanning, browsing and checkout. Phase two adds the order dashboard with live tickets, refunds and a daily sales rollup. Phase three brings inventory counts, supplier reports and a CSV export your accountant already opens. Every phase is scoped fixed, so the price and the timeline are agreed before anyone writes code: https://co-define.vercel.app"
).join("\n\n");

const GOOD_ANSWER =
  "A custom POS for a cafe usually lands in the low five figures for a focused MVP. Co-define scopes it in fixed phases — ordering, payments, reporting — so you start with what your shop needs now and add modules later. Our Mingalar Menu project shipped QR ordering, live menu management and an order dashboard on Next.js and PostgreSQL, and that same phased approach applies to any cafe build.";

const specGood = {
  serviceSlug: "pos-saas-solutions",
  channelVariants: ["linkedin", "facebook", "x", "threads"].map((channel) => ({
    channel: channel as "linkedin",
    caption: "Paper menus cost you orders every lunch rush.\n\nWe rebuilt Mingalar Menu on Next.js so QR orders land in one dashboard.\n\nComment POS for the phased build breakdown.",
  })),
  shortFormScript: "[visual: counter] Hook: your menu. CTA: comment POS.",
  webSnippet: {
    title: snippet.title,
    metaDescription: snippet.metaDescription,
    headings: snippet.headings,
    body: LONG_BODY,
  },
  answerBlock: { question: "How much does a custom POS cost for a cafe?", answer: GOOD_ANSWER },
  targetCommunities: fakeBrief.communities,
};
const specGoodFails = validateSpecs(specGood as never, tenant, fakeBrief);
assert.deepEqual(specGoodFails, [], `clean package must pass: ${specGoodFails.map((f) => `${f.field}: ${f.problem}`).join("; ")}`);
ok("hard-spec validator", `${specFails.length} failures caught on bad input, 0 on clean input`);

const seo = scoreWebSnippet(snippet, tenant);
assert.ok(seo.score >= 60, `web snippet scored ${seo.score}/100`);
ok("web SEO scorer", `${seo.score}/${seo.maxScore}`);

const aeo = scoreAeo(
  {
    question: "How much does it cost to build a custom POS system for a cafe?",
    answer:
      "A custom POS for a cafe usually lands in the low five figures for a focused MVP. Co-define scopes it in fixed phases — ordering, payments, reporting — so you start with what your shop needs now and add modules as you grow. Our Mingalar Menu project shipped QR ordering, live menu management and an order dashboard on Next.js and PostgreSQL, and the same phased approach applies to any cafe build.",
  },
  tenant
);
assert.ok(aeo.score >= 60, `answer block scored ${aeo.score}/100`);
ok("AEO answer scorer", `${aeo.score}/${aeo.maxScore}`);

const geo = scoreGeo({ text: goodCaption + "\n" + snippet.body, hasJsonLd: true }, tenant, tenant.services[1]);
assert.ok(geo.score >= 60, `geo scored ${geo.score}/100`);
const jsonLd = buildJsonLd(tenant, tenant.services[1]);
assert.equal(jsonLd["@context"], "https://schema.org");
const graph = jsonLd["@graph"] as Array<{ "@type": string }>;
assert.ok(graph.some((n) => n["@type"] === "Service"));
assert.ok(graph.some((n) => n["@type"] === "FAQPage"));
assert.ok(graph.some((n) => n["@type"] === "CreativeWork"));
assert.ok(jsonLdScript(jsonLd).startsWith('<script type="application/ld+json">'));
ok("GEO scorer + JSON-LD", `${geo.score}/${geo.maxScore}, ${graph.length} schema nodes`);

// ── 4. Formatting ──────────────────────────────────────────────────────
import {
  splitMessage,
  formatStatus,
  formatResearch,
  formatContent,
  formatJsonLd,
  scoreLine,
  qualityLine,
} from "../src/telegram/format.js";

const researchText = formatResearch(fakeBrief, researchJob);
assert.ok(researchText.includes("HIGH-SIGNAL COMMUNITIES"));
assert.ok(researchText.length < 4096);

const fakePkg = {
  serviceSlug: "pos-saas-solutions",
  channels: [
    { channel: "linkedin" as const, caption: goodCaption, charLimit: 3000, withinLimit: true, report: social },
    { channel: "x" as const, caption: "Short one.", charLimit: 280, withinLimit: true, report: social },
  ],
  shortFormScript: "[visual: dashboard] Hook… CTA",
  webSnippet: snippet,
  aeoReport: aeo,
  seoReport: seo,
  geoReport: geo,
  jsonLd,
  targetCommunities: fakeBrief.communities,
  substanceReport: { score: 85, maxScore: 100, checks: [], issues: [] },
  quality: {
    grounded: true,
    repaired: false,
    editorApplied: false,
    specFailures: [],
    substanceIssues: [],
  },
  grounding: { source: "linked" as const, topic: "custom POS for cafes" },
  scores: { seo: seo.score, aeo: aeo.score, geo: geo.score, substance: 85, total: 70 },
};
const contentText = formatContent(fakePkg as never, createJobId, "LinkedIn post about Mingalar Menu");
assert.ok(contentText.includes("TARGET COMMUNITIES"));
assert.ok(contentText.includes("CHECKLISTS"));
const jsonLdText = formatJsonLd(fakePkg as never);
assert.ok(jsonLdText.includes('"@graph"'));

// Packages stored before the quality layer must still render (no crash).
const legacyPkg = {
  ...fakePkg,
  quality: undefined,
  grounding: undefined,
  scores: { seo: seo.score, aeo: aeo.score, geo: geo.score, total: 70 },
} as never;
const legacyText = formatContent(legacyPkg, createJobId, "old job from phase 1");
assert.ok(
  legacyText.includes("SUBSTANCE n/a"),
  `legacy package must show n/a substance:\n${legacyText.slice(0, 400)}`
);
assert.ok(legacyText.includes("no research brief"));
assert.ok(scoreLine(legacyPkg).includes("overall 70/100"));
assert.ok(!scoreLine(legacyPkg).includes("substance"), "legacy score line omits substance");
assert.ok(qualityLine(legacyPkg).includes("legacy"));
ok("legacy package rendering", "old jobs without quality/grounding still format");

// ── Design headline clamping (no half-sentences on slides) ─────────────
import { buildSlideContent } from "../src/render/design.js";
const longHookPkg = {
  ...fakePkg,
  channels: fakePkg.channels.map((c) => ({
    ...c,
    caption:
      "Your 2015-era interface is likely scaring off enterprise-level leads who expect a modern product.\n\nWe fix that in Figma.\n\nComment SYSTEM to see our workflow.",
  })),
};
const slides = buildSlideContent(longHookPkg as never, tenant);
assert.ok(
  slides.headline.split(" ").length <= 12,
  `headline must be ≤12 words, got: ${slides.headline}`
);
assert.ok(
  !/\b(a|an|the|of|to|in|on|for|and|or|who|that|which|is|are|with|from|expect)\s*…$/i.test(
    slides.headline
  ),
  `headline must not end on a dangling word: "${slides.headline}"`
);
assert.ok(
  !slides.headline.endsWith("—…") && !/\s…$/.test(slides.headline),
  `headline must not end on a dangling dash: "${slides.headline}"`
);
ok("design headline clamp", `"${slides.headline}"`);

// ── Free-text intent routing (deterministic fast paths) ────────────────
import { looksLikeBrief, CHAT_FALLBACK } from "../src/telegram/intent.js";
assert.equal(looksLikeBrief("LinkedIn post about QR ordering for cafes"), true);
assert.equal(looksLikeBrief("carousel for our POS launch"), true);
assert.equal(looksLikeBrief("make it --research 0cdc8afd"), true);
assert.equal(looksLikeBrief("write something about our POS work for cafes"), true);
assert.equal(looksLikeBrief("hi, how do you think about your current situation"), false);
assert.equal(looksLikeBrief("it's okay, just reply short"), false);
assert.ok(CHAT_FALLBACK.includes("/create"), "chat fallback must point at /create");
ok(
  "intent fast paths",
  "brief-shaped text → create, chitchat → chat, no model call needed"
);

// Long-message splitting
const long = Array.from({ length: 400 }, (_, i) => `Line ${i} of a very long generated message.`).join("\n");
const chunks = splitMessage(long);
assert.ok(chunks.length > 1);
assert.ok(chunks.every((c) => c.length <= 4096 - 200));
assert.equal(
  chunks.join("").replace(/\s+/g, ""),
  long.replace(/\s+/g, ""),
  "splitting must not lose content"
);
ok("telegram formatters", `${chunks.length} chunks from a ${long.length}-char message`);

const statusText = formatStatus(
  recentJobs(12).map((j) => ({
    id: j.id,
    type: j.type,
    status: j.status,
    prompt: j.prompt,
    createdAt: j.createdAt,
    error: j.error,
  }))
);
assert.ok(statusText.includes(researchJob));
ok("status formatter");

// ── Phase C: month-to-date cost + the once-a-month budget cap ───────────
{
  const cost = await import("../src/cost/usage.js");
  const { db: cdb } = await import("../src/db/client.js");
  const { llmUsage, budgetAlerts } = await import("../src/db/schema.js");

  // Pure maths first — no DB, no env.
  assert.equal(cost.costUsd(1_000_000, 500_000, 10, 20), 20, "1M in at $10 + 0.5M out at $20 = $20");
  assert.equal(cost.costUsd(1_000_000, 0, 0, 20), 0, "unset prices → 0, never a guess");
  assert.equal(cost.monthKey(new Date(Date.UTC(2026, 11, 31))), "2026-12", "UTC month key");
  assert.equal(
    cost.monthStart(new Date(Date.UTC(2026, 11, 24, 15))).toISOString(),
    "2026-12-01T00:00:00.000Z",
    "month start"
  );

  // The ledger: what a recorded call does to month-to-date.
  await cdb.delete(llmUsage);
  await cdb.delete(budgetAlerts);
  cost.recordUsage({ model: "m", promptTokens: 2_000_000, completionTokens: 1_000_000 });
  const spend = cost.monthToDate();
  assert.equal(spend.promptTokens, 2_000_000, "prompt tokens summed");
  assert.equal(spend.completionTokens, 1_000_000, "completion tokens summed");
  assert.equal(spend.calls, 1, "one call counted");
  assert.ok(spend.priced, "smoke-env sets prices, so USD is reported");
  // smoke-env prices: $100/M in, $200/M out → 2M×$100 + 1M×$200 = $400.
  assert.equal(Number(spend.usd.toFixed(2)), 400, "$100/M in + $200/M out = $400");

  // The cap: claimed exactly once, released when the send fails.
  assert.ok(env.MONTHLY_BUDGET_USD > 0, "smoke-env sets a 1-cent cap");
  const first = cost.claimBudgetAlert();
  assert.ok(first && first.message.includes("MONTHLY BUDGET REACHED"), "first crossing claims");
  assert.equal(cost.claimBudgetAlert(), null, "second claim in the same month → null");
  assert.ok(cost.budgetState().alertedThisMonth, "state reports the alert");
  cost.releaseBudgetAlert();
  assert.ok(cost.claimBudgetAlert(), "a released month can claim again");

  // Delivery: no notifier → no claim (or the alert would be marked sent
  // without reaching anyone); a failing notifier → released for retry.
  await cdb.delete(budgetAlerts);
  await cost.maybeAlertBudget();
  assert.equal(
    cdb.select().from(budgetAlerts).all().length,
    0,
    "no notifier → month not claimed"
  );
  let sent = 0;
  cost.setBudgetNotifier(() => {
    sent += 1;
  });
  await cost.maybeAlertBudget();
  await cost.maybeAlertBudget();
  assert.equal(sent, 1, "notifier fires exactly once per month");
  cost.setBudgetNotifier(() => {
    throw new Error("telegram down");
  });
  cost.releaseBudgetAlert();
  await cost.maybeAlertBudget();
  assert.equal(
    cdb.select().from(budgetAlerts).all().length,
    0,
    "a failed send is un-claimed so the next call retries"
  );
  cost.setBudgetNotifier(() => {
    sent += 1;
  });
  await cost.maybeAlertBudget();
  assert.equal(sent, 2, "retried after the failure");
  await cdb.delete(llmUsage);
  await cdb.delete(budgetAlerts);
  ok("cost + budget", "pure maths, month-to-date sum, cap claimed once, failed send retried");
}

// ── Bot module boot (catches broken imports / handler wiring) ──────────
const botMod = await import("../src/telegram/bot.js");
assert.equal(typeof botMod.createBot, "function", "createBot must be exported");
ok("telegram bot module", "loads with intent router, /jsonld and approval handlers");

// ── HELP ↔ registered commands (Phase A4 drift guard) ─────────────────
// Every command the bot registers must be documented in /help, and every
// command /help promises must exist — a test per fix, so the two can never
// drift apart again.
botMod.createBot();
const registered = botMod.registeredCommandNames();
const helpCommands = [
  ...new Set(
    botMod.HELP.split("\n")
      .map((l) => l.trim().match(/^\/([a-z]+)/)?.[1])
      .filter((c): c is string => Boolean(c))
  ),
].sort();
assert.deepEqual(
  registered,
  helpCommands,
  `HELP lists [${helpCommands.join(", ")}] but the bot registers [${registered.join(", ")}]`
);
for (const required of ["dossier", "scout", "episode", "reviewed", "research", "create"]) {
  assert.ok(registered.includes(required), `command /${required} must exist`);
}
ok("telegram commands", `${registered.length} registered, all documented in /help`);

// ── Summary ────────────────────────────────────────────────────────────
console.log("\n" + results.join("\n"));
console.log("\n🔥 SMOKE TEST PASSED — Phase 1 core is wired. (LLM + Telegram paths need .env keys.)");
