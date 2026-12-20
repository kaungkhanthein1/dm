/**
 * Competitor discovery: runs the tenant's own keywords through live search
 * and aggregates the domains that actually rank, so the watch list is built
 * from evidence instead of guesswork. Read-only — writes nothing.
 *
 * Usage: npm run discover
 */
import "./web-env.js";
import { loadTenant } from "../src/tenants/loader.js";
import { searchEnabled, webSearch } from "../src/research/search.js";

/** Rough registrable domain: last two labels, minus common public suffixes. */
function domainOf(url: string): string {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    const parts = host.split(".");
    if (parts.length <= 2) return host;
    const suffix = parts.slice(-2).join(".");
    // keep the third-level label for co.uk / com.au style hosts
    if (["co.uk", "com.au", "co.nz", "com.br", "co.in"].includes(suffix)) {
      return parts.slice(-3).join(".");
    }
    return suffix;
  } catch {
    return "";
  }
}

interface Aggregate {
  domain: string;
  hits: number;
  keywords: Set<string>;
  sample: string;
}

async function main(): Promise<void> {
  if (!searchEnabled()) {
    console.error("No search provider configured — set SEARCH_PROVIDER + SEARCH_API_KEY.");
    process.exit(1);
  }

  const tenant = loadTenant("co-define");
  const keywords = [
    ...tenant.seoAeo.primaryKeywords,
    ...Object.values(tenant.seoAeo.keywordClusters).flat(),
  ];
  const own = new Set(["co-define.vercel.app", "co-define.vercel.app".replace(/^www\./, "")]);

  console.log(`🔍 ${keywords.length} keywords · provider search\n`);

  const byDomain = new Map<string, Aggregate>();
  let queries = 0;

  for (const kw of keywords) {
    const hits = await webSearch(kw, 8);
    queries += 1;
    if (!hits.length) {
      console.log(`   ${kw} → (no results)`);
      continue;
    }
    const seen = new Set<string>();
    for (const hit of hits) {
      const domain = domainOf(hit.url);
      if (!domain || own.has(domain) || seen.has(domain)) continue;
      seen.add(domain);
      const agg = byDomain.get(domain) ?? {
        domain,
        hits: 0,
        keywords: new Set<string>(),
        sample: hit.url,
      };
      agg.hits += 1;
      agg.keywords.add(kw);
      byDomain.set(domain, agg);
    }
    console.log(`   ${kw} → ${hits.length} results`);
  }

  const ranked = [...byDomain.values()].sort((a, b) => {
    if (b.hits !== a.hits) return b.hits - a.hits;
    return b.keywords.size - a.keywords.size;
  });

  console.log(`\n🏆 Domains appearing across ${queries} keyword searches:\n`);
  for (const agg of ranked.slice(0, 25)) {
    console.log(
      `  ${String(agg.hits).padStart(2)}×  ${agg.domain.padEnd(34)} ` +
        `${agg.keywords.size} kw  ${[...agg.keywords].slice(0, 3).join(" | ")}`
    );
    console.log(`        ${agg.sample}`);
  }
  console.log(`\n${ranked.length} distinct domains total.`);
}

main().catch((err) => {
  console.error("discovery failed:", err);
  process.exit(1);
});
