/**
 * What code can prove about a draft, before the operator sees it. Each problem is one
 * plain sentence: the Writer gets it back, and the operator reads it when a job stops.
 */
const MY = /[\u1000-\u109F]/g;
const LATIN = /[A-Za-z]/g;
const n = (s: string, re: RegExp): number => s.match(re)?.length ?? 0;

/** How much of the letters are Burmese, from 0 to 1. */
export const burmese = (s: string): number => n(s, MY) / Math.max(1, n(s, MY) + n(s, LATIN));
const digits = (s: string): string => s.replace(/[၀-၉]/g, (d) => String(d.charCodeAt(0) - 0x1040));
const numbers = (s: string): string[] => digits(s).match(/\d+(?:[.,:]\d+)*/g) ?? [];
const english = (s: string): string[] => s.match(/[A-Za-z][A-Za-z'’-]*/g) ?? [];
const list = (xs: string[]): string => [...new Set(xs)].slice(0, 5).join(", ");
export const sentences = (s: string): string[] => s.split(/[။.?!\n]+/).map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean);

/** Letters of a third language. Small models slip into them. */
export function strangeLetters(s: string): string[] {
  const found = (s.match(/\p{L}/gu) ?? []).filter((c) => !/[\u1000-\u109F\p{Script=Latin}]/u.test(c));
  return found.length ? [`It has letters of another language: ${list(found)}.`] : [];
}

/** A line the example says twice as well (on the picture and under it) may be said twice. */
function repeats(s: string, sample = ""): string[] {
  const seen = new Set<string>();
  const usual = sentences(sample);
  const twice = sentences(s).filter((x) => x.length > 20 && usual.filter((u) => u === x).length < 2 && (seen.has(x) || !seen.add(x)));
  return twice.length ? [`It says the same thing twice: “${twice[0]}”.`] : [];
}

const grams = (s: string): Set<string> => {
  const t = s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");
  return new Set(Array.from({ length: Math.max(0, t.length - 4) }, (_, i) => t.slice(i, i + 5)));
};
/** How much of a sentence stands in another one, from 0 to 1. A few changed words do not hide a copy. */
export function alike(a: string, b: string): number {
  const x = grams(a), y = grams(b);
  return [...x].filter((g) => y.has(g)).length / Math.max(1, x.size);
}

/** Promises small models like to add. Only a fact or the owner's own words can carry one. */
const PROMISES = /guarantee\w*|error[- ]free|never wrong|always (?:correct|right|accurate)|100 ?%|sav(?:e|es|ed|ing) (?:you )?(?:time|money|hours|costs?)|the best\b|perfect(?:ly)?|အာမခံ|အကောင်းဆုံး|အမှားကင်း|(?:အချိန်|ငွေ|စရိတ်)[^။]{0,12}သက်သာ|ရာနှုန်းပြည့်/gi;

/** Endings of written Burmese. Nobody speaks like this. */
const BOOKISH = /သည်(?=[။\s]|$)|သည့်|၏|၍/;
const bookish = (s: string): string[] => (BOOKISH.test(s) ? ["It has written Burmese in it (သည်, သည့်, ၏, ၍). Say it the way people talk."] : []);

const GENDERED = /ကျွန်တော်|ကျွန်မ|ခင်ဗျာ|ခင်ဗျား|ရှင့်/;

export interface PostFacts {
  /** All that may be relied on: facts, answers, the operator's note. */
  proof: string;
  /** Words already used in public: the brand and earlier posts. */
  known: string;
  /** The post whose form is followed. */
  sample: string;
  /** False for an idea: its form already limits the length. */
  sized?: boolean;
  /** Posts that must not be copied. */
  others: string[];
}

export function postProblems(text: string, f: PostFacts): string[] {
  const out = [...strangeLetters(text), ...repeats(text, f.sample), ...bookish(text)];
  const my = burmese(f.sample) > 0.3;
  if (my !== burmese(text) > 0.3) out.push(`It must be written in ${my ? "Burmese" : "English"}.`);
  const proven = new Set(numbers(f.proof));
  const invented = numbers(text).filter((x) => !proven.has(x));
  if (invented.length) out.push(`These numbers are in no fact: ${list(invented)}.`);
  const known = new Set(english(`${f.proof} ${f.known}`).map((w) => w.toLowerCase()));
  // In Burmese every English word stands out. In English only a name in mid-sentence does.
  const names = my ? english(text) : [...text.matchAll(/[a-z,;] ([A-Z][A-Za-z'’-]+)/g)].map((m) => m[1]!);
  const unknown = names.filter((w) => w.length > 1 && !known.has(w.toLowerCase()));
  if (unknown.length) out.push(`These English words or names are in no fact: ${list(unknown)}.`);
  const promised = (text.match(PROMISES) ?? []).filter((x) => !f.proof.toLowerCase().includes(x.toLowerCase()));
  if (promised.length) out.push(`It promises something no fact proves: ${list(promised)}.`);
  if (GENDERED.test(text)) out.push("It uses a word that tells whether the speaker is a man or a woman.");
  if (/\p{Extended_Pictographic}/u.test(text) && !/\p{Extended_Pictographic}/u.test(f.sample)) out.push("This platform takes no emoji.");
  if (n(text, /#\S/g) > Math.max(3, n(f.sample, /#\S/g))) out.push("It has too many hashtags.");
  const size = text.length / Math.max(1, f.sample.length);
  if (f.sized !== false && size < 0.4) out.push("It is much too short.");
  if (f.sized !== false && size > 1.7) out.push("It is much too long.");
  // A line that stands in several posts is the company's own signature, not a copy.
  const old = f.others.flatMap(sentences).filter((x) => x.length > 24);
  const copied = sentences(text).find((x) => x.length > 24 && old.filter((o) => alike(x, o) > 0.6).length === 1);
  if (copied) out.push(`It copies a line from another post: “${copied}”.`);
  return out;
}

/** One scene of a spoken script, against the passage it retells. */
export function sceneProblems(title: string, text: string, passage: string): string[] {
  const all = `${title}\n${text}`;
  const out = [...strangeLetters(all), ...repeats(text), ...bookish(all)];
  if (n(all, LATIN)) out.push(`It has English letters: ${list(english(all))}. Write every name in Burmese.`);
  // The scenes made by hand are 0.22 to 0.62 of their passage, letter for letter.
  const size = text.length / Math.max(1, passage.length);
  if (size < 0.15) out.push("It leaves out too much of the passage.");
  if (size > 1) out.push("It is longer than the passage, so something was added.");
  if (/^###|^---$/m.test(text)) out.push("A line starts with a mark that divides the script.");
  return out;
}
