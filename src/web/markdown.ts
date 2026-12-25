/** The small part of Markdown a Pack uses. Everything is escaped first, and only web links become links. */
import { blocksOf } from "../pack/store.js";
import { esc } from "./labels.js";

const inline = (s: string): string =>
  esc(s)
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");

const cells = (row: string): string[] => row.replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

/** wrap: what to put around each block, given its source and place. */
export function markdown(text: string, wrap: (html: string, source: string, n: number) => string = (html) => html): string {
  return blocksOf(text)
    .map((block, n) => wrap(blockHtml(block), block, n))
    .join("\n");
}

function blockHtml(block: string): string {
  const lines = block.split("\n");
  const heading = lines.length === 1 ? block.match(/^(#{2,4}) (.+)$/) : null;
  if (heading) return `<h3>${inline(heading[2]!)}</h3>`;
  if (/^\*[^*]+\*$/.test(block)) return `<p class="cue">${inline(block.slice(1, -1))}</p>`;
  if (lines.every((l) => /^- /.test(l))) return `<ul>${lines.map((l) => `<li>${inline(l.slice(2))}</li>`).join("")}</ul>`;
  if (lines.every((l) => /^\d+\. /.test(l))) return `<ol>${lines.map((l) => `<li>${inline(l.replace(/^\d+\. /, ""))}</li>`).join("")}</ol>`;
  if (lines.length > 2 && lines.every((l) => l.startsWith("|")) && /^[|\s:-]+$/.test(lines[1]!)) {
    const heads = cells(lines[0]!);
    return `<table><thead><tr>${heads.map((h) => `<th>${inline(h)}</th>`).join("")}</tr></thead><tbody>${lines
      .slice(2)
      .map((l) => `<tr>${cells(l).map((c, i) => `<td data-label="${esc(heads[i] ?? "")}">${inline(c)}</td>`).join("")}</tr>`)
      .join("")}</tbody></table>`;
  }
  return `<p>${lines.map(inline).join("<br>")}</p>`;
}
