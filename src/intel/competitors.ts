import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { competitorSnapshots } from "../db/schema.js";
import { chat } from "../llm/client.js";
import type { Intelligence } from "./config.js";

/**
 * Competitor page watching: fetch, extract visible text, hash it, and report
 * what changed since the last snapshot.
 *
 * Deliberately uses plain `fetch` + tag stripping rather than Chromium: these
 * are marketing pages and the signal we want is copy, not layout. If a target
 * turns out to be a JS-only app the extractor will see an empty page — that
 * shows up as a suspicious `textLength` in the dashboard rather than a silent
 * zero-change day.
 */

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/122.0 Safari/537.36 DM-Agent-Monitor/1.0";

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Decode the entities that survive tag stripping, in the right order. */
export function decodeEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => codePoint(hex, 16))
    .replace(/&#(\d+);/g, (_, dec: string) => codePoint(dec, 10))
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, key: string) => NAMED[key] ?? "");
}

function codePoint(raw: string, radix: number): string {
  const n = Number.parseInt(raw, radix);
  return Number.isFinite(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
}

/**
 * HTML → visible text lines. Scripts/styles/head are dropped wholesale,
 * block tags become line breaks, then whitespace is collapsed and
 * consecutive duplicates removed (nav menus repeat a lot).
 */
export function htmlToText(html: string): string[] {
  const stripped = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/?(head|meta|link|title|base|form|input|select|textarea)\b[^>]*>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(
      /<\/(p|div|li|h[1-6]|tr|section|article|header|footer|nav|main|aside|ul|ol|table|blockquote|figure|figcaption)>/gi,
      "\n"
    )
    .replace(/<[^>]+>/g, " ");

  const lines: string[] = [];
  for (const raw of decodeEntities(stripped).split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (!line) continue;
    if (lines[lines.length - 1] === line) continue; // repeated menu/footers
    lines.push(line);
    if (lines.length >= 5000) break; // a runaway page must not fill the DB
  }
  return lines;
}

export function hashLines(lines: string[]): string {
  return createHash("sha256").update(lines.join("\n"), "utf8").digest("hex").slice(0, 32);
}

export interface LineDiff {
  added: string[];
  removed: string[];
}

/** Set difference: lines present in one version but not the other. */
export function diffLines(before: string[], after: string[]): LineDiff {
  const prev = new Set(before);
  const next = new Set(after);
  return {
    added: after.filter((l) => !prev.has(l)),
    removed: before.filter((l) => !next.has(l)),
  };
}

export async function fetchPageText(url: string, timeoutMs = 15_000): Promise<string[]> {
  const res = await fetch(url, {
    headers: {
      "user-agent": USER_AGENT,
      accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
      "accept-language": "en",
    },
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = res.headers.get("content-type") ?? "";
  if (type && !/text\/html|text\/plain|application\/xhtml\+xml/i.test(type)) {
    throw new Error(`unsupported content-type "${type.split(";")[0]}"`);
  }
  return htmlToText(await res.text());
}

/** One sentence on what changed, so the alert is readable in Telegram. */
export async function summarizeChange(
  name: string,
  diff: LineDiff
): Promise<string | null> {
  const clip = (lines: string[]): string =>
    lines
      .slice(0, 30)
      .map((l) => `- ${l.slice(0, 220)}`)
      .join("\n") || "(none)";
  try {
    const out = await chat(
      [
        {
          role: "system",
          content:
            "You summarise website changes for the person monitoring the site. " +
            "One sentence, under 200 characters, concrete about what changed. " +
            "No preamble, no markdown, no quotes.",
        },
        {
          role: "user",
          content: `Page: ${name}\n\nRemoved:\n${clip(diff.removed)}\n\nAdded:\n${clip(diff.added)}`,
        },
      ],
      { temperature: 0.2, maxTokens: 200 }
    );
    const text = out.trim();
    return text ? text.slice(0, 400) : null;
  } catch {
    return null; // an LLM hiccup must not lose the fact that the page changed
  }
}

export interface CompetitorDeps {
  fetchPage?: (url: string) => Promise<string[]>;
  summarize?: (name: string, diff: LineDiff) => Promise<string | null>;
}
export interface WatchOutcome {
  name: string;
  url: string;
  status: "ok" | "error";
  changed: boolean;
  firstSeen: boolean;
  summary: string | null;
  textLength: number;
  error?: string;
}

function latestSnapshot(tenantSlug: string, url: string) {
  return db
    .select()
    .from(competitorSnapshots)
    .where(
      and(eq(competitorSnapshots.tenantSlug, tenantSlug), eq(competitorSnapshots.url, url))
    )
    // Two snapshots can land in the same millisecond (a baseline followed by
    // an immediate change), so rowid breaks the tie — otherwise "latest" may
    // hand back the older row and report a change that never happened.
    .orderBy(desc(competitorSnapshots.createdAt), sql`rowid DESC`)
    .limit(1)
    .get();
}

function saveSnapshot(row: {
  tenantSlug: string;
  name: string;
  url: string;
  hash: string;
  pageText: string | null;
  textLength: number;
  changed: boolean;
  summary: string | null;
  status: "ok" | "error";
  error: string | null;
}): void {
  db.insert(competitorSnapshots)
    .values({
      id: randomUUID().slice(0, 8),
      ...row,
      summary: row.summary?.slice(0, 1000) ?? null,
      error: row.error?.slice(0, 500) ?? null,
      createdAt: new Date(),
    })
    .run();
}

/** A page's visible text is capped so one huge page can't bloat the DB. */
const MAX_PAGE_TEXT = 120_000;

function storeText(lines: string[]): string {
  const text = lines.join("\n");
  return text.length > MAX_PAGE_TEXT ? text.slice(0, MAX_PAGE_TEXT) : text;
}

/**
 * Check every configured competitor once. A snapshot is only written when it
 * tells you something new — a real change, a status flip, or the very first
 * baseline — so the history reads as a change log instead of a daily
 * duplicate of an unchanged page.
 */
export async function watchCompetitors(
  tenantSlug: string,
  cfg: Intelligence,
  deps: CompetitorDeps = {}
): Promise<WatchOutcome[]> {
  const fetchPage = deps.fetchPage ?? fetchPageText;
  const summarize = deps.summarize ?? summarizeChange;
  const outcomes: WatchOutcome[] = [];

  for (const c of cfg.competitors) {
    let lines: string[];
    try {
      lines = await fetchPage(c.url);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const prev = latestSnapshot(tenantSlug, c.url);
      // Repeating an identical failure every day adds nothing.
      if (!(prev?.status === "error" && prev.error === message)) {
        saveSnapshot({
          tenantSlug,
          name: c.name,
          url: c.url,
          hash: "",
          pageText: null,
          textLength: 0,
          changed: false,
          summary: null,
          status: "error",
          error: message,
        });
      }
      outcomes.push({
        name: c.name,
        url: c.url,
        status: "error",
        changed: false,
        firstSeen: false,
        summary: null,
        textLength: 0,
        error: message,
      });
      continue;
    }

    const hash = hashLines(lines);
    const prev = latestSnapshot(tenantSlug, c.url);
    const textLength = lines.join("\n").length;
    const pageText = storeText(lines);

    if (!prev) {
      // First run: record the baseline and say nothing.
      saveSnapshot({
        tenantSlug,
        name: c.name,
        url: c.url,
        hash,
        pageText,
        textLength,
        changed: false,
        summary: "baseline snapshot",
        status: "ok",
        error: null,
      });
      outcomes.push({
        name: c.name,
        url: c.url,
        status: "ok",
        changed: false,
        firstSeen: true,
        summary: "baseline",
        textLength,
      });
      continue;
    }

    if (prev.status === "ok" && prev.hash === hash) {
      outcomes.push({
        name: c.name,
        url: c.url,
        status: "ok",
        changed: false,
        firstSeen: false,
        summary: null,
        textLength,
      });
      continue;
    }

    // Here because the hash moved, or the last run failed: diff against the
    // text we actually stored last time.
    const recovered = prev.status === "error";
    const changed = prev.status === "ok" && prev.hash !== hash;
    const diff = changed
      ? diffLines(prev.pageText ? prev.pageText.split("\n") : [], lines)
      : null;

    let summary: string | null = null;
    if (changed && diff) {
      summary = (await summarize(c.name, diff)) ?? fallbackSummary(diff);
    } else if (recovered) {
      summary = "reachable again";
    }

    saveSnapshot({
      tenantSlug,
      name: c.name,
      url: c.url,
      hash,
      pageText,
      textLength,
      changed,
      summary,
      status: "ok",
      error: null,
    });

    outcomes.push({
      name: c.name,
      url: c.url,
      status: "ok",
      changed,
      firstSeen: false,
      summary,
      textLength,
    });
  }

  return outcomes;
}

function fallbackSummary(diff: LineDiff): string {
  const bits: string[] = [];
  if (diff.added.length) bits.push(`${diff.added.length} line(s) added`);
  if (diff.removed.length) bits.push(`${diff.removed.length} line(s) removed`);
  return bits.join(", ") || "content changed";
}
