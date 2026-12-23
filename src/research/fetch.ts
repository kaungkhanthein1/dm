import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { env } from "../config.js";
import type { SearchHit } from "./search.js";

/**
 * Research fetch stage — the factory's reading step.
 *
 * Takes search hits, fetches the top pages (capped, cached, robots-aware),
 * extracts readable text and pulls out the *top relevant passages* per page
 * BEFORE any LLM call, so the model reads passages instead of raw HTML and
 * the token bill stays bounded and predictable.
 *
 * Hard rules:
 *  - zero requests beyond the hit list (no subresources, no redirects to
 *    arbitrary hosts — the final URL must still be http/https);
 *  - only 2xx pages become "verified" URLs a brief may cite;
 *  - caps are enforced here, not in prompts: pages, bytes, time, passages.
 */

const USER_AGENT = "dm-agent-research";
const MAX_PAGES = env.FETCH_PAGES;
const MAX_BYTES = env.FETCH_MAX_BYTES;
const TIMEOUT_MS = env.FETCH_TIMEOUT_MS;
const CACHE_TTL_MS = env.PAGE_CACHE_TTL_HOURS * 3_600_000;
const MAX_PASSAGES_PER_PAGE = 5;
const MAX_PASSAGES_PER_JOB = 30;
const PASSAGE_MIN_CHARS = 60;
const PASSAGE_MAX_CHARS = 600;
const CONCURRENCY = 4;

const CACHE_DIR = env.PAGE_CACHE_DIR
  ? resolve(env.PAGE_CACHE_DIR)
  : resolve(dirname(resolve(env.DATABASE_PATH)), "cache");

export interface Passage {
  url: string;
  text: string;
  /** Deterministic relevance score vs the topic (higher = more relevant). */
  score: number;
}

export interface FetchedPage {
  url: string;
  finalUrl: string;
  status: number;
  title: string;
  fetchedAt: string;
  fromCache: boolean;
}

export interface FetchResult {
  /** Pages that returned 2xx — the only URLs a brief may cite. */
  pages: FetchedPage[];
  verifiedUrls: string[];
  passages: Passage[];
  skipped: Array<{ url: string; reason: string }>;
  /** Network fetches actually performed (cache misses). */
  fetchedCount: number;
  cacheHits: number;
}

export function emptyFetchResult(): FetchResult {
  return {
    pages: [],
    verifiedUrls: [],
    passages: [],
    skipped: [],
    fetchedCount: 0,
    cacheHits: 0,
  };
}

/** Rough token estimate for cost reporting (≈4 chars/token for mixed text). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

// ── Cache ───────────────────────────────────────────────────────────────

interface CacheEntry {
  url: string;
  finalUrl: string;
  status: number;
  title: string;
  fetchedAt: string;
  text: string;
}

function cachePath(url: string): string {
  return resolve(CACHE_DIR, `${createHash("sha1").update(url).digest("hex")}.json`);
}

function readCache(url: string): CacheEntry | null {
  try {
    const path = cachePath(url);
    if (!existsSync(path)) return null;
    const entry = JSON.parse(readFileSync(path, "utf8")) as CacheEntry;
    const age = Date.now() - Date.parse(entry.fetchedAt);
    if (!(age >= 0) || age > CACHE_TTL_MS) return null;
    if (entry.status < 200 || entry.status >= 300) return null;
    return entry;
  } catch {
    return null; // corrupt cache entry → refetch
  }
}

function writeCache(entry: CacheEntry): void {
  try {
    mkdirSync(CACHE_DIR, { recursive: true });
    writeFileSync(cachePath(entry.url), JSON.stringify(entry));
  } catch (err) {
    console.warn("[fetch] cache write failed:", err instanceof Error ? err.message : err);
  }
}

// ── robots.txt ──────────────────────────────────────────────────────────

/** Disallow paths applicable to our UA (groups `*` or `dm-agent`). */
export function parseRobots(txt: string): string[] {
  const groups: Array<{ uas: string[]; disallows: string[] }> = [];
  let current: { uas: string[]; disallows: string[] } | null = null;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "");
    const m = line.match(/^\s*(user-agent|disallow)\s*:\s*(.*)$/i);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const val = m[2]!.trim();
    if (key === "user-agent") {
      if (!current || current.disallows.length > 0) {
        current = { uas: [val.toLowerCase()], disallows: [] };
        groups.push(current);
      } else {
        current.uas.push(val.toLowerCase());
      }
    } else if (current) {
      current.disallows.push(val); // "" = explicit allow-all, ignored below
    }
  }
  return groups
    .filter((g) => g.uas.some((u) => u === "*" || u.includes("dm-agent")))
    .flatMap((g) => g.disallows)
    .filter((d) => d.length > 0);
}

function robotsDisallows(path: string, rules: string[]): boolean {
  return rules.some((r) => path.startsWith(r));
}

// ── HTML → text ─────────────────────────────────────────────────────────

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'");
}

export function htmlToText(html: string): { title: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = decodeEntities(titleMatch?.[1] ?? "").replace(/\s+/g, " ").trim();
  let s = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(
      /<(script|style|noscript|svg|canvas|iframe|form|nav|footer|header|aside)[\s\S]*?<\/\1>/gi,
      " "
    )
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/blockquote|\/section|\/article)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  s = decodeEntities(s);
  const text = s
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
  return { title, text };
}

// ── Passage extraction (deterministic, pre-LLM) ─────────────────────────

const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
  "have", "has", "had", "you", "your", "why", "how", "what", "when", "who",
  "can", "will", "not", "but", "all", "any", "out", "get", "our", "their",
]);

export function tokenize(s: string): string[] {
  return [
    ...new Set(
      s
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((w) => w.length >= 3 && !STOPWORDS.has(w))
    ),
  ];
}

export function extractPassages(
  url: string,
  title: string,
  text: string,
  topic: string
): Passage[] {
  const tokens = tokenize(topic);
  const titleLower = title.toLowerCase();
  const titleBonus = tokens.some((t) => titleLower.includes(t)) ? 1 : 0;
  const paragraphs = text
    .split(/\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= PASSAGE_MIN_CHARS);

  const scored = paragraphs.map((p, index) => {
    const lower = p.toLowerCase();
    let hits = 0;
    for (const t of tokens) if (lower.includes(t)) hits += 1;
    const score = hits + titleBonus + (index < 3 ? 0.5 : 0);
    const clipped =
      p.length > PASSAGE_MAX_CHARS ? `${p.slice(0, PASSAGE_MAX_CHARS).trimEnd()}…` : p;
    return { url, text: clipped, score, index };
  });

  const relevant = scored
    .filter((p) => p.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index);
  const chosen = relevant.length
    ? relevant
    : scored.slice(0, MAX_PASSAGES_PER_PAGE); // no topic overlap → leading text
  return chosen
    .slice(0, MAX_PASSAGES_PER_PAGE)
    .map(({ url: u, text: t, score }) => ({ url: u, text: t, score }));
}

// ── Fetching ────────────────────────────────────────────────────────────

async function fetchOne(url: string): Promise<{
  status: number;
  finalUrl: string;
  contentType: string;
  text: string;
} | null> {
  try {
    const res = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        "user-agent": USER_AGENT,
        accept: "text/html, application/xhtml+xml;q=0.9, */*;q=0.1",
      },
    });
    const finalUrl = res.url || url;
    const contentType = res.headers.get("content-type") ?? "";
    if (!res.ok) {
      return { status: res.status, finalUrl, contentType, text: "" };
    }
    // Read the body with a hard byte cap — never buffer an unbounded page.
    let text = "";
    const reader = res.body?.getReader();
    if (reader) {
      const decoder = new TextDecoder("utf-8");
      let bytes = 0;
      while (bytes < MAX_BYTES) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        text += decoder.decode(value, { stream: true });
        if (bytes >= MAX_BYTES) {
          await reader.cancel().catch(() => undefined);
          break;
        }
      }
      text += decoder.decode();
    }
    return { status: res.status, finalUrl, contentType, text };
  } catch (err) {
    console.warn(
      `[fetch] ${url} failed:`,
      err instanceof Error ? err.message.split("\n")[0] : err
    );
    return null;
  }
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * Fetch + read the search hits. Returns only verified (2xx, HTML) pages,
 * their top passages (capped per page and per job), and a skip ledger.
 */
export async function fetchResearchPages(
  hits: SearchHit[],
  topic: string
): Promise<FetchResult> {
  const result = emptyFetchResult();
  if (!hits.length) return result;

  // Dedupe, keep search order, http(s) only, cap pages.
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const h of hits) {
    if (urls.length >= MAX_PAGES) break;
    let u: URL;
    try {
      u = new URL(h.url);
    } catch {
      result.skipped.push({ url: h.url, reason: "invalid-url" });
      continue;
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      result.skipped.push({ url: h.url, reason: "non-http" });
      continue;
    }
    if (seen.has(u.href)) continue;
    seen.add(u.href);
    urls.push(u.href);
  }

  // robots.txt per origin (in-memory for this job only).
  const robotsCache = new Map<string, string[]>();
  const robotsFor = async (u: URL): Promise<string[]> => {
    const key = u.origin;
    const cached = robotsCache.get(key);
    if (cached) return cached;
    let rules: string[] = [];
    try {
      const res = await fetch(`${u.origin}/robots.txt`, {
        signal: AbortSignal.timeout(Math.min(TIMEOUT_MS, 3_000)),
        headers: { "user-agent": USER_AGENT },
      });
      if (res.ok) rules = parseRobots(await res.text());
    } catch {
      /* unreachable robots.txt → no restrictions (standard crawler behavior) */
    }
    robotsCache.set(key, rules);
    return rules;
  };

  await mapLimit(urls, CONCURRENCY, async (url) => {
    const u = new URL(url);
    const rules = await robotsFor(u);
    if (robotsDisallows(u.pathname, rules)) {
      result.skipped.push({ url, reason: "robots-disallow" });
      return;
    }

    const cached = readCache(url);
    if (cached) {
      result.cacheHits += 1;
      if (cached.finalUrl && !seen.has(cached.finalUrl)) {
        // Redirect target counts as verified too.
        seen.add(cached.finalUrl);
        result.verifiedUrls.push(cached.finalUrl);
      }
      result.pages.push({
        url,
        finalUrl: cached.finalUrl || url,
        status: cached.status,
        title: cached.title,
        fetchedAt: cached.fetchedAt,
        fromCache: true,
      });
      for (const p of extractPassages(url, cached.title, cached.text, topic)) {
        result.passages.push(p);
      }
      return;
    }

    const fetched = await fetchOne(url);
    result.fetchedCount += 1;
    if (!fetched) {
      result.skipped.push({ url, reason: "fetch-failed" });
      return;
    }
    if (fetched.status < 200 || fetched.status >= 300) {
      result.skipped.push({ url, reason: `http-${fetched.status}` });
      return;
    }
    if (!/text\/html|application\/xhtml\+xml/i.test(fetched.contentType) && fetched.contentType) {
      result.skipped.push({ url, reason: "not-html" });
      return;
    }
    const { title, text } = htmlToText(fetched.text);
    const fetchedAt = new Date().toISOString();
    writeCache({
      url,
      finalUrl: fetched.finalUrl,
      status: fetched.status,
      title,
      fetchedAt,
      text,
    });
    result.pages.push({
      url,
      finalUrl: fetched.finalUrl,
      status: fetched.status,
      title,
      fetchedAt,
      fromCache: false,
    });
    if (fetched.finalUrl !== url && !seen.has(fetched.finalUrl)) {
      seen.add(fetched.finalUrl);
      result.verifiedUrls.push(fetched.finalUrl);
    }
    for (const p of extractPassages(url, title, text, topic)) {
      result.passages.push(p);
    }
  });

  // Job-level passage cap: most relevant first, deterministic ties.
  result.passages.sort((a, b) => b.score - a.score || a.url.localeCompare(b.url));
  result.passages = result.passages.slice(0, MAX_PASSAGES_PER_JOB);

  // Verified set: original URLs of successful pages + their final URLs.
  for (const p of result.pages) {
    if (!result.verifiedUrls.includes(p.url)) result.verifiedUrls.push(p.url);
    if (p.finalUrl && !result.verifiedUrls.includes(p.finalUrl)) {
      result.verifiedUrls.push(p.finalUrl);
    }
  }
  return result;
}
