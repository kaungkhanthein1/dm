/**
 * Books: every scouted book once, however many scouts found it, with the
 * six things to prove before recording. Read-only.
 *
 * A scout's rights note is written by the AI and carries no quoted passage,
 * so it can never be more than "unverified". Only the operator's own /check
 * makes an item verified, and even six of those are not legal clearance.
 */
import { RIGHTS_ITEMS, bookIdentity as identity, bookKey, openRights, type Checks, type RightsItem } from "../checks/checks.js";
import { bookRightsSchema, readingDecision, type BookRights } from "../channel/rights.js";
import { nextStep, stageIndex, type ShelfBook } from "../channel/shelf.js";
import { checkHint, copyBtn, layout, pageHead, safeLink, timeTag } from "./html.js";
import { esc, proofLabel, proofList, type ProofItem } from "./labels.js";
import { textProof, type InsideData } from "./inside.js";
import { operatorProof, type Decision, type TodayRow } from "./today.js";

export type Channel = Parameters<typeof readingDecision>[1];

/** One `dossiers` row of kind scout or episode, payload already parsed. */
export interface SavedPayload {
  id: string;
  jobId: string;
  createdAt: number;
  payload: Record<string, unknown>;
}

interface ScoutedBook {
  rank: number;
  title: string;
  author: string;
  summary?: string;
  whyFit?: string;
  rights?: unknown;
  reading?: { allowed?: boolean };
  source?: { url?: string };
}

interface Sighting {
  scoutId: string;
  jobId: string;
  at: number;
  rank: number;
  allowed: boolean;
  status: string;
}

export interface EpisodePlanRef {
  id: string;
  jobId: string;
  at: number;
  episodes: number;
  minutes: number;
  mode: string;
  /** AI-drafted Burmese title of the first episode. */
  titleMy: string;
  /** AI-drafted script opening and narrator notes. */
  opening: string;
  notes: string;
}

export interface BookView {
  key: string;
  title: string;
  author: string;
  summary: string;
  whyFit: string;
  rights: BookRights;
  sourceUrl: string;
  /** What dm's own rule says today. Shown as dm's opinion, never as clearance. */
  dmAllows: boolean;
  /** Newest first. */
  sightings: Sighting[];
  /** In the newest scout, so /shortlist can reach it by rank. */
  inLatestScout: boolean;
  /** Newest first. */
  plans: EpisodePlanRef[];
  shelf: ShelfBook | null;
  coverUrl: string | null;
  /** The operator's own checks, by rights item. */
  checks: Checks;
}

function parseRights(raw: unknown): BookRights {
  const r = bookRightsSchema.safeParse(raw ?? {});
  return r.success ? r.data : bookRightsSchema.parse({}); // unreadable record = nothing known
}

/** Scouts and plans newest first. Books in the latest scout lead, by its rank. */
export function collectBooks(
  scouts: SavedPayload[],
  episodes: SavedPayload[],
  shelf: ShelfBook[],
  channel: Channel,
  coverFor: (jobId: string) => string | null,
  checksFor: (key: string) => Checks
): BookView[] {
  const byId = new Map<string, BookView>();
  const blank = (title: string, author: string): BookView => ({
    key: bookKey(title, author),
    title,
    author,
    summary: "",
    whyFit: "",
    rights: parseRights({}),
    sourceUrl: "",
    dmAllows: false,
    sightings: [],
    inLatestScout: false,
    plans: [],
    shelf: null,
    coverUrl: null,
    checks: new Map(),
  });

  for (const s of scouts) {
    const books = Array.isArray(s.payload.books) ? (s.payload.books as ScoutedBook[]) : [];
    for (const b of books) {
      if (!b?.title) continue;
      const id = identity(b.title, b.author ?? "");
      let view = byId.get(id);
      if (!view) {
        view = blank(b.title, b.author ?? "");
        view.summary = b.summary ?? "";
        view.whyFit = b.whyFit ?? "";
        view.rights = parseRights(b.rights);
        view.sourceUrl = view.rights.sourceUrl || b.source?.url || "";
        byId.set(id, view);
      }
      view.sightings.push({
        scoutId: s.id,
        jobId: s.jobId,
        at: s.createdAt,
        rank: b.rank,
        allowed: b.reading?.allowed === true,
        status: parseRights(b.rights).status,
      });
    }
  }

  for (const row of shelf) {
    const id = identity(row.title, row.author);
    const view = byId.get(id) ?? blank(row.title, row.author);
    view.shelf = row;
    if (!view.sightings.length) {
      view.rights = row.rights;
      view.sourceUrl = row.rights.sourceUrl || row.sourceUrl;
    }
    byId.set(id, view);
  }

  for (const e of episodes) {
    const book = (e.payload.book ?? {}) as { title?: string; author?: string };
    const view = byId.get(identity(book.title ?? "", book.author ?? ""));
    if (!view) continue; // the plan still has its own page in the Library
    const eps = Array.isArray(e.payload.episodes) ? (e.payload.episodes as Array<{ minutes?: number }>) : [];
    view.plans.push({
      id: e.id,
      jobId: e.jobId,
      at: e.createdAt,
      episodes: eps.length,
      minutes: eps.reduce((sum, x) => sum + (Number(x.minutes) || 0), 0),
      mode: String(e.payload.mode ?? ""),
      titleMy: String((e.payload.titles as { my?: unknown } | undefined)?.my ?? ""),
      opening: String(e.payload.scriptOpening ?? "").trim(),
      notes: String(e.payload.notes ?? "").trim(),
    });
  }

  const views = [...byId.values()];
  for (const v of views) {
    v.checks = checksFor(v.key);
    v.inLatestScout = Boolean(scouts[0]) && v.sightings[0]?.scoutId === scouts[0]!.id;
    v.dmAllows = readingDecision(v.rights, channel).allowed;
    v.coverUrl = v.plans[0] ? coverFor(v.plans[0].jobId) : null;
  }
  const seen = (v: BookView): number => v.sightings[0]?.at ?? 0;
  const rank = (v: BookView): number => v.sightings[0]?.rank ?? v.shelf?.scoutRank ?? 99;
  return views.sort((a, b) => seen(b) - seen(a) || rank(a) - rank(b));
}

// ── The six proofs ──────────────────────────────────────────────────────

const words = (status: string): string => status.replace(/_/g, " ");

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export interface RightsProof extends ProofItem {
  name: string;
}

/** The six items, numbered as /check numbers them. The operator's own check replaces dm's note. */
export function rightsProofs(v: BookView): RightsProof[] {
  const notes = noteProofs(v);
  return RIGHTS_ITEMS.map(({ item, name }, i) => {
    const check = v.checks.get(item);
    if (check) return { name, ...operatorProof(`${i + 1}. ${name}`, check) };
    const note = notes[item];
    return { ...note, claim: note.claim.replace("<strong>", `<strong>${i + 1}. `) };
  });
}

/** A rights problem. Problems in the script or cover are fixable and never demote a book. */
export const hasProblem = (v: BookView): boolean => RIGHTS_ITEMS.some((r) => v.checks.get(r.item)?.result === "problem");
export const passed = (v: BookView): number => RIGHTS_ITEMS.length - openRights(v.checks).length;
export const allPassed = (v: BookView): boolean => openRights(v.checks).length === 0;

/** What dm's AI-written rights record says about each item. */
function noteProofs(v: BookView): Record<RightsItem, RightsProof> {
  const r = v.rights;
  const host = hostOf(v.sourceUrl);
  const source = host ? `Written by AI from ${safeLink(v.sourceUrl, host)}, with no quote.` : "Written by AI, with no source.";
  const detail = r.textProvenance.detail.trim();
  // An edition is only identified once a year is named: "such as X's" is not one.
  const edition = /\b1[4-9]\d\d\b|\b20\d\d\b/.test(detail);
  const kind = r.textProvenance.kind;
  const row = (name: string, proof: "unverified" | "missing", value: string, check: string): RightsProof => ({
    name,
    proof,
    claim: `<strong>${esc(name)}</strong>${value ? `: ${value}` : ""}`,
    check,
  });

  const translator =
    kind === "original"
      ? row("Translator’s rights", "unverified", "recorded as an original text, so no translator", `${source} Confirm that nobody translated the text you will read.`)
      : r.translationStatus === "unknown"
        ? row("Translator’s rights", "missing", "", "Nothing on file. Find who translated the text, when they died and when it was first published.")
        : row(
            "Translator’s rights",
            "unverified",
            `“${esc(words(r.translationStatus))}”${r.jurisdiction && r.jurisdiction !== "unknown" ? `, ${esc(r.jurisdiction)} only` : ""}`,
            r.translationStatus === "in_copyright"
              ? `${source} If this is right, you need a licence.`
              : `${source} Confirm the translator’s death year and first publication date.`
          );

  const myanmar = /myanmar|burma/i.test(r.jurisdiction) && r.status !== "unknown";

  return {
    author_death: r.authorDeathYear
      ? row("Author’s death year", "unverified", esc(r.authorDeathYear), `${source} Confirm in a library catalogue or encyclopedia.`)
      : row("Author’s death year", "missing", "", "Nothing on file. Look in a library catalogue or encyclopedia."),
    edition: edition
      ? row("Exact edition", "unverified", `“${esc(detail)}”`, `${source} Confirm the publisher and year on the copy you will read from.`)
      : row(
          "Exact edition",
          "missing",
          "",
          `${detail ? `dm only says “${esc(detail)}”. ` : ""}Choose one edition and note its publisher and year.`
        ),
    translator,
    myanmar: myanmar
      ? row("Rights in Myanmar", "unverified", `“${esc(words(r.status))}”`, `${source} Check the copyright term that applies in Myanmar.`)
      : row("Rights in Myanmar", "missing", "", "Nothing on file. Check the copyright term that applies in Myanmar."),
    listeners: row("Rights where your listeners live", "missing", "", "Nothing on file. Name the countries first, then check each one."),
    burmese_edition: row(
      "No existing Burmese edition",
      "missing",
      "",
      "dm has only an AI score for this, which is not evidence. Search Burmese publishers and YouTube, and note what you find."
    ),
  };
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** Different scouts, different answers: worth saying out loud. */
function disagreement(v: BookView): string {
  const statuses = [...new Set(v.sightings.map((s) => words(s.status)))];
  return statuses.length > 1 ? `Scouts disagreed on its rights: ${statuses.join(", ")}.` : "";
}

/** Recorded or published books no longer need the recording decision. */
export function stillToDecide(v: BookView): boolean {
  return !v.shelf || stageIndex(v.shelf.stage) < stageIndex("recorded");
}

/**
 * The one queue order, for Today and the Planner: problems last, then the
 * furthest stage, then the scout's order. A book not on the shelf counts as
 * scouted. The sort is stable, so equal books keep the order they came in.
 */
export function queueBooks(books: BookView[]): BookView[] {
  const at = (v: BookView): number => (v.shelf ? stageIndex(v.shelf.stage) : 0);
  return books
    .filter(stillToDecide)
    .sort((a, b) => Number(hasProblem(a)) - Number(hasProblem(b)) || at(b) - at(a));
}

const readingNote = (v: BookView): string =>
  v.dmAllows ? "dm suggests a full reading. That is not a check by you." : "Commentary only, by dm’s own rule";

export function bookRow(v: BookView): TodayRow {
  const plan = v.plans.length ? "Episode plan drafted." : "";
  return {
    href: `/books/${v.key}`,
    title: v.title,
    note: [v.author ? `${v.author}.` : "", disagreement(v), plan].filter(Boolean).join(" "),
    state: hasProblem(v)
      ? { proof: "missing", text: "Problem found by you", next: "Do not record" }
      : allPassed(v)
        ? { proof: "you", text: "Six items checked by you", next: "Your judgement, not legal clearance" }
        : { proof: "unverified", text: passed(v) ? `${passed(v)} of 6 checked by you` : "Rights unverified", next: readingNote(v) },
  };
}

export function bookDecision(v: BookView, position: string): Decision {
  const proofs = rightsProofs(v);
  const names = (p: string): string => {
    const list = proofs.filter((x) => x.proof === p).map((x) => x.name);
    const text = list.map((n, i) => (i ? n.charAt(0).toLowerCase() + n.slice(1) : n)).join(", ");
    return esc(text);
  };
  const facts = [
    v.sightings[0]?.rank === 1 ? "The latest scout put it first" : "",
    v.plans.length ? "an episode plan is drafted" : "",
  ].filter(Boolean);
  const lead = facts.length ? `${facts.join(", and ").replace(/^./, (c) => c.toUpperCase())}. ` : "";
  return {
    kick: `Your next decision, ${position}`,
    title: hasProblem(v)
      ? `Do not narrate ${v.title} yet. You found a problem.`
      : allPassed(v)
        ? `You have checked all six items for ${v.title}.`
        : `Can you narrate ${v.title}? Not proven yet.`,
    lead: `${esc(lead)}${passed(v) ? `You have passed ${passed(v)} of the six things you need before recording.` : "None of the six things you need before recording has been checked by you."}`,
    proofs: (["missing", "unverified", "you"] as const)
      .filter((p) => names(p))
      .map((p) => ({ proof: p, claim: names(p) })),
    actions: `<a class="btn" href="/books/${v.key}">Open the rights check</a>`,
    figure: v.coverUrl
      ? { href: `/books/${v.key}`, src: v.coverUrl, alt: `Draft cover for ${v.title}`, caption: coverCaption(v) }
      : null,
  };
}

export const coverCaption = (v: BookView): string =>
  v.plans[0]?.mode === "full-reading" && !allPassed(v)
    ? "AI draft cover. Its “Full reading” badge is not cleared."
    : "AI draft cover.";

// ── Pages ───────────────────────────────────────────────────────────────

export function booksPage(books: BookView[]): string {
  const rows = books.map((v) => {
    const r = bookRow(v);
    const found = v.sightings.length ? `Found by ${plural(v.sightings.length, "scout")}.` : "";
    return `<a class="row" href="${r.href}"><div><h3>${esc(r.title)}</h3><p>${esc(
      [r.note, found].filter(Boolean).join(" ")
    )}</p></div><div class="side">${proofLabel(r.state.proof, r.state.text)}<p>${esc(r.state.next)}</p></div></a>`;
  });
  return layout(
    "Books",
    `${pageHead("Books", books.length ? `${plural(books.length, "book")} scouted. Open one to see what is left to prove before you record it.` : "")}
     ${
       rows.length
         ? `<div class="rows">${rows.join("")}</div>`
         : `<div class="empty">No books yet. Send <span class="mono">/scout &lt;topic&gt;</span> in Telegram.</div>`
     }`,
    "/books"
  );
}

/**
 * The next Telegram step for a book, or what blocks it. Never both, and never
 * a command that commits to recording before all six checks.
 */
export function nextMove(v: BookView, channel: Channel): { command: string; blocked: string } {
  const go = (command: string) => ({ command, blocked: "" });
  const stop = (blocked: string) => ({ command: "", blocked });
  if (hasProblem(v)) {
    const names = RIGHTS_ITEMS.filter((r) => v.checks.get(r.item)?.result === "problem").map((r) => r.name);
    return stop(`You found a problem: ${names.join(", ")}.`);
  }
  if (!v.shelf) {
    const last = v.sightings[0];
    // /shortlist reads only the newest scout, so an older rank would pick another book.
    if (last && v.inLatestScout) return go(`/shortlist ${last.rank}`);
    return go(last && !v.plans.length ? `/episode ${last.jobId} #${last.rank}` : "");
  }
  if (stageIndex(v.shelf.stage) >= stageIndex("episode_plan") && v.shelf.stage !== "published") {
    const rule = readingDecision(v.shelf.rights, channel);
    const why = [
      allPassed(v) ? "" : `${plural(openRights(v.checks).length, "rights check")} not passed by you.`,
      rule.allowed ? "" : `dm’s own rule says commentary only: ${rule.reason.split(" — ")[0]}.`,
    ].filter(Boolean);
    if (why.length) return stop(why.join(" "));
  }
  // A plan is already drafted: move on with it instead of paying for another.
  if (v.shelf.stage === "shortlisted" && v.plans.length) return go(`/stage ${v.shelf.id} episode_plan`);
  const step = nextStep(v.shelf, channel, openRights(v.checks));
  return go(step.kind === "command" ? step.command : "");
}

export function bookPage(v: BookView, channel: Channel, inside: InsideData): string {
  const proofs = rightsProofs(v);
  const host = hostOf(v.sourceUrl);
  const plan = v.plans[0];
  const { command } = nextMove(v, channel);
  const allowed = v.sightings.filter((s) => s.allowed).length;
  const cover = v.coverUrl
    ? `<figure><a href="${esc(v.coverUrl)}" data-preview="${esc(v.coverUrl)}"><img src="${esc(v.coverUrl)}" alt="Draft Burmese cover"></a><figcaption>${esc(coverCaption(v))}</figcaption></figure>`
    : "";

  const planBlock = plan
    ? `<p>${plural(plan.episodes, "episode")}, ${plural(plan.minutes, "minute")} in total, ${
        plan.mode === "full-reading"
          ? "written as a full reading. Check that this is long enough for the whole book."
          : "written as commentary."
      }</p>
       <p>${proofLabel("unverified", "Needs your review")}</p>
       <p><a href="/dossiers/${esc(plan.id)}">Open the plan</a>${
         v.plans.length > 1 ? `, latest of ${v.plans.length}` : ""
       }</p>`
    : `<p>No episode plan yet.</p>`;

  const burmeseTitle = /[\u1000-\u109F]/.test(v.title);
  const textBlock = burmeseTitle
    ? `<p>The scout lists this book under a Burmese title. Confirm which Burmese text you would read from.</p><p>${proofLabel("unverified")}</p>`
    : `<p>No Burmese text is on file. To narrate in Burmese you also need a translation, and the right to use it.</p><p>${proofLabel("missing")}</p>`;

  const history = v.sightings.length
    ? `<p>${
        v.sightings.length === 1
          ? `Found by one scout, which ${allowed ? "allowed a full reading" : "did not allow a full reading"}.`
          : `Found by ${v.sightings.length} scouts. ${allowed} allowed a full reading and ${v.sightings.length - allowed} did not.`
      } ${esc(disagreement(v))}</p>
       <p>${proofLabel("record")}</p>
       <p><a href="/dossiers/${esc(v.sightings[0]!.scoutId)}">Open the latest scout</a>, ${timeTag(v.sightings[0]!.at)}</p>`
    : `<p>No scout report on file for this book.</p>`;

  return layout(
    v.title,
    `<p class="kick"><a href="/books">Books</a></p>
     <div class="bookhead${cover ? "" : " no-cover"}">${cover}<div>
       <h1>${esc(v.title)}</h1>
       <p class="lead">${esc(v.author)}</p>
       ${plan?.titleMy ? `<p class="my" lang="my">${esc(plan.titleMy)}</p><p class="kick">AI draft of the Burmese title</p>` : ""}
       <div class="verdict"><p>${
         hasProblem(v)
           ? "<strong>Do not record.</strong> You found a problem."
           : allPassed(v)
             ? "<strong>You have checked all six.</strong> This is your judgement, not legal clearance."
             : "<strong>Do not record yet.</strong>"
       } ${passed(v)} of 6 rights checks are done.${
         allPassed(v)
           ? v.dmAllows
             ? ""
             : " dm’s own rule still says commentary only, so /stage will refuse script_ready."
           : v.dmAllows
           ? ` dm’s own rule would allow a full reading${host ? `, based on ${esc(host)}` : ""}. That is not a check by you.`
           : ""
       }</p></div>
     </div></div>

     <section><h2>Before you record</h2>
       ${proofList(proofs)}
       ${checkHint(v.key)}
     </section>

     <section><h2>If it clears</h2><div class="two">
       <div><h3>Episode plan</h3>${planBlock}${
         command
           ? `<p>Next in Telegram: <code class="cmd">${esc(command)}</code>${copyBtn(command, "Copy")}</p>`
           : ""
       }</div>
       <div><h3>The Burmese text</h3>${textBlock}</div>
     </div></section>

     <section><h2>Inside the book</h2>${proofList([textProof(v, inside)])}</section>

     <section><h2>Why it was suggested</h2><div class="two">
       <div>${
         v.whyFit || v.summary
           ? `<p class="pull">“${esc(v.whyFit || v.summary)}”</p><p class="muted">AI opinion, not a fact.</p>`
           : `<p>No reason on file.</p>`
       }</div>
       <div>${history}${v.shelf ? `<p>Stage on record: ${esc(words(v.shelf.stage))}.</p>` : ""}</div>
     </div></section>`,
    "/books"
  );
}
