import { z } from "zod";

/**
 * Rights safety for the channel workspace — FACTORY.md amendment 2.
 *
 * Every book carries the required record: `status`, `jurisdiction`,
 * `authorDeathYear`, `textProvenance` (original / which translation / which
 * edition), `sourceUrl`, `verifiedAt`. Missing values age to the
 * conservative default `unknown`.
 *
 * Hard rules, enforced in CODE (never in a prompt):
 *  - `verifiedAt` older than `channel.rights.staleAfterDays` → status
 *    reverts to `unknown`;
 *  - `unknown` (the default) → commentary only, no full-reading plan;
 *  - a public-domain **original** whose translation/edition provenance is
 *    `unknown` or `in_copyright` → commentary only;
 *  - only a verified public-domain text (original, or translation/edition
 *    itself verified PD) may get a full-reading plan.
 */

export type RightsStatus = "public_domain" | "in_copyright" | "unknown";

const statusEnum = z.enum(["public_domain", "in_copyright", "unknown"]);
const provenanceKind = z.enum(["original", "translation", "edition", "unknown"]);

/** The six amendment-2 fields, all present after parse (conservative defaults). */
export const bookRightsSchema = z.object({
  status: statusEnum.default("unknown"),
  jurisdiction: z.string().default("unknown"),
  authorDeathYear: z.number().int().nullable().default(null),
  textProvenance: z
    .object({
      kind: provenanceKind.default("unknown"),
      /** Which translation / which edition (free text from the source). */
      detail: z.string().default(""),
    })
    .default({ kind: "unknown", detail: "" }),
  /** Rights of the translation/edition text itself — full reading needs PD. */
  translationStatus: statusEnum.default("unknown"),
  sourceUrl: z.string().default(""),
  verifiedAt: z.string().default(""),
});
export type BookRights = z.infer<typeof bookRightsSchema>;

/** LLM-facing shape: every field optional, filled in by the defaults above. */
export const partialBookRightsSchema = z.object({
  status: statusEnum.optional(),
  jurisdiction: z.string().optional(),
  authorDeathYear: z.number().int().nullable().optional(),
  textProvenance: z
    .object({ kind: provenanceKind.optional(), detail: z.string().optional() })
    .optional(),
  translationStatus: statusEnum.optional(),
  sourceUrl: z.string().optional(),
  verifiedAt: z.string().optional(),
});

const DAY_MS = 86_400_000;

/** Age of the verification in days; null when `verifiedAt` is missing/invalid. */
export function rightsAgeDays(rights: BookRights, now = new Date()): number | null {
  const t = Date.parse(rights.verifiedAt);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((now.getTime() - t) / DAY_MS));
}

/** Status as it stands today: never/stale verified → `unknown`. */
export function effectiveStatus(
  rights: BookRights,
  staleAfterDays: number,
  now = new Date()
): RightsStatus {
  const age = rightsAgeDays(rights, now);
  if (age === null || age > staleAfterDays) return "unknown";
  return rights.status;
}

export interface ReadingDecision {
  /** The only plan mode the factory may produce for this book. */
  mode: "full-reading" | "commentary-only";
  allowed: boolean;
  /** One deterministic line the presenter sees. */
  reason: string;
  /** Effective (aged) status of the cited text. */
  status: RightsStatus;
  jurisdiction: string;
  authorDeathYear: number | null;
}

/**
 * The full-reading gate. Pure function of the rights record + channel
 * policy — the LLM never gets a say (AGENT.md rule 3 / amendment 2).
 */
export function readingDecision(
  rights: BookRights,
  channel: { rights: { staleAfterDays: number } } | null,
  now = new Date()
): ReadingDecision {
  const staleAfterDays = channel?.rights.staleAfterDays ?? 365;
  const status = effectiveStatus(rights, staleAfterDays, now);
  const base = {
    status,
    jurisdiction: rights.jurisdiction,
    authorDeathYear: rights.authorDeathYear,
  };
  const deny = (reason: string): ReadingDecision => ({
    ...base,
    mode: "commentary-only",
    allowed: false,
    reason,
  });
  const allow = (reason: string): ReadingDecision => ({
    ...base,
    mode: "full-reading",
    allowed: true,
    reason,
  });

  if (status === "unknown") {
    return deny("rights unverified or verification stale — commentary only");
  }
  if (status === "in_copyright") {
    return deny("in copyright — commentary only, no full-reading plan");
  }

  // status === "public_domain": the record is fresh (one verifiedAt covers
  // the whole record, and it just passed the age check above).
  const kind = rights.textProvenance.kind;
  if (kind === "original") {
    return allow("public-domain original text (verified)");
  }
  if (kind === "translation" || kind === "edition") {
    if (rights.translationStatus === "public_domain") {
      return allow(`public-domain ${kind} text (verified)`);
    }
    return deny(
      `underlying work is public domain but the ${kind} is ${rights.translationStatus} — commentary only`
    );
  }
  return deny("text provenance unknown — commentary only");
}
