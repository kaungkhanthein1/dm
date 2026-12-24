/**
 * The full book, one chapter a page, exactly as the operator sent it. No AI
 * text here. Passages a summary point rests on are marked, so the point can
 * be judged in its place.
 */
import { fullText } from "../book/store.js";
import type { BookView } from "./books.js";
import { esc, layout } from "./html.js";
import type { InsideData } from "./inside.js";

const plural = (n: number, one: string): string => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;
export const readHref = (key: string, chapter: number): string => `/books/${key}/read/${chapter}`;

/** Finds a quote again in the raw text, whatever its line breaks, italics marks and quote marks. */
function findQuote(text: string, quote: string): [number, number] | null {
  const words = quote.match(/[\p{L}\p{M}\p{N}]+/gu);
  if (!words) return null;
  const hit = new RegExp(words.join("[^\\p{L}\\p{M}\\p{N}]+"), "iu").exec(text);
  return hit ? [hit.index, hit.index + hit[0].length] : null;
}

/** Plain text to paragraphs, with the quoted passages marked. */
export function chapterHtml(text: string, quotes: string[]): string {
  const spans = quotes
    .flatMap((q, i) => {
      const at = findQuote(text, q);
      return at ? [{ from: at[0], to: at[1], id: `q-${i + 1}` }] : [];
    })
    .sort((a, b) => a.from - b.from);
  const out: string[] = [];
  for (const m of text.matchAll(/[^\n](?:.|\n(?![ \t]*\n))*/g)) {
    const para = m[0];
    if (!para.trim()) continue;
    const start = m.index;
    let html = "";
    let at = 0;
    for (const s of spans) {
      const from = Math.max(s.from - start, at);
      const to = Math.min(s.to - start, para.length);
      if (from >= to) continue;
      // A passage can run over a paragraph break: only its first piece carries the id.
      html += `${esc(para.slice(at, from))}<mark${s.from >= start ? ` id="${s.id}"` : ""}>${esc(para.slice(from, to))}</mark>`;
      at = to;
    }
    html += esc(para.slice(at));
    // Files wrap prose at about 70 letters. Short lines are verse or a letter: keep those.
    const lines = para.split("\n");
    const verse = lines.length > 1 && Math.max(...lines.map((l) => l.trim().length)) < 50;
    out.push(`<p${verse ? ' class="verse"' : ""}>${html.trim()}</p>`);
  }
  return out.join("\n");
}

/** Null = no text on file, or no such chapter. */
export function readerPage(v: BookView, d: InsideData, chapter: number): string | null {
  const { text, notes } = d;
  const chapters = text?.split.chapters ?? [];
  const c = chapters.find((x) => x.n === chapter);
  if (!text || !c) return null;
  const quotes = notes?.chapters.get(c.n)?.points.map((p) => p.quote) ?? [];
  const link = (n: number, label: string): string => {
    const to = chapters.find((x) => x.n === n);
    return to ? `<a href="${readHref(v.key, n)}">${label} ${esc(to.title)}</a>` : "<span></span>";
  };
  const turn = `<nav class="turn" aria-label="Chapters">${link(c.n - 1, "←")}${link(c.n + 1, "Next:")}</nav>`;
  const edition = v.checks.get("edition");
  const moved = edition?.result !== "ok" || edition.note !== text.editionNote;
  return layout(
    `${c.title}, ${v.title}`,
    `<p class="kick"><a href="/books">Books</a> / <a href="/books/${v.key}">${esc(v.title)}</a> / <a href="/books/${v.key}/inside">Inside the book</a></p>
     <h1>${esc(c.title)}</h1>
     <p class="kick reader-facts">Chapter ${c.n} of ${chapters.length}, ${plural(c.words, "word")}. Your file, “${esc(text.editionNote)}”.${
       quotes.length ? " Marked passages are quoted in the summary." : ""
     }</p>
     ${moved ? `<div class="draft"><strong>Edition changed.</strong> This is no longer the edition you checked.</div>` : ""}
     <details class="toc"><summary>All chapters</summary><ol>${chapters
       .map((x) => `<li><a href="${readHref(v.key, x.n)}"${x.n === c.n ? ' aria-current="page"' : ""}>${esc(x.title)}</a></li>`)
       .join("")}</ol>${
       text.split.wordsLeftOut ? `<p class="hint">${plural(text.split.wordsLeftOut, "word")} outside any chapter (title page, preface, licence) are not shown.</p>` : ""
     }</details>
     <article class="reader">${chapterHtml(fullText(text.id).slice(c.start, c.end), quotes)}</article>
     ${turn}`,
    "/books"
  );
}
