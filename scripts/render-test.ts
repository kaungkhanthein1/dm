/**
 * Phase 2 render + approval test — offline:
 *   1. slide building for all 3 design sets (dimensions, content extraction)
 *   2. PNG generation with correct pixel dimensions (IHDR parsing)
 *   3. Chromium cleanup (process count before/after, incl. failure path)
 *   4. approval state machine: awaiting_approval → published / archived /
 *      regenerating, approvals + publications rows, dry-run bundle files
 *   5. publisher chain: webhook POST + Meta Graph photo post + LinkedIn
 *      org post (media register → binary upload → post) against local
 *      mock endpoints, adapter registry activation
 *
 * Run: npx tsx scripts/render-test.ts
 */
import "./smoke-env.js";
import { strict as assert } from "node:assert";
import { execSync } from "node:child_process";
import { existsSync, readFileSync, statSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const results: string[] = [];
const ok = (s: string, d = "") => results.push(`✅ ${s}${d ? ` — ${d}` : ""}`);

function chromiumProcs(): string {
  try {
    return execSync(
      `pgrep -f "chrome-headless-shell|Chromium.app" | wc -l`,
      { encoding: "utf8" }
    ).trim();
  } catch {
    return "0";
  }
}

/** Parse PNG width/height from the IHDR chunk (bytes 16–23). */
function pngSize(path: string): { width: number; height: number } {
  const buf = readFileSync(path);
  assert.equal(buf.readUInt32BE(0), 0x89504e47, "not a PNG file");
  assert.equal(buf.toString("ascii", 12, 16), "IHDR", "missing IHDR");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

// ── Mock endpoints (env must be set before config loads) ──────────────
// webhook · Meta Graph API · LinkedIn REST API — all on one local server.
let webhookBody: Record<string, unknown> | null = null;
let metaReq: { url: string; message: string; hasImage: boolean } | null = null;
const getMetaReq = (): { url: string; message: string; hasImage: boolean } | null =>
  metaReq;
let linkedinPost: Record<string, unknown> | null = null;
let linkedinUploads = 0;
// Switches for the retry and dryrun checks.
const hits = { webhook: 0, meta: 0, linkedin: 0 };
let linkedinDown = false;
let metaLookupBroken = false;
const server = createServer((req, res) => {
  const url = req.url ?? "/";
  const send = (code: number, body: unknown) => {
    res.statusCode = code;
    res.end(JSON.stringify(body));
  };
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    // Meta Graph: POST /graph/<page>/photos + GET /graph/<id>?fields=…
    if (url.startsWith("/graph/")) {
      if (req.method === "POST") {
        // multipart/form-data — pull the `message` part out of the body
        const msgMatch = body.match(
          /name="message"\r?\n\r?\n([\s\S]*?)\r?\n--/
        );
        hits.meta++;
        metaReq = {
          url,
          message: msgMatch?.[1]?.trim() ?? "",
          hasImage: body.includes('name="source"'),
        };
        return send(200, { id: "111_222", post_id: "111_333" });
      }
      if (metaLookupBroken) {
        res.statusCode = 502;
        return res.end("<html>bad gateway</html>");
      }
      return send(200, { permalink_url: "https://facebook.example/p/111_333" });
    }
    // LinkedIn: register upload / binary PUT (API root paths)
    if (url.includes("action=registerUpload")) {
      return send(200, {
        value: {
          asset: "urn:li:digitalmediaAsset:abc123",
          uploadMechanisms: [
            { uploadUrl: `http://127.0.0.1:${port}/li-upload` },
          ],
        },
      });
    }
    if (url === "/li-upload") {
      linkedinUploads++;
      return send(201, {});
    }
    // LinkedIn create post lives at the API root
    if (url === "/rest/posts") {
      hits.linkedin++;
      if (linkedinDown) return send(503, { message: "service unavailable" });
      linkedinPost = JSON.parse(body || "{}") as Record<string, unknown>;
      // As documented: the URN is in the header and the body is empty.
      res.statusCode = 201;
      res.setHeader("x-restli-id", "urn:li:share:444555");
      return res.end();
    }
    // Phase 2 webhook
    if (url === "/publish") {
      hits.webhook++;
      webhookBody = JSON.parse(body) as Record<string, unknown>;
      res.statusCode = 200;
      return res.end("ok");
    }
    send(404, { message: "unknown route " + url });
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as AddressInfo).port;
process.env.PUBLISHER = "webhook";
process.env.PUBLISHER_WEBHOOK_URL = `http://127.0.0.1:${port}/publish`;
// Phase 3 adapters — configured against the mock server
process.env.META_PAGE_ID = "page-123";
process.env.META_ACCESS_TOKEN = "test-page-token";
process.env.META_GRAPH_BASE_URL = `http://127.0.0.1:${port}/graph`;
process.env.LINKEDIN_ORGANIZATION_ID = "org-456";
process.env.LINKEDIN_ACCESS_TOKEN = "test-li-token";
process.env.LINKEDIN_API_BASE = `http://127.0.0.1:${port}`;

try {
  const { loadTenant } = await import("../src/tenants/loader.js");
  const { DESIGN_SETS, nextDesignSet, buildSlideContent } = await import("../src/render/design.js");
  const { buildSlides, renderDesign } = await import("../src/render/pipeline.js");
  const { renderSlides, jobOutputDir } = await import("../src/render/renderer.js");
  const { scoreSocial, scoreWebSnippet } = await import("../src/content/seo.js");
  const { scoreAeo } = await import("../src/content/aeo.js");
  const { scoreGeo, buildJsonLd } = await import("../src/content/geo.js");
  const runner = await import("../src/jobs/runner.js");
  const queue = await import("../src/approvals/queue.js");
  const { publishAssets } = await import("../src/publishers/index.js");

  const tenant = loadTenant("co-define");
  assert.equal(tenant.brand.visual.colors.primary, "#4ADE80");

  // ── Synthetic content package (no LLM needed) ────────────────────────
  const caption =
    "Most cafes still run on paper menus.\n\nWe built Mingalar Menu on Next.js + PostgreSQL — QR scan, browse, order, one dashboard.\n\nComment POS and I'll send the phased build breakdown.";
  const webSnippet = {
    title: "Custom POS System Development for Cafes | Co-define",
    metaDescription:
      "Co-define builds custom POS and QR ordering systems for cafes — fixed-scope phases, PostgreSQL-backed, live in weeks. See our POS portfolio.",
    headings: [
      "Why cafes outgrow off-the-shelf POS",
      "How a custom POS ships in phases",
      "QR ordering integrated with payments",
    ],
    body:
      "A custom POS system starts with ordering and payments, then grows into reporting.\n\nCo-define built Mingalar Menu on Next.js with PostgreSQL: https://co-define.vercel.app\n\nEvery phase is scoped fixed.",
  };
  const answerBlock = {
    question: "How much does it cost to build a custom POS system for a cafe?",
    answer:
      "A custom POS for a cafe usually lands in the low five figures for a focused MVP. Co-define scopes it in fixed phases — ordering, payments, reporting — so you start with what your shop needs now. Our Mingalar Menu project shipped QR ordering, live menu management and an order dashboard on Next.js and PostgreSQL, and that same phased approach applies to any cafe build.",
  };
  const pkg = {
    serviceSlug: "pos-saas-solutions",
    channels: [
      {
        channel: "linkedin" as const,
        caption,
        charLimit: 3000,
        withinLimit: true,
        report: scoreSocial(caption, tenant),
      },
      {
        channel: "facebook" as const,
        caption,
        charLimit: 2000,
        withinLimit: true,
        report: scoreSocial(caption, tenant),
      },
    ],
    shortFormScript: "[visual: counter] Hook… CTA",
    webSnippet,
    seoReport: scoreWebSnippet(webSnippet, tenant),
    aeoReport: scoreAeo(answerBlock, tenant),
    geoReport: scoreGeo({ text: caption + webSnippet.body, hasJsonLd: true }, tenant, tenant.services[1]),
    jsonLd: buildJsonLd(tenant, tenant.services[1]),
    targetCommunities: [],
    scores: { seo: 90, aeo: 100, geo: 80, total: 90 },
  };

  // ── 1. Slide building ────────────────────────────────────────────────
  const set0 = buildSlides(tenant, pkg as never, 0);
  const set1 = buildSlides(tenant, pkg as never, 1);
  const set2 = buildSlides(tenant, pkg as never, 2);
  assert.equal(set0.slides.length, 6, "full set: hero + proof + 4 carousel");
  assert.equal(set1.slides.length, 2, "cards set: hero + proof");
  assert.equal(set2.slides.length, 4, "carousel-only set: 4 slides");
  assert.equal(DESIGN_SETS.length, 3);
  assert.equal(nextDesignSet(2), 0, "set rotation wraps");
  // No two carousel slides may repeat: full set (hero+proof carry hook &
  // proof) must ship insight/deliverables/detail/cta, and the hero's
  // headline must not reappear inside the carousel.
  const car0 = set0.slides.filter((s) => s.variant === "carousel");
  assert.equal(new Set(car0.map((s) => s.html)).size, 4, "full-set carousel: 4 distinct slides");
  const heroHeadline = buildSlideContent(pkg as never, tenant).headline;
  assert.ok(
    !car0.some((s) => s.html.includes(heroHeadline)),
    `hero headline must not be duplicated in the carousel: "${heroHeadline}"`
  );
  const car2 = set2.slides.filter((s) => s.variant === "carousel");
  assert.equal(new Set(car2.map((s) => s.html)).size, 4, "carousel-only set: 4 distinct slides");
  const hero = set0.slides.find((s) => s.variant === "hero")!;
  const proof = set0.slides.find((s) => s.variant === "proof")!;
  assert.deepEqual([hero.width, hero.height], [1080, 1080]);
  assert.deepEqual([proof.width, proof.height], [1080, 1350]);
  assert.ok(hero.html.includes("#4ADE80"), "hero uses mint token");
  assert.ok(hero.html.includes("#0E1512"), "hero uses dark forest token");
  assert.ok(!/https?:\/\/(fonts|cdn)/.test(hero.html), "no external font/CDN URLs");
  assert.ok(proof.html.includes("Mingalar Menu"), "proof card pulls real case study");
  ok("slide building", `sets: ${set0.slides.length}/${set1.slides.length}/${set2.slides.length} slides, brand tokens injected, zero network assets`);

  // ── 2. PNG rendering + dimensions ────────────────────────────────────
  const baselineProcs = chromiumProcs();
  const batch = await renderDesign(tenant, "render-test", pkg as never, 0);
  assert.equal(batch.paths.length, 6);
  const sizes = batch.paths.map(pngSize);
  assert.deepEqual(sizes[0], { width: 1080, height: 1080 }, "hero PNG is 1080×1080");
  for (const s of sizes.slice(1)) {
    assert.deepEqual(s, { width: 1080, height: 1350 }, "carousel/proof PNGs are 1080×1350");
  }
  const outDir = jobOutputDir("co-define", "render-test");
  assert.ok(outDir.includes(resolve("output", "co-define", "render-test")));
  ok(
    "PNG rendering",
    `${batch.paths.length} files at ${sizes[0]!.width}×${sizes[0]!.height} & 1080×1350 in output/co-define/render-test/`
  );

  // ── 2b. Channel tenant: Burmese font + text ──────────────────────────
  const chTenant = loadTenant("audiobooks");
  assert.equal(chTenant.kind, "channel", "audiobooks is a channel workspace");
  assert.equal(chTenant.channel?.language, "my", "channel language is Burmese");
  assert.equal(chTenant.services.length, 0, "channel tenant has no offerings");
  assert.equal(chTenant.caseStudies.length, 0, "channel tenant has no case studies");
  assert.ok(chTenant.topics.length > 0, "channel tenant has standing topics");

  const burmese = "မြန်မာစာဖတ်သူတို့အတွက် အသံဖြင့်ဖတ်ပေးခြင်း";
  const chPkg = {
    ...pkg,
    channels: pkg.channels.map((c) => ({ ...c, caption: burmese })),
    webSnippet: {
      ...webSnippet,
      title: burmese,
      metaDescription: burmese,
      headings: [burmese],
      body: burmese,
    },
    aeoReport: scoreAeo({ question: burmese, answer: burmese } as never, chTenant),
    shortFormScript: burmese,
  };
  const chSet = buildSlides(chTenant, chPkg as never, 0);
  const chHero = chSet.slides.find((s) => s.variant === "hero")!;
  const faceCount = (h: string): number => (h.match(/@font-face/g) ?? []).length;
  assert.equal(faceCount(hero.html), 1, "company slide embeds Inter only");
  assert.equal(faceCount(chHero.html), 2, "channel slide embeds Inter + Noto Sans Myanmar");
  assert.ok(chHero.html.includes(burmese), "Burmese text survives into the slide HTML");
  assert.ok(!/https?:\/\/(fonts|cdn)/.test(chHero.html), "channel hero: no external font/CDN URLs");

  const chBatch = await renderDesign(chTenant, "render-test", chPkg as never, 0);
  assert.equal(chBatch.paths.length, 6, "channel set renders");
  assert.deepEqual(pngSize(chBatch.paths[0]!), { width: 1080, height: 1080 }, "Burmese hero PNG is 1080×1080");
  assert.ok(
    jobOutputDir("audiobooks", "render-test").includes(resolve("output", "audiobooks", "render-test")),
    "channel renders land in their own tenant dir"
  );
  ok(
    "Burmese rendering",
    `channel hero embeds 2 font faces, Burmese text intact, ${chBatch.paths.length} PNGs in output/audiobooks/render-test/`
  );

  // ── 2c. Dossier export: Markdown + PDF (Burmese, channel tenant) ─────
  const { exportDossier, dossierToMarkdown, dossierToHtml } = await import("../src/dossier/export.js");
  const { dossierSchema } = await import("../src/dossier/pipeline.js");
  const fixtureDossier = dossierSchema.parse({
    language: "my",
    topic: "မြန်မာစာအုပ်များ အသံဖြင့်ဖတ်ခြင်း",
    summary:
      "စမ်းသပ်အကျဉ်းချုပ် — ဇာတ်လမ်းအားကောင်းပြီး မြန်မာစာနှင့်ကိုက်ညီသော စာအုပ်များကို အရင်းအမြစ်ဖြင့်စစ်ဆေးကာ ရွေးချယ်ရမည်။",
    findings: [
      {
        claim: "တစ်ခုသောအချက်သည်အရင်းအမြစ်တစ်ခုတည်းဖြစ်သည်",
        evidence: [
          { url: "https://example.com/book", excerpt: "verified excerpt from the page" },
        ],
        confidence: "high",
        singleSource: true,
      },
    ],
    references: [
      {
        rank: 1,
        url: "https://example.com/book",
        title: "Book source",
        domain: "example.com",
        tier: "unlisted",
        authorityScore: 25,
        why: "not in the policy tiers — corroborate before citing",
      },
    ],
    talkingPoints: ["ဇာတ်လမ်းအားကောင်းမှုကိုဦးစားပေးပါ။"],
    notes: "မှတ်ချက် — တစ်ခုသောအရင်းအမြစ်ဖြစ်သည်။",
    samples: {
      kind: "channel",
      items: [{ title: "ဇာတ်လမ်းအကျဉ်း", body: "မြန်မာစာဖြင့်ရေးသားထားသောနမူနာစာပိုဒ်။" }],
    },
  });
  const dossierMd = dossierToMarkdown(fixtureDossier, chTenant);
  assert.ok(dossierMd.includes("မြန်မာ"), "markdown keeps Burmese narrative");
  assert.ok(dossierMd.includes("single source"), "single-source label surfaces in export");

  // Phase A3: the PDF sheet itself says "draft" until the narrator reviews it.
  const draftHtml = dossierToHtml(fixtureDossier, chTenant);
  assert.ok(
    draftHtml.includes("Draft: needs narrator review"),
    "unreviewed Burmese dossier HTML carries the draft banner"
  );
  const reviewedHtml = dossierToHtml(fixtureDossier, chTenant, true);
  assert.ok(
    !reviewedHtml.includes("needs narrator review"),
    "reviewed dossier HTML drops the draft banner"
  );
  const enHtml = dossierToHtml({ ...fixtureDossier, language: "en" }, chTenant);
  assert.ok(
    !enHtml.includes("needs narrator review"),
    "English dossiers never carry the draft banner"
  );
  assert.ok(draftHtml.includes("- DRAFT</title>") && !reviewedHtml.includes("DRAFT"), "draft mark follows the review flag");

  // Layout: links only for web addresses, one number per finding, no split items.
  const linkHtml = dossierToHtml(
    {
      ...fixtureDossier,
      notes: "",
      findings: [
        {
          ...fixtureDossier.findings[0]!,
          evidence: [
            { url: "https://example.com/book", excerpt: "listed page" },
            { url: "https://other.example/a?x=1&y=2", excerpt: "unlisted page" },
            { url: "javascript:alert(1)", excerpt: "not a web address" },
          ],
        },
      ],
    },
    { ...chTenant, brand: { ...chTenant.brand, name: 'A"}</style><b>' } }
  );
  assert.ok(linkHtml.includes('Source 1: <a href="https://example.com/book">example.com</a>'), "evidence cites its numbered source");
  assert.ok(linkHtml.includes(">https://other.example/a?x=1&amp;y=2</a>"), "an unlisted page keeps its full address");
  assert.ok(!linkHtml.includes('href="javascript:'), "only web addresses become links");
  assert.equal(linkHtml.split("</style>").length, 2, "a brand name cannot break out of the stylesheet");
  assert.ok(!linkHtml.includes("Notes and caveats"), "an empty section is left out");

  const pageCount = (path: string): number =>
    (readFileSync(path, "latin1").match(/\/Type\s*\/Page\b/g) ?? []).length;
  const longExport = await exportDossier(
    { ...fixtureDossier, findings: Array.from({ length: 14 }, () => fixtureDossier.findings[0]!) },
    chTenant,
    "render-test"
  );
  const longPages = pageCount(longExport.pdfPath);
  const dossierExport = await exportDossier(fixtureDossier, chTenant, "render-test");
  assert.ok(existsSync(dossierExport.mdPath), "dossier.md written");
  assert.ok(statSync(dossierExport.mdPath).size > 500, "dossier.md non-trivial");
  assert.ok(existsSync(dossierExport.pdfPath), "dossier.pdf written");
  assert.ok(
    statSync(dossierExport.pdfPath).size > 10_000,
    `dossier.pdf non-empty (${statSync(dossierExport.pdfPath).size} bytes)`
  );
  assert.ok(
    readFileSync(dossierExport.pdfPath, "utf8").startsWith("%PDF"),
    "real PDF magic bytes"
  );
  assert.ok(
    dossierExport.pdfPath.includes(resolve("output", "audiobooks", "render-test")),
    "dossier export lands in its tenant dir"
  );
  assert.ok(
    longPages > pageCount(dossierExport.pdfPath),
    `a long dossier flows onto more pages (${longPages} vs ${pageCount(dossierExport.pdfPath)})`
  );
  ok(
    "dossier export",
    `md ${statSync(dossierExport.mdPath).size}B + pdf ${statSync(dossierExport.pdfPath).size}B in output/audiobooks/render-test/`
  );

  // ── 2d. Channel cover + thumbnail (Burmese episode plan) ─────────────
  const { renderCover } = await import("../src/channel/cover.js");
  const { episodePlanSchema } = await import("../src/channel/episode.js");
  const fixturePlan = episodePlanSchema.parse({
    language: "my",
    mode: "full-reading",
    book: { title: "မြစ်လှေသား", author: "က.မောင်" },
    episodes: [
      { n: 1, title: "စတင်မိတ်ဆက်ခြင်း", summary: "အကျဉ်းချုပ်", minutes: 10, verbatim: false },
      { n: 2, title: "စာပိုဒ်ဖတ်ခြင်း", summary: "word for word", minutes: 15, verbatim: true },
    ],
    scriptOpening: "မင်္ဂလာပါခင်ဗျာ။",
    needsNarratorReview: true,
    titles: { my: "မြစ်လှေသား", en: "The River Boat" },
    description: { my: "ဖော်ပြချက်", en: "A description" },
    keywords: { my: ["မြန်မာစာအုပ်"], en: ["burmese audiobook"] },
    notes: "",
  });
  const coverPaths = await renderCover(chTenant, "render-test", fixturePlan);
  assert.equal(coverPaths.length, 2, "cover + thumbnail rendered");
  const coverPath = coverPaths.find((p) => p.endsWith("cover.png"))!;
  const thumbPath = coverPaths.find((p) => p.endsWith("thumb.png"))!;
  assert.deepEqual(pngSize(coverPath), { width: 1000, height: 1500 }, "cover is 1000×1500");
  assert.deepEqual(pngSize(thumbPath), { width: 1080, height: 1080 }, "thumb is 1080×1080");
  assert.ok(
    statSync(coverPath).size > 10_000 && statSync(thumbPath).size > 10_000,
    `covers non-empty (${statSync(coverPath).size}B / ${statSync(thumbPath).size}B)`
  );
  ok(
    "channel cover",
    "cover.png 1000×1500 + thumb.png 1080×1080 in output/audiobooks/render-test/ (zero network assets)"
  );

  // ── 3. Chromium cleanup (success + failure path) ─────────────────────
  await new Promise((r) => setTimeout(r, 300));
  const afterSuccess = chromiumProcs();
  assert.equal(afterSuccess, baselineProcs, "no chromium process left after successful render");

  await assert.rejects(
    () =>
      renderSlides(tenant, "render-test-fail", [
        { key: "bad", variant: "hero", width: -1, height: -1, html: "<html></html>" },
      ]),
    "invalid viewport must reject"
  );
  await new Promise((r) => setTimeout(r, 300));
  const afterFailure = chromiumProcs();
  assert.equal(afterFailure, baselineProcs, "no chromium process left after FAILED render (finally block)");
  ok("browser cleanup", `baseline ${baselineProcs} → after success ${afterSuccess} → after failure ${afterFailure}`);

  // ── 4. Approval state machine ────────────────────────────────────────
  runner.syncTenants();

  // regenerate design → new set replaces old PNGs (no stale publishes)
  const set2Batch = await renderDesign(tenant, "render-test", pkg as never, 2);
  assert.equal(set2Batch.setName, "carousel-only");
  const remaining = readdirSync(outDir).filter((n) => n.endsWith(".png"));
  assert.equal(remaining.length, 4, "stale hero/proof PNGs cleared on re-render");
  ok("design regeneration", `set "${set2Batch.setName}" replaced prior set (${remaining.length} PNGs left)`);
  // restore the full set for the publish assertions below
  await renderDesign(tenant, "render-test", pkg as never, 0);

  const { db } = await import("../src/db/client.js");
  const { jobs: jobsTable } = await import("../src/db/schema.js");
  const { eq: eqFn } = await import("drizzle-orm");

  const mkAwaiting = (prompt: string): string => {
    const id = runner.createJob("co-define", "create", prompt);
    db.update(jobsTable)
      .set({
        status: "awaiting_approval",
        outputJson: JSON.stringify(pkg),
        updatedAt: new Date(),
      })
      .where(eqFn(jobsTable.id, id))
      .run();
    return id;
  };

  // approve → published (dryrun + webhook + meta + linkedin all run)
  const pubJob = mkAwaiting("LinkedIn POS post");
  const outcome = await queue.approveAndPublish(pubJob, 12345, pkg as never, batch.paths);
  assert.equal(outcome.published, true);
  assert.equal(runner.getJob(pubJob)?.status, "published");
  assert.equal(outcome.results.length, 4, "dryrun + webhook + meta + linkedin adapters ran");
  assert.deepEqual(
    outcome.results.map((r) => `${r.adapter}=${r.ok}`),
    ["dryrun=true", "webhook=true", "meta=true", "linkedin=true"],
    "every adapter succeeded: " +
      outcome.results.map((r) => `${r.adapter}: ${r.detail}`).join(" | ")
  );
  assert.deepEqual(
    outcome.results.map((r) => r.adapter),
    ["dryrun", "webhook", "meta", "linkedin"],
    "chain order: local record first, then live channels"
  );

  const bundleDir = resolve("output", "published", pubJob);
  for (const f of ["bundle.json", "jsonld.json", "MANIFEST.txt", "post-linkedin.txt"]) {
    assert.ok(existsSync(resolve(bundleDir, f)), `missing ${f}`);
  }
  const bundle = JSON.parse(readFileSync(resolve(bundleDir, "bundle.json"), "utf8")) as {
    captions: unknown[];
    images: string[];
    hashtags: string[];
  };
  assert.equal(bundle.captions.length, 2, "linkedin + facebook captions in bundle");
  assert.equal(bundle.images.length, 6, "rendered PNGs copied into the bundle");
  assert.ok(bundle.hashtags.length > 0);
  assert.ok(statSync(resolve(bundleDir, "post-linkedin.txt")).size > 50);
  assert.ok(existsSync(resolve(bundleDir, "post-facebook.txt")), "per-channel post files");

  const pubRows = runner.getJob(pubJob);
  assert.equal(pubRows?.status, "published");
  ok("approve & publish", `bundle at output/published/${pubJob}/ (6 images, hashtags: ${bundle.hashtags.join(", ")})`);

  // webhook payload reached the mock endpoint
  assert.ok(webhookBody, "webhook received payload");
  assert.equal(webhookBody!["tenant"], "co-define");
  assert.ok(Array.isArray(webhookBody!["captions"]));
  assert.ok(webhookBody!["jsonLd"], "webhook payload includes JSON-LD");
  ok("webhook publisher", `POST /publish received ${JSON.stringify(webhookBody!["jobId"])}`);

  // ── Phase 3: Meta Graph publisher ────────────────────────────────────
  const metaHit = getMetaReq();
  assert.ok(metaHit, "Meta /photos endpoint hit");
  assert.ok(metaHit.url.includes("/graph/page-123/photos"), "posts to the configured page id");
  assert.ok(metaHit.message.includes("Mingalar"), "facebook caption sent as message");
  assert.ok(metaHit.hasImage, "multipart body carries the PNG");
  const metaResult = outcome.results.find((r) => r.adapter === "meta")!;
  assert.equal(metaResult.ok, true);
  assert.ok(metaResult.externalId, "external id recorded");
  assert.ok(metaResult.detail.includes("facebook.example"), "permalink resolved and surfaced");
  ok("meta publisher", `photo posted → ${metaResult.externalId} · ${metaResult.detail}`);

  // ── Phase 3: LinkedIn publisher ──────────────────────────────────────
  assert.equal(linkedinUploads, 1, "binary image uploaded once");
  assert.ok(linkedinPost, "LinkedIn /rest/posts hit");
  assert.equal(linkedinPost!["author"], "urn:li:organization:org-456", "organization owner URN");
  assert.equal(linkedinPost!["lifecycleState"], "PUBLISHED");
  assert.ok(
    ((linkedinPost!["content"] as { media?: { id?: string } } | undefined)?.media?.id ?? "").includes(
      "digitalmediaAsset"
    ),
    "uploaded asset attached to the post"
  );
  assert.ok(String(linkedinPost!["commentary"]).includes("Mingalar"), "linkedin caption sent");
  const liResult = outcome.results.find((r) => r.adapter === "linkedin")!;
  assert.equal(liResult.ok, true);
  assert.ok(liResult.externalId!.includes("urn:li:share:"));
  assert.ok(liResult.detail.includes("linkedin.com/feed/update"), "permalink in detail");
  ok("linkedin publisher", `post ${liResult.externalId} · image attached → ${liResult.detail}`);

  // ── Phase 3: unconfigured adapters stay out of the chain ─────────────
  const { activeAdapters } = await import("../src/publishers/index.js");
  assert.deepEqual(activeAdapters(), ["dryrun", "webhook", "meta", "linkedin"]);
  ok("adapter registry", `active: ${activeAdapters().join(" → ")}`);

  // ── Retry: only what failed runs again, nothing is posted twice ──────
  const { env } = await import("../src/config.js");
  const { publications } = await import("../src/db/schema.js");
  const resetHits = () => Object.assign(hits, { webhook: 0, meta: 0, linkedin: 0 });

  resetHits();
  linkedinDown = true;
  metaLookupBroken = true; // the Meta post is live, only its link lookup fails
  const retryJob = mkAwaiting("Retry me");
  const firstTry = await queue.approveAndPublish(retryJob, 12345, pkg as never, batch.paths);
  assert.equal(firstTry.published, false);
  assert.equal(runner.getJob(retryJob)?.status, "approved", "failed publish stays approved");
  assert.equal(
    firstTry.results.find((r) => r.adapter === "meta")!.ok,
    true,
    "a live Meta post is never reported as failed over its permalink"
  );
  assert.deepEqual(hits, { webhook: 1, meta: 1, linkedin: 1 });

  // Switched off since: refuse, and never call the job published.
  env.PUBLISHER = "dryrun";
  await assert.rejects(
    () => queue.retryPublish(retryJob, pkg as never, batch.paths),
    /linkedin failed earlier and is switched off/
  );
  assert.equal(runner.getJob(retryJob)?.status, "approved");
  env.PUBLISHER = "webhook";

  const stillDown = await queue.retryPublish(retryJob, pkg as never, batch.paths);
  assert.equal(stillDown.published, false);
  assert.equal(runner.getJob(retryJob)?.status, "approved", "can be retried again");

  linkedinDown = false;
  metaLookupBroken = false;
  const overlapping = queue.retryPublish(retryJob, pkg as never, batch.paths);
  await assert.rejects(
    () => queue.retryPublish(retryJob, pkg as never, batch.paths),
    /still publishing/,
    "a double-sent /retry must not post twice"
  );
  const recovered = await overlapping;
  assert.deepEqual(recovered.results.map((r) => r.adapter), ["linkedin"]);
  assert.equal(recovered.published, true);
  assert.equal(runner.getJob(retryJob)?.status, "published");
  assert.deepEqual(hits, { webhook: 1, meta: 1, linkedin: 3 }, "successful channels ran once");
  await assert.rejects(
    () => queue.retryPublish(retryJob, pkg as never, batch.paths),
    queue.ApprovalError,
    "a published job cannot be retried"
  );
  const attempts = db.select().from(publications).where(eqFn(publications.jobId, retryJob)).all();
  assert.equal(attempts.filter((a) => a.status === "failed").length, 2, "failed attempts stay on record");
  ok("publish retry", "linkedin 503 twice → /retry posts linkedin only, webhook + meta ran once");

  // ── PUBLISHER=dryrun is a kill switch, tokens or not ─────────────────
  resetHits();
  assert.ok(env.META_ACCESS_TOKEN && env.LINKEDIN_ACCESS_TOKEN, "tokens are set for this check");
  env.PUBLISHER = "dryrun";
  assert.deepEqual(activeAdapters(), ["dryrun"]);
  const dryJob = mkAwaiting("Dry only");
  const dry = await queue.approveAndPublish(dryJob, 12345, pkg as never, batch.paths);
  assert.deepEqual(dry.results.map((r) => r.adapter), ["dryrun"]);
  assert.deepEqual(hits, { webhook: 0, meta: 0, linkedin: 0 }, "nothing left the machine");
  env.PUBLISHER = "live";
  assert.deepEqual(activeAdapters(), ["dryrun", "meta", "linkedin"], "live = channels, no webhook");
  env.PUBLISHER = "webhook";
  ok("dryrun kill switch", "tokens set, 0 requests to webhook, Meta and LinkedIn");

  // draft → archived
  const draftJob = mkAwaiting("Threads teaser");
  const archived = queue.saveDraft(draftJob, 12345);
  assert.equal(archived.status, "archived");
  assert.throws(() => queue.saveDraft(draftJob, 12345), queue.ApprovalError, "double-decision rejected");
  ok("save draft", "awaiting_approval → archived, re-decision rejected");

  // regenerate copy → child job + parent regenerating
  const regenJob = mkAwaiting("X thread about QR ordering");
  const childId = queue.regenerateCopy(regenJob);
  const child = runner.getJob(childId);
  assert.ok(child);
  assert.equal(child!.parentJobId, regenJob);
  assert.equal(child!.status, "queued");
  assert.equal(child!.prompt, "X thread about QR ordering");
  assert.equal(runner.getJob(regenJob)?.status, "regenerating");
  ok("regenerate copy", `child ${childId} queued, parent ${regenJob} → regenerating`);

  // approval audit rows (scoped to this run's jobs — DB persists)
  const { approvals } = await import("../src/db/schema.js");
  const { inArray } = await import("drizzle-orm");
  const rows = db
    .select()
    .from(approvals)
    .where(inArray(approvals.jobId, [pubJob, draftJob]))
    .all();
  assert.equal(rows.length, 2, "approve + draft decisions recorded");
  assert.ok(rows.every((r) => r.decidedByChatId === "12345"));
  ok("approval audit", `${rows.length} decisions logged with chat id`);

  console.log("\n" + results.join("\n"));
  console.log("\n🎨 PHASE 2 TEST PASSED — renderer, cleanup, approval queue and publishers all wired.");
} finally {
  server.close();
}
