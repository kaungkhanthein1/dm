/**
 * The presenter's view of one Library artefact (dossier | scout | episode).
 *
 * What the presenter needs from this page:
 *  - every block is copy-ready (per item and "copy all"),
 *  - the whole artefact copies as Markdown,
 *  - "Present" steps through the [data-slide] sections full-screen
 *    (app.js clones them — nothing here depends on script),
 *  - every claim keeps all its evidence one click away.
 * All dynamic values go through esc(); links through safeLink().
 */
import { formatTiers, type ReliabilityReport } from "../dossier/reliability.js";
import {
  KIND_LABEL,
  copyBtn,
  esc,
  layout,
  pageHead,
  safeLink,
  timeTag,
  type LibraryItem,
} from "./html.js";
import { bookKey } from "../checks/checks.js";
import { proofLabel } from "./labels.js";

interface Finding {
  claim: string;
  evidence: Array<{ url: string; excerpt: string }>;
  confidence: string;
  singleSource: boolean;
}
interface Reference {
  rank: number;
  url: string;
  title: string;
  domain: string;
  tier: string;
  authorityScore: number;
  why: string;
}
interface ScoutBook {
  rank: number;
  title: string;
  author: string;
  summary: string;
  whyFit?: string;
  compositeScore: number;
  reading: { mode: string; allowed: boolean; reason: string; status: string };
  source: { title: string; url: string };
}
interface Episode {
  n: number;
  title: string;
  summary: string;
  minutes: number;
  verbatim: boolean;
}

const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/** A section the Present mode can step through. */
function slide(title: string, inner: string, cls = ""): string {
  return `<div class="slide${cls ? ` ${cls}` : ""}" data-slide data-title="${esc(title)}">${inner}</div>`;
}

/** Heading row with an optional "copy all". */
function head(title: string, copyAll?: string): string {
  return `<div class="sec-head"><h2>${esc(title)}</h2>${
    copyAll ? copyBtn(copyAll, "Copy all", "copy copy-all") : ""
  }</div>`;
}

/** The scout's stored reason can say "(verified)". That is the AI's word, not a check. */
const reasonText = (reason: string): string => reason.replace(/\(verified\)/gi, "(AI note, unverified)");

// ── Markdown (the "Copy as Markdown" payload) ───────────────────────────
function dossierMarkdown(item: LibraryItem, p: Record<string, unknown>): string {
  const findings = arr<Finding>(p.findings);
  const refs = arr<Reference>(p.references);
  const samples = ((p.samples ?? {}) as { items?: Array<{ title: string; body: string }> }).items ?? [];
  const out: string[] = [`# ${item.topic}`, ""];
  if (p.summary) out.push("## Summary", "", String(p.summary), "");
  if (findings.length) {
    out.push("## Findings", "");
    findings.forEach((f, i) => {
      const src = f.evidence[0]?.url ? ` — ${f.evidence[0].url}` : "";
      out.push(`${i + 1}. ${f.claim} (${f.confidence} confidence${f.singleSource ? ", single source" : ""})${src}`);
    });
    out.push("");
  }
  const tps = list(p.talkingPoints);
  if (tps.length) out.push("## Talking points", "", ...tps.map((t) => `- ${t}`), "");
  if (samples.length) {
    out.push("## Samples", "");
    for (const s of samples) out.push(`### ${s.title}`, "", s.body, "");
  }
  if (refs.length) {
    out.push("## References", "");
    refs.forEach((r, i) =>
      out.push(`${i + 1}. [${r.title}](${r.url}) — ${r.domain} · ${r.tier} · ${r.authorityScore} — ${r.why}`)
    );
    out.push("");
  }
  if (p.notes) out.push("## Do not claim", "", String(p.notes), "");
  return out.join("\n").trim() + "\n";
}

function scoutMarkdown(item: LibraryItem, p: Record<string, unknown>): string {
  const out: string[] = [`# ${item.topic}`, ""];
  for (const b of arr<ScoutBook>(p.books)) {
    out.push(`## #${b.rank} ${b.title} — ${b.author}`, "", b.summary, "");
    if (b.whyFit) out.push(`Why it fits: ${b.whyFit}`, "");
    out.push(
      `Reading: ${b.reading.mode === "full-reading" ? "full reading" : "commentary only"} suggested by AI, rights unverified (${b.reading.status}) — ${reasonText(b.reading.reason)}`,
      `Source: ${b.source.url}`,
      ""
    );
  }
  return out.join("\n").trim() + "\n";
}

function episodeMarkdown(item: LibraryItem, p: Record<string, unknown>): string {
  const book = (p.book ?? {}) as { title?: string; author?: string };
  const titles = (p.titles ?? {}) as { my?: string; en?: string };
  const kw = (p.keywords ?? {}) as { my?: string[]; en?: string[] };
  const out: string[] = [
    `# ${item.topic}`,
    "",
    `${book.title ?? ""}${book.author ? ` — ${book.author}` : ""} · ${
      String(p.mode ?? "") === "full-reading" ? "full reading" : "commentary only"
    }`,
    "",
    "## Episodes",
    "",
  ];
  for (const e of arr<Episode>(p.episodes)) {
    out.push(`${e.n}. ${e.title} (${e.minutes} min, ${e.verbatim ? "verbatim" : "commentary"}) — ${e.summary}`);
  }
  out.push("");
  if (p.scriptOpening) out.push("## Script opening (draft)", "", String(p.scriptOpening), "");
  const t = [titles.my, titles.en].filter(Boolean);
  if (t.length) out.push("## Titles", "", ...t.map((x) => `- ${x}`), "");
  const k = [...(kw.my ?? []), ...(kw.en ?? [])];
  if (k.length) out.push("## Keywords", "", k.join(", "), "");
  if (p.notes) out.push("## Notes", "", String(p.notes), "");
  return out.join("\n").trim() + "\n";
}

// ── The page ────────────────────────────────────────────────────────────
export function dossierDetailPage(
  item: LibraryItem,
  payload: Record<string, unknown>,
  reliability?: ReliabilityReport
): string {
  const isBurmese = item.language === "my";
  let body = "";
  let markdown = "";

  if (item.kind === "dossier") {
    markdown = dossierMarkdown(item, payload);
    const findings = arr<Finding>(payload.findings);
    const references = arr<Reference>(payload.references);
    const samples = (
      (payload.samples ?? {}) as { items?: Array<{ title: string; body: string }> }
    ).items ?? [];
    const tps = list(payload.talkingPoints);

    const summary = payload.summary
      ? slide(
          "Summary",
          `<div class="note"><strong>Summary.</strong> ${esc(String(payload.summary))}</div>
           <p class="slide-actions">${copyBtn(String(payload.summary), "Copy summary")}</p>`
        )
      : "";

    const findingsHtml = findings.length
      ? `${head(`Findings (${findings.length})`)}
         <ol class="findings">${findings
           .map(
             (f, i) => `<li>${slide(
               `Finding ${i + 1} of ${findings.length}`,
               `<div class="claim">${esc(f.claim)}</div>
                <div class="pill-row">
                  <span class="pill">AI confidence: ${esc(f.confidence)}</span>
                  ${f.singleSource ? `<span class="pill">single source</span>` : ""}
                </div>
                ${
                  f.evidence.length
                    ? `<details class="ev"><summary>Evidence (${f.evidence.length})</summary>
                       <ul class="evlist">${f.evidence
                         .map(
                           (e) =>
                             `<li><span class="ev-text">${esc(e.excerpt)}</span> ${safeLink(e.url, "source")}</li>`
                         )
                         .join("")}</ul></details>`
                    : ""
                }
                <p class="slide-actions">${copyBtn(
                  `${f.claim}${f.evidence[0]?.url ? ` (${f.evidence[0].url})` : ""}`,
                  "Copy finding"
                )}</p>`,
               "finding"
             )}</li>`
           )
           .join("")}</ol>`
      : "";

    const tpHtml = tps.length
      ? slide(
          "Talking points",
          `${head("Talking points", tps.map((t) => `- ${t}`).join("\n"))}
           <ul class="tp">${tps
             .map((t) => `<li><span class="ctext">${esc(t)}</span>${copyBtn(t)}</li>`)
             .join("")}</ul>`
        )
      : "";

    const samplesHtml = samples.length
      ? `${head("Samples", samples.map((s) => `${s.title}\n${s.body}`).join("\n\n"))}${samples
          .map((s) =>
            slide(
              `Sample: ${s.title}`,
              `<div class="sample-head"><strong>${esc(s.title)}</strong>${copyBtn(s.body)}</div>
               <p class="sample-body">${esc(s.body)}</p>`,
              "sample"
            )
          )
          .join("")}`
      : "";

    const refsHtml = references.length
      ? slide(
          "References",
          `${head(`References (${references.length})`)}
           <ol class="refs">${references
             .map(
               (r) => `<li>
                <div><strong>${esc(r.title)}</strong> <span class="muted">(${esc(r.domain)} · ${esc(
                  r.tier
                )} · ${r.authorityScore})</span></div>
                <div class="muted sm">${esc(r.why)} — ${safeLink(r.url, "open")}</div>
              </li>`
             )
             .join("")}</ol>`
        )
      : "";

    const notesHtml = payload.notes
      ? slide("Do not claim", `${head("Do not claim")}<p>${esc(String(payload.notes))}</p>`)
      : "";

    body = `${summary}${findingsHtml}${tpHtml}${samplesHtml}${refsHtml}${notesHtml}`;
  } else if (item.kind === "scout") {
    markdown = scoutMarkdown(item, payload);
    const books = arr<ScoutBook>(payload.books);
    body = books.length
      ? `<ol class="books">${books
          .map((b) => {
            const nextHtml = `<p class="book-next"><a href="/books/${bookKey(b.title, b.author)}">Open the rights check</a></p>`;
            return `<li>${slide(
              `Book #${b.rank}`,
              `<div class="claim">#${b.rank} · ${esc(b.title)} <span class="muted">— ${esc(b.author)}</span></div>
               <p class="book-summary">${esc(b.summary)}</p>
               ${b.whyFit ? `<p class="book-fit"><strong>Why it fits.</strong> ${esc(b.whyFit)}</p>` : ""}
               <div class="pill-row">
                 <span class="pill">AI score ${b.compositeScore.toFixed(1)}</span>
                 <span class="pill">AI suggests ${b.reading.mode === "full-reading" ? "full reading" : "commentary only"}</span>
                 ${proofLabel("unverified", "Rights unverified")}
               </div>
               <div class="muted sm">${esc(reasonText(b.reading.reason))} — ${safeLink(b.source.url, "source")}</div>
               ${nextHtml}`,
              "book"
            )}</li>`;
          })
          .join("")}</ol>`
      : `<div class="empty">Nothing verified for this scout — no books are shipped without a source.</div>`;
  } else {
    markdown = episodeMarkdown(item, payload);
    const episodes = arr<Episode>(payload.episodes);
    const book = (payload.book ?? {}) as { title?: string; author?: string };
    const titles = (payload.titles ?? {}) as { my?: string; en?: string };
    const keywords = (payload.keywords ?? {}) as { my?: string[]; en?: string[] };
    const mode = String(payload.mode ?? "");
    const allTitles = [...list(titles.my), ...list(titles.en)];
    const allKeywords = [...(keywords.my ?? []), ...(keywords.en ?? [])];

    body = `${slide(
      "Reading plan",
      `<div class="note"><strong>${mode === "full-reading" ? "Planned as a full reading. Rights are not checked by you" : "Commentary only"}.</strong>
        ${esc(book.title ?? "")} ${book.author ? `— ${esc(book.author)}` : ""}
        ${payload.needsNarratorReview ? `<br><span class="muted">Draft — needs the narrator's review before recording.</span>` : ""}
      </div>`
    )}
    ${slide(
      "Episodes",
      `${head(`Episodes (${episodes.length})`)}
      <table><thead><tr><th>#</th><th>Title</th><th>Summary</th><th>Min</th><th>Kind</th></tr></thead><tbody>
      ${episodes
        .map(
          (e) => `<tr>
        <td data-label="#" class="nw">${e.n}</td>
        <td data-label="Title">${esc(e.title)}</td>
        <td data-label="Summary" class="muted">${esc(e.summary)}</td>
        <td data-label="Min" class="nw">${e.minutes}</td>
        <td data-label="Kind" class="nw">${e.verbatim ? "verbatim" : "commentary"}</td>
      </tr>`
        )
        .join("")}
      </tbody></table>`
    )}
    ${
      payload.scriptOpening
        ? slide(
            "Script opening",
            `${head("Script opening (draft)", String(payload.scriptOpening))}
             <p class="script">${esc(String(payload.scriptOpening))}</p>`
          )
        : ""
    }
    ${
      allTitles.length || allKeywords.length
        ? slide(
            "Titles & keywords",
            `${head("Titles & keywords", [...allTitles, "", allKeywords.join(", ")].join("\n").trim())}
             <div class="pill-row">${allTitles.map((t) => `<span class="pill">${esc(t)}</span>`).join("")}
             ${allKeywords.map((k) => `<span class="pill">${esc(k)}</span>`).join("")}</div>`
          )
        : ""
    }
    ${payload.notes ? slide("Notes", `${head("Notes")}<p>${esc(String(payload.notes))}</p>`) : ""}`;
  }

  const pdfLink =
    item.kind === "dossier" && item.fileReady
      ? `<a class="btn ghost" href="/dossiers/${esc(item.id)}/pdf">Download PDF</a>`
      : "";
  const fileBanner =
    item.fileReady || (item.kind !== "dossier" && item.kind !== "episode")
      ? ""
      : `<div class="draft"><strong>${item.kind === "dossier" ? "No PDF." : "No cover."}</strong> The file was not created or is no longer on this server. Everything below is complete.</div>`;
  const jobLink = `<a href="/jobs/${esc(item.jobId)}">open the job →</a>`;

  // Phase A3: a Burmese dossier is a draft until the narrator says otherwise.
  const draftBanner =
    item.kind === "dossier" && item.language === "my"
      ? item.reviewedAt
        ? `<div class="draft reviewed">Reviewed by you ${timeTag(item.reviewedAt)}, no longer a draft.</div>`
        : `<div class="draft"><strong>Draft: needs narrator review.</strong> Read all of it, then send <span class="mono">/reviewed ${esc(
            item.id
          )}</span> in Telegram.</div>`
      : "";

  // Phase F: reliability panel + "thin" gate (never presentation-ready when thin).
  const reliabilityBanner =
    item.kind === "dossier" && reliability?.thin
      ? `<div class="draft"><strong>Not cross-checked.</strong> Do not present it yet: ${esc(
          reliability.reasons.join("; ")
        )}.</div>`
      : "";
  const reliabilityPanel =
    item.kind === "dossier" && reliability
      ? `<section class="note reliability${reliability.thin ? " is-thin" : ""}">
        <strong>Reliability.</strong>
        <span class="pill-row">
          <span class="pill">${reliability.independentDomains} independent domain${reliability.independentDomains === 1 ? "" : "s"}</span>
          <span class="pill">tiers: ${esc(formatTiers(reliability.sourcesByTier))}</span>
          <span class="pill">freshness: ${esc(reliability.freshnessRange.label)}</span>
          <span class="pill">single-source: ${Math.round(reliability.singleSourceShare * 100)}% (${reliability.singleSourceClaims}/${reliability.totalClaims})</span>
          
        </span>
      </section>`
      : "";

  const meta = item.state
    ? `<p class="job-meta">${proofLabel(item.state.proof, item.state.text)}${
        item.state.note ? `<span>${esc(item.state.note)}</span>` : ""
      }</p>`
    : "";

  const actions = `<div class="present-actions">
    <button type="button" class="btn" data-present>Present</button>
    <button type="button" class="btn ghost" data-copy-from="#md-src">Copy as Markdown</button>
    ${pdfLink}
  </div>
  <textarea id="md-src" class="md-src" hidden readonly tabindex="-1" aria-hidden="true">${esc(markdown)}</textarea>`;

  return layout(
    KIND_LABEL[item.kind],
    `${pageHead(
      esc(item.topic),
      `${KIND_LABEL[item.kind]} · ${item.language === "my" ? "မြန်မာ" : "English"} · built ${timeTag(
        item.createdAt
      )} · ${jobLink}`,
      meta
    )}
     ${draftBanner}
     ${reliabilityBanner}
     ${fileBanner}
     ${reliabilityPanel}
     ${actions}
     <div class="present${isBurmese ? " burmese" : ""}">${body}</div>`,
    "/library",
    "present-page"
  );
}
