# FACTORY.md — DM as a research factory (audit & plan, Phase 0)

Vision: DM is a background research **factory** for one presenter.
Input: a topic or goal. Output: presentation-ready dossiers built only from
the most reliable sources. Two workspaces: **company** (co-define) and
**channel** (Burmese audiobook narration, Unicode-first).

> **Status (Phases 1–6 implemented, full test suite green):** tenant kinds
> + two workspaces, `sources.yaml`/`topics.yaml`/`channel.yaml`, research
> with fetch→passages→verification gates→source registry, `dossier` job
> type with PDF + Markdown export and `/dossier`, **channel pipeline**
> (Phase 4): `rights.ts` hard gate (amendment 2), `scout.ts` book ranking
> with code-computed composite score, `episode.ts` Burmese script + forced
> rights mode, covers/thumbnails via the render pipeline, `/scout` +
> `/episode`, **presenter's studio** (Phase 5): `/library` + present view
> with PDF download, session-scoped workspace switcher, Burmese + English
> rank keyword sets (`rankKeywordsMy`) and `npm run burmese:queries`
> provider-quality report, **scheduler** (Phase 6): `src/jobs/scheduler.ts`
> runs `topics.yaml` on cadence (daily/weekly/monthly) by queueing normal
> jobs — never double-booking a topic already in flight. All six phases of
> the plan are now implemented.
>
> **Phase A (trust & correctness, 2026-12):** every dashboard read (Today,
> Work, Research, Library, Visibility, counts, ranks, sent) is scoped to the
> active workspace and cross-workspace item URLs answer a clear
> "belongs to &lt;workspace&gt;" page; a code-level Burmese language guard
> (`src/content/language.ts`) retries once then fails the job readably;
> Burmese dossiers carry "Draft: needs narrator review" in the UI and the PDF
> until Telegram `/reviewed <id>` (`dossiers.reviewed_at`, rebuilt PDF); and
> the bot's `/help` is cross-checked against the registered commands in
> `npm run smoke`, while `stopTopicScheduler()` clears the pending first tick.
>
> **Phase B (live proof, 2026-12):** `npx tsx scripts/proof-run.ts` runs both
> workspaces against real Tavily + LLM and writes `docs/PROOF.md` — duration,
> searches, fetches, tokens, sources kept/dropped and the guard result per
> run. Fixes it forced: Burmese-script `searchQueries:` in `channel.yaml`
> (Myanmar-script hit titles 0/36 → 34/72), the machine-checked language rule
> stated in both prompts (Burmese guard retries 3 → 0), a corrective retry
> when the model invents a URL (gate still fails a repeat), and per-call LLM
> usage + retry logging so cost is visible for every job type.
>
> **Phase C (daily practice, 2026-12):** the Today page gained a **Factory**
> strip (every standing topic of the active workspace: last run, real result
> incl. failures, next due time), **New in your Library** (five newest
> artefacts), narrator-review items in **Needs you** with the copyable
> `/reviewed <id>` command, and a **month-to-date cost** line fed by a new
> `llm_usage` ledger. `LLM_COST_USD_PER_1M_INPUT/OUTPUT` price the spend —
> unset means "cost not priced", never a made-up number — and
> `MONTHLY_BUDGET_USD` alerts the admin chat exactly once per month
> (`budget_alerts` claim row; a failed send is un-claimed and retried).

## 1. Gap audit (today → vision)

| # | Area | Today | Gap |
|---|------|-------|-----|
| 1 | Research input | `runResearch` feeds the LLM **search snippets only** (`src/research/pipeline.ts:94-98`); no page fetching, no URL verification | Factory core: fetch & read top pages, verify every URL, evidence per claim |
| 2 | Sources | LLM free to emit any `sources[]`; nothing checks them | Source registry + claim-level evidence + "single source" labelling |
| 3 | Hardcoded agency wording | `pipeline.ts:103` "software & product agency", `pipeline.ts:39` "service line of an agency", `src/intel/competitors.ts:126` "for an agency owner" | Must derive from tenant YAML (AGENT.md rule 1) |
| 4 | Tenant shape | `services.yaml` and `case-studies.yaml` are **required, min 1** (`schemas.ts:41,55`); `copywriter.ts:606` throws without services | Channel tenant has no services/case studies → make both optional "offerings" |
| 5 | Tenant kind | none | `kind: company \| channel` in YAML |
| 6 | Sources policy | no `sources.yaml` | authority tiers, trusted/blocked domains, freshness rules, per tenant |
| 7 | Channel workspace | none | `tenants/<channel-slug>/` with `brand.yaml`, `channel.yaml`, `sources.yaml` |
| 8 | Fonts | Inter latin subset only (`src/render/fonts.ts`) | Bundle Noto Sans Myanmar (or Padauk) + Burmese render test |
| 9 | Output | `research` brief + `create` content package; no dossier | `dossier` job type: summary, findings+citations, references, talking points, notes, samples; PDF + Markdown export |
| 10 | Schema | `jobType = research\|create`; no source registry table | `source_registry` table; `jobType += "dossier"`; migration in `src/db/client.ts` style |
| 11 | Dashboard | Today / Work / Research / Visibility, single tenant at boot | Workspace switcher (Company\|Channel), nav Today / **Library** / Work / Visibility, full-width "present" page + PDF download |
| 12 | Telegram | `/research`, `/create`, `/tenants`, `/status`… | `/scout`, `/dossier` |
| 13 | Channel pipeline | none | Book Scout → book dossier → episode plan → Burmese script → covers → bilingual titles/keywords |
| 14 | Rights safety | none | required `rights status` + source per book; full-reading plan only for public domain |
| 15 | Visibility | rank checks on tenant keywords, provider = Tavily/Serper/Brave | Burmese + English keyword checks; measure & report provider quality for Burmese |
| 16 | Cost control | `webSearch` capped at 18 hits/job, no fetch cache | cap searches **and fetches** per job; cache fetched pages |

## 2. Target architecture (unchanged where possible)

```
input topic ─▶ research job ─▶ fetch+read pages (capped, cached)
                              ─▶ source registry update (deterministic score)
                              ─▶ brief with claims+evidence+ranked references
                              ─▶ (channel) book scout / rights gate
             ─▶ dossier job ─▶ sections JSON ─▶ PDF (Playwright) + Markdown
             ─▶ dashboard Library ─▶ present page (read-only)
```

- Deterministic scoring stays in code (AGENT.md rule 3): source scores are
  pure functions of tier + domain type + freshness + corroboration.
- LLM reads fetched text and drafts; it never supplies a URL that wasn't
  retrieved and verified (AGENT.md rule 2).
- Everything tenant-specific (taste, rights policy, language, offerings)
  comes from `tenants/<slug>/*.yaml`.

## 3. Schema changes (existing migration approach: idempotent DDL in `src/db/client.ts`)

1. `jobType`: `["research","create"] → + "dossier"` (+ "scout" in Phase 4 if
   scouts need their own row; otherwise scout = dossier with a flag).
2. New table `source_registry`:
   `domain PK, tenant_slug, tier, authority_score, first_seen, last_seen,
   times_used` — score computed by a pure function, never by the LLM.
3. New table `dossiers` (mirror of `research_briefs`):
   `id, job_id FK, topic, kind, payload_json, created_at`.
4. No DB column for tenant kind — kind lives in YAML (rule 1) and is read
   through `loader.ts`.
5. **Decided in Phase 2:** page cache lives **on disk** at
   `PAGE_CACHE_DIR` (default `<db dir>/cache` → `/var/app/data/cache` on
   EB) — JSON per URL, 24 h TTL. No `page_cache` table; the DB only gets
   `source_registry`. Cache loss = re-fetch (see §3b).

### 3b. Storage on Elastic Beanstalk (amendment 4 — verified)

`.ebextensions/10-runtime.config` sets `DATABASE_PATH=/var/app/data/dm-agent.db`
and `OUTPUT_DIR=/var/app/data/output`. `/var/app/data` is outside
`/var/app/current`, so:

| Path | Survives redeploy (version swap) | Survives instance replacement |
|---|---|---|
| `/var/app/data/dm-agent.db` (SQLite) | ✅ yes | ❌ no — new instance, empty volume |
| `/var/app/data/output` (PNGs, PDFs) | ✅ yes | ❌ no |
| page cache (Phase 2 → `/var/app/data/cache`) | ✅ yes | ❌ no (acceptable: re-fetchable) |

Before Phase 2 relies on them: the **cache is disposable** (loss = re-fetch),
but the **DB is not** (job history, briefs, dossiers). Required action before
Phase 3 ships: a backup of `dm-agent.db` off the instance (e.g. nightly
`aws s3 cp` from the instance role, or EBS snapshot) — currently there is
**none**, so an instance replacement loses all history. Flag as an open item.

## 4. Files per phase

**Phase 1 — workspace kinds** (no behaviour change for co-define)
- `src/tenants/schemas.ts`: `kind` enum; `services`/`case-studies` → optional
  `offerings` (accept legacy files, keep co-define loading unchanged);
  **standing topics** schema (amendment 1).
- `src/tenants/loader.ts`: expose `kind`, optional offerings, `sources.yaml`,
  `topics.yaml`.
- New `src/tenants/sourcesSchema.ts` (or extend `schemas.ts`): tiers,
  trusted/blocked domains, freshness rules.
- `tenants/<slug>/topics.yaml` — standing topics: `topic`, `cadence`
  (`daily|weekly|monthly`), `kind` (`research|dossier|scout`). Schema + files
  now; the scheduler refreshes these on cadence in **Phase 6**.
- `src/research/pipeline.ts`, `src/intel/competitors.ts`: prompt wording from
  tenant YAML (description/kind), delete hardcoded agency strings.
- `src/content/copywriter.ts`: offerings-optional path (readable failure if a
  `create` runs with none, instead of a crash).
- `tenants/<channel-slug>/brand.yaml`, `channel.yaml` (language `my`,
  audience, taste criteria, rights policy), `sources.yaml`, `topics.yaml`.
  `intelligence.yaml` only once the channel has a real site URL (the file is
  optional by design — omit rather than invent a URL).
- `tenants/co-define/sources.yaml`, `tenants/co-define/topics.yaml`.
- `src/render/fonts.ts` + `src/render/fonts/NotoSansMyanmar.woff2` (subset,
  SIL OFL) + `fontFaceCss()` per-script; test in `scripts/render-test.ts`
  that Burmese text renders with non-zero glyph coverage and no tofu.

**Phase 2 — source intelligence (factory core)**
- New `src/research/fetch.ts`: capped page fetcher (N pages/job, M bytes,
  timeout, robots-respect, cache) → readable text via DOM text extraction.
  **Amendment 3:** before any LLM call, extract the *top relevant passages*
  per page (cap per page and per job) — the LLM sees passages, not raw pages —
  and **report estimated tokens per research job** in the job output/log.
- New `src/research/registry.ts`: `scoreSource()` pure function + upsert into
  `source_registry`; `rankReferences()` → top list with one-line "why trusted".
- New `src/research/evidence.ts`: claim + evidence[] (<25 words) + confidence;
  two-domain rule or `single source` label; dead-URL filter.
- `src/research/pipeline.ts`: run fetch stage first, pass fetched text (not
  snippets) to the LLM, validate sources against retrieved+verified URLs.
- `src/db/schema.ts` + `src/db/client.ts`: `source_registry`
  (page cache = disk, see §3.5 decision — no table).
- `tenants/*/sources.yaml` consumed here.
- Tests: `scripts/pipeline-test.ts` (offline mock: registry scoring, evidence
  validation, no-invented-URL case), smoke for schema.

**Phase 3 — dossiers**
- `src/jobs/runner.ts` + `src/jobs/queue.ts`: `dossier` job type building on
  the research brief.
- New `src/dossier/pipeline.ts` (section assembly, zod `dossierSchema`) and
  `src/dossier/export.ts` (Markdown writer + PDF via existing Playwright
  renderer, `finally` cleanup per AGENT.md rule 8).
- `src/db/schema.ts`/`client.ts`: `dossiers` table.
- **Amendment 5:** dossier has a `language` field (`en | my`). Narrative
  sections are written in that language; citations keep their original
  language.
- `src/telegram/bot.ts`: `/dossier <topic|briefId>`; format output with
  `splitMessage()`.
- Samples section branches on `tenant.kind`: company → posts/outreach;
  channel → episode outline + Burmese script opening.
- Tests: pipeline-test (offline), render-test (PDF exists, non-empty).

**Phase 4 — channel pipeline**
- New `src/channel/scout.ts` (ranks books: story strength, Burmese fit,
  existing Burmese edition — LLM drafts, zod validates, sources required),
  `src/channel/rights.ts` — **amendment 2**, required fields per book:
  `status` (`public_domain | in_copyright | unknown`), `jurisdiction`,
  `authorDeathYear`, `textProvenance` (original / which translation / which
  edition), `sourceUrl`, `verifiedAt`. Status ages back to `unknown` after a
  set age. A public-domain **original** with unknown or in-copyright
  **translation** provenance gets **no full-reading plan** (commentary only).
  Conservative default = unknown → no full-reading plan; hard gate in code.
  `src/channel/episode.ts` (episode plan → Burmese script draft, labelled
  "needs the narrator's review"), covers/thumbnails through existing render,
  bilingual titles/descriptions/keywords.
- `src/jobs/runner.ts`: channel job wiring; `tenants/<slug>/channel.yaml`
  drives taste/rights.
- Tests: pipeline-test with fixture books incl. one in-copyright (must NOT
  get a full-reading plan) and one unknown-rights.

**Phase 5 — dashboard as presenter's studio**
- `src/web/server.ts`: tenant/workspace switcher (session-scoped, read-only),
  `/library` (dossiers + reference lists), `/dossiers/:id` present view,
  PDF download route (assets pipeline already confines to `OUTPUT_DIR`).
- `src/web/html.ts` + `styles.css`: nav = Today / Library / Work / Visibility;
  full-width present page; Burmese font + line-height for `my` content.
- `src/telegram/bot.ts`: `/scout`; `src/intel/ranks.ts`: Burmese + English
  keyword sets from YAML; `scripts/burmese-queries.ts`
  (`npm run burmese:queries`) reports provider quality for Burmese queries
  honestly (zero rows + explanation when no provider is configured).
- Tests: `scripts/web-test.ts` (auth, switcher, escaping of Burmese),
  intel-test (Burmese keyword row).

## 5. Risks

- **Invented sources** (highest): mitigated by zod-validating every URL
  against the retrieved+verified set; test asserts an LLM-emitted unknown URL
  fails the job, not the screen.
- **Fetch cost/timeouts on EB**: hard caps (default ≤12 pages, ≤300 KB text,
  10 s/page) + cache; no resident browser (rule 8).
- **Burmese font size**: subset to Myanmar glyphs + digits/Latin to keep the
  data-URI small; verify `render-test` still passes offline.
- **Burmese search quality unknown**: Phase 5 must *measure* it and report
  honestly; if the provider returns nothing usable, say so rather than pad.
- **Rights**: never infer rights; missing source ⇒ `unknown` ⇒ commentary
  only. This is a hard gate in code, not a prompt instruction.
- **Offerings-optional breakage**: `copywriter.ts`, `seo.ts`, `geo.ts`,
  `substance.ts`, `design.ts` all touch `tenant.services`/`caseStudies` —
  Phase 1 must sweep every call site (grep list in §4) or `create` crashes
  for the channel tenant.
- **Existing tests**: `pipeline-test.ts` fixtures encode the old prompt
  contract; expect fixture updates, never weakened assertions.

## 6. Delivery rule

After each phase: `npm test` green → short what/why/run/remains report →
stop for review. Phase 0 (this document) is the only deliverable until
approved.
