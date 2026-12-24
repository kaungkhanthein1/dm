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
for (const required of [
  "dossier",
  "scout",
  "episode",
  "shortlist",
  "stage",
  "reviewed",
  "check",
  "uncheck",
  "research",
  "create",
]) {
  assert.ok(registered.includes(required), `command /${required} must exist`);
}
ok("telegram commands", `${registered.length} registered, all documented in /help`);

// ── Book Shelf (Phase D) ───────────────────────────────────────────────
import {
  shelveBook,
  shelveReport,
  findBook,
  findByTitle,
  advanceStage,
  setStage,
  shortlistFromReport,
  shelfBooks,
  nextStep,
} from "../src/channel/shelf.js";
import type { ScoutBook, ScoutReport } from "../src/channel/scout.js";
import { db as smokeDb } from "../src/db/client.js";
import { books as booksTable } from "../src/db/schema.js";
import { eq as smokeEq } from "drizzle-orm";

const freshDate = new Date("2026-12-20T00:00:00Z");
const nowDate = new Date("2026-12-24T00:00:00Z");
const staleDate = new Date("2025-01-01T00:00:00Z");
const channelRights = channel.channel ?? { rights: { staleAfterDays: 90 } };

const pdBook: ScoutBook = {
  rank: 1,
  title: "River Tale",
  author: "Author One",
  summary: "A classic river story.",
  whyFit: "strong classic",
  scores: { storyStrength: 9, burmeseFit: 9, existingBurmeseEdition: 8 },
  compositeScore: 8.7,
  rights: {
    status: "public_domain",
    jurisdiction: "Myanmar",
    authorDeathYear: 1920,
    textProvenance: { kind: "original", detail: "1915 print" },
    translationStatus: "unknown",
    sourceUrl: "https://example.org/river-tale",
    verifiedAt: freshDate.toISOString(),
  },
  reading: {
    allowed: true,
    mode: "full-reading",
    status: "public_domain",
    jurisdiction: "Myanmar",
    authorDeathYear: 1920,
    reason: "verified public domain original",
  },
  source: { title: "Archive", url: "https://example.org/river-tale" },
};

const unknownBook: ScoutBook = {
  rank: 2,
  title: "River Tale Two",
  author: "Author Two",
  summary: "Needs rights verification.",
  whyFit: "needs check",
  scores: { storyStrength: 7, burmeseFit: 7, existingBurmeseEdition: 7 },
  compositeScore: 7,
  rights: {
    status: "unknown",
    jurisdiction: "",
    authorDeathYear: null,
    textProvenance: { kind: "unknown", detail: "" },
    translationStatus: "unknown",
    sourceUrl: "",
    verifiedAt: "",
  },
  reading: {
    allowed: false,
    mode: "commentary-only",
    status: "unknown",
    jurisdiction: "",
    authorDeathYear: null,
    reason: "rights unknown",
  },
  source: { title: "Blog", url: "https://example.org/river-tale-two" },
};

// Clear any leftovers for this smoke test tenant
smokeDb.delete(booksTable).where(smokeEq(booksTable.tenantSlug, "audiobooks")).run();
smokeDb.delete(booksTable).where(smokeEq(booksTable.tenantSlug, "co-define")).run();

const report: ScoutReport = {
  topic: "classic tales",
  language: "en",
  books: [pdBook, unknownBook],
  generatedAt: nowDate.toISOString(),
};
const shelved = shelveReport(report, "audiobooks", null, nowDate);
assert.equal(shelved.created, 2);
assert.equal(shelved.updated, 0);

// Workspace scoping
assert.equal(shelfBooks("audiobooks").length, 2);
assert.equal(shelfBooks("co-define").length, 0);
assert.equal(findByTitle("co-define", "River Tale", "Author One"), null);

// Exact non-throwing lookup vs ambiguous findBook throw
const exact = findByTitle("audiobooks", "River Tale", "Author One");
assert.ok(exact, "exact lookup finds River Tale");
assert.equal(exact.stage, "scouted");
assert.throws(() => findBook("audiobooks", "River Tale"), /matches 2 books/);

// shortlistFromReport must work even when titles share a prefix
const sl = shortlistFromReport(report, "audiobooks", 1, null, nowDate);
assert.ok("book" in sl, "shortlistFromReport succeeds");
assert.equal(sl.book.stage, "shortlisted");

// Re-scout refreshes rights/source/rank without resetting stage
const refreshed = shelveBook(
  {
    ...pdBook,
    rank: 3,
    source: { title: "New Archive", url: "https://example.org/river-tale-v2" },
  },
  "audiobooks",
  null,
  nowDate
);
assert.equal(refreshed, "updated");
const afterRescout = findByTitle("audiobooks", "River Tale", "Author One")!;
assert.equal(afterRescout.stage, "shortlisted", "re-scout must never reset stage");
assert.equal(afterRescout.scoutRank, 3, "re-scout refreshes rank");
assert.equal(afterRescout.sourceUrl, "https://example.org/river-tale-v2");

// Forward-only stage ladder
assert.equal(advanceStage(afterRescout, "scouted", channelRights, [], nowDate).ok, false);
assert.equal(advanceStage(afterRescout, "shortlisted", channelRights, [], nowDate).ok, false);
assert.equal(advanceStage(afterRescout, "episode_plan", channelRights, [], nowDate).ok, true);
assert.equal(advanceStage(afterRescout, "script_ready", channelRights, [], nowDate).ok, true);
assert.equal(advanceStage(afterRescout, "bogus", channelRights, [], nowDate).ok, false);

// Rights gate on script_ready and beyond (unknown + stale PD)
const unk = findByTitle("audiobooks", "River Tale Two", "Author Two")!;
assert.equal(advanceStage(unk, "shortlisted", channelRights, [], nowDate).ok, true);
assert.equal(advanceStage(unk, "episode_plan", channelRights, [], nowDate).ok, true);
assert.equal(advanceStage(unk, "script_ready", channelRights, [], nowDate).ok, false);
assert.equal(advanceStage(unk, "recorded", channelRights, [], nowDate).ok, false);
assert.equal(advanceStage(unk, "published", channelRights, [], nowDate).ok, false);

// An AI-written rights note alone never reaches script_ready.
for (const to of ["script_ready", "recorded", "published"]) {
  const refused = advanceStage(afterRescout, to, channelRights, ["Exact edition"], nowDate);
  assert.ok(!refused.ok && refused.reason.includes("not checked by you yet: Exact edition"), `${to} needs the operator`);
}
assert.equal(advanceStage(afterRescout, "episode_plan", channelRights, ["Exact edition"], nowDate).ok, true);
assert.equal(
  nextStep({ ...afterRescout, stage: "episode_plan" }, channelRights, ["Exact edition"], nowDate).kind,
  "blocked"
);

const staleBook = {
  ...afterRescout,
  stage: "episode_plan" as const,
  rights: { ...afterRescout.rights, verifiedAt: staleDate.toISOString() },
};
assert.equal(
  advanceStage(staleBook, "script_ready", channelRights, [], nowDate).ok,
  false,
  "stale verification ages to unknown and blocks script_ready"
);
assert.equal(nextStep(staleBook, channelRights, [], nowDate).kind, "blocked");

setStage(afterRescout.id, "published", undefined, nowDate);
assert.equal(
  nextStep({ ...afterRescout, stage: "published" }, channelRights, [], nowDate).kind,
  "done"
);

// Clean up smoke-inserted shelf rows
smokeDb.delete(booksTable).where(smokeEq(booksTable.tenantSlug, "audiobooks")).run();
ok("book shelf", "forward-only, rights gate, re-scout preservation, scoping, exact vs ambiguous lookup");

// ── Dossier reliability panel + "thin" gate (Phase F) ──────────────────
import { computeReliability } from "../src/dossier/reliability.js";
import { dossierToMarkdown, dossierToHtml } from "../src/dossier/export.js";
import type { Dossier } from "../src/dossier/pipeline.js";

const strongDossier: Dossier = {
  language: "en",
  topic: "Strong dossier",
  summary: "Well-corroborated findings.",
  findings: [
    {
      claim: "Claim A",
      evidence: [
        { url: "https://a.example.org/1", excerpt: "fact a" },
        { url: "https://b.example.org/1", excerpt: "fact a2" },
      ],
      confidence: "high",
      singleSource: false,
    },
    {
      claim: "Claim B",
      evidence: [{ url: "https://b.example.org/2", excerpt: "fact b" }],
      confidence: "medium",
      singleSource: true,
    },
  ],
  references: [
    { rank: 1, url: "https://a.example.org/1", title: "A", domain: "a.example.org", tier: "tier-1", authorityScore: 90, why: "primary" },
    { rank: 2, url: "https://b.example.org/1", title: "B", domain: "b.example.org", tier: "tier-2", authorityScore: 70, why: "secondary" },
  ],
  talkingPoints: ["Point 1"],
  notes: "",
  samples: { kind: "company", items: [] },
};

const strongRel = computeReliability(
  strongDossier,
  { minDomains: 2, maxSingleSourceShare: 0.5, minClaims: 1 },
  {
    "a.example.org": { firstSeen: new Date("2026-12-01"), lastSeen: new Date("2026-12-10") },
    "b.example.org": { firstSeen: new Date("2026-12-05"), lastSeen: new Date("2026-12-20") },
  }
);
assert.equal(strongRel.thin, false);
assert.equal(strongRel.presentationReady, true);
assert.equal(strongRel.independentDomains, 2);
assert.deepEqual(strongRel.sourcesByTier, { "tier-1": 1, "tier-2": 1 });
assert.equal(strongRel.singleSourceShare, 0.5);
assert.equal(strongRel.freshnessRange.label, "2026-12-01 – 2026-12-20");

const thinDossier: Dossier = {
  ...strongDossier,
  topic: "Thin dossier",
  findings: [
    {
      claim: "Only claim",
      evidence: [{ url: "https://only.example.org/1", excerpt: "lone fact" }],
      confidence: "low",
      singleSource: true,
    },
  ],
  references: [
    { rank: 1, url: "https://only.example.org/1", title: "Only", domain: "only.example.org", tier: "tier-3", authorityScore: 30, why: "blog" },
  ],
};
const thinRel = computeReliability(thinDossier, { minDomains: 2, maxSingleSourceShare: 0.5, minClaims: 1 });
assert.equal(thinRel.thin, true);
assert.equal(thinRel.presentationReady, false);
assert.equal(thinRel.independentDomains, 1);
assert.equal(thinRel.singleSourceShare, 1);
assert.equal(thinRel.freshnessRange.label, "unknown");
assert.ok(thinRel.reasons.length >= 2);
assert.ok(dossierToMarkdown(thinDossier, tenant, thinRel).includes("Thin — not presentation-ready"));
assert.ok(dossierToHtml(thinDossier, tenant, true, thinRel).includes("Thin — not presentation-ready"));
assert.ok(!dossierToMarkdown(strongDossier, tenant, strongRel).includes("Thin — not presentation-ready"));
ok("dossier reliability", "domains, tiers, freshness, single-source share, thin gate in md/html");

// ── Backup before an upgrade: a real process start on a database in the old shape ──
{
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync, readdirSync, rmSync, writeFileSync, existsSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { default: Database } = await import("better-sqlite3");
  const dir = mkdtempSync(join(tmpdir(), "dm-upgrade-"));
  const file = join(dir, "live.db");
  const start = (backupDir: string) =>
    spawnSync(process.execPath, ["--import", "tsx", "-e", `import("./src/db/client.ts").then((m) => m.initDb())`], {
      encoding: "utf8",
      env: { ...process.env, DATABASE_PATH: file, BACKUP_DIR: backupDir },
    });
  const backups = (): string[] => (existsSync(join(dir, "b")) ? readdirSync(join(dir, "b")) : []);
  const look = <T>(path: string, sql: string): T => {
    const d = new Database(path, { readonly: true });
    try {
      return d.prepare(sql).get() as T;
    } finally {
      d.close();
    }
  };
  const tables = "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('book_texts','operator_checks')";
  const shape = "SELECT sql FROM sqlite_master WHERE name = 'dossiers'";
  try {
    assert.equal(start(join(dir, "b")).status, 0);
    assert.deepEqual(backups(), [], "a new database has nothing to back up");
    // Back to the shape that ran before: no review column, no newer tables.
    const old = new Database(file);
    old.pragma("foreign_keys = OFF");
    old.exec(`DROP TABLE book_notes; DROP TABLE book_texts; DROP TABLE operator_checks; ALTER TABLE dossiers DROP COLUMN reviewed_at;
      INSERT INTO tenants VALUES ('t','T','x',1);
      INSERT INTO jobs (id,tenant_slug,type,prompt,status,created_at,updated_at) VALUES ('j','t','episode','p','completed',1,1);
      INSERT INTO dossiers (id,job_id,kind,topic,language,payload_json,created_at) VALUES ('d','j','episode','မြန်မာ','my','{}',1);`);
    old.close();

    writeFileSync(join(dir, "blocked"), "a file where the folder should be");
    const refused = start(join(dir, "blocked"));
    assert.ok(refused.status !== 0 && refused.stderr.includes("Database not upgraded, nothing was changed"), refused.stderr);
    assert.ok(!look<{ sql: string }>(file, shape).sql.includes("reviewed_at") && look<{ n: number }>(file, tables).n === 0, "no backup, no upgrade");

    const upgraded = start(join(dir, "b"));
    assert.equal(upgraded.status, 0, upgraded.stderr);
    assert.ok(upgraded.stdout.includes("backup before upgrade saved") && upgraded.stdout.indexOf("backup before") < upgraded.stdout.indexOf("migrating"), upgraded.stdout);
    const [copy, ...more] = backups();
    assert.ok(copy?.startsWith("live-before-upgrade-") && copy.endsWith(".db") && more.length === 0, backups().join());
    const saved = join(dir, "b", copy!);
    assert.ok(!look<{ sql: string }>(saved, shape).sql.includes("reviewed_at"), "the copy is the database from before");
    assert.equal(look<{ topic: string }>(saved, "SELECT topic FROM dossiers").topic, "မြန်မာ");
    assert.equal(look<{ topic: string }>(file, "SELECT topic FROM dossiers").topic, "မြန်မာ");
    assert.equal(look<{ n: number }>(file, tables).n, 2, "then it is upgraded");
    assert.equal(start(join(dir, "b")).status, 0);
    assert.equal(backups().length, 1, "a normal restart makes no copy");
    console.log("✅ backup before upgrade — saved and checked first, refused upgrade when it fails, none on a normal restart");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── SQLite daily backup + prune (Phase G) ──────────────────────────────
import { backupDatabase } from "../src/db/backup.js";
import { mkdtempSync, writeFileSync as smokeWrite, existsSync as smokeExists, rmSync as smokeRm } from "node:fs";
import { tmpdir } from "node:os";
import { join as smokeJoin } from "node:path";

const backupTmp = mkdtempSync(smokeJoin(tmpdir(), "dm-backup-smoke-"));
try {
  // Create a synthetic old backup well past keepDays=7.
  const oldFile = smokeJoin(backupTmp, "dm-agent-2020-01-01.db");
  smokeWrite(oldFile, "stale");
  const snap = await backupDatabase({
    dbPath: env.DATABASE_PATH,
    backupDir: backupTmp,
    keepDays: 7,
    now: new Date("2026-12-24T00:00:00Z"),
  });
  assert.equal(snap.skipped, false);
  assert.ok(smokeExists(snap.path), "backup snapshot created");
  assert.ok(!smokeExists(oldFile), "old backup pruned");
  assert.deepEqual(snap.pruned, ["dm-agent-2020-01-01.db"]);

  const again = await backupDatabase({
    dbPath: env.DATABASE_PATH,
    backupDir: backupTmp,
    keepDays: 7,
    now: new Date("2026-12-24T00:00:00Z"),
  });
  assert.equal(again.skipped, true, "same-day backup is idempotent");
} finally {
  smokeRm(backupTmp, { recursive: true, force: true });
}
ok("sqlite backup", "online snapshot created, idempotent per day, old snapshots pruned");

// ── Acceptance pass: evidence substring + talking-point grounding ──────
import { gateFindings, isExcerptInText } from "../src/research/evidence.js";
import { assertGroundedTalkingPoints } from "../src/dossier/pipeline.js";

const pageUrl = "https://example.org/cafe-pos";
const pageText = "Payment fees and hardware shape total cost. Offline mode keeps orders flowing when wifi drops.";
assert.equal(isExcerptInText("Offline mode keeps orders flowing when wifi drops.", pageText), true);
assert.equal(isExcerptInText("Offline mode keeps orders flowing when wifi drops…", pageText), true);
assert.equal(isExcerptInText("Studies show 87% of cafes fail in year one.", pageText), false);

const gated = gateFindings(
  [
    { claim: "Real claim", evidence: [{ url: pageUrl, excerpt: "Payment fees and hardware shape total cost." }] },
    { claim: "Fabricated quote", evidence: [{ url: pageUrl, excerpt: "This quote never appeared on the page." }] },
  ],
  new Set([pageUrl]),
  new Map([[pageUrl, pageText]])
);
assert.equal(gated.length, 1, "fabricated excerpt finding must be dropped");
assert.equal(gated[0]?.claim, "Real claim");

const sampleBrief: ResearchBrief = {
  topic: "Cafe POS pricing",
  objective: "Compare phased POS builds for 3-counter cafes.",
  painPoints: ["Upfront hardware fees hit $1,200 per counter."],
  trendingAngles: ["Offline-first saves 20% in lost rush orders."],
  keywordClusters: [],
  communities: [],
  outreachAngles: [],
  contentIdeas: [],
  sources: [{ title: "POS Guide", url: pageUrl }],
  findings: gated,
  references: [],
  estimatedInputTokens: 100,
};
assertGroundedTalkingPoints(
  ["Upfront hardware costs $1,200 per counter.", "Offline-first saves 20% during rush hour."],
  sampleBrief
);
assert.throws(
  () => assertGroundedTalkingPoints(["Cafes lose 64% of orders without QR menus."], sampleBrief),
  /ungrounded claim "64%"/
);
ok("honesty gates", "evidence substring check + talking-point numeric claim gate");

// ── Summary ────────────────────────────────────────────────────────────
console.log("\n" + results.join("\n"));
console.log("\n🔥 SMOKE TEST PASSED — Phase 1 core is wired. (LLM + Telegram paths need .env keys.)");
