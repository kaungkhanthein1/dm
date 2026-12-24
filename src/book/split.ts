/**
 * Finds the chapters of a plain-text book. Pure and deterministic: same text
 * in, same chapters out, no AI. It never guesses: when no headings are found
 * the caller is told, and anything left out is counted.
 */
export interface Chapter {
  /** 1-based, in reading order. */
  n: number;
  title: string;
  /** Offsets into the stored text, heading excluded. */
  start: number;
  end: number;
  words: number;
}

export interface Split {
  chapters: Chapter[];
  /** Words outside every chapter: title page, contents, preface, licence. */
  wordsLeftOut: number;
  /** Odd things worth a look before paying for a run. */
  warnings: string[];
}

const NUMBER_WORDS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const NUM = `(?:[ivxlc]+|\\d{1,3}|${NUMBER_WORDS.join("|")}|[\\u1040-\\u1049]{1,3})`;
const PART = new RegExp(`^(?:part|book|volume|အပိုင်း)\\s*\\(?(${NUM})\\)?\\s*(?:[.:—–-].{0,60})?$`, "i");
const CHAPTER = new RegExp(`^(?:chapter|letter|stave|canto|အခန်း)\\s*\\(?(${NUM})\\)?(?:[\\s.:—–-].{0,70})?$`, "i");
const SINGLE = /^(?:epilogue|prologue)\.?$/i;
const NUMERAL = /^([IVXLC]+|\d{1,3})\.?$/;

/** Words, or for Burmese (which has no spaces between words) syllable-like runs. */
export function countWords(text: string): number {
  const latin = text.replace(/[\u1000-\u109F]+/g, " ").match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0;
  const burmese = text.match(/[\u1000-\u1021\u1023-\u102A\u103F](?!\u103A)/g)?.length ?? 0;
  return latin + burmese;
}

export function toNumber(raw: string): number {
  const s = raw.toLowerCase();
  const word = NUMBER_WORDS.indexOf(s);
  if (word >= 0) return word + 1;
  const digits = s.replace(/[\u1040-\u1049]/g, (c) => String(c.charCodeAt(0) - 0x1040));
  if (/^\d+$/.test(digits)) return Number(digits);
  const value: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100 };
  return [...s].reduce((sum, c, i) => sum + ((value[s[i + 1] ?? ""] ?? 0) > value[c]! ? -value[c]! : value[c]!), 0);
}

interface Mark {
  kind: "part" | "chapter" | "single" | "numeral";
  label: string;
  num: number;
  at: number;
  bodyAt: number;
}

/** Project Gutenberg wraps the book in its own notices. */
function bookBounds(text: string): [number, number] {
  const start = /^\*\*\* ?START OF .*$/m.exec(text);
  const end = /^\*\*\* ?END OF .*$/m.exec(text);
  return [start ? start.index + start[0].length : 0, end ? end.index : text.length];
}

function findMarks(text: string, from: number, to: number): Mark[] {
  const marks: Mark[] = [];
  let at = from;
  let blankBefore = true;
  for (const line of text.slice(from, to).split("\n")) {
    const s = line.trim().replace(/^[_*#\s]+|[_*\s]+$/g, "");
    const bodyAt = Math.min(at + line.length + 1, to);
    if (s && s.length <= 90 && blankBefore) {
      const add = (kind: Mark["kind"], num: number): void => void marks.push({ kind, label: s, num, at, bodyAt });
      const part = PART.exec(s);
      const chapter = CHAPTER.exec(s);
      const numeral = NUMERAL.exec(s);
      const blankAfter = /^[ \t\r]*(?:\n|$)/.test(text.slice(bodyAt, bodyAt + 200));
      if (part) add("part", toNumber(part[1]!));
      else if (chapter) add("chapter", toNumber(chapter[1]!));
      else if (SINGLE.test(s)) add("single", 0);
      else if (numeral && blankAfter) add("numeral", toNumber(numeral[1]!));
    }
    blankBefore = !s;
    at = bodyAt;
  }
  return marks;
}

const SHORT = 200;

export function splitChapters(text: string): Split {
  const [from, to] = bookBounds(text);
  const marks = findMarks(text, from, to);

  // Regions: each part, prologue or epilogue is read on its own, because an
  // epilogue often numbers its chapters "I, II" where the parts say "Chapter".
  type Found = { part: string; label: string; num: number; at: number; start: number };
  const found: Found[] = [];
  const stops: number[] = []; // every heading ends the chapter before it
  const heads = marks.map((m, i) => ({ m, i })).filter(({ m }) => m.kind === "part" || m.kind === "single");
  const regions: Array<{ head: Mark | null; inside: Mark[] }> = [
    { head: null, inside: marks.slice(0, heads[0]?.i ?? marks.length) },
    ...heads.map(({ m, i }, k) => ({ head: m, inside: marks.slice(i + 1, heads[k + 1]?.i ?? marks.length) })),
  ];
  for (const { head, inside } of regions) {
    const named = inside.filter((m) => m.kind === "chapter");
    const numerals = inside.filter((m) => m.kind === "numeral");
    // Bare numerals count only as a clean 1, 2, 3 run: a lone "I" is usually prose.
    const run = numerals.length > 1 && numerals.every((m, i) => m.num === i + 1) ? numerals : [];
    const use = named.length ? named : run;
    if (head) stops.push(head.at);
    if (use.length) {
      for (const m of use) {
        stops.push(m.at);
        found.push({ part: head?.label ?? "", label: m.label, num: m.num, at: m.at, start: m.bodyAt });
      }
    } else if (head) {
      found.push({ part: "", label: head.label, num: 0, at: head.at, start: head.bodyAt });
    }
  }
  stops.sort((a, b) => a - b);
  found.sort((a, b) => a.at - b.at);

  let all = found.map((f) => {
    const end = stops.find((s) => s >= f.start) ?? to;
    const title = [f.part, f.label].filter(Boolean).join(", ");
    return { ...f, title, end, length: text.slice(f.start, end).trim().length };
  });
  // A contents page repeats the headings with nothing under them. Drop an
  // entry only when the same heading comes again later.
  // Contents may list "Epilogue" alone where the book has "Epilogue, I".
  const again = (i: number): boolean =>
    all.slice(i + 1).some((x) => x.title === all[i]!.title || x.part === all[i]!.title);
  const contents = new Set<number>();
  all.forEach((c, i) => {
    if (!again(i)) return;
    // The last entry runs on into the preface, so it is long: judge it by its neighbours.
    if (c.length < SHORT || (contents.has(i - 1) && contents.has(i - 2))) contents.add(i);
  });
  all = all.filter((_, i) => !contents.has(i));

  const chapters = all.map((c, i) => ({ n: i + 1, title: c.title, start: c.start, end: c.end, words: countWords(text.slice(c.start, c.end)) }));
  const warnings: string[] = [];
  all.forEach((c, i) => {
    const prev = all[i - 1];
    if (prev && c.num && prev.num && prev.part === c.part && c.num !== prev.num + 1) {
      warnings.push(`${c.title} comes right after ${prev.title}. A chapter may be missing.`);
    }
    if (c.length < SHORT) warnings.push(`${c.title} is very short or empty.`);
  });
  const inside = chapters.reduce((sum, c) => sum + c.words, 0);
  return { chapters, wordsLeftOut: Math.max(0, countWords(text) - inside), warnings };
}
