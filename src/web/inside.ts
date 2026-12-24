/**
 * Inside the book: chapter summaries and core concepts, each point beside
 * the words that back it. "Quoted from source" here means the passage is in
 * the text the operator sent. Whether a point reads it correctly is theirs.
 */
import type { BookTextInfo, Concept, Notes } from "../book/store.js";
import type { Review } from "../checks/checks.js";
import type { BookView } from "./books.js";
import { readHref } from "./reader.js";
import { copyBtn, layout, timeTag } from "./html.js";
import { esc, proofLabel, proofList, type ProofItem } from "./labels.js";

export interface InsideData {
  text: BookTextInfo | null;
  notes: Notes | null;
}

const plural = (n: number, one: string): string => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;
const cmd = (c: string): string => `<code class="cmd">${esc(c)}</code>${copyBtn(c, "Copy")}`;
export const insideHref = (v: BookView): string => `/books/${v.key}/inside`;

/** One line on where the text and its summary stand. For the Planner and the book page. */
export function textProof(v: BookView, { text, notes }: InsideData): ProofItem {
  const name = "<strong>Book text and summaries</strong>";
  if (!text || !notes) {
    return {
      proof: "missing",
      claim: name,
      check: `No text on file. After check 2, send that edition to Telegram as a .txt file with this caption: ${cmd(`/book ${v.key}`)}`,
    };
  }
  const total = text.split.chapters.length;
  const link = `<a href="${insideHref(v)}">Inside the book</a>`;
  const full = `<a href="${readHref(v.key, 1)}">Read the full book</a>.`;
  if (notes.concepts) {
    return {
      proof: "quoted",
      claim: `${name}: ${plural(total, "chapter")} and ${plural(notes.concepts.concepts.length, "core concept")}`,
      check: `Each point has a quote from the text you sent. Read them: ${link}. ${full}`,
    };
  }
  return {
    proof: "record",
    claim: `${name}: ${notes.chapters.size} of ${plural(total, "chapter")} summarized`,
    check: `${full} ${notes.chapters.size ? `${link}. ` : ""}${notes.chapters.size ? "Continue" : "See the estimate"}: ${cmd(notes.chapters.size ? `/book ${v.key} run` : `/book ${v.key}`)}`,
  };
}

const quote = (text: string, where = ""): string => `<blockquote>“${esc(text)}”${where ? ` <cite>${where}</cite>` : ""}</blockquote>`;

const KINDS: Array<[Concept["kind"], string]> = [
  ["theme", "Themes"],
  ["character", "Characters"],
  ["idea", "Ideas"],
];

export function insidePage(v: BookView, d: InsideData, review: string, sig: string): string {
  const { text, notes } = d;
  const head = `<p class="kick"><a href="/books">Books</a> / <a href="/books/${v.key}">${esc(v.title)}</a></p><h1>Inside the book</h1>`;
  const foot = `<div class="foot"><p id="pulse" data-sig="${esc(sig)}"><span id="pulse-status">Read when you opened this page.</span></p></div>`;
  if (!text || !notes) return layout("Inside the book", `${head}<section>${proofList([textProof(v, d)])}</section>${foot}`, "/books");

  const { chapters, wordsLeftOut, warnings } = text.split;
  const edition = v.checks.get("edition");
  const moved = edition?.result !== "ok" || edition.note !== text.editionNote;
  const dropped = [...notes.chapters.values()].reduce((a, c) => a + c.dropped, 0) + (notes.concepts?.dropped ?? 0);
  const facts: ProofItem[] = [
    ...(moved
      ? [
          {
            proof: "missing" as const,
            label: "Edition changed",
            claim: `This text is for “${esc(text.editionNote)}”, which is no longer your edition check.`,
            check: "Do not rely on this page until you send the text of the edition you now use.",
          },
        ]
      : []),
    {
      proof: "record",
      claim: `<strong>${esc(text.fileName)}</strong>: ${plural(chapters.length, "chapter")}, ${plural(chapters.reduce((a, c) => a + c.words, 0), "word")}`,
      check: `Sent by you ${timeTag(text.createdAt.getTime())} as “${esc(text.editionNote)}”. ${plural(wordsLeftOut, "word")} outside any chapter were not read. <a href="${readHref(v.key, 1)}">Read the full book</a>.${
        warnings.length ? `<br>${warnings.map(esc).join("<br>")}` : ""
      }`,
    },
    ...(notes.chapters.size
      ? [
          {
            proof: "quoted" as const,
            claim: `Written by AI${notes.models.length ? ` (${esc(notes.models.join(", "))})` : ""}. Every quote below is in this text, word for word.`,
            check: `That does not prove a point reads its quote correctly. ${dropped ? `${plural(dropped, "point")} dropped because no quote backed ${dropped === 1 ? "it" : "them"}.` : "Nothing was dropped."}`,
          },
        ]
      : []),
  ];

  const title = new Map(chapters.map((c) => [c.n, c.title]));
  const notYet = `<p>${proofLabel("missing", "Missing, not made yet")}</p><p class="hint">It comes after every chapter is done. ${cmd(`/book ${v.key} run`)}</p>`;
  const from = (n: number): string => `<a href="#ch-${n}">${esc(title.get(n) ?? "")}</a>`;
  const overview = !notes.concepts
    ? notYet
    : notes.concepts.overview.length
      ? `<ol class="story">${notes.concepts.overview.map((p) => `<li><p>${esc(p.point)}</p>${quote(p.quote, from(p.chapter))}</li>`).join("")}</ol>`
      : `<p>${proofLabel("missing", "Missing, no point had a quote")}</p>`;
  const concepts = notes.concepts
    ? KINDS.map(([kind, label]) => {
        const list = notes.concepts!.concepts.filter((c) => c.kind === kind);
        return `<div data-slide data-title="${esc(v.title)}, AI summary with quotes">${list.length
          ? `<h3>${label}</h3>${list
              .map(
                (c) =>
                  `<div class="point"><p><strong>${esc(c.name)}</strong>. ${esc(c.explanation)}</p>${c.evidence
                    .map((e) => quote(e.quote, from(e.chapter)))
                    .join("")}</div>`
              )
              .join("")}`
          : `<h3>${label}</h3><p>${proofLabel("missing")}</p>`}</div>`;
      }).join("")
    : notYet;

  const list = chapters
    .map((c) => {
      const note = notes.chapters.get(c.n);
      const state = !note
        ? proofLabel("missing", "Missing, not summarized yet")
        : note.points.length
          ? proofLabel("quoted")
          : proofLabel("missing", "Missing, no point had a quote");
      const redo = note ? `<p class="hint">Looks wrong? ${cmd(`/book ${v.key} redo ${c.n}`)}</p>` : "";
      return `<details class="chapter" id="ch-${c.n}"><summary>${c.n}. ${esc(c.title)} ${state}</summary>${
        note ? note.points.map((p, i) => `<div class="point"><p>${esc(p.point)}</p>${quote(p.quote, `<a href="${readHref(v.key, c.n)}#q-${i + 1}">See it in the book</a>`)}</div>`).join("") : ""
      }${note?.dropped ? `<p class="hint">${plural(note.dropped, "point")} dropped here: the quote is not in this chapter.</p>` : ""}<p class="hint"><a href="${readHref(v.key, c.n)}">Read this chapter</a></p>${redo}</details>`;
    })
    .join("");

  return layout(
    `Inside ${v.title}`,
    `${head}<p class="lead">${esc(v.title)}, ${esc(v.author)}</p>${notes.concepts ? `<div class="act"><button type="button" class="btn" data-present>Present</button></div>` : ""}
     <section>${proofList(facts)}</section>
     <div class="present wide"><section data-slide data-title="${esc(v.title)}, AI summary with quotes"><h2>The full book in short</h2>${overview}</section>
     <section><h2>Core concepts</h2>${concepts}</section></div>
     <section><h2>Chapters</h2>${list}</section>
     ${review ? `<section>${review}</section>` : ""}${foot}`,
    "/books"
  );
}
