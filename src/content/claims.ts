import type { Tenant } from "../tenants/loader.js";

/**
 * Claim checks on a finished post: every number, and every client name.
 *
 * Plain text matching, no AI. A match says "this number also appears in that
 * quote", never "this claim is true": the same 30% can be about something
 * else. Anything not found is reported, so false alarms are possible and
 * silent passes are the thing to avoid.
 */
export interface ClaimCheck {
  kind: "number" | "client";
  /** quoted: in a saved quote. record: in the operator's own files or brief. */
  status: "quoted" | "record" | "missing";
  /** The number or name as the post writes it. */
  text: string;
  /** What was found, or what was not. Plain text. */
  found: string;
  /** Parts of the post that contain it, e.g. "LinkedIn". */
  where: string[];
  /** Every different sentence that contains it. */
  sentences: string[];
  quote?: { url: string; excerpt: string };
}

export interface PostText {
  channels?: Array<{ channel: string; caption: string }>;
  shortFormScript?: string;
  webSnippet?: { title?: string; metaDescription?: string; headings?: string[]; body?: string };
  aeoReport?: { answerBlock?: { question?: string; answer?: string } };
}

const PART_NAME: Record<string, string> = {
  linkedin: "LinkedIn",
  facebook: "Facebook",
  instagram: "Instagram",
  x: "X",
  threads: "Threads",
};

function parts(p: PostText): Array<{ where: string; text: string }> {
  const web = p.webSnippet;
  const qa = p.aeoReport?.answerBlock;
  return [
    ...(p.channels ?? []).map((c) => ({ where: PART_NAME[c.channel] ?? c.channel, text: c.caption })),
    { where: "Video script", text: p.shortFormScript ?? "" },
    { where: "Web article", text: [web?.title, web?.metaDescription, ...(web?.headings ?? []), web?.body].filter(Boolean).join("\n") },
    { where: "Search answer", text: [qa?.question, qa?.answer].filter(Boolean).join("\n") },
  ];
}

const latinDigits = (s: string): string =>
  s.replace(/[၀-၉]/g, (c) => String(c.charCodeAt(0) - 0x1040));

/** Drop what is not a claim: links, stage directions, script and list numbering, set phrases. */
function readable(s: string): string {
  return s
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\[(?:Visual|Scene|Audio|Music|SFX|Cut|B-roll)\b[^\]]*\]/gi, " ")
    .replace(/^\s*(?:Beat|Scene|Shot|Step)\s+\d+\s*[:.]/gim, " ")
    .replace(/^\s*\d{1,2}[.)]\s+/gm, "")
    .replace(/(?<!\d)(?:1:1|24\/7)(?!\d)/g, " ");
}

const sentences = (s: string): string[] =>
  s
    .split(/(?<=[.!?။])\s+|\n+/)
    .map((x) => x.trim())
    .filter(Boolean);

const WORDS =
  "two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split(" ");
const WORD_VALUE: Record<string, number> = {
  ...Object.fromEntries(WORDS.map((w, i) => [w, i + 2])),
  thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100,
};
const UNIT: Record<string, string> = {
  percent: "%", "per cent": "%", times: "x", thousand: "k", million: "m", billion: "b",
};
const DIGITS_RE =
  /(?<![\p{L}\d])([$€£]\s?)?(\d[\d,]*(?:\.\d+)?)(?:\s?(%|percent\b|per cent\b|times\b|thousand\b|million\b|billion\b)|(x|k|m|b|am|pm)\b)?/giu;
const SPELLED_RE = new RegExp(
  `\\b(${Object.keys(WORD_VALUE).join("|")})[\\s-]+(percent|per cent|times|thousand|million|billion|hours?|minutes?|seconds?|days?|weeks?|months?|years?|clients?|customers?|projects?|restaurants?|cafes?|shops?)\\b`,
  "gi"
);
const MULTIPLE_RE = /\b(doubled?|doubling|tripled?|tripling|halved?|halving)\b/gi;

/** Numbers in a text: how each is written, and a form that can be compared. */
export function numbersIn(text: string): Array<{ raw: string; key: string }> {
  const s = latinDigits(text);
  const out: Array<{ raw: string; key: string }> = [];
  for (const m of s.matchAll(DIGITS_RE)) {
    const unit = (m[3] ?? m[4] ?? "").toLowerCase();
    const value = m[2]!.replace(/,/g, "").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
    out.push({ raw: m[0].trim().replace(/,$/, ""), key: `${(m[1] ?? "").trim()}${value}${UNIT[unit] ?? unit}` });
  }
  for (const m of s.matchAll(SPELLED_RE)) {
    out.push({ raw: m[0], key: `${WORD_VALUE[m[1]!.toLowerCase()]}${UNIT[m[2]!.toLowerCase()] ?? ""}` });
  }
  for (const m of s.matchAll(MULTIPLE_RE)) out.push({ raw: m[0], key: m[0].slice(0, 4).toLowerCase() });
  return out;
}

const keysOf = (text: string): Set<string> => new Set(numbersIn(text).map((n) => n.key));

/** Every string inside a value, skipping quotes and links. */
function strings(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.flatMap(strings);
  if (v && typeof v === "object") {
    return Object.entries(v).flatMap(([k, x]) => (k === "url" || k === "excerpt" ? [] : strings(x)));
  }
  return [];
}

function quotesOf(payloads: Array<Record<string, unknown>>): Array<{ url: string; excerpt: string }> {
  return payloads.flatMap((p) =>
    (Array.isArray(p.findings) ? p.findings : []).flatMap((f: { evidence?: unknown } | null) =>
      (Array.isArray(f?.evidence) ? f.evidence : []).filter(
        (e: { url?: string; excerpt?: string } | null) => e?.url && e.excerpt?.trim()
      )
    )
  );
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const mentions = (text: string, name: string): boolean =>
  new RegExp(`(?<![\\p{L}\\d])${escapeRe(name)}(?![\\p{L}\\d])`, "iu").test(text);

const NAME = "((?:[A-Z][\\p{L}\\d&'’-]*)(?:\\s+[A-Z][\\p{L}\\d&'’-]*){0,3})";
/** Phrases that present someone as a client. Only the capitalised name after them is read. */
const CLIENT_RES = [
  `(?:[Ww]e|[Ww]e['’]ve|[Tt]eam)\\s+(?:(?:have|also|recently|just|even|once|already)\\s+)*(?:built|designed|launched|shipped|created|developed|rebuilt|redesigned|helped)\\s+(?:the\\s+|a\\s+|an\\s+)?${NAME}`,
  `(?:built|designed|launched|shipped|created|developed|presence|storefront|app|website|system|platform)\\s+for\\s+${NAME}`,
  `(?:[Ww]orked|[Pp]artnered|[Ww]orking)\\s+with\\s+${NAME}`,
  `(?:[Cc]lients?|[Tt]rusted by|[Cc]ustomers? like|[Cc]lients? like|[Cc]lients? such as)[:,]?\\s+${NAME}`,
  `[Cc]ase [Ss]tudy:\\s+${NAME}`,
  `(?:[Pp]latforms?|[Pp]roducts?|[Ss]ystems?|[Pp]rojects?)\\s+(?:like|include)\\s+${NAME}`,
].map((p) => new RegExp(p, "gu"));

export function checkClaims(
  post: PostText,
  tenant: Pick<Tenant, "brand" | "services" | "caseStudies" | "seoAeo">,
  payloads: Array<Record<string, unknown>>,
  /** The operator's own brief. A number they typed is theirs, not invented. */
  prompt = ""
): ClaimCheck[] {
  const lines = parts(post).flatMap((p) => sentences(readable(p.text)).map((text) => ({ where: p.where, text })));
  const quotes = quotesOf(payloads).map((q) => ({ ...q, keys: keysOf(q.excerpt) }));
  const { name, tagline, description } = tenant.brand;
  const ownText = strings([name, tagline, description, tenant.services, tenant.caseStudies, tenant.seoAeo]).join("\n");
  const own = keysOf(ownText);
  const asked = keysOf(prompt);
  const notes = keysOf(strings(payloads).join("\n"));
  const found = new Map<string, ClaimCheck>();
  const add = (id: string, line: { where: string; text: string }, make: () => Omit<ClaimCheck, "where" | "sentences">): void => {
    const c = found.get(id) ?? { ...make(), where: [], sentences: [] };
    if (!c.where.includes(line.where)) c.where.push(line.where);
    if (!c.sentences.includes(line.text)) c.sentences.push(line.text);
    found.set(id, c);
  };

  for (const line of lines) {
    for (const n of numbersIn(line.text)) {
      add(`n:${n.key}`, line, () => {
        const base = { kind: "number" as const, text: n.raw };
        const q = quotes.find((x) => x.keys.has(n.key));
        if (q) return { ...base, status: "quoted", found: "The same number is in a saved quote.", quote: { url: q.url, excerpt: q.excerpt } };
        if (asked.has(n.key)) return { ...base, status: "record", found: "The same number is in the brief you sent." };
        if (own.has(n.key)) return { ...base, status: "record", found: "The same number is in your workspace files." };
        return {
          ...base,
          status: "missing",
          found: notes.has(n.key)
            ? "It is in dm's AI-written research notes, but in no quote."
            : "It is in no quote, not in your brief and not in your workspace files.",
        };
      });
    }
  }

  // Tools named beside a client must be in that client's case study.
  const tools = [...new Set([...tenant.services.flatMap((s) => s.techStack), ...tenant.caseStudies.flatMap((c) => c.tech)])];
  for (const c of tenant.caseStudies) {
    const study = strings(c).join("\n");
    for (const line of lines.filter((l) => mentions(l.text, c.client))) {
      add(`c:${c.client}`, line, () => ({
        kind: "client",
        status: "record",
        text: c.client,
        found: `Your case study says: ${c.summary.trim().replace(/\s+/g, " ")}`,
      }));
      for (const t of tools.filter((t) => mentions(line.text, t) && !mentions(study, t))) {
        // "React" inside "React Native" is the longer tool, not this one.
        if (tools.some((o) => o !== t && mentions(o, t) && mentions(line.text, o))) continue;
        add(`t:${c.client}:${t}`, line, () => ({
          kind: "client",
          status: "missing",
          text: `${c.client} and ${t}`,
          found: `Your ${c.client} case study does not mention ${t}.`,
        }));
      }
    }
  }

  // Someone presented as a client who is in no case study.
  const clients = tenant.caseStudies.map((c) => c.client);
  const known = `${ownText}\n${tools.join("\n")}`;
  for (const line of lines) {
    for (const re of CLIENT_RES) {
      for (const m of line.text.matchAll(re)) {
        const who = m[1]!.replace(/['’]s$/, "");
        if (clients.some((c) => mentions(who, c) || mentions(c, who)) || mentions(known, who)) continue;
        // A name can be followed by known words ("Golden Duck QR"): acronyms alone are not a name.
        if (who.split(/\s+/).every((w) => /^[A-Z\d&-]{1,5}s?$/.test(w) || mentions(known, w))) continue;
        add(`u:${who.toLowerCase()}`, line, () => ({
          kind: "client",
          status: "missing",
          text: who,
          found: "It reads like a client, but it is not in your case studies.",
        }));
      }
    }
  }

  const rank = { missing: 0, quoted: 1, record: 2 };
  return [...found.values()].sort((a, b) => rank[a.status] - rank[b.status]);
}
