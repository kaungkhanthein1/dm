/**
 * Burmese language guard (Phase A2) — code, not prompt.
 *
 * When a job asks for `language: "my"`, the narrative the model returns must
 * actually BE Burmese: a minimum share of its letters must be Myanmar-script.
 * An English answer wearing a `my` label is a silent lie the presenter would
 * only discover on stage, so the guard runs in code after every parse, the
 * job retries ONCE with the violation spelled out, and then fails with a
 * readable error instead of storing bad output.
 *
 * Excluded by design: citations (urls, quoted excerpts keep their source
 * language) and the `en` half of bilingual fields (titles.en, description.en).
 */

/** Myanmar script: basic block (U+1000–109F) + extensions A/B. */
const MYANMAR_RE = /[က-႟\uAA60-\uAA7F\uA9E0-\uA9FF]/;
const LETTER_RE = /\p{L}/gu;

/** Below this share of Myanmar-script letters, the text is not Burmese. */
export const MIN_MYANMAR_SHARE = 0.5;

/** Too few letters to judge (a brand name, a url fragment) — skip the field. */
const MIN_LETTERS_TO_JUDGE = 4;

export interface LangField {
  /** Readable field path, e.g. `summary` or `episodes[0].summary`. */
  name: string;
  text: string;
}

/** Share of letters that are Myanmar-script (1 when there are no letters). */
export function myanmarShare(text: string): number {
  const letters = text.match(LETTER_RE) ?? [];
  if (letters.length === 0) return 1;
  const my = letters.filter((c) => MYANMAR_RE.test(c)).length;
  return my / letters.length;
}

export class LanguageError extends Error {
  readonly violations: string[];
  constructor(violations: string[]) {
    super(
      `Burmese-language guard failed (${violations.length} field(s) not in Myanmar script): ` +
        violations.join(" · ")
    );
    this.name = "LanguageError";
    this.violations = violations;
  }
}

/** Human-readable violations for `language: "my"` (empty for `en`). */
export function languageViolations(fields: LangField[], language: "en" | "my"): string[] {
  if (language !== "my") return [];
  const out: string[] = [];
  for (const f of fields) {
    const letters = f.text.match(LETTER_RE) ?? [];
    if (letters.length < MIN_LETTERS_TO_JUDGE) continue;
    const share = myanmarShare(f.text);
    if (share < MIN_MYANMAR_SHARE) {
      out.push(
        `${f.name} is ${(share * 100).toFixed(0)}% Myanmar-script ` +
          `(needs ≥${MIN_MYANMAR_SHARE * 100}%)`
      );
    }
  }
  return out;
}

/** Throws LanguageError when a `my` narrative is not actually Burmese. */
export function assertLanguage(fields: LangField[], language: "en" | "my"): void {
  const violations = languageViolations(fields, language);
  if (violations.length) throw new LanguageError(violations);
}
