/**
 * Today: one decision, with the evidence for it, then everything else that
 * waits. It shows only what the database holds. Where dm has not checked
 * something, the line says so and names the check to do.
 */
import { copyBtn, humanJobTitle, layout, safeLink, timeTag } from "./html.js";
import { isOpen, type CheckedClaim, type OperatorCheck } from "../checks/checks.js";
import { esc, proofLabel, proofList, type ItemState, type ProofItem } from "./labels.js";

export interface Decision {
  kick: string;
  title: string;
  /** HTML, already escaped. */
  lead: string;
  proofs: ProofItem[];
  /** HTML, already escaped. */
  actions: string;
  figure: { href: string; src: string; alt: string; caption: string } | null;
}

export interface TodayRow {
  href: string;
  title: string;
  note: string;
  state: ItemState;
}

export interface TodayData {
  decision: Decision | null;
  /** Shown instead of a decision: what is true when nothing waits. */
  quiet: string;
  sections: Array<{ title: string; rows: TodayRow[]; more?: { href: string; text: string } }>;
  /** Closing facts, HTML, already escaped. */
  foot: string[];
  /** Signature of the live counts, compared by app.js with /api/pulse. */
  sig: string;
}

/** The research a draft was written from, as far as the database shows. */
export interface DraftEvidence {
  kind: "dossier" | "brief";
  href: string;
  topic: string;
  claims: number;
  sites: number;
  /** Pages listed without a quote. */
  pages: number;
  note: string;
}

export interface Draft {
  id: string;
  prompt: string;
  createdAt: number;
  captions: Array<{ channel: string; caption: string }>;
  specFailures: string[];
  images: Array<{ name: string; url: string }>;
  evidence: DraftEvidence | null;
  /** Numbers and client names in the post, compared with what is on file. */
  claims: CheckedClaim[];
}

const CHANNEL_NAME: Record<string, string> = {
  linkedin: "LinkedIn",
  facebook: "Facebook",
  instagram: "Instagram",
  x: "X",
  threads: "Threads",
};
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** What stands behind a draft. The same line on Today and on the job page. */
export function draftEvidence(e: DraftEvidence | null): ProofItem {
  if (!e) {
    return {
      proof: "missing",
      claim: "dm has no research on file for this draft.",
      check: "Every claim needs a source from you, or needs cutting.",
    };
  }
  const link = `<a href="${esc(e.href)}">Open the ${e.kind === "brief" ? "research brief" : "dossier"}</a>`;
  if (e.claims > 0) {
    return {
      proof: "quoted",
      claim: `The research behind this draft has ${plural(e.claims, "claim")} with a quote, from ${plural(e.sites, "site")}.`,
      check: `That covers the research, not the wording of the post. ${link} and compare.`,
    };
  }
  return {
    proof: "missing",
    claim: e.pages
      ? `The research lists ${plural(e.pages, "web page")} but quotes none of them.`
      : "The research behind this draft has no sources.",
    check: `${e.note ? `${esc(e.note)} ` : ""}Nothing ties the claims to a source. ${link} to see what it lists.`,
  };
}

const UNCHECKED: ProofItem = {
  proof: "unverified",
  claim: "Everything else the post says.",
  check: "dm compares only numbers and client names. Read results, promises and comparisons yourself.",
};

const list = (names: string[]): string => names.map((n) => `“${esc(n)}”`).join(", ");
const missingOf = (claims: CheckedClaim[]): CheckedClaim[] => claims.filter(isOpen);

/** The operator's own check, as they recorded it. */
export function operatorProof(name: string, c: OperatorCheck, about = ""): ProofItem {
  return {
    ...(c.result === "ok" ? { proof: "you" as const } : { proof: "missing" as const, label: "Problem found by you" }),
    claim: `<strong>${esc(name)}</strong>: ${esc(c.note)}`,
    check: `${about}Checked by you ${timeTag(c.checkedAt.getTime())}. ${c.sourceUrl ? safeLink(c.sourceUrl, "Open your link") : "No link given."}`,
  };
}

/** One checked number or name. A match is never called verified: only the text was matched. */
function claimProof(c: CheckedClaim): ProofItem {
  const used = `${c.sentences.map((s) => `“${esc(s)}”`).join(" ")} (${esc(c.where.join(", "))})`;
  if (c.check) return operatorProof(`${c.n}. ${c.text}`, c.check, `${used} `);
  if (c.status === "missing") {
    return {
      proof: "missing",
      claim: `<strong>${c.n ? `${c.n}. ` : ""}${esc(c.text)}</strong>. ${esc(c.found)}`,
      check: `${used} If it is a claim, find a source or cut it.`,
    };
  }
  if (c.status === "quoted" && c.quote) {
    return {
      proof: "quoted",
      claim: `<strong>${esc(c.text)}</strong>. ${esc(c.found)} “${esc(c.quote.excerpt)}” ${safeLink(c.quote.url, "Open the source")}`,
      check: `Only the number was matched. Compare the meaning with the post: ${used}`,
    };
  }
  return {
    proof: "record",
    claim: `<strong>${esc(c.text)}</strong>. ${esc(c.found)}`,
    check: `Only the ${c.kind === "client" ? "name and tools were" : "number was"} matched. Compare the rest: ${used}`,
  };
}

/** Every check, for the page of one post. */
export const claimProofs = (claims: CheckedClaim[]): ProofItem[] => [...claims.map(claimProof), UNCHECKED];

/** The short version for Today: what has no source in full, matches in one line. */
function claimSummary(claims: CheckedClaim[]): ProofItem[] {
  const missing = missingOf(claims);
  const matched = claims.filter((c) => c.status !== "missing");
  const passed = claims.filter((c) => c.status === "missing" && !isOpen(c));
  const more = missing.length - 3;
  return [
    ...missing.slice(0, 3).map(claimProof),
    ...(more > 0
      ? [{ proof: "missing" as const, claim: `${more} more without a source: ${list(missing.slice(3).map((c) => c.text))}.` }]
      : []),
    ...(passed.length ? [{ proof: "you" as const, claim: `Checked by you: ${list(passed.map((c) => c.text))}.` }] : []),
    ...(matched.length
      ? [
          {
            proof: "record" as const,
            claim: `Found in your files, your brief or a quote: ${list(matched.map((c) => c.text))}.`,
            check: "Only the number or name was matched. Open the post to compare the wording.",
          },
        ]
      : []),
    UNCHECKED,
  ];
}

export function draftDecision(d: Draft, position: string): Decision {
  const hook = d.captions[0]?.caption.split("\n")[0]?.trim() ?? "";
  const names = d.captions.map((c) => CHANNEL_NAME[c.channel] ?? c.channel);
  const proofs: ProofItem[] = [...claimSummary(d.claims), draftEvidence(d.evidence)];
  if (d.specFailures.length) {
    proofs.push({
      proof: "record",
      claim: `${plural(d.specFailures.length, "writing rule")} not met: ${esc(d.specFailures.join("; ").replace(/webSnippet\.body/g, "web article"))}`,
    });
  }
  if (!d.images.length) {
    proofs.push({ proof: "missing", claim: "Post images.", check: "None were made, or they are no longer on this server." });
  }
  const image = d.images.find((i) => /hero/i.test(i.name)) ?? d.images[0];
  return {
    kick: `Your next decision, ${position}`,
    title: "Check the claims before you approve this post.",
    lead: `${hook ? `“${esc(hook)}” ` : ""}${
      names.length ? `${plural(names.length, "version")}: ${esc(names.join(", "))}. ` : ""
    }Drafted ${timeTag(d.createdAt)}.`,
    proofs,
    actions: `<a class="btn" href="/jobs/${esc(d.id)}">Read ${
      names.length > 1 ? `all ${names.length} versions` : "the post"
    }</a>${copyBtn(d.id, "Copy job ID", "textbtn")}<span class="hint">Search Telegram for the ID, then use the buttons under the post.</span>`,
    figure: image
      ? {
          href: `/jobs/${d.id}`,
          src: image.url,
          alt: "Rendered image for this post",
          caption: d.images.length > 1 ? `One of ${d.images.length} images` : "Post image",
        }
      : null,
  };
}

export function draftRow(d: Draft): TodayRow {
  const e = d.evidence;
  const missing = missingOf(d.claims);
  const state: ItemState = missing.length
    ? { proof: "missing", text: `${plural(missing.length, "claim")} without a source`, next: "Decide in Telegram" }
    : e?.claims
    ? { proof: "unverified", text: "Claims unverified", next: "Decide in Telegram" }
    : { proof: "missing", text: "Quotes missing", next: "Decide in Telegram" };
  return {
    href: `/jobs/${d.id}`,
    title: `${humanJobTitle(d.prompt, e?.topic)}, social post`,
    note: missing.length
      ? `No source found for ${missing.map((c) => c.text).join(", ")}.`
      : e
      ? e.claims
        ? `Its research has ${plural(e.claims, "quoted claim")}. No number or client name is left without a source or your check.`
        : "Its research quotes no source, so every claim needs your eye."
      : "dm has no research on file for it, so every claim needs your eye.",
    state,
  };
}

export function rowHtml(r: TodayRow): string {
  return `<a class="row" href="${esc(r.href)}"><div><h3>${esc(r.title)}</h3><p>${esc(r.note)}</p></div>
    <div class="side">${proofLabel(r.state.proof, r.state.text)}<p>${esc(r.state.next)}</p></div></a>`;
}

export function todayPage(d: TodayData): string {
  const c = d.decision;
  const lead = c
    ? `<div class="decision${c.figure ? "" : " no-figure"}"><div>
        <p class="kick">${esc(c.kick)}</p>
        <h1>${esc(c.title)}</h1>
        <p class="lead">${c.lead}</p>
        ${proofList(c.proofs)}
        <div class="act">${c.actions}</div>
      </div>${
        c.figure
          ? `<figure><a href="${esc(c.figure.href)}" data-preview="${esc(c.figure.src)}"><img src="${esc(
              c.figure.src
            )}" alt="${esc(c.figure.alt)}"></a><figcaption>${esc(c.figure.caption)}</figcaption></figure>`
          : ""
      }</div>`
    : `<h1>Nothing is waiting for your decision.</h1><p class="lead">${esc(d.quiet)}</p>`;

  const sections = d.sections
    .filter((s) => s.rows.length)
    .map(
      (s) => `<section><h2>${esc(s.title)}</h2><div class="rows">${s.rows.map(rowHtml).join("")}</div>${
        s.more ? `<p class="more"><a href="${esc(s.more.href)}">${esc(s.more.text)}</a></p>` : ""
      }</section>`
    )
    .join("");

  return layout(
    "Today",
    `${lead}${sections}
     <div class="foot">${d.foot.map((f) => `<p>${f}</p>`).join("")}
       <p id="pulse" data-sig="${esc(d.sig)}"><span id="pulse-status">Read when you opened this page.</span></p></div>`,
    "/"
  );
}
