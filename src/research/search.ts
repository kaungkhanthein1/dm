import { env } from "../config.js";

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

/**
 * Web search for the research module. Supports Tavily, Serper and Brave
 * via env vars; returns [] when unconfigured so callers can fall back
 * to LLM knowledge only.
 *
 * Network errors are retried once before giving up: four queries go out in
 * parallel from gatherSearchResults, and one of them reliably comes back
 * ECONNRESET under that load (~1 in 5 rounds) even though the same call
 * succeeds alone. A search that still fails is reported through `onFailure`. Losing a search silently drops grounding, so it is worth
 * one second to keep it.
 */
export async function webSearch(
  query: string,
  count = 6,
  onFailure?: (reason: string) => void
): Promise<SearchHit[]> {
  if (!env.SEARCH_PROVIDER || !env.SEARCH_API_KEY) return [];
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      switch (env.SEARCH_PROVIDER) {
        case "tavily":
          return await tavily(query, count);
        case "serper":
          return await serper(query, count);
        case "brave":
          return await brave(query, count);
        default:
          return [];
      }
    } catch (err) {
      const retriable =
        attempt === 1 &&
        err instanceof TypeError; // undici network failures are TypeErrors
      if (retriable) {
        await new Promise((r) => setTimeout(r, 750));
        continue;
      }
      console.warn(`[search] ${env.SEARCH_PROVIDER} failed for "${query}":`, err);
      onFailure?.(err instanceof Error ? err.message : String(err));
      return [];
    }
  }
  return [];
}

export const searchEnabled = () =>
  Boolean(env.SEARCH_PROVIDER && env.SEARCH_API_KEY);

async function tavily(query: string, count: number): Promise<SearchHit[]> {
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      api_key: env.SEARCH_API_KEY,
      query,
      max_results: count,
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Tavily ${res.status}`);
  const data = (await res.json()) as {
    results?: Array<{ title: string; url: string; content: string }>;
  };
  return (data.results ?? []).map((r) => ({
    title: r.title,
    url: r.url,
    snippet: r.content ?? "",
  }));
}

async function serper(query: string, count: number): Promise<SearchHit[]> {
  const res = await fetch("https://google.serper.dev/search", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": env.SEARCH_API_KEY,
    },
    body: JSON.stringify({ q: query, num: count }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Serper ${res.status}`);
  const data = (await res.json()) as {
    organic?: Array<{ title: string; link: string; snippet: string }>;
  };
  return (data.organic ?? []).map((r) => ({
    title: r.title,
    url: r.link,
    snippet: r.snippet ?? "",
  }));
}

async function brave(query: string, count: number): Promise<SearchHit[]> {
  const url = new URL("https://api.search.brave.com/res/v1/web/search");
  url.searchParams.set("q", query);
  url.searchParams.set("count", String(count));
  const res = await fetch(url, {
    headers: {
      accept: "application/json",
      "x-subscription-token": env.SEARCH_API_KEY!,
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Brave ${res.status}`);
  const data = (await res.json()) as {
    web?: { results?: Array<{ title: string; url: string; description: string }> };
  };
  return (data.web?.results ?? []).map((r) => ({
    title: r.title,
    url: r.url,
    snippet: r.description ?? "",
  }));
}
