/**
 * Pipeline integration test with a MOCK OpenAI-compatible server.
 * Verifies: LLM client → zod validation → hard-spec repair → adaptive
 * editor pass → substance scoring → job state machine → handler delivery,
 * without any external API keys.
 *
 * Run: npx tsx scripts/pipeline-test.ts
 */
import "./smoke-env.js";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { strict as assert } from "node:assert";

// ── Mock LLM server ────────────────────────────────────────────────────
const RESEARCH_JSON = {
  topic: "custom POS for cafes",
  objective: "Enable a LinkedIn campaign targeting cafe owners.",
  painPoints: ["terminal fees", "slow staff training", "no reporting"],
  trendingAngles: ["QR ordering adoption", "offline-first POS"],
  keywordClusters: [
    { cluster: "pos", keywords: ["custom pos system", "pos for cafe"] },
    { cluster: "ordering", keywords: ["qr ordering system"] },
  ],
  communities: [
    { name: "r/restaurateur", platform: "Reddit", url: "https://reddit.com/r/restaurateur", why: "owners discuss tooling" },
    { name: "r/smallbusiness", platform: "Reddit", url: "https://reddit.com/r/smallbusiness", why: "owners compare costs" },
    { name: "Cafe Owners Club", platform: "Facebook", why: "local owners share vendor pain" },
    { name: "Hospitality Tech Network", platform: "LinkedIn", why: "operators evaluating POS" },
  ],
  outreachAngles: ["share a phased build breakdown"],
  contentIdeas: ["Mingalar Menu case study"],
  sources: [{ title: "Co-define", url: "https://co-define.vercel.app" }],
};

// A body that passes substance (concrete, varied sentences) — used from the
// repair stage onward, so only the captions are weak when the editor fires.
const BODY_SENTENCES = [
  "A custom POS for a cafe usually starts with the two things that lose money first: ordering and payments.",
  "Co-define built Mingalar Menu on Next.js with PostgreSQL, and it ships as a Docker image so staging matches production.",
  "Phase 1 covers QR scan, menu browsing and checkout — the part that removes paper menus from the counter.",
  "Phase 2 adds the order dashboard: live tickets, refunds and a daily sales rollup a manager can read in 10 seconds.",
  "Phase 3 brings inventory counts, supplier reports and a CSV export your accountant already knows how to open.",
  "Each phase is scoped fixed, so the timeline and the price are agreed before anyone writes code.",
  "Cafe owners typically see the first phase live in 2-3 weeks, not two quarters.",
  "Hardware stays boring on purpose: any thermal printer or cash drawer with a documented API will do.",
  "See the full portfolio at https://co-define.vercel.app and reply with your floor plan if you want a phased quote.",
  "Training a new barista on the till takes about 10 minutes because the screen shows one order at a time.",
  "Offline mode keeps taking orders when the wifi drops, then syncs tickets the moment the connection returns.",
  "Every build ends with a handover doc, a Loom walkthrough and a 2-week warranty window for fixes.",
];
const GOOD_BODY = [...BODY_SENTENCES, ...BODY_SENTENCES].join("\n\n");

const WEB_SNIPPET = {
  title: "Custom POS System Development for Cafes | Co-define",
  metaDescription:
    "Co-define builds custom POS and QR ordering systems for cafes — fixed-scope phases, PostgreSQL-backed, live in weeks. See our POS portfolio.",
  headings: [
    "Why cafes outgrow off-the-shelf POS",
    "How a custom POS ships in phases",
    "QR ordering with payments",
    "What Co-define delivers",
  ],
  body: GOOD_BODY,
};

const ANSWER_BLOCK = {
  question: "How much does it cost to build a custom POS system for a cafe?",
  answer:
    "A custom POS for a cafe usually lands in the low five figures for a focused MVP. Co-define scopes it in fixed phases — ordering, payments, reporting — so you start with what your shop needs now and add modules later. Our Mingalar Menu project shipped QR ordering, live menu management and an order dashboard on Next.js and PostgreSQL, and that same phased approach applies to any cafe build.",
};

// ── Stage 1 draft: spec violations AND vague copy ──────────────────────
const DRAFT_JSON = {
  serviceSlug: "pos-saas-solutions",
  channelVariants: [
    {
      channel: "linkedin",
      caption:
        "In today's fast-paced world, running a cafe means wearing too many hats.\n\nOur team empowers operators to unlock their potential and take their business to the next level with seamless solutions built around your workflow.\n\nReach out to learn more about what we can do for you.",
    },
    {
      channel: "facebook",
      caption:
        "Cafe owners are always looking for ways to improve the customer experience. We help businesses streamline their operations with innovative, best-in-class tools. Get in touch today to find out more!",
    },
    {
      channel: "x",
      caption:
        "Cafes deserve better tools. We deliver innovative solutions that streamline operations. DM us to learn more!",
    },
    {
      channel: "threads",
      caption:
        "What's the biggest struggle running a cafe? We think operations should be seamless. Tell us your thoughts!",
    },
  ],
  shortFormScript:
    "[visual: cafe counter] Hook: your POS shouldn't cost more than your rent.\nCTA: comment POS for the build breakdown.",
  webSnippet: { ...WEB_SNIPPET, body: "A POS helps cafes run better." },
  answerBlock: ANSWER_BLOCK,
  targetCommunities: [
    { name: "Invented Founders Hub", platform: "Slack", why: "made up" },
  ],
};

// ── Stage 2 repair: every hard spec met, captions still vague ──────────
const VAGUE_LINKEDIN =
  "In today's fast-paced world, running a cafe means wearing too many hats.\n\nOur team empowers operators to unlock their potential and take their business to the next level with seamless solutions built around your workflow.\n\nReach out to learn more about what we can do for you.";
const VAGUE_FACEBOOK =
  "Cafe owners are always looking for ways to improve the customer experience.\n\nWe help businesses streamline their operations with innovative, best-in-class tools.\n\nGet in touch today to find out more!";
const VAGUE_X =
  "Cafes deserve better tools.\n\nWe deliver innovative solutions that streamline operations.\n\nDM us to learn more!";
const VAGUE_THREADS =
  "What's the biggest struggle running a cafe?\n\nWe think operations should be seamless.\n\nTell us your thoughts!";

const REPAIRED_JSON = {
  ...DRAFT_JSON,
  channelVariants: [
    { channel: "linkedin", caption: VAGUE_LINKEDIN },
    { channel: "facebook", caption: VAGUE_FACEBOOK },
    { channel: "x", caption: VAGUE_X },
    { channel: "threads", caption: VAGUE_THREADS },
  ],
  webSnippet: WEB_SNIPPET,
  targetCommunities: RESEARCH_JSON.communities
    .slice(0, 4)
    .map(({ name, platform, url, why }) => ({ name, platform, url, why })),
};

// ── Stage 3 editor: concrete captions, everything else untouched ───────
const EDITED_JSON = {
  ...REPAIRED_JSON,
  body: GOOD_BODY,
  answer: ANSWER_BLOCK.answer,
  channelVariants: [
    {
      channel: "linkedin",
      caption:
        "Paper menus lose orders every lunch rush — we saw it at three cafes before building Mingalar Menu.\n\nWe ship QR ordering on Next.js + PostgreSQL: scan, browse, order, all in one dashboard.\n\nComment POS for the phased build breakdown.",
    },
    {
      channel: "facebook",
      caption:
        "Paper menus lose orders every lunch rush — we counted it at three cafes before building Mingalar Menu.\n\nQR scan to order, live menu updates, one dashboard for tickets and refunds — shipped on Next.js + PostgreSQL.\n\nDrop a comment with your current setup and I'll send the phased build breakdown.",
    },
    {
      channel: "x",
      caption:
        "Paper menus lose orders every lunch rush.\n\nWe shipped QR ordering for cafes on Next.js + PostgreSQL — scan, order, one dashboard.\n\nReply POS for the phased build breakdown.",
    },
    {
      channel: "threads",
      caption:
        "Cafe owners: what does your POS still make you do by hand?\n\nWe built Mingalar Menu on Next.js + PostgreSQL so QR orders land in one dashboard, not three apps.\n\nComment POS and I'll share how we scope the phases.",
    },
  ],
};

let llmCalls = 0;
const calls: string[] = [];
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    llmCalls++;
    const parsed = JSON.parse(body) as {
      messages: Array<{ content: string }>;
      response_format?: { type: string };
    };
    const system = parsed.messages[0]?.content ?? "";
    const user = parsed.messages[parsed.messages.length - 1]?.content ?? "";

    res.setHeader("content-type", "application/json");
    const reply = (content: string) =>
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));

    if (system.includes("match a research topic")) {
      calls.push("service-pick");
      reply("pos-saas-solutions"); // plain-text service pick
    } else if (system.includes("Classify the operator's message")) {
      calls.push("intent");
      reply(JSON.stringify({ intent: "chat", reply: "Short reply from the mock." }));
    } else if (user.includes("Research topic")) {
      calls.push("research");
      reply(JSON.stringify(RESEARCH_JSON));
    } else if (user.includes("REPAIR REQUEST")) {
      calls.push("repair");
      reply(JSON.stringify(REPAIRED_JSON));
    } else if (user.includes("EDITOR PASS")) {
      calls.push("editor");
      reply(JSON.stringify(EDITED_JSON));
    } else if (user.includes("Create a content package")) {
      calls.push("draft");
      reply(JSON.stringify(DRAFT_JSON));
    } else {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: "unexpected prompt shape" }));
    }
  });
});

await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as AddressInfo).port;
process.env.LLM_BASE_URL = `http://127.0.0.1:${port}/v1`;
process.env.LLM_API_KEY = "mock";
process.env.SEARCH_PROVIDER = "";
process.env.SEARCH_API_KEY = "";

const results: string[] = [];
const ok = (s: string, d = "") => results.push(`✅ ${s}${d ? ` — ${d}` : ""}`);

try {
  // ── Research pipeline ────────────────────────────────────────────────
  const { runResearch } = await import("../src/research/pipeline.js");
  const { runCreate } = await import("../src/content/copywriter.js");
  const { loadTenant } = await import("../src/tenants/loader.js");
  const runner = await import("../src/jobs/runner.js");
  const { SUBSTANCE_PASS_SCORE } = await import("../src/content/substance.js");

  const tenant = loadTenant("co-define");
  const brief = await runResearch("custom POS for cafes", tenant);
  assert.equal(brief.topic, "custom POS for cafes");
  assert.ok(brief.communities.length >= 3);
  assert.ok(brief.keywordClusters.length >= 1);
  ok("research pipeline (mock LLM)", `${llmCalls} LLM call(s), ${brief.communities.length} communities`);

  // ── Content pipeline: draft → repair → editor ────────────────────────
  calls.length = 0;
  const pkg = await runCreate("LinkedIn post about POS for cafes", tenant, brief);
  assert.equal(pkg.serviceSlug, "pos-saas-solutions");
  assert.equal(pkg.channels.length, 4);
  assert.ok(pkg.channels.every((c) => c.withinLimit));
  assert.ok(pkg.scores.seo > 0 && pkg.scores.aeo > 0 && pkg.scores.geo > 0);

  // Stage 2: hard specs enforced by a targeted repair call.
  assert.deepEqual(
    pkg.quality.specFailures,
    [],
    `spec failures after repair: ${pkg.quality.specFailures.join("; ")}`
  );
  assert.equal(pkg.quality.repaired, true, "repair call should have run");
  assert.ok(calls.includes("repair"), `expected a repair call, got: ${calls.join(",")}`);

  // Stage 3: vague captions detected deterministically, then edited.
  assert.equal(pkg.quality.editorApplied, true, "editor pass should have run");
  assert.ok(calls.includes("editor"), `expected an editor call, got: ${calls.join(",")}`);
  assert.ok(
    pkg.scores.substance >= SUBSTANCE_PASS_SCORE,
    `post-edit substance ${pkg.scores.substance}/100 must be ≥ ${SUBSTANCE_PASS_SCORE} (issues: ${pkg.quality.substanceIssues.join(" | ") || "none"})`
  );
  assert.deepEqual(
    pkg.quality.substanceIssues,
    [],
    `substance issues after editor: ${pkg.quality.substanceIssues.join("; ")}`
  );
  // Grounding: communities only from the brief, never invented.
  assert.ok(pkg.targetCommunities.length >= 3);
  const briefNames = new Set(brief.communities.map((c) => c.name));
  for (const c of pkg.targetCommunities) {
    assert.ok(briefNames.has(c.name), `community "${c.name}" is not in the brief`);
  }
  // Substance carries real weight: 40% of the overall score.
  const avgSocial =
    pkg.channels.reduce((a, c) => a + c.report.score, 0) / pkg.channels.length;
  const expectedTotal = Math.round(
    0.4 * pkg.scores.substance +
      0.6 * ((avgSocial + pkg.scores.seo + pkg.scores.aeo + pkg.scores.geo) / 4)
  );
  assert.equal(
    pkg.scores.total,
    expectedTotal,
    `total ${pkg.scores.total} must weight substance (expected ${expectedTotal})`
  );
  assert.ok(
    pkg.scores.total <= 0.4 * pkg.scores.substance + 0.6 * 100,
    "total must be capped by the substance contribution"
  );

  const graph = (pkg.jsonLd["@graph"] as Array<{ "@type": string }>) ?? [];
  assert.ok(graph.some((n) => n["@type"] === "FAQPage"));
  ok(
    "content quality loop (draft → repair → editor)",
    `specs met · substance ${pkg.scores.substance} · SEO ${pkg.scores.seo} · AEO ${pkg.scores.aeo} · GEO ${pkg.scores.geo} · overall ${pkg.scores.total} · ${calls.join(" → ")}`
  );

  // ── Free-text routing (brief → job, chitchat → short reply) ──────────
  const { routeFreeText } = await import("../src/telegram/intent.js");
  const briefish = await routeFreeText("LinkedIn post about QR ordering for cafes");
  assert.equal(briefish.intent, "create", "brief-shaped text must become a job");
  const casual = await routeFreeText(
    "hi, I've done some quality improvement for you. how do you think about your current situation. it's okay, just reply short"
  );
  assert.equal(casual.intent, "chat", "chitchat must NOT become a content job");
  assert.ok(
    casual.intent === "chat" && casual.reply.length > 0,
    "chat path must return a reply"
  );
  assert.ok(calls.includes("intent"), `expected one intent call, got: ${calls.join(",")}`);
  ok(
    "free-text routing",
    `chitchat → chat · brief → create · reply "${(casual as { reply: string }).reply.slice(0, 36)}…"`
  );

  // ── Job state machine ────────────────────────────────────────────────
  runner.syncTenants();
  const events: string[] = [];
  runner.setJobHandlers({
    onCompleted: (id, type) => void events.push(`completed:${type}:${id}`),
    onFailed: (id, err) => void events.push(`failed:${id}:${err}`),
  });

  const rJob = runner.createJob("co-define", "research", "custom POS for cafes");
  await runner.runJob(rJob);
  assert.equal(runner.getJob(rJob)?.status, "completed");
  assert.equal(runner.researchForJob(rJob)?.topic, "custom POS for cafes");

  const cJob = runner.createJob("co-define", "create", "LinkedIn post about POS for cafes");
  await runner.runJob(cJob);
  assert.equal(runner.getJob(cJob)?.status, "awaiting_approval");
  const out = JSON.parse(runner.getJob(cJob)?.outputJson ?? "{}");
  assert.ok(out.shortFormScript, "output must contain the content package");
  // Auto-research grounding: /create with no linked brief researches first.
  assert.equal(
    out.grounding?.source,
    "auto",
    `expected auto-research grounding, got ${JSON.stringify(out.grounding)}`
  );
  assert.equal(out.quality?.grounded, true);
  assert.ok(runner.researchForJob(cJob), "auto-research brief must be persisted for the job");
  assert.deepEqual(out.quality?.specFailures ?? ["missing"], [], "create job must ship spec-clean");
  ok(
    "job state machine + auto-research grounding",
    `queued→awaiting_approval · grounding ${out.grounding?.source} · substance ${out.scores?.substance}`
  );

  // Failure path: unknown tenant → failed status + handler notified
  const fJob = runner.createJob("co-define", "research", "x");
  // force failure: job points at a tenant registered in DB but with no folder
  const { db } = await import("../src/db/client.js");
  const { jobs, tenants } = await import("../src/db/schema.js");
  const { eq } = await import("drizzle-orm");
  db.insert(tenants)
    .values({ slug: "ghost-tenant", name: "Ghost", configPath: "tenants/ghost-tenant", createdAt: new Date() })
    .onConflictDoNothing()
    .run();
  db.update(jobs).set({ tenantSlug: "ghost-tenant" }).where(eq(jobs.id, fJob)).run();
  await runner.runJob(fJob);
  assert.equal(runner.getJob(fJob)?.status, "failed");
  assert.ok(runner.getJob(fJob)?.error?.includes("Unknown tenant"));

  assert.equal(events.length, 3);
  assert.ok(events[0]?.startsWith(`completed:research:${rJob}`), events[0]);
  assert.ok(events[1]?.startsWith(`completed:create:${cJob}`), events[1]);
  assert.ok(events[2]?.startsWith(`failed:${fJob}`), events[2]);
  ok("job state machine", `queued→completed / queued→awaiting_approval / failed, ${events.length} handler events`);

  console.log("\n" + results.join("\n"));
  console.log("\n🧪 PIPELINE TEST PASSED — LLM client, quality loop, scorers and job runner all wired.");
} finally {
  server.close();
}
