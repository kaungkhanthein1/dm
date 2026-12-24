/**
 * The five proof labels every page uses, and nothing else may be used in
 * their place. The rule: dm never says "verified", "cleared" or "ready"
 * about its own output. "Verified" belongs to the operator alone: it needs
 * a check they recorded with /check (src/checks/checks.ts).
 */

export function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export type Proof = "you" | "quoted" | "record" | "unverified" | "missing";

const PROOF_TEXT: Record<Proof, string> = {
  you: "Verified by you",
  quoted: "Quoted from source",
  record: "On record in dm",
  unverified: "Unverified",
  missing: "Missing",
};

/** Shape differs per label, so none of them depends on colour alone. */
const ICON: Record<Proof, string> = {
  you: `<circle cx="6" cy="6" r="6" fill="currentColor"/><path d="M3.3 6.2l1.9 1.9 3.6-4" fill="none" stroke="#fff" stroke-width="1.5"/>`,
  quoted: `<circle cx="6" cy="6" r="5.2" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="6" cy="6" r="2.6" fill="currentColor"/>`,
  record: `<rect x="1" y="1" width="10" height="10" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3.5 6h5" stroke="currentColor" stroke-width="1.6"/>`,
  unverified: `<circle cx="6" cy="6" r="5.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="2.4 1.7"/>`,
  missing: `<path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" stroke-width="1.9"/>`,
};

export function proofLabel(kind: Proof, text = PROOF_TEXT[kind]): string {
  return `<span class="proof proof-${kind}"><svg viewBox="0 0 12 12" aria-hidden="true">${ICON[kind]}</svg>${esc(text)}</span>`;
}

/** One line of evidence: what is claimed (HTML) and the exact check to do (HTML). */
export interface ProofItem {
  proof: Proof;
  /** Replaces the label text, e.g. "Problem found". */
  label?: string;
  claim: string;
  check?: string;
}

export function proofList(items: ProofItem[]): string {
  return `<ul class="proofs">${items
    .map(
      (i) =>
        `<li>${proofLabel(i.proof, i.label)}<div><p>${i.claim}</p>${i.check ? `<p class="do">${i.check}</p>` : ""}</div></li>`
    )
    .join("")}</ul>`;
}

/** What one saved item is, in label terms, and what it needs next. */
export interface ItemState {
  proof: Proof;
  text: string;
  /** Plain-text next step; empty when there is nothing to do. */
  next: string;
  /** Exact Telegram command, when one does the job. */
  command?: string;
  /** Extra fact worth a line, e.g. how many claims rest on one source. */
  note?: string;
}

/** The key at the foot of every page that shows a label. */
export function proofLegend(): string {
  return `<div class="legend"><p>${(Object.keys(PROOF_TEXT) as Proof[]).map((k) => proofLabel(k)).join(" ")}</p>
<p>Only you can mark something verified, by sending /check in Telegram.</p></div>`;
}
