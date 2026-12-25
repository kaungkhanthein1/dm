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

// ── Mock web pages for the fetch stage (same server) ───────────────────
// Two hostnames (127.0.0.1 + localhost) → two independent domains for
// the corroboration rules, while both hit this one listener.
const pageHtml = (which: string): string => {
  const title =
    which === "/page-a" ? "Custom POS cost for cafes" : "Cafe ordering systems compared";
  return `<!doctype html><html><head><title>${title}</title>
<style>.tracker{display:none}</style></head><body>
<nav>Home Menu About Contact</nav>
<p>A custom POS for a cafe usually starts with ordering and payments, the two parts that lose money first when they are slow.</p>
<p>Cafe owners compare custom POS cost against off-the-shelf terminals before signing any yearly contract with a vendor.</p>
<p>Ordering screens, kitchen tickets and reporting all sit inside the same custom POS system once the cafe outgrows tablets.</p>
<p>Payment fees, hardware and installation shape the total cost of a custom POS for any cafe with more than one counter.</p>
<p>Offline mode keeps the custom POS taking orders during a wifi drop, which matters in cafes with thick walls and old routers.</p>
<script>window.tracker="should never appear in passages"</script>
</body></html>`;
};

const makeResearchJson = (origin: string): Record<string, unknown> => ({
  ...RESEARCH_JSON,
  sources: [{ title: "Custom POS cost for cafes", url: `${origin}/page-a` }],
  findings: [
    {
      claim: "Ordering and payments scope drives custom POS cost for cafes",
      confidence: "high",
      evidence: [
        { url: `${origin}/page-a`, excerpt: "Payment fees, hardware and installation shape the total cost of a custom POS for any cafe with more than one counter." },
        { url: `http://localhost:${(server.address() as AddressInfo).port}/page-b`, excerpt: "Cafe owners compare custom POS cost against off-the-shelf terminals before signing any yearly contract with a vendor." },
      ],
    },
    {
      claim: "Offline mode matters when cafe wifi drops",
      confidence: "medium",
      evidence: [
        { url: `${origin}/page-a`, excerpt: "Offline mode keeps the custom POS taking orders during a wifi drop, which matters in cafes with thick walls and old routers." },
      ],
    },
    {
      claim: "Dropped: this claim carries no evidence at all",
      confidence: "low",
      evidence: [],
    },
  ],
});

// What an obedient-but-fabricating model returns: a URL nobody fetched.
const INVENTED_JSON = {
  ...RESEARCH_JSON,
  sources: [{ title: "Totally real study", url: "https://invented.example.org/fake-study" }],
  findings: [
    {
      claim: "Invented claim",
      confidence: "high",
      evidence: [{ url: "https://invented.example.org/fake-study", excerpt: "made up" }],
    },
  ],
};

// ── Dossier narratives (Phase 3) — no URLs: gates check that too ───────
const DOSSIER_JSON_EN = {
  summary:
    "Cafe POS cost is driven by ordering and payments scope, not by the licence fee. Offline mode and phased delivery are the two angles that land with owners. One finding rests on a single source, so corroborate it before presenting.",
  talkingPoints: [
    "Lead with the offline-mode angle: wifi drops mid-rush and orders still land.",
    "Phased builds beat big-bang POS replacements for multi-counter cafes.",
    "Payment fees and hardware shape total cost more than the software licence.",
    "Compare against off-the-shelf terminals before quoting a yearly contract.",
    "Single-source claim flagged in notes — verify before the stage.",
  ],
  notes:
    "The offline-mode claim comes from one domain only. Freshness window: pages read today.",
  samples: {
    items: [
      {
        title: "LinkedIn post",
        body: "Paper menus lose orders every lunch rush. We ship phased POS builds — QR ordering first, dashboard second, inventory third.",
      },
      {
        title: "Outreach opener",
        body: "Noticed you run three counters — how much of your POS spend is fees versus hardware? Happy to share a phased breakdown.",
      },
    ],
  },
};

const DOSSIER_JSON_MY = {
  summary:
    "မြန်မာနားဆင်သူများအတွက် စာအုပ်အသံဖြင့်ဖတ်ခြင်းသည် ဇာတ်လမ်းအားကောင်းခြင်းနှင့် မြန်မာစာနှင့်ကိုက်ညီခြင်းကို အဓိကထားသည်။ အခွင့်အရေးရှိသောစာအုပ်များကို အရင်းအမြစ်ဖြင့်စစ်ဆေးပြီးမှ ရွေးချယ်ရမည်။",
  talkingPoints: [
    "ပုံပြင်အားကောင်းပြီး နားထောင်ရလွယ်သောစာအုပ်များကို ဦးစားပေးရမည်။",
    "ဘာသာပြန်ခြင်းအတွက် အခွင့်အရေးကို အမြဲစစ်ဆေးရမည်။",
    "လက်ရှိမြန်မာထုတ်ဝေမှုရှိ/မရှိကို တိုင်းတာရမည်။",
  ],
  notes:
    "စကားပြောစဉ်တွင် ဘာသာစကားပြောင်းလဲမှုကို ရှောင်ကြဉ်ပါ။ ဇာတ်လမ်းအကျဉ်းကို နားဆင်သူများအတွက်ရှင်းလင်းစွာဖော်ပြပါ။",
  samples: {
    items: [
      {
        title: "ဇာတ်လမ်းအကျဉ်း",
        body: "ဒီစာအုပ်ဟာ မြို့ငယ်လေးတစ်ခုမှာနေထိုင်တဲ့လူငယ်တစ်ယောက်ရဲ့ခရီးစဉ်ကို အသံဖြင့်ဖတ်ပြပေးမယ့်အကြောင်းဖြစ်ပါတယ်။",
      },
    ],
  },
};

// The model fabricates a link the brief never verified.
const DOSSIER_INVENT_JSON = {
  ...DOSSIER_JSON_EN,
  summary: "Full details at https://evil.example.org/leak for anyone interested.",
};

// ── Phase 4: book scout fixtures (three rights cases) ─────────────────
const TODAY = new Date().toISOString().slice(0, 10);

const makeScoutJson = (origin: string): Record<string, unknown> => {
  const otherHost = origin.replace("127.0.0.1", "localhost"); // second domain
  return {
    books: [
      {
        // Score 8.2 → rank 1, but IN COPYRIGHT → commentary only.
        title: "Modern Shadows",
        author: "A. Tan",
        summary: "Contemporary novel from 2011.",
        whyFit: "Great story, but modern rights are unclear.",
        scores: { storyStrength: 10, burmeseFit: 5, existingBurmeseEdition: 9 },
        rights: {
          status: "in_copyright",
          jurisdiction: "US",
          authorDeathYear: null,
          textProvenance: { kind: "original", detail: "" },
          translationStatus: "unknown",
          sourceUrl: `${otherHost}/page-b`,
          verifiedAt: TODAY,
        },
        source: {
          title: "Cafe ordering systems compared",
          url: `${otherHost}/page-b`,
        },
      },
      {
        // Score 7.8 → rank 2, PD ORIGINAL → full reading allowed.
        title: "The River Boat",
        author: "K. Maung",
        summary: "A boatman's journey down the Irrawaddy, first printed 1952.",
        whyFit: "Strong arc, natural spoken Burmese, public-domain original.",
        scores: { storyStrength: 9, burmeseFit: 8, existingBurmeseEdition: 6 },
        rights: {
          status: "public_domain",
          jurisdiction: "MM",
          authorDeathYear: 1968,
          textProvenance: { kind: "original", detail: "first printing 1952" },
          translationStatus: "unknown",
          sourceUrl: `${origin}/page-a`,
          verifiedAt: TODAY,
        },
        source: { title: "Custom POS cost for cafes", url: `${origin}/page-a` },
      },
      {
        // Score 6.3 → rank 3, verification from 2019 → aged to unknown.
        title: "Old Tales",
        author: "U. Ba",
        summary: "Folk tales collection with a 1960s Burmese translation.",
        whyFit: "Fits the taste, but the rights verification is years old.",
        scores: { storyStrength: 6, burmeseFit: 9, existingBurmeseEdition: 4 },
        rights: {
          status: "public_domain",
          jurisdiction: "MM",
          authorDeathYear: 1973,
          textProvenance: { kind: "translation", detail: "1960s Burmese translation" },
          translationStatus: "unknown",
          sourceUrl: `${origin}/page-a`,
          verifiedAt: "2019-01-01",
        },
        source: { title: "Custom POS cost for cafes", url: `${origin}/page-a` },
      },
    ],
  };
};

// A scout that cites a page nobody fetched — must fail, not render.
const makeScoutInventJson = (origin: string): Record<string, unknown> => ({
  books: [
    {
      title: "Totally Real Book",
      author: "N. Body",
      summary: "Exists, honestly.",
      whyFit: "n/a",
      scores: { storyStrength: 8, burmeseFit: 8, existingBurmeseEdition: 8 },
      rights: {
        status: "public_domain",
        jurisdiction: "MM",
        authorDeathYear: 1950,
        textProvenance: { kind: "original", detail: "" },
        translationStatus: "unknown",
        sourceUrl: "https://invented.example.org/never-fetched",
        verifiedAt: TODAY,
      },
      source: { title: "Fake", url: "https://invented.example.org/never-fetched" },
    },
  ],
});

// ── Phase 4: episode plan (model overclaims twice) ────────────────────
const EPISODE_JSON = {
  mode: "full-reading", // the model claims full reading — code must force the rights mode
  episodes: [
    { n: 1, title: "စတင်မိတ်ဆက်ခြင်း", summary: "ဇာတ်လမ်းအကြောင်းအကျဉ်းချုပ်", minutes: 10, verbatim: false },
    { n: 2, title: "စာပိုဒ်ဖတ်ခြင်း", summary: "စာအုပ်ကို စာပိုဒ်အတိုင်း ဖတ်ပြမည့်အစီအစဉ်", minutes: 15, verbatim: true },
    { n: 3, title: "နောက်ဆုံးဆွေးနွေးခြင်း", summary: "အဆုံးသတ်ချိန်", minutes: 8, verbatim: false },
  ],
  scriptOpening:
    "မင်္ဂလာပါခင်ဗျာ၊ ဒီအသံဖြင့်ဖတ်ခြင်းအစီအစဉ်ကို ကြိုဆိုပါတယ်။ ဒီဇာတ်လမ်းကို သင့်အား အသံဖြင့် တစ်ပိုဒ်ချင်း ဖတ်ပြပါမယ်။",
  needsNarratorReview: false, // the model claims it's final — code must force true
  titles: { my: "မြစ်လှေသား", en: "The River Boat" },
  description: {
    my: "မြန်မာနားဆင်သူများအတွက် အသံဖြင့်ဖတ်ခြင်းအစီအစဉ်။",
    en: "Audiobook series for Burmese listeners.",
  },
  keywords: {
    my: ["မြန်မာစာအုပ်", "အသံဖြင့်ဖတ်ခြင်း", "ပုံပြင်"],
    en: ["burmese audiobook", "public domain", "story"],
  },
  notes: "နားဆင်သူအတွက် ထုတ်လုပ်ရေးမှတ်စု (မူကြမ်း)",
};

// Phase A2: counts the dossier language-guard attempts (1st English, 2nd Burmese).
let langGuardAttempt = 0;
// Phase B: counts the invented-url corrective retry (1st invents, 2nd clean).
let urlFixAttempt = 0;
// Phase B: the system prompt of the last request (machine-check rule) and a
// one-shot malformed-JSON reply so chatJson's retry path gets exercised.
let lastSystem = "";
let brokenJsonLeft = 1;

const server = createServer((req, res) => {
  const path = (req.url ?? "/").split("?")[0]!;
  // Web endpoints for the research fetch stage.
  if (path === "/robots.txt") {
    res.setHeader("content-type", "text/plain");
    res.end("User-agent: *\nDisallow: /private/\n");
    return;
  }
  if (path === "/page-a" || path === "/page-b") {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(pageHtml(path));
    return;
  }
  if (path === "/private/secret") {
    res.setHeader("content-type", "text/html");
    res.end("<html><body><p>robots said no</p></body></html>");
    return;
  }
  if (path === "/dead") {
    res.statusCode = 404;
    res.end("not found");
    return;
  }
  if (path === "/file.pdf") {
    res.setHeader("content-type", "application/pdf");
    res.end("%PDF-1.4 mock");
    return;
  }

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
    lastSystem = system;
    const mentionsBroken = parsed.messages.some((m) => m.content.includes("BROKENJSON"));

    res.setHeader("content-type", "application/json");
    const reply = (content: string) =>
      res.end(
        JSON.stringify({
          choices: [{ message: { content } }],
          // Phase B: real providers return usage — the client now logs it.
          usage: { prompt_tokens: 111, completion_tokens: 22 },
        })
      );

    if (mentionsBroken) {
      // Phase B: first reply is garbage → chatJson must retry and log it.
      calls.push("brokenjson");
      if (brokenJsonLeft > 0) {
        brokenJsonLeft -= 1;
        reply("this is not json at all");
      } else {
        reply(JSON.stringify({ ok: true }));
      }
    } else if (system.includes("match a research topic")) {
      calls.push("service-pick");
      reply("pos-saas-solutions"); // plain-text service pick
    } else if (system.includes("Classify the operator's message")) {
      calls.push("intent");
      reply(JSON.stringify({ intent: "chat", reply: "Short reply from the mock." }));
    } else if (user.includes("Research topic: INVENT")) {
      calls.push("research-invent");
      reply(JSON.stringify(INVENTED_JSON));
    } else if (user.includes("Research topic")) {
      calls.push("research");
      reply(JSON.stringify(makeResearchJson(`http://127.0.0.1:${port}`)));
    } else if (user.includes("DOSSIER REQUEST") && user.includes("Topic: LANGBAD")) {
      // Phase A2: always English → the guard must retry once, then fail.
      calls.push("dossier-langbad");
      reply(JSON.stringify(DOSSIER_JSON_EN));
    } else if (user.includes("DOSSIER REQUEST") && user.includes("Topic: LANGGUARD")) {
      // Phase A2: English first, Burmese on the retry → succeeds.
      langGuardAttempt++;
      calls.push(`dossier-langguard-${langGuardAttempt}`);
      reply(JSON.stringify(langGuardAttempt === 1 ? DOSSIER_JSON_EN : DOSSIER_JSON_MY));
    } else if (user.includes("DOSSIER REQUEST") && user.includes("Topic: INVENT")) {
      calls.push("dossier-invent");
      reply(JSON.stringify(DOSSIER_INVENT_JSON));
    } else if (user.includes("DOSSIER REQUEST") && user.includes("Topic: URLFIX")) {
      // Phase B: invents a url on attempt 1, cleans up on the SOURCE RETRY.
      urlFixAttempt++;
      calls.push(`dossier-urlfix-${urlFixAttempt}`);
      reply(JSON.stringify(urlFixAttempt === 1 ? DOSSIER_INVENT_JSON : DOSSIER_JSON_EN));
    } else if (user.includes("DOSSIER REQUEST")) {
      calls.push("dossier");
      reply(
        JSON.stringify(user.includes("Language: my") ? DOSSIER_JSON_MY : DOSSIER_JSON_EN)
      );
    } else if (user.includes("BOOK SCOUT REQUEST") && user.includes("SCOUT INVENT")) {
      calls.push("scout-invent");
      reply(JSON.stringify(makeScoutInventJson(`http://127.0.0.1:${port}`)));
    } else if (user.includes("BOOK SCOUT REQUEST")) {
      calls.push("scout");
      reply(JSON.stringify(makeScoutJson(`http://127.0.0.1:${port}`)));
    } else if (user.includes("EPISODE REQUEST")) {
      calls.push("episode");
      reply(JSON.stringify(EPISODE_JSON));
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
// Isolated page cache so fetch-stage tests never touch data/cache.
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const pageCacheDir = mkdtempSync(join(tmpdir(), "dm-page-cache-"));
process.env.PAGE_CACHE_DIR = pageCacheDir;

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
  // Offline (no search/fetch): nothing was verified, so nothing may be cited.
  assert.equal(brief.sources.length, 0, "offline run strips unverifiable sources");
  assert.equal(brief.findings.length, 0, "offline run ships no findings");
  assert.equal(brief.references.length, 0, "offline run ships no references");
  assert.equal(brief.sourceNote, "Web search is not set up.", "the brief says why it has no sources");

  // Every way of ending up without sources is named, and a failed search
  // (bad key, provider down) reaches the operator instead of only the log.
  const { env } = await import("../src/config.js");
  const { formatResearch, formatContent, qualityLine } = await import("../src/telegram/format.js");
  const noteFor = async (deps: NonNullable<Parameters<typeof runResearch>[2]>) =>
    (await runResearch("custom POS for cafes", tenant, deps)).sourceNote ?? "";
  assert.match(await noteFor({ search: async () => [] }), /returned no results/);
  assert.match(
    await noteFor({ search: async () => [{ title: "x", url: `http://127.0.0.1:${port}/dead`, snippet: "" }] }),
    /None of the 1 pages/
  );
  const realFetch = globalThis.fetch;
  const savedSearch = { SEARCH_PROVIDER: env.SEARCH_PROVIDER, SEARCH_API_KEY: env.SEARCH_API_KEY };
  Object.assign(env, { SEARCH_PROVIDER: "tavily", SEARCH_API_KEY: "test-search-key" });
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
    String(input).includes("api.tavily.com")
      ? new Response("{}", { status: 401 })
      : realFetch(input, init)) as typeof fetch;
  let failedSearch;
  try {
    failedSearch = await runResearch("custom POS for cafes", tenant);
  } finally {
    globalThis.fetch = realFetch;
    Object.assign(env, savedSearch);
  }
  assert.match(failedSearch.sourceNote ?? "", /^\d+ web searches failed \(Tavily 401\)\.$/);
  const failedText = formatResearch(failedSearch, "job-x");
  assert.ok(failedText.includes("NO QUOTED SOURCES") && failedText.includes("Tavily 401"), "Telegram shows the reason");
  assert.ok(!failedText.includes("test-search-key"), "the search key never reaches a message");
  ok("research without sources", "search off, failed, empty and unreadable pages are each reported");
  ok("research pipeline (mock LLM)", `${llmCalls} LLM call(s), ${brief.communities.length} communities`);

  // ── Phase 2: fetch stage → passages → verification gates → registry ──
  runner.syncTenants(); // initDb + tenant rows (source_registry FK)
  const fetchMod = await import("../src/research/fetch.js");
  const regMod = await import("../src/research/registry.js");
  const evMod = await import("../src/research/evidence.js");

  // Unit: robots parsing — our groups only (`*` / dm-agent).
  assert.deepEqual(fetchMod.parseRobots("User-agent: *\nDisallow: /private/\n"), ["/private/"]);
  assert.deepEqual(fetchMod.parseRobots("User-agent: otherbot\nDisallow: /\n"), []);
  // Unit: HTML → text strips scripts and nav.
  const extracted = fetchMod.htmlToText(pageHtml("/page-a"));
  assert.ok(!extracted.text.includes("should never appear"), "script content stripped");
  assert.ok(!extracted.text.includes("Home Menu About"), "nav content stripped");
  assert.equal(extracted.title, "Custom POS cost for cafes");
  // Unit: deterministic scoring (never LLM-assigned).
  const policy = tenant.sources;
  assert.equal(
    regMod.scoreSource({ domain: "example.gov", tierIndex: 0, trusted: false, blocked: false, ageDays: 0, maxAgeDays: 730, timesUsed: 0 }),
    70,
    "primary tier + gov bonus"
  );
  assert.equal(
    regMod.scoreSource({ domain: "spam.example", tierIndex: -1, trusted: false, blocked: true, ageDays: 0, maxAgeDays: 730, timesUsed: 0 }),
    0,
    "blocked domains score 0"
  );
  const fresh = regMod.scoreSource({ domain: "a.example", tierIndex: -1, trusted: false, blocked: false, ageDays: 1, maxAgeDays: 730, timesUsed: 0 });
  const stale = regMod.scoreSource({ domain: "a.example", tierIndex: -1, trusted: false, blocked: false, ageDays: 900, maxAgeDays: 730, timesUsed: 0 });
  assert.equal(stale, fresh - 15, "freshness penalty is a fixed −15");
  assert.equal(
    regMod.scoreSource({ domain: "a.example", tierIndex: -1, trusted: false, blocked: false, ageDays: null, maxAgeDays: 730, timesUsed: 99 }),
    35,
    "usage bonus caps at +10"
  );
  assert.equal(regMod.tierIndex("co-define.vercel.app", policy), 0, "first-party = primary");
  assert.equal(regMod.tierIndex("nextjs.org", policy), 1, "policy secondary tier");
  assert.equal(regMod.tierIndex("unknown.example", policy), -1, "unlisted stays -1");
  assert.ok(evMod.clipExcerpt(Array.from({ length: 40 }, (_, i) => `w${i}`).join(" ")).split(/\s+/).length <= 25, "excerpt clipped to <25 words");

  // Fetch stage: two verified pages, three honest skips, capped passages.
  const origin = `http://127.0.0.1:${port}`;
  const searchHits = [
    { title: "Custom POS cost for cafes", url: `${origin}/page-a`, snippet: "custom POS cost" },
    { title: "Cafe ordering systems compared", url: `http://localhost:${port}/page-b`, snippet: "ordering systems" },
    { title: "Secret", url: `${origin}/private/secret`, snippet: "" },
    { title: "Dead", url: `${origin}/dead`, snippet: "" },
    { title: "PDF", url: `${origin}/file.pdf`, snippet: "" },
  ];
  const firstFetch = await fetchMod.fetchResearchPages(searchHits, "custom POS for cafes");
  assert.equal(firstFetch.pages.length, 2, "only 2xx HTML pages count");
  assert.equal(firstFetch.fetchedCount, 4, "dead + pdf fetched then rejected; robots page never fetched");
  const reasons = firstFetch.skipped.map((s) => s.reason);
  assert.ok(reasons.includes("robots-disallow"), `robots honored: ${reasons.join(",")}`);
  assert.ok(reasons.includes("http-404"), "dead URL filtered");
  assert.ok(reasons.includes("not-html"), "non-HTML filtered");
  assert.ok(firstFetch.passages.length > 0 && firstFetch.passages.length <= 30, "job passage cap");
  const perPage = firstFetch.passages.filter((p) => p.url.endsWith("/page-a")).length;
  assert.ok(perPage > 0 && perPage <= 5, `per-page passage cap (got ${perPage})`);
  assert.ok(firstFetch.passages.every((p) => !p.text.includes("should never appear")), "passages never contain script text");
  assert.ok(firstFetch.verifiedUrls.includes(`${origin}/page-a`), "page-a verified");
  assert.ok(firstFetch.verifiedUrls.includes(`http://localhost:${port}/page-b`), "page-b verified (second domain)");
  const cachedFetch = await fetchMod.fetchResearchPages(searchHits, "custom POS for cafes");
  assert.equal(cachedFetch.cacheHits, 2, "second run served verified pages from cache");
  assert.equal(cachedFetch.fetchedCount, 2, "only the uncacheable failures (404, pdf) refetch");

  // Full pipeline with the fetch stage wired in (offline deps).
  const researchDeps = { search: async () => searchHits };
  const brief2 = await runResearch("custom POS for cafes", tenant, researchDeps);
  assert.equal(brief2.sources.length, 1, "only cited, verified sources survive");
  assert.equal(brief2.findings.length, 2, "claim without evidence dropped");
  const twoDomain = brief2.findings.find((f) => f.claim.startsWith("Ordering and payments"));
  const oneDomain = brief2.findings.find((f) => f.claim.startsWith("Offline mode"));
  assert.equal(twoDomain?.singleSource, false, "two domains → not single source");
  assert.equal(oneDomain?.singleSource, true, "one domain → labelled single source");
  assert.ok(
    brief2.findings.every((f) => f.evidence.every((e) => e.excerpt.split(/\s+/).length <= 25)),
    "every evidence excerpt is <25 words"
  );
  assert.equal(brief2.references.length, 2, "ranked references for every cited URL");
  assert.equal(brief2.sourceNote, undefined, "a sourced brief carries no warning");
  assert.ok(!formatResearch(brief2, "job-y").includes("NO QUOTED SOURCES"));
  const partial = await runResearch("custom POS for cafes", tenant, {
    search: async (_t, _tenant, failures) => {
      failures?.push("Tavily 500");
      return searchHits;
    },
  });
  assert.match(partial.sourceNote ?? "", /1 web search failed \(Tavily 500\), so some sources may be missing/);
  assert.deepEqual(brief2.references.map((r) => r.rank), [1, 2], "ranks are 1-based, ordered");
  assert.ok(
    brief2.references.every((r) => r.why.length > 10 && r.domain.length > 0),
    "every reference carries a one-line why-trusted"
  );
  assert.ok((brief2.estimatedInputTokens ?? 0) > 500, "estimated tokens reported");

  const { db: regDb } = await import("../src/db/client.js");
  const { sourceRegistry } = await import("../src/db/schema.js");
  const regRows = regDb.select().from(sourceRegistry).all().filter((r) => r.tenantSlug === "co-define");
  const rowA = regRows.find((r) => r.domain === "127.0.0.1");
  const rowB = regRows.find((r) => r.domain === "localhost");
  assert.ok(rowA && rowB, "source registry rows created for cited domains");
  assert.ok((rowA?.timesUsed ?? 0) >= 1 && (rowB?.timesUsed ?? 0) >= 1, "citations counted");
  assert.equal(rowA?.tier, "unlisted", "domain outside policy tiers is unlisted");
  assert.ok((rowA?.authorityScore ?? 0) > 0 && (rowA?.authorityScore ?? 0) <= 100, "score in 0..100");

  // Invention gate: a URL that was never fetched fails the job.
  await assert.rejects(
    () => runResearch("INVENT sources for POS", tenant, researchDeps),
    /invented a source/,
    "LLM-cited unknown URL must fail, not render"
  );
  ok(
    "fetch → passages → gates → registry",
    `${firstFetch.pages.length} pages · ${firstFetch.passages.length} passages · ${brief2.findings.length} findings (1 single-source) · ${brief2.references.length} ranked refs · ~${brief2.estimatedInputTokens} tokens · invention gate holds`
  );

  // ── Phase 3: dossiers (narrative language + citation gates) ──────────
  const { runDossier, assertNoInventedUrls, verifiedUrlsOf } = await import(
    "../src/dossier/pipeline.js"
  );

  const dEn = await runDossier({ topic: brief2.topic, brief: brief2, tenant, language: "en" });
  assert.equal(dEn.language, "en");
  assert.equal(dEn.samples.kind, "company", "company workspace gets posts/outreach samples");
  assert.equal(dEn.findings.length, brief2.findings.length, "findings carried from the gated brief");
  assert.deepEqual(dEn.references.map((r) => r.rank), [1, 2], "ranked references carried over");
  assert.ok(dEn.talkingPoints.length >= 3 && dEn.summary.length > 50, "narrative sections present");
  assert.ok(dEn.samples.items.length >= 2, "ready-to-use samples present");

  // Gate unit: any narrative URL outside the verified brief fails.
  assert.throws(
    () =>
      assertNoInventedUrls(
        { ...dEn, summary: "see https://evil.example.org/x" },
        verifiedUrlsOf(brief2)
      ),
    /invented a source/,
    "narrative invention rejected"
  );
  // And through the real LLM path: fabricated link → job fails, not renders.
  await assert.rejects(
    () => runDossier({ topic: "INVENT dossier", brief: brief2, tenant, language: "en" }),
    /invented a source/,
    "dossier with an unverified URL must fail"
  );
  // Phase B: one corrective retry when the model hallucinates a link —
  // the live proof run died on a single invented invite URL.
  const urlBefore = calls.filter((c) => c.startsWith("dossier-urlfix")).length;
  const fixed = await runDossier({ topic: "URLFIX dossier", brief: brief2, tenant, language: "en" });
  assert.equal(
    calls.filter((c) => c.startsWith("dossier-urlfix")).length,
    urlBefore + 2,
    "invented url retried exactly once"
  );
  assert.ok(
    !fixed.summary.includes("evil.example.org"),
    "retried dossier no longer carries the invented link"
  );

  // Channel workspace: Burmese narrative, channel samples.
  const chTenant = loadTenant("audiobooks");
  const dMy = await runDossier({ topic: brief2.topic, brief: brief2, tenant: chTenant, language: "my" });
  assert.equal(dMy.language, "my");
  assert.equal(dMy.samples.kind, "channel", "channel workspace gets episode/script samples");
  assert.ok(/[\u1000-\u109F]/.test(dMy.summary), "Burmese narrative is written in Burmese");
  assert.ok(
    dMy.talkingPoints.every((t) => /[\u1000-\u109F]/.test(t)),
    "talking points in Burmese too"
  );

  // Phase A2: the guard is code — English wearing a `my` label is retried
  // once, then fails the job with a readable error.
  const langBefore = calls.filter((c) => c.startsWith("dossier-lang")).length;
  const g1 = await runDossier({ topic: "LANGGUARD", brief: brief2, tenant: chTenant, language: "my" });
  const mySys = lastSystem;
  assert.ok(/[\u1000-\u109F]/.test(g1.summary), "language guard: retry produced Burmese");
  const gCalls = calls.filter((c) => c.startsWith("dossier-lang"));
  assert.equal(gCalls.length - langBefore, 2, "language guard retries exactly once");
  await assert.rejects(
    () => runDossier({ topic: "LANGBAD", brief: brief2, tenant: chTenant, language: "my" }),
    /Burmese-language guard failed/,
    "persistent English output fails readably after one retry"
  );
  assert.ok(
    calls.filter((c) => c === "dossier-langbad").length === 2,
    "LANGBAD made exactly two LLM calls (attempt + retry)"
  );
  // English jobs are untouched by the guard.
  const enBefore = calls.filter((c) => c === "dossier").length;
  await runDossier({ topic: brief2.topic, brief: brief2, tenant, language: "en" });
  assert.equal(calls.filter((c) => c === "dossier").length, enBefore + 1, "no retry for language en");

  // Phase B fix 2: the machine-checked rule is stated up front — both live
  // Burmese runs failed attempt 1 before the prompt said so. `mySys` is the
  // prompt of the LANGGUARD run above; `lastSystem` is now the English one.
  assert.ok(
    mySys.includes("MACHINE CHECK (Burmese)"),
    "my dossier prompt states the machine-checked Burmese rule"
  );
  assert.ok(
    !lastSystem.includes("MACHINE CHECK"),
    "en dossier prompt carries no Burmese machine-check rule"
  );

  // The guard itself: pure share math + field rules (unit, no LLM).
  const lang = await import("../src/content/language.js");
  assert.equal(lang.myanmarShare("မြန်မာစာအုပ်"), 1, "pure Burmese → share 1");
  assert.equal(lang.myanmarShare("an all-english sentence"), 0, "pure English → share 0");
  assert.equal(
    lang.languageViolations([{ name: "summary", text: "Entirely English narrative here." }], "my").length,
    1,
    "English field flagged for language my"
  );
  assert.equal(
    lang.languageViolations([{ name: "summary", text: "Entirely English narrative here." }], "en").length,
    0,
    "language en never flagged"
  );
  assert.equal(
    lang.languageViolations([{ name: "brand", text: "OK" }], "my").length,
    0,
    "too-short field is not judged"
  );
  assert.throws(
    () => lang.assertLanguage([{ name: "summary", text: "still english after retry" }], "my"),
    /Burmese-language guard failed/,
    "assertLanguage throws a readable LanguageError"
  );
  ok(
    "dossier pipeline",
    `en company + my channel · ${dEn.findings.length} findings carried · ${dEn.samples.items.length}/${dMy.samples.items.length} samples · invention gate holds`
  );

  // ── Phase 4: rights gate → book scout → episode plan ────────────────
  const rights = await import("../src/channel/rights.js");
  const scout = await import("../src/channel/scout.js");
  const episodeMod = await import("../src/channel/episode.js");
  const ch = chTenant.channel!;
  const today = new Date().toISOString().slice(0, 10);
  const mkRights = (over: Record<string, unknown>) => rights.bookRightsSchema.parse(over);

  // Rights gate units (amendment 2 — all decided in code).
  const pdOriginal = rights.readingDecision(
    mkRights({
      status: "public_domain",
      jurisdiction: "MM",
      authorDeathYear: 1968,
      textProvenance: { kind: "original", detail: "" },
      sourceUrl: "https://x.example/a",
      verifiedAt: today,
    }),
    ch
  );
  assert.equal(pdOriginal.allowed, true, "PD original → full reading");
  assert.equal(pdOriginal.mode, "full-reading");

  const pdUnknownTranslation = rights.readingDecision(
    mkRights({
      status: "public_domain",
      jurisdiction: "MM",
      authorDeathYear: 1968,
      textProvenance: { kind: "translation", detail: "1960s translation" },
      translationStatus: "unknown",
      sourceUrl: "https://x.example/a",
      verifiedAt: today,
    }),
    ch
  );
  assert.equal(
    pdUnknownTranslation.allowed,
    false,
    "PD original + unknown translation → NO full-reading plan"
  );
  assert.ok(
    pdUnknownTranslation.reason.includes("translation"),
    pdUnknownTranslation.reason
  );

  const pdKnownTranslation = rights.readingDecision(
    mkRights({
      status: "public_domain",
      jurisdiction: "MM",
      authorDeathYear: 1968,
      textProvenance: { kind: "translation", detail: "PD translation" },
      translationStatus: "public_domain",
      sourceUrl: "https://x.example/a",
      verifiedAt: today,
    }),
    ch
  );
  assert.equal(pdKnownTranslation.allowed, true, "PD work + PD translation → full reading");

  const staleRights = rights.readingDecision(
    mkRights({
      status: "public_domain",
      jurisdiction: "MM",
      authorDeathYear: 1973,
      textProvenance: { kind: "original", detail: "" },
      sourceUrl: "https://x.example/a",
      verifiedAt: "2019-01-01",
    }),
    ch
  );
  assert.equal(staleRights.status, "unknown", "verification ages back to unknown");
  assert.equal(staleRights.allowed, false, "stale → commentary only");

  const noDate = rights.readingDecision(
    mkRights({ status: "public_domain", textProvenance: { kind: "original", detail: "" } }),
    ch
  );
  assert.equal(noDate.status, "unknown", "no verifiedAt → unknown (conservative)");

  const requiredFields = [
    "status",
    "jurisdiction",
    "authorDeathYear",
    "textProvenance",
    "sourceUrl",
    "verifiedAt",
  ];
  for (const f of requiredFields) {
    assert.ok(f in mkRights({}), `rights.${f} is always present after parse`);
  }
  ok(
    "rights gate",
    `PD original ✓ · PD+unknown translation ✗ · stale → unknown · ${requiredFields.length} required fields`
  );

  // Scout: offline ships nothing; online ranks by code-computed score.
  const offlineScout = await scout.runScout("public-domain books", chTenant);
  assert.equal(offlineScout.books.length, 0, "offline scout ships zero books");

  const report = await scout.runScout(
    "public-domain books for Burmese narration",
    chTenant,
    researchDeps
  );
  assert.equal(report.books.length, 3, "three fixture books ranked");
  assert.deepEqual(
    report.books.map((b) => b.rank),
    [1, 2, 3],
    "ranks are 1-based and ordered"
  );
  assert.equal(report.language, "my", "channel scout reports its language");
  assert.equal(report.books[0]!.title, "Modern Shadows", "rank 1 = highest composite");
  assert.equal(report.books[0]!.compositeScore, 8.2, "composite computed in code");
  assert.equal(report.books[1]!.compositeScore, 7.8);
  assert.equal(report.books[2]!.compositeScore, 6.3);
  assert.equal(report.books[1]!.reading.mode, "full-reading", "PD original eligible");
  assert.equal(
    report.books[0]!.reading.mode,
    "commentary-only",
    "in-copyright book gated despite top score"
  );
  assert.equal(report.books[2]!.reading.status, "unknown", "stale verification aged");
  assert.equal(report.books[2]!.reading.mode, "commentary-only");
  assert.equal(
    scout.compositeScore({ storyStrength: 10, burmeseFit: 10, existingBurmeseEdition: 10 }),
    10,
    "weights sum to 1"
  );
  assert.equal(
    scout.SCOUT_WEIGHTS.storyStrength +
      scout.SCOUT_WEIGHTS.burmeseFit +
      scout.SCOUT_WEIGHTS.existingBurmeseEdition,
    1,
    "fixed weights sum to 1 — the composite is a pure function of the scores"
  );

  await assert.rejects(
    () => scout.runScout("SCOUT INVENT books", chTenant, researchDeps),
    /invented a source/,
    "a scout source outside the verified set must fail the job"
  );
  ok(
    "book scout",
    `${report.books.length} books · ranks ${report.books.map((b) => b.compositeScore).join("/")} · 1 full-reading eligible · invention gate holds`
  );

  // Episode: rights mode forced over the model's claims.
  const inCopyrightBook = report.books.find((b) => b.title === "Modern Shadows")!;
  const pdBook = report.books.find((b) => b.title === "The River Boat")!;
  const staleBook = report.books.find((b) => b.title === "Old Tales")!;

  const planC = await episodeMod.runEpisode({ book: inCopyrightBook, tenant: chTenant });
  assert.equal(planC.mode, "commentary-only", "code forces the rights mode");
  assert.equal(planC.episodes.length, 2, "verbatim episode stripped without rights");
  assert.ok(
    planC.episodes.every((e) => !e.verbatim),
    "no verbatim episode survives the gate"
  );
  assert.equal(
    planC.needsNarratorReview,
    true,
    "model said false — code forces 'needs the narrator's review'"
  );
  assert.ok(
    planC.notes.includes("in copyright"),
    `rights reason surfaces in notes: ${planC.notes}`
  );
  assert.ok(/[\u1000-\u109F]/.test(planC.scriptOpening), "script opening is Burmese");
  assert.ok(
    planC.titles.my && planC.titles.en && planC.keywords.my.length > 0 && planC.keywords.en.length > 0,
    "bilingual titles + keywords"
  );
  // Phase B fix 2: same machine-check rule stated in the episode prompt.
  assert.ok(
    lastSystem.includes("MACHINE CHECK (Burmese)"),
    "my episode prompt states the machine-checked Burmese rule"
  );

  const planPd = await episodeMod.runEpisode({ book: pdBook, tenant: chTenant });
  assert.equal(planPd.mode, "full-reading", "verified PD original may be read in full");
  assert.equal(planPd.episodes.length, 3, "full-reading keeps all episodes");
  assert.equal(planPd.episodes.filter((e) => e.verbatim).length, 1);

  const planStale = await episodeMod.runEpisode({ book: staleBook, tenant: chTenant });
  assert.equal(planStale.mode, "commentary-only", "stale rights → commentary only");

  // Narrative URL gate: anything but the book's own verified source fails.
  assert.throws(
    () =>
      episodeMod.assertNoInventedUrls(
        { ...planPd, notes: "see https://evil.example.org/x" },
        new Set([pdBook.source.url])
      ),
    /invented a source/,
    "episode narrative invention rejected"
  );
  ok(
    "episode plan",
    `in-copyright: ${planC.episodes.length} eps (verbatim stripped) · PD: full-reading ${planPd.episodes.length} eps · stale: ${planStale.mode} · narrator review forced`
  );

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
  // Search is off in this test, so the brief has no sources: never "grounded".
  assert.equal(out.quality?.grounded, false, "a brief without sources does not ground a post");
  for (const text of [qualityLine(out), formatContent(out, cJob, "x")]) {
    assert.ok(text.includes("NOT GROUNDED") && text.includes("Web search is not set up."), text.slice(0, 300));
  }
  const { runCreate: createWith } = await import("../src/content/copywriter.js");
  const sourcedPkg = await createWith("LinkedIn post about POS for cafes", tenant, brief2, { source: "linked" });
  assert.equal(sourcedPkg.quality.grounded, true, "a sourced brief still grounds a post");
  assert.ok(qualityLine(sourcedPkg).includes("🔎 grounded"));
  // Pages listed without a quoted passage do not ground anything.
  const pagesOnly = { ...brief2, findings: [] };
  const pagesPkg = await createWith("LinkedIn post about POS for cafes", tenant, pagesOnly, { source: "linked" });
  assert.equal(pagesPkg.quality.grounded, false, "a bare list of pages does not ground a post");
  assert.ok(formatResearch(pagesOnly, "job-z").includes("NO QUOTED SOURCES"), "Telegram says the brief has no quotes");
  assert.ok(runner.researchForJob(cJob), "auto-research brief must be persisted for the job");

  // Claim checks: numbers and client names, against quotes, the brief and the workspace files.
  const { checkClaims, numbersIn } = await import("../src/content/claims.js");
  const { claimLines } = await import("../src/telegram/format.js");
  const coDefine = loadTenant("co-define");
  const research = {
    painPoints: ["Teams lose 45% of orders"],
    findings: [{ claim: "Fees reach $90", evidence: [{ url: "https://example.com/a", excerpt: "rework fell by 30 percent in 1,200 shops" }] }],
  };
  const post = (caption: string) => ({ channels: [{ channel: "linkedin", caption }] });
  const check = (caption: string, prompt = "") =>
    Object.fromEntries(checkClaims(post(caption), coDefine, [research], prompt).map((c) => [c.text, c]));

  const nums = check("Rework fell 30%. We save 45% and 62%. Fees hit $90. Seen in 1200 shops. Doesn't break at 2am. Ships in 7 days.", "ship in 7 days");
  assert.equal(nums["30%"]?.status, "quoted", "30% matches '30 percent' in the quote");
  assert.equal(nums["30%"]?.quote?.url, "https://example.com/a");
  assert.equal(nums["1200"]?.status, "quoted", "1200 matches 1,200");
  assert.equal(nums["45%"]?.status, "missing", "dm's own notes are not a source");
  assert.ok(nums["45%"]?.found.includes("AI-written"));
  assert.equal(nums["$90"]?.status, "missing", "a finding's AI wording is not its quote");
  assert.equal(nums["62%"]?.status, "missing");
  assert.equal(nums["2am"]?.status, "record", "the workspace files say 2am");
  assert.equal(nums["7"]?.status, "record", "the operator typed 7 in the brief");
  assert.equal(check("Costs $30.")["$30"]?.status, "missing", "$30 is not 30 percent");
  assert.equal(check("Only 3% left.")["3%"]?.status, "missing", "3% is not part of 30%");
  assert.deepEqual(
    numbersIn("thirty percent, ten times, ၅၀%, doubled").map((n) => n.key).sort(),
    ["10x", "30%", "50%", "doub"],
    "spelled-out and Burmese numbers are read"
  );
  assert.deepEqual(
    check("[Visual: 3 phones]\nBeat 1: Scan. Maps 1:1, open 24/7, see https://a.co/99"),
    {},
    "directions, numbering, set phrases and links are not claims"
  );

  const names = check("We built Mingalar Menu in Figma. We also built Golden Duck. Case study: Lotus Tea House. We built QR POS tools with React.");
  assert.equal(names["Mingalar Menu"]?.status, "record");
  assert.equal(names["Mingalar Menu and Figma"]?.status, "missing", "the case study does not mention Figma");
  assert.equal(names["Golden Duck"]?.status, "missing", "an unknown client is reported");
  assert.equal(names["Lotus Tea House"]?.status, "missing");
  assert.equal(Object.keys(names).length, 4, `no false client names: ${Object.keys(names).join(", ")}`);

  const twice = checkClaims(post("Save 62% on rent. Lose 62% of staff."), coDefine, []);
  assert.equal(twice.length, 1);
  assert.equal(twice[0]?.sentences.length, 2, "every sentence with the number is kept");
  const alert = claimLines(twice, "job-x").join("\n");
  assert.ok(alert.includes("1 WITHOUT A SOURCE") && alert.includes("62% (LinkedIn)"), alert);
  assert.ok(claimLines([], "job-x").join().includes("Read everything else yourself"), "a clean result still states its limit");
  ok("claim checks", "numbers and client names against quotes, brief and files");
  assert.deepEqual(out.quality?.specFailures ?? ["missing"], [], "create job must ship spec-clean");
  ok(
    "job state machine + auto-research grounding",
    `queued→awaiting_approval · grounding ${out.grounding?.source} · substance ${out.scores?.substance}`
  );

  // Dossier job: reuses the linked research brief, exports MD + PDF.
  const dJob = runner.createJob("co-define", "dossier", "custom POS for cafes", {
    researchJobId: rJob,
  });
  await runner.runJob(dJob);
  assert.equal(runner.getJob(dJob)?.status, "completed", "dossier job completes");
  const dOut = JSON.parse(runner.getJob(dJob)?.outputJson ?? "{}");
  assert.ok(dOut.summary && dOut.samples, "dossier output persisted");
  const mdPath = resolve("output", "co-define", dJob, "dossier.md");
  const pdfPath = resolve("output", "co-define", dJob, "dossier.pdf");
  assert.ok(existsSync(mdPath), "Markdown export written");
  assert.ok(existsSync(pdfPath), "PDF export written");

  // Scout job (channel workspace): offline → honest empty report.
  const sJob = runner.createJob(
    "audiobooks",
    "scout",
    "public-domain books for Burmese narration"
  );
  await runner.runJob(sJob);
  assert.equal(runner.getJob(sJob)?.status, "completed", "scout job completes");
  const sOut = JSON.parse(runner.getJob(sJob)?.outputJson ?? "{}");
  assert.equal(sOut.books.length, 0, "offline scout ships no books (never invent)");

  // Episode job with a directly-passed book (Library/dashboard entry point).
  const fixtureBook = {
    rank: 1,
    title: "The River Boat",
    author: "K. Maung",
    summary: "A boatman's journey down the Irrawaddy.",
    whyFit: "Strong arc, PD original.",
    scores: { storyStrength: 9, burmeseFit: 8, existingBurmeseEdition: 6 },
    compositeScore: 7.8,
    rights: {
      status: "public_domain",
      jurisdiction: "MM",
      authorDeathYear: 1968,
      textProvenance: { kind: "original", detail: "first printing 1952" },
      translationStatus: "unknown",
      sourceUrl: "https://example.com/river",
      verifiedAt: new Date().toISOString().slice(0, 10),
    },
    reading: {
      mode: "full-reading",
      allowed: true,
      reason: "public-domain original text (verified)",
      status: "public_domain",
      jurisdiction: "MM",
      authorDeathYear: 1968,
    },
    source: { title: "Fixture source", url: "https://example.com/river" },
  };
  const eJob = runner.createJob("audiobooks", "episode", "episode plan", {
    book: fixtureBook,
  });
  await runner.runJob(eJob);
  assert.equal(runner.getJob(eJob)?.status, "completed", "episode job completes");
  const eOut = JSON.parse(runner.getJob(eJob)?.outputJson ?? "{}");
  assert.equal(eOut.mode, "full-reading", "episode plan persisted");
  assert.equal(eOut.needsNarratorReview, true);
  assert.ok(
    existsSync(resolve("output", "audiobooks", eJob, "cover.png")),
    "cover.png rendered"
  );
  assert.ok(
    existsSync(resolve("output", "audiobooks", eJob, "thumb.png")),
    "thumb.png rendered"
  );

  // Failure path: unknown tenant → failed status + handler notified
  const fJob = runner.createJob("co-define", "research", "x");
  // force failure: job points at a tenant registered in DB but with no folder
  const { db } = await import("../src/db/client.js");
  const { jobs, tenants, dossiers } = await import("../src/db/schema.js");
  const { eq } = await import("drizzle-orm");
  db.insert(tenants)
    .values({ slug: "ghost-tenant", name: "Ghost", configPath: "tenants/ghost-tenant", createdAt: new Date() })
    .onConflictDoNothing()
    .run();
  db.update(jobs).set({ tenantSlug: "ghost-tenant" }).where(eq(jobs.id, fJob)).run();
  await runner.runJob(fJob);
  assert.equal(runner.getJob(fJob)?.status, "failed");
  assert.ok(runner.getJob(fJob)?.error?.includes("Unknown tenant"));

  const dRow = db.select().from(dossiers).all().find((r) => r.jobId === dJob);
  assert.ok(dRow && dRow.language === "en", "dossier row persisted with language");
  assert.equal(dRow.kind, "dossier", "dossier row keeps kind=dossier");
  assert.equal(JSON.parse(dRow.payloadJson).topic, "custom POS for cafes");

  const sRow = db.select().from(dossiers).all().find((r) => r.jobId === sJob);
  assert.ok(sRow && sRow.kind === "scout" && sRow.language === "my", "scout row kind/language");
  const eRow = db.select().from(dossiers).all().find((r) => r.jobId === eJob);
  assert.ok(eRow && eRow.kind === "episode", "episode row kind");

  // Phase A3: the narrator-review flag is code — only a Burmese DOSSIER can
  // carry it, setting it rebuilds the PDF without the draft banner.
  const { markReviewed } = await import("../src/dossier/review.js");
  db.insert(dossiers)
    .values({
      id: "rev-my-01",
      jobId: dJob,
      kind: "dossier",
      topic: "မြန်မာစာအုပ်",
      language: "my",
      payloadJson: JSON.stringify({ ...JSON.parse(dRow.payloadJson), language: "my" }),
      reviewedAt: null,
      createdAt: new Date(),
    })
    .onConflictDoUpdate({
      target: dossiers.id,
      // The pipeline DB persists between runs — reset the flag so this run
      // always exercises the unreviewed → reviewed transition.
      set: {
        jobId: dJob,
        kind: "dossier",
        topic: "မြန်မာစာအုပ်",
        language: "my",
        payloadJson: JSON.stringify({ ...JSON.parse(dRow.payloadJson), language: "my" }),
        reviewedAt: null,
      },
    })
    .run();
  const rev = await markReviewed("rev-my-01");
  assert.ok(rev.ok && rev.regenerated, `flag set + PDF rebuilt: ${JSON.stringify(rev)}`);
  const revRow = db.select().from(dossiers).all().find((r) => r.id === "rev-my-01");
  assert.ok(revRow?.reviewedAt, "reviewed_at persisted");
  // The rebuilt FILE must lose the draft mark too, not just the database row.
  // Its title carries the mark, and a PDF stores the title uncompressed.
  const { readFileSync } = await import("node:fs");
  const pdfTitle = () => readFileSync(pdfPath, "latin1").match(/\/Title \((.*)\)/)?.[1] ?? "";
  assert.match(pdfTitle(), /dossier$/, `reviewed PDF is not a draft: ${pdfTitle()}`);
  const revEpisode = await markReviewed(eRow.id);
  assert.ok(!revEpisode.ok && /only Burmese dossiers/.test(revEpisode.reason), "episode can't be flagged");
  const revMissing = await markReviewed("no-such-id");
  assert.ok(!revMissing.ok && /no dossier/.test(revMissing.reason), "unknown id answered honestly");
  const revEn = await markReviewed(dRow.id);
  assert.ok(!revEn.ok, "an English dossier is never flagged reviewed");

  assert.equal(events.length, 6);
  assert.ok(events[0]?.startsWith(`completed:research:${rJob}`), events[0]);
  assert.ok(events[1]?.startsWith(`completed:create:${cJob}`), events[1]);
  assert.ok(events[2]?.startsWith(`completed:dossier:${dJob}`), events[2]);
  assert.ok(events[3]?.startsWith(`completed:scout:${sJob}`), events[3]);
  assert.ok(events[4]?.startsWith(`completed:episode:${eJob}`), events[4]);
  assert.ok(events[5]?.startsWith(`failed:${fJob}`), events[5]);
  ok(
    "job state machine",
    `research/create/dossier/scout/episode completed + failed, ${events.length} handler events`
  );

  // ── Phase B: visible LLM cost + Burmese search queries ────────────────
  {
    const llm = await import("../src/llm/client.js");
    const lines: string[] = [];
    const orig = { log: console.log, warn: console.warn };
    console.log = (...a: unknown[]) => lines.push(a.join(" "));
    console.warn = (...a: unknown[]) => lines.push(a.join(" "));
    let parsed: { ok: boolean } | null = null;
    let threw: unknown = null;
    try {
      parsed = await llm.chatJson<{ ok: boolean }>([{ role: "user", content: "BROKENJSON" }]);
    } catch (err) {
      threw = err;
    } finally {
      console.log = orig.log;
      console.warn = orig.warn;
    }
    assert.equal(threw, null, "chatJson recovers from a malformed first reply");
    assert.deepEqual(parsed, { ok: true }, "second attempt parsed");
    assert.ok(
      lines.some((l) => l.includes("chatJson attempt 1/3 failed")),
      `silent retry must be logged, got: ${lines.join(" | ")}`
    );
    assert.ok(
      lines.some((l) => /\[llm\] .*prompt=111 completion=22/.test(l)),
      `per-call usage must be logged, got: ${lines.join(" | ")}`
    );
    ok("llm cost visibility", "usage logged per call, JSON retries no longer silent");
  }
  {
    const { searchQueries } = await import("../src/research/pipeline.js");
    const base = searchQueries("custom POS for cafes", tenant);
    assert.ok(base.includes("custom POS for cafes"), "topic itself is queried");
    assert.equal(new Set(base).size, base.length, "no duplicate queries");
    const my = searchQueries("public-domain books", chTenant);
    assert.ok(
      chTenant.channel?.searchQueries?.every((q) => my.includes(q)),
      `Burmese-script queries from channel.yaml must be issued, got: ${my.join(" | ")}`
    );
    assert.ok(
      my.some((q) => /[\u1000-\u109F]/.test(q)),
      "at least one query is actually in Myanmar script"
    );
    ok("searchQueries", `${base.length} base queries, +${my.length - base.length} Burmese-script queries for a my workspace`);
  }

  // ── Phase E: /create grounded in a dossier's findings + talking points ─
  {
    const { runJob, createJob, getJob } = await import("../src/jobs/runner.js");
    const { db } = await import("../src/db/client.js");
    const { dossiers } = await import("../src/db/schema.js");
    const { eq } = await import("drizzle-orm");
    const dRow = db.select().from(dossiers).all().find((r) => r.jobId === dJob && r.language === "en"); // this run's own: the test database persists
    assert.ok(dRow, "expected an English company dossier from the runner test above");

    // 1. Missing / wrong-workspace dossierId fails cleanly instead of falling back.
    const badJob = createJob("co-define", "create", "LinkedIn post", { dossierId: "no-such-dossier" });
    await runJob(badJob);
    assert.equal(getJob(badJob)?.status, "failed");
    assert.ok(
      (getJob(badJob)?.error ?? "").includes("No dossier"),
      `expected readable missing-dossier error, got: ${getJob(badJob)?.error}`
    );

    // 2. This dossier was built with search off: linked, but not grounding.
    const bareJob = createJob("co-define", "create", "LinkedIn post from a bare dossier", { dossierId: dRow.id });
    await runJob(bareJob);
    const bareOut = JSON.parse(getJob(bareJob)?.outputJson ?? "{}") as { quality?: { grounded?: boolean } };
    assert.equal(bareOut.quality?.grounded, false, "a dossier without evidence does not ground a post");

    // 3. With verified findings it grounds the job with its topic + id.
    db.update(dossiers)
      .set({ payloadJson: JSON.stringify({ ...dEn, topic: dRow.topic }) })
      .where(eq(dossiers.id, dRow.id))
      .run();
    const dgJob = createJob("co-define", "create", "LinkedIn post grounded in dossier", {
      dossierId: dRow.id,
    });
    await runJob(dgJob);
    const done = getJob(dgJob);
    assert.equal(done?.status, "awaiting_approval", `dossier-grounded create failed: ${done?.error}`);
    const out = JSON.parse(done!.outputJson ?? "{}") as {
      quality?: { grounded?: boolean };
      grounding?: { source?: string; topic?: string; dossierId?: string };
    };
    assert.equal(out.quality?.grounded, true);
    assert.equal(out.grounding?.source, "linked");
    assert.equal(out.grounding?.dossierId, dRow.id);
    assert.equal(out.grounding?.topic, dRow.topic);
    ok("dossier-grounded /create", `dossierId=${dRow.id} attached, missing dossier fails cleanly`);
  }

  // ── The operator's own checks, through the real bot commands ─────────
  {
    const { parseCheck, currentChecks, bookKey, openRights, postClaims, RIGHTS_ITEMS } = await import("../src/checks/checks.js");
    const p = (arg: string) => parseCheck(arg) as Record<string, unknown>;
    assert.equal(p("AB12").kind, "list");
    assert.deepEqual(p("ab12 2 Penguin 1951, my copy https://example.org/x."), {
      kind: "save", id: "ab12", n: 2, result: "ok", note: "Penguin 1951, my copy", sourceUrl: "https://example.org/x",
    });
    assert.equal(p("ab12 3 problem: still in copyright").result, "problem");
    assert.equal(p("ab12 3 ok No Burmese edition found").note, "No Burmese edition found");
    for (const bad of ["ab12 6 No Burmese edition found", "ab12 3 no, in copyright", "ab12 3", "ab12 3 ok", "ab12 3 https://example.org", "ab12 two fine", `ab12 1 ${"x".repeat(1001)}`]) {
      assert.equal(p(bad).kind, "error", `must not save: ${bad.slice(0, 40)}`);
    }

    const { db } = await import("../src/db/client.js");
    const { books, jobs, operatorChecks } = await import("../src/db/schema.js");
    const { eq } = await import("drizzle-orm");
    const { createBot } = await import("../src/telegram/bot.js");
    const { ADMIN_CHAT_ID } = await import("../src/config.js");
    const bot = createBot();
    bot.botInfo = { id: 1, is_bot: true, first_name: "dm", username: "dm_bot" } as typeof bot.botInfo;
    const replies: string[] = [];
    bot.api.config.use((async (_prev: unknown, _method: string, payload: Record<string, unknown>) => {
      replies.push(String(payload.text ?? ""));
      return { ok: true, result: { message_id: replies.length } };
    }) as never);
    let update = 0;
    const say = async (text: string, chat = Number(ADMIN_CHAT_ID)): Promise<string> => {
      replies.length = 0;
      await bot.handleUpdate({
        update_id: ++update,
        message: {
          message_id: update, date: 0, text, chat: { id: chat, type: "private", first_name: "t" },
          from: { id: chat, is_bot: false, first_name: "t" },
          entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0]!.length }],
        },
      } as never);
      return replies.join("\n");
    };

    const run = Date.now().toString(36);
    const title = `Checked Book ${run}`;
    const key = bookKey(title, "A. Writer");
    const shelfId = `ck${run}`;
    const now = new Date();
    db.insert(books).values({
      id: shelfId, tenantSlug: "audiobooks", title, author: "A. Writer", stage: "episode_plan", sourceUrl: "https://example.org",
      rightsJson: JSON.stringify({ status: "public_domain", jurisdiction: "Myanmar", translationStatus: "public_domain", verifiedAt: now.toISOString(), sourceUrl: "https://example.org", textProvenance: { kind: "original", detail: "1901 edition" } }),
      createdAt: now, updatedAt: now,
    }).run();
    const rows = () => db.select().from(operatorChecks).where(eq(operatorChecks.subjectId, key)).all();
    const open = () => openRights(currentChecks("audiobooks", "book", key)).length;

    await say("/tenant co-define");
    assert.ok((await say(`/check ${key}`)).includes("No book or post"), "a book is invisible from another workspace");
    await say("/tenant audiobooks");
    assert.equal(await say(`/check ${key} 1 Died 1910`, 999), "", "strangers get no answer");
    assert.equal(rows().length, 0, "and record nothing");
    assert.ok((await say(`/check ${key}`)).includes("6. ▫️ No existing Burmese edition"));
    assert.ok((await say(`/stage ${shelfId} script_ready`)).includes("not checked by you yet"), "the AI note alone does not unlock recording");
    assert.ok((await say(`/check ${key} 6 No Burmese edition found`)).includes("can mean either"));
    assert.ok((await say(`/check ${key} 9 fine`)).includes("there is no item 9"));
    assert.equal(rows().length, 0, "refused checks save nothing");

    const saved = await say(`/check ${shelfId} 2 1901 first edition https://example.org/scan`);
    assert.ok(saved.includes("2. Exact edition") && saved.includes("5 of 6 still open"), saved);
    for (const n of [1, 3, 4, 5, 6]) await say(`/check ${key} ${n} looked it up`);
    assert.equal(open(), 0);
    const again = await say(`/check ${key} 2 I will read the 1925 printing`);
    assert.ok(again.includes("Check again, because the edition changed") && again.includes("3 of 6 still open"), again);
    for (const n of [3, 4, 5]) await say(`/check ${key} ${n} looked it up again`);
    await say(`/check ${key} 3 problem translator still in copyright`);
    assert.ok((await say(`/stage ${shelfId} script_ready`)).includes("Translator’s rights"), "a problem blocks too");
    assert.ok((await say(`/uncheck ${key} 3`)).includes("1 of 6 still open"));
    assert.equal(open(), 1, "taking a problem back does not pass the item");
    await say(`/check ${key} 3 original text, no translator`);
    assert.ok((await say(`/stage ${shelfId} script_ready`)).includes("→ script_ready"), "all six open the stage");
    assert.equal(rows().length, 13, "every change stays on record");
    assert.ok(rows().every((r) => r.checkedBy === String(ADMIN_CHAT_ID)));
    assert.equal(RIGHTS_ITEMS.length, 6);

    // Book texts: split, estimate, quoted summaries, core concepts, stop, resume, limits.
    {
      const { splitChapters, countWords } = await import("../src/book/split.js");
      const { checkedQuote, pieces } = await import("../src/book/summarize.js");
      const { decodeText, runBook, runsDone } = await import("../src/book/commands.js");
      const { currentText, notesOf } = await import("../src/book/store.js");
      const { normalizeForMatch } = await import("../src/research/evidence.js");
      const { bookTexts, bookNotes } = await import("../src/db/schema.js");
      const { env } = await import("../src/config.js");

      const prose = (tag: string) => `The ${tag} morning was cold and grey over the river. ${"He walked on slowly and said nothing at all. ".repeat(8)}`;
      const names = (t: string) => splitChapters(t).chapters.map((c) => c.title);
      const classic = [
        "Licence words here", "*** START OF THE PROJECT ***", "CONTENTS", "PART I", "CHAPTER I", "CHAPTER II", "PART II", "CHAPTER I", "EPILOGUE",
        `TRANSLATOR’S PREFACE\n\n${prose("preface")}`, "PART I", `CHAPTER I\n\n${prose("first")}`, `CHAPTER II\n\n${prose("second")}`,
        "PART II", `CHAPTER I\n\n${prose("third")}`, "EPILOGUE", `I\n\n${prose("fourth")}`, `II\n\n${prose("fifth")}`, "*** END OF THE PROJECT ***", prose("legal"),
      ].join("\n\n");
      assert.deepEqual(names(classic), ["PART I, CHAPTER I", "PART I, CHAPTER II", "PART II, CHAPTER I", "EPILOGUE, I", "EPILOGUE, II"]);
      const parts = splitChapters(classic);
      assert.ok(parts.warnings.length === 0 && parts.wordsLeftOut > 100, JSON.stringify(parts));
      assert.ok(!classic.slice(parts.chapters[4]!.start, parts.chapters[4]!.end).includes("legal"), "the licence is not read as the last chapter");
      assert.equal(countWords(classic), parts.wordsLeftOut + parts.chapters.reduce((a, c) => a + c.words, 0), "every word is either in a chapter or counted as left out");
      assert.deepEqual(names(`Chapter 1. Home\n\n${prose("a")}\n\nChapter 3\n\n${prose("b")}`), ["Chapter 1. Home", "Chapter 3"]);
      assert.ok(splitChapters(`Chapter 1\n\n${prose("a")}\n\nChapter 3\n\n${prose("b")}`).warnings[0]?.includes("may be missing"));
      assert.deepEqual(names(`အခန်း (၁)\n\n${prose("a")}\n\nအခန်း (၂)\n\n${prose("b")}`), ["အခန်း (၁)", "အခန်း (၂)"]);
      assert.equal(names(`${prose("a")}\nPart one of the plan was over, and he slept.\n\nChapter two was never written, he said to her that night.\n\n${prose("b")}`).length <= 1, true, "prose is not a heading");

      const chapterText = normalizeForMatch("He said, “the old bridge fell at dawn,” and left. He said so.");
      assert.equal(checkedQuote("the old bridge fell at dawn", chapterText), "the old bridge fell at dawn");
      assert.equal(checkedQuote("the old bridge fell at dusk", chapterText), "");
      assert.equal(checkedQuote("He said", chapterText), "", "two words prove nothing");
      assert.equal(pieces(`${"a".repeat(70)}\n\n${"b".repeat(70)}`, 100).length, 2);
      assert.throws(() => decodeText(new Uint8Array([0xff, 0xfe, 0x41, 0x00])), /not UTF-8/);

      // Through the real bot, with Telegram's file server and the AI replaced.
      const realFetch = globalThis.fetch;
      const limit = env.BOOK_RUN_MAX_TOKENS;
      const file = [1, 2, 3].map((i) => `CHAPTER ${i}\n\n${prose(`number${i}`)} Raskolnikov met Sonia.`).join("\n\n");
      let calls = 0;
      let failAt = 0;
      let onCall = (): void => {};
      let fileStatus = 200;
      const prompts: string[] = [];
      globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const url = String(input);
        if (url.includes("api.telegram.org/file/")) {
          if (fileStatus === 0) throw new Error(`connect failed ${url}`);
          return new Response(new TextEncoder().encode(file), { status: fileStatus });
        }
        if (!url.includes("/chat/completions")) return realFetch(input, init);
        calls += 1;
        onCall();
        if (failAt && calls >= failAt) return new Response("model exploded", { status: 500 });
        const prompt = (JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> }).messages[1]!.content;
        prompts.push(prompt);
        const i = prompt.match(/The number(\d) morning/)?.[1];
        const answer = prompt.startsWith("CHAPTER")
          ? { points: [{ point: `Point ${i}`, quote: `The number${i} morning was cold and grey` }, { point: "Invented", quote: "a dragon burned the whole town down" }] }
          : {
              overview: [
                { point: "It starts cold", chapter: 1, quote: "The number1 morning was cold and grey" },
                { point: "Wrong chapter", chapter: 1, quote: "The number3 morning was cold and grey" },
              ],
              concepts: [
                { kind: "theme", name: "Cold", explanation: "It is cold.", evidence: [{ chapter: 2, quote: "The number2 morning was cold and grey" }, { chapter: 1, quote: "The number2 morning was cold and grey" }] },
                { kind: "character", name: "Gandalf", explanation: "Not in this book.", evidence: [{ chapter: 1, quote: "The number1 morning was cold and grey" }] },
                { kind: "character", name: "Raskolnikov", explanation: "He walks.", evidence: [{ chapter: 1, quote: "The number1 morning was cold and grey" }] },
                { kind: "idea", name: "Unbacked", explanation: "No quote.", evidence: [] },
              ],
            };
        return Response.json({ choices: [{ message: { content: JSON.stringify(answer) } }], usage: { prompt_tokens: 1000, completion_tokens: 100 } });
      }) as typeof fetch;
      bot.api.config.use((async (prev: (m: string, p: unknown) => Promise<unknown>, method: string, payload: unknown) =>
        method === "getFile" ? { ok: true, result: { file_id: "f", file_unique_id: "f", file_path: "documents/book.txt" } } : prev(method, payload)) as never);
      const upload = async (caption: string, name = "book.txt", chat = Number(ADMIN_CHAT_ID), size = 5000): Promise<string> => {
        replies.length = 0;
        await bot.handleUpdate({
          update_id: ++update,
          message: {
            message_id: update, date: 0, caption, chat: { id: chat, type: "private", first_name: "t" }, from: { id: chat, is_bot: false, first_name: "t" },
            document: { file_id: "f", file_unique_id: "f", file_name: name, file_size: size },
            caption_entities: caption ? [{ type: "bot_command", offset: 0, length: caption.split(" ")[0]!.length }] : [],
          },
        } as never);
        return replies.join("\n");
      };
      /** Send a command and wait for the run's own reports too. */
      const runSay = async (text: string): Promise<string> => {
        const first = await say(text);
        await runsDone();
        return `${first}\n${replies.join("\n")}`;
      };
      const stored = () => currentText("audiobooks", key);
      try {
        assert.equal(await upload(`/book ${key}`, "book.txt", 999), "", "strangers get no answer");
        assert.ok((await upload("")).includes("caption /book <id>"));
        assert.ok((await upload(`/book ${key}`, "book.pdf")).includes("plain .txt"));
        assert.ok((await upload(`/book ${key}`, "book.txt", undefined, 6 * 1024 * 1024)).includes("over 5 MB"));
        await say(`/uncheck ${key} 2`);
        assert.ok((await upload(`/book ${key}`)).includes("Check the exact edition first"));
        await say(`/check ${key} 2 1925 printing`);
        await say(`/check ${key} 3 problem in copyright`);
        assert.ok((await upload(`/book ${key}`)).includes("rights problem: Translator"));
        await say(`/check ${key} 3 no longer applies, original text`.replace("no longer", "ok No longer"));
        const rights = db.select().from(books).where(eq(books.id, shelfId)).get()!.rightsJson;
        db.update(books).set({ rightsJson: JSON.stringify({ status: "in_copyright", verifiedAt: now.toISOString() }) }).where(eq(books.id, shelfId)).run();
        assert.ok((await upload(`/book ${key}`)).includes("commentary only: in copyright"));
        db.update(books).set({ rightsJson: rights }).where(eq(books.id, shelfId)).run();
        fileStatus = 0;
        const leak = await upload(`/book ${key}`);
        assert.ok(leak.includes("Not saved") && !leak.includes(env.TELEGRAM_BOT_TOKEN), "the token never reaches the chat");
        fileStatus = 200;
        assert.equal(stored(), null, "nothing was stored by a refused file");

        const added = await upload(`/book ${key}`);
        assert.ok(added.includes("Text saved") && added.includes("3 chapters") && added.includes("about 4 AI calls") && added.includes(`/book ${key} run`), added);
        assert.equal(calls, 0, "adding a text and seeing the estimate costs nothing");
        await say("/tenant co-define");
        assert.ok((await say(`/book ${key} run`)).includes("No book"), "a book is invisible from another workspace");
        await say("/tenant audiobooks");

        failAt = 2;
        const failed = await runSay(`/book ${key} run`);
        assert.ok(failed.includes("Started") && failed.includes("stopped at CHAPTER 2") && failed.includes("1 of 3 chapters are done"), failed);
        failAt = 0;
        prompts.length = 0;
        // The stand-in AI answers at once, so stop in the middle of a call.
        onCall = () => void runBook("audiobooks", `${key} stop`, async () => {});
        const stopped = await runSay(`/book ${key} run`);
        assert.ok(stopped.includes("Stopped by you") && notesOf(stored()!.id).chapters.size === 2, stopped);
        onCall = () => {};
        env.BOOK_RUN_MAX_TOKENS = 10;
        assert.ok((await runSay(`/book ${key} run`)).includes("Stopped at the limit of 10 tokens"));
        env.BOOK_RUN_MAX_TOKENS = limit;
        const finished = await runSay(`/book ${key} run`);
        assert.ok(finished.includes("summaries are finished") && finished.includes("3 chapter points, 1 full-book point and 2 core concepts"), finished);
        assert.equal(prompts.filter((x) => x.includes("The number1 morning") && x.startsWith("CHAPTER")).length, 0, "a finished chapter is never paid for twice");
        const notes = notesOf(stored()!.id);
        assert.ok([...notes.chapters.values()].every((c) => c.points.length === 1 && c.dropped === 1), "an invented quote is dropped and counted");
        assert.deepEqual(notes.concepts!.concepts.map((c) => [c.name, c.evidence.length]), [["Cold", 1], ["Raskolnikov", 1]], "a quote counts only for its own chapter, a name only if it is in the book");
        assert.deepEqual(notes.concepts!.overview.map((p) => p.point), ["It starts cold"], "a full-book point needs a quote from its own chapter");
        const before = calls;
        assert.ok((await runSay(`/book ${key} run`)).includes("Finished.") && calls === before, "running again costs nothing");

        assert.ok((await runSay(`/book ${key} redo 9`)).includes("1 to 3"));
        await runSay(`/book ${key} redo 2`);
        assert.equal(calls, before + 2, "redo reads one chapter, then the concepts");
        assert.ok(notesOf(stored()!.id).concepts && notesOf(stored()!.id).version !== notes.version, "a redo opens your summary checks again");

        assert.ok((await upload(`/book ${key}`)).includes("Same text as before") && notesOf(stored()!.id).chapters.size === 3);
        await say(`/check ${key} 2 another printing, 1930`);
        assert.ok((await runSay(`/book ${key} redo 1`)).includes("changed the edition check"));
        await say(`/check ${key} 2 1925 printing`);
      } finally {
        globalThis.fetch = realFetch;
        env.BOOK_RUN_MAX_TOKENS = limit;
        for (const t of db.select({ id: bookTexts.id }).from(bookTexts).where(eq(bookTexts.bookKey, key)).all()) {
          db.delete(bookNotes).where(eq(bookNotes.textId, t.id)).run();
          db.delete(bookTexts).where(eq(bookTexts.id, t.id)).run();
        }
      }
      for (const n of [1, 3, 4, 5, 6]) await say(`/check ${key} ${n} looked it up`);
      ok("book summaries", "chapters, estimate, quotes checked, stop, resume, limit, redo, refusals");
    }

    // Script and cover checks: the operator's own list, read fresh, one plan at a time.
    {
      const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
      const { tmpdir } = await import("node:os");
      const { join } = await import("node:path");
      const { loadReviewList, setReviewRoot } = await import("../src/checks/review.js");
      const { dossiers } = await import("../src/db/schema.js");
      const shipped = loadReviewList("audiobooks");
      assert.equal(shipped.error, "", `tenants/audiobooks/review-checks.yaml: ${shipped.error}`);
      assert.deepEqual(loadReviewList("co-define"), { file: "tenants/co-define/review-checks.yaml", entries: [], error: "" }, "no file, no checks");

      const dir = mkdtempSync(join(tmpdir(), "dm-review-"));
      mkdirSync(join(dir, "audiobooks"));
      const write = (text: string) => writeFileSync(join(dir, "audiobooks", "review-checks.yaml"), text);
      setReviewRoot(dir);
      const planJob = `ck${run}e`;
      db.insert(jobs).values({ id: planJob, tenantSlug: "audiobooks", type: "episode", prompt: "plan", status: "completed", createdAt: now, updatedAt: now }).run();
      const plan = (id: string, at: number) =>
        db.insert(dossiers).values({ id, jobId: planJob, kind: "episode", topic: title, language: "my", payloadJson: JSON.stringify({ book: { title, author: "A. Writer" } }), createdAt: new Date(now.getTime() + at) }).run();
      try {
        write("script:\n  - id: names\n    check: Names are right\ncover:\n  - id: spacing\n    check: Nothing touches\n");
        assert.ok(!(await say(`/check ${key}`)).includes("Names are right"), "nothing to review before a plan exists");
        plan(`ck${run}a`, 0);
        const list = await say(`/check ${key}`);
        assert.ok(list.includes("Script\n7. ▫️ Names are right") && list.includes("Cover\n8. ▫️ Nothing touches"), list);
        const done = await say(`/check ${key} 7 read against the 1925 copy`);
        assert.ok(done.includes("Saved as verified by you") && done.includes("Script: 0 of 1 still open"), done);
        assert.ok((await say(`/check ${key} 8 problem title lines touch`)).includes("Cover: 1 of 1 still open"));
        assert.equal(open(), 0, "a cover problem is not a rights problem");

        write("script:\n  - id: pace\n    check: The pace is calm\n  - id: names\n    check: Every name is right\n");
        const edited = await say(`/check ${key}`);
        assert.ok(edited.includes("7. ▫️ The pace is calm") && edited.includes("8. ✅ Every name is right"), `an edit shows at once and keeps what was recorded: ${edited}`);
        assert.ok(!edited.includes("Nothing touches"), "a removed check leaves the list");

        for (const [bad, why] of [
          ["script:\n  - id: a\n    check: First one\n  - id: a\n    check: Second one\n", '"a" is used twice'],
          ["script:\n  - id: Bad Id\n    check: First one\n", "script check 1, id"],
          ["scripts:\n  - id: a\n", "scripts"],
          ["script:\n  - id: a\n    check: Title: wrong\n", "review-checks.yaml"],
        ] as const) {
          write(bad);
          const text = await say(`/check ${key}`);
          assert.ok(text.includes("Your own checks are off") && text.includes(why) && text.includes("6. ✅"), text);
        }
        const before = rows().length;
        assert.ok((await say(`/check ${key} 7 fine`)).includes("there is no item 7") && rows().length === before, "a broken list saves nothing");

        write("script:\n  - id: names\n    check: Names are right\n");
        plan(`ck${run}b`, 1000);
        assert.ok((await say(`/check ${key}`)).includes("7. ▫️ Names are right"), "a new plan starts open");
      } finally {
        setReviewRoot();
        rmSync(dir, { recursive: true, force: true });
        db.delete(dossiers).where(eq(dossiers.jobId, planJob)).run();
        db.delete(jobs).where(eq(jobs.id, planJob)).run();
      }
      ok("script and cover checks", "own list, edits apply at once, broken file reported, new plan reopens");
    }

    // Posts: a check passes one claim of one job.
    const jobId = `ck${run}p`;
    const body = post("Save 62% on rent. We built Golden Duck.");
    db.insert(jobs).values({ id: jobId, tenantSlug: "co-define", type: "create", prompt: "x", status: "awaiting_approval", outputJson: JSON.stringify(body), createdAt: now, updatedAt: now }).run();
    assert.ok((await say(`/check ${jobId}`)).includes("No book or post"), "a post is invisible from another workspace");
    await say("/tenant co-define");
    assert.ok((await say(`/check ${jobId} 1 Client report, page 4`)).includes("1 of 2 still open"));
    const row = db.select().from(jobs).where(eq(jobs.id, jobId)).get()!;
    const lines = claimLines(postClaims(row, body), jobId).join("\n");
    assert.ok(lines.includes("1 WITHOUT A SOURCE") && lines.includes("2. Golden Duck") && !lines.includes("62%"), lines);
    assert.ok(postClaims({ ...row, id: `${jobId}2` }, body).every((c) => !c.check), "regenerated copy starts with no checks");
    db.delete(jobs).where(eq(jobs.id, jobId)).run();
    db.delete(books).where(eq(books.id, shelfId)).run();

    // Free text that reads like a brief is a question first, never a paid job.
    {
      const tap = async (data: string): Promise<string> => {
        replies.length = 0;
        await bot.handleUpdate({
          update_id: ++update,
          callback_query: {
            id: String(update), chat_instance: "c", data, from: { id: Number(ADMIN_CHAT_ID), is_bot: false, first_name: "t" },
            message: { message_id: 1, date: 0, chat: { id: Number(ADMIN_CHAT_ID), type: "private", first_name: "t" } },
          },
        } as never);
        return replies.filter(Boolean).join("\n");
      };
      const brief = `Write a LinkedIn post about menus ${run}`;
      const made = () => db.select().from(jobs).where(eq(jobs.prompt, brief)).all();
      const ask = async (): Promise<string> => {
        assert.ok((await say(brief)).includes("Shall I write a post from this for co-define? It uses paid AI."));
        assert.equal(made().length, 0, "nothing starts before a yes");
        return String(update);
      };
      const no = await ask();
      assert.ok((await tap(`no:${no}`)).includes("nothing started"));
      assert.ok((await tap(`go:${no}`)).includes("no longer open"), "an answered question cannot start a job");
      const moved = await ask();
      await say("/tenant audiobooks");
      assert.ok((await tap(`go:${moved}`)).includes("switched from co-define to audiobooks"));
      await say("/tenant co-define");
      assert.equal(made().length, 0);
      const yes = await ask();
      const realFetch = globalThis.fetch;
      globalThis.fetch = (async () => { throw new Error("offline in this test"); }) as typeof fetch;
      try {
        assert.ok((await tap(`go:${yes}`)).includes("Content job queued"));
        await tap(`go:${yes}`);
        assert.equal(made().length, 1, "a double tap starts one job");
        for (let i = 0; i < 100 && ["queued", "running"].includes(made()[0]!.status); i++) await new Promise((res) => setTimeout(res, 100));
      } finally {
        globalThis.fetch = realFetch;
      }
      assert.ok(!["queued", "running"].includes(made()[0]!.status), "the job ended inside the test");
      db.delete(jobs).where(eq(jobs.prompt, brief)).run();
      ok("free text asks first", "yes, no, double tap, answered question, switched workspace");
    }
    ok("operator checks", "/check, /uncheck and the script_ready rule, per workspace, admin only");
  }

  // ── Files that fail to build or send are reported in the chat ────────
  {
    const { mkdirSync } = await import("node:fs");
    const { createBot } = await import("../src/telegram/bot.js");
    const bot = createBot(); // registers the real delivery handlers
    const sent: Array<{ method: string; text: string; buttons: boolean }> = [];
    let refuse = "";
    bot.api.config.use((async (_prev: unknown, method: string, payload: Record<string, unknown>) => {
      if (refuse.split(",").includes(method)) throw new Error("upload refused\nstack detail");
      sent.push({ method, text: String(payload.text ?? ""), buttons: Boolean(payload.reply_markup) });
      return { ok: true, result: { message_id: 1 } };
    }) as never);
    const chatOf = async (id: string): Promise<string> => {
      sent.length = 0;
      await runner.runJob(id);
      assert.equal(
        ["completed", "awaiting_approval"].includes(runner.getJob(id)?.status ?? ""),
        true,
        `job still succeeds: ${runner.getJob(id)?.error}`
      );
      return sent.map((m) => m.text).join("\n");
    };
    const dossierJob = () => runner.createJob("co-define", "dossier", "custom POS for cafes", { researchJobId: rJob });
    const episodeJob = () => runner.createJob("audiobooks", "episode", "episode plan", { book: fixtureBook });
    // A folder where the file belongs makes the real writer fail.
    const block = (tenantSlug: string, id: string, file: string) =>
      mkdirSync(resolve("output", tenantSlug, id, file), { recursive: true });

    const okText = await chatOf(dossierJob());
    assert.ok(okText.includes("PDF + Markdown saved") && !okText.includes("NOT CREATED"));
    assert.ok(sent.some((m) => m.method === "sendDocument"), "a good PDF is sent");

    const noPdf = dossierJob();
    block("co-define", noPdf, "dossier.pdf");
    const noPdfText = await chatOf(noPdf);
    assert.match(noPdfText, /PDF NOT CREATED: \S+/);
    assert.ok(!noPdfText.includes("PDF + Markdown saved"), "never claims a PDF that does not exist");
    assert.ok(!sent.some((m) => m.method === "sendDocument"));

    const noCover = episodeJob();
    block("audiobooks", noCover, "cover.png");
    const noCoverText = await chatOf(noCover);
    assert.match(noCoverText, /COVER NOT CREATED: \S+/);
    assert.ok(!noCoverText.includes("Cover + thumbnail saved"));

    refuse = "sendDocument,sendPhoto";
    const unsentPdf = await chatOf(dossierJob());
    assert.match(unsentPdf, /dossier\.pdf for job \w+ was created but could not be sent: upload refused/);
    assert.ok(!unsentPdf.includes("stack detail"), "only the first line of an error is shown");
    assert.match(await chatOf(episodeJob()), /cover\.png for job \w+ was created but could not be sent/);

    // Losing the preview images must not lose the approval buttons.
    refuse = "sendMediaGroup,sendPhoto";
    const postText = await chatOf(runner.createJob("co-define", "create", "LinkedIn post about POS for cafes"));
    assert.match(postText, /Images could not be sent: upload refused/);
    assert.ok(sent.some((m) => m.buttons && m.text.includes("DESIGN PREVIEW")), "approval buttons still arrive");
    assert.ok(
      sent.some((m) => m.buttons && m.text.includes("Only numbers and client names are checked")),
      "the approval message carries the claim checks"
    );
    ok("file problems reach the chat", "PDF and cover: build + send failures reported; approval buttons survive lost images");
  }

  console.log("\n" + results.join("\n"));
  console.log("\n🧪 PIPELINE TEST PASSED — LLM client, quality loop, scorers and job runner all wired.");
} finally {
  server.close();
  rmSync(pageCacheDir, { recursive: true, force: true });
}
