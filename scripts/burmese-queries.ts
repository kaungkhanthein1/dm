/**
 * Burmese search-quality report (Phase 5, amendment: "Burmese search quality
 * unknown → measure it").
 *
 * Runs a fixed set of Burmese and English queries through the configured
 * search provider and prints what actually comes back: hit count, whether our
 * own site appears, and whether the query survives the round trip with its
 * Myanmar glyphs intact. Nothing is invented — with no provider configured
 * (SEARCH_PROVIDER="") it reports zeros and says so instead of guessing.
 *
 * Usage: npm run burmese:queries
 */
import { searchEnabled, webSearch, type SearchHit } from "../src/research/search.js";

const MYANMAR_RE = /[\u1000-\u109F]/;

interface Query {
  lang: "my" | "en";
  text: string;
}

const QUERIES: Query[] = [
  { lang: "my", text: "မြန်မာစာအုပ် အသံဖြင့်ဖတ်ခြင်း" },
  { lang: "my", text: "အခမဲ့ဖတ်နိုင်သော မြန်မာပုံပြင်များ" },
  { lang: "my", text: "ကြိုက်နှစ်သက်သော မြန်မာဝတ္ထုများ" },
  { lang: "en", text: "public domain burmese audiobooks" },
  { lang: "en", text: "free burmese short stories" },
];

const SITE = "co-define.vercel.app";

/** Provider result → the four numbers this report is built on. */
function summarise(query: Query, hits: SearchHit[]): Record<string, unknown> {
  const ownSite = hits.findIndex((h) => h.url.includes(SITE));
  const withMyanmar = hits.filter((h) => MYANMAR_RE.test(`${h.title}${h.snippet}`)).length;
  return {
    query: query.text,
    lang: query.lang,
    hits: hits.length,
    ownSitePosition: ownSite === -1 ? null : ownSite + 1,
    myanmarResults: withMyanmar,
    top: hits[0]?.url ?? "",
  };
}

async function main(): Promise<void> {
  const live = searchEnabled();
  console.log(
    live
      ? `🔍 Burmese query report — live provider\n`
      : `🔍 Burmese query report — NO PROVIDER CONFIGURED (SEARCH_PROVIDER="")\n   Every row below is "0 hits" by construction, not a quality judgement.\n`
  );

  const rows: Array<Record<string, unknown>> = [];
  for (const q of QUERIES) {
    const hits = live ? await webSearch(q.text, 10) : [];
    rows.push(summarise(q, hits));
  }

  for (const r of rows) {
    const pos = r.ownSitePosition === null ? "—" : `#${r.ownSitePosition}`;
    console.log(
      `[${String(r.lang)}] ${String(r.query)}\n         hits=${String(r.hits)} own-site=${pos} myanmar-titles=${String(
        r.myanmarResults
      )}${r.top ? ` top=${String(r.top)}` : ""}`
    );
  }

  const my = rows.filter((r) => r.lang === "my");
  const myHits = my.reduce((n, r) => n + Number(r.hits), 0);
  const enHits = rows.filter((r) => r.lang === "en").reduce((n, r) => n + Number(r.hits), 0);
  console.log(
    `\nBurmese: ${myHits} hits across ${my.length} queries · English: ${enHits} across ${rows.length - my.length}`
  );
  if (!live) {
    console.log("Configure SEARCH_PROVIDER + SEARCH_API_KEY and re-run to get the real numbers.");
  }
}

void main();
