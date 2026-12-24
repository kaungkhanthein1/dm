# AGENT.md — Rules for working in this codebase

## What this project is

Multi-tenant Digital Marketing & Growth Agent ("DM Agent"). A single operator
controls it through a Telegram bot. Tenant brand knowledge lives in
`tenants/<slug>/` YAML — core code must stay tenant-agnostic.

## Hard rules

1. **Tenants are data, never code.** Never hardcode a brand name, color,
   service, client, or keyword in `src/`. If a brand detail is needed, it
   belongs in the tenant YAML and must be read through
   `src/tenants/loader.ts`. New tenant = new folder, zero core changes.
2. **Never fabricate proof.** Client names, metrics, testimonials, and
   portfolio claims may only come from `case-studies.yaml`. Prompts must
   instruct the LLM not to invent clients or numbers, and stay that way.
3. **Scoring stays deterministic.** `src/content/seo.ts`, `aeo.ts`, and
   `geo.ts` are pure functions with no LLM calls. LLM drafts; checkers score.
   Don't move scoring into prompts.
4. **Admin auth is strict.** Only `TELEGRAM_ADMIN_CHAT_ID` may trigger any
   action. The middleware in `src/telegram/bot.ts` must silently ignore all
   other chats — no exceptions, no "admin-like" fallbacks.
5. **Secrets only via env.** Read configuration through `src/config.ts`
   (zod-validated). Never read `process.env` elsewhere, never commit `.env`.
6. **Validate at the boundary.** Any LLM JSON output must pass a zod schema
   (`researchBriefSchema`, `contentPackageSchema`, tenant schemas) before use.
   Failed validation = job failure with a readable error, not silent garbage.
7. **Respect Telegram limits.** Messages cap at 4096 chars — always send
   long output through `splitMessage()` in `src/telegram/format.ts`.
8. **Lightweight by design.** No resident browser/model daemons. The
   Playwright renderer launches on demand per job and MUST always close the
   browser in a `finally` block (see `src/render/renderer.ts`).
9. **No dead adapters.** Publishers implement `PublisherAdapter`
   (`publish(assets) → PublishResult`) from `src/publishers/types.ts`;
   `DryRunPublisher` is the reference implementation. New channels
   register in `src/publishers/index.ts` and MUST activate from env
   config only (no code change to turn one on), and never while
   `PUBLISHER=dryrun` — dry-run always runs
   first so a live failure never loses the local bundle.
10. **Slide copy stays deterministic.** `src/render/design.ts` extracts
    slide text from the content package + tenant YAML only — never add an
    LLM call to the renderer, never invent proof on a card.
11. **One design set per job.** Re-rendering clears previous PNGs in
    `output/<tenant>/<jobId>/` so approval/publish can't pick up stale art.
12. **Approval transitions are centralized.** All button outcomes go through
    `src/approvals/queue.ts` (`approveAndPublish`, `retryPublish`, `saveDraft`,
    `regenerateCopy`, design-version helpers) — callback handlers in
    `src/telegram/bot.ts` must not update job status directly.
13. **Substance is scored, not asserted.** `src/content/substance.ts` and
    `src/content/specs.ts` are pure functions (no LLM calls) and are the
    only thing that decides whether copy is weak. The adaptive editor pass
    in `src/content/copywriter.ts` may run **only** when they report a
    failure, and its output is kept only if it scores better and still
    passes the specs. Never weaken a checker to make a score look better.
14. **Grounding beats fluency.** A content job without a linked brief runs
    research first (`src/jobs/runner.ts`), and `targetCommunities` is
    filtered to brief entries. Invented venues are a bug, not a fallback —
    if research fails, ship with an empty community list instead.
15. **Free text is routed, never assumed.** `bot.on("message:text")` must go
    through `routeFreeText()` in `src/telegram/intent.ts` — casual messages
    get a short reply, only briefs spawn jobs. Never wire raw text straight
    into `handleCreate`, and never dump JSON-LD into the chat (it is
    `/jsonld <jobId>` on demand).
16. **Deployment invariants.** Never set `PORT` in `.ebextensions` or
    `eb setenv` — Elastic Beanstalk injects it with the port nginx proxies
    to, and overriding it fails the health check. Never put a secret in
    `.ebextensions` (they are committed; secrets go in `eb setenv`). State
    that must survive a redeploy — `DATABASE_PATH`, `OUTPUT_DIR` — lives
    under `/var/app/data`, because `/var/app/current` is replaced wholesale.
    Verify renderer assumptions with `scripts/verify-eb-stack.sh` before
    deploying.
17. **Keep `setDefaultAutoSelectFamily(false)`.** The instance has a global
    IPv6 address on `ens5` with no IPv6 route, so Node's happy-eyeballs picks
    the IPv6 candidate and times out after 250 ms instead of falling back to
    IPv4 — every Telegram call fails, grammY retries forever, and the bot
    never starts while `/health` still returns 200. It is called at import
    time in `src/index.ts` (before any socket opens) alongside
    `NODE_OPTIONS=--dns-result-order=ipv4first` in `.ebextensions`. Diagnose
    with the `/health` `probe` and `net` fields — never by SSH, which this
    account cannot do.
18. **LLM failures are per-model and per-shape; diagnose before swapping
    keys.** A persistent 429 is usually *that model's* quota, not the key —
    `gemini-3-flash-preview` was exhausted while `gemini-2.5-flash` answered
    8/8, and the key itself was fine. 503s here are load-dependent and hit
    large `max_tokens` + `response_format: json_object` requests hardest.
    `src/llm/client.ts` backs off ~45 s for 429/503 — do not shorten it.
19. **A repair must verify the thing it repaired.** `repairSpecs` used to
    return as soon as the *schema* parsed, so `repaired: true` could ship a
    353-word body against a 400-word minimum. It now re-runs `validateSpecs`
    and only reports progress it can prove; a short `webSnippet.body` gets
    its own `repairBody()` call, because re-emitting the whole package to fix
    one field makes the model compress that field.
21. **"Latest row" needs a tiebreak, and failure alerts must be state-based.**
    Tier A writes several rows per sweep, often inside the same millisecond;
    ordering only by `createdAt DESC` can return the *older* row, which made
    a watch re-report a change that never happened. Every "latest snapshot /
    check / run" query ends with `sql\`rowid DESC\``. Alerts likewise fire on
    a *transition*: `shouldNotifyFailure(prev, cur)` notifies when a task
    moves into failure and stays quiet while it keeps failing, otherwise one
    dead endpoint pings you every single day.
20. **The dashboard is off until a password is set, and `/` is a contract.**
    With `DASHBOARD_PASSWORD` empty (or under 8 chars) `/` must keep
    returning the plain JSON health body — Elastic Beanstalk's health check
    depends on it, so never put HTML, auth redirects or a 302 on `/` in that
    state. Every value that reaches HTML passes through `esc()` first:
    captions, briefs and errors are LLM output, i.e. untrusted. `/assets/`
    resolves inside `OUTPUT_DIR` only and rejects anything that escapes it.
    Sessions are HMAC-signed cookies derived from the password — no session
    table, no way to mint one without knowing it.

22. **Factory gates live in code, never prompts.**
    - **Rights gate** (`src/channel/rights.ts`): conservative default
      `unknown`; stale verification ages back to `unknown`; only verified
      public-domain originals may reach a full-reading plan or `script_ready`.
    - **Book Shelf** (`src/channel/shelf.ts`): stages only move forward
      (`scouted → shortlisted → episode_plan → script_ready → recorded →
      published`); re-scouts refresh rights/source/rank without resetting
      stage; `findBook` throws on ambiguity, runner uses exact `findByTitle`.
    - **Burmese language guard** (`src/content/language.ts`): retries once,
      then fails readably. Burmese dossiers carry "Draft: needs narrator
      review" until `/reviewed <id>`.
    - **Reliability / thin gate** (`src/dossier/reliability.ts`): computes
      domains, tier counts, `source_registry` freshness range, and
      single-source claim share; below `DOSSIER_MIN_*` /
      `DOSSIER_MAX_SINGLE_SOURCE_SHARE`, mark **Thin — not
      presentation-ready** in MD/PDF and Telegram, and "Quoted, not
      cross-checked" on the dashboard.
    - **Proof labels** (`src/web/labels.ts`): the dashboard may only say
      Verified by you / Quoted from source / On record / Unverified / Missing.
      Never "ready", "cleared" or "verified" about dm's own output. "Quoted"
      needs a stored passage (`hasQuotedEvidence`); a list of pages is not one.
    - **Operator checks** (`src/checks/checks.ts`, table `operator_checks`):
      written only by `/check` and `/uncheck`, rows are added and never
      changed. A new edition reopens translator, Myanmar and listener checks.
      `script_ready` and beyond need all six rights checks as well as the
      rights rule. Post claims warn but never block approval.
    - **Script and cover checks** (`src/checks/review.ts`): the list belongs
      to the operator, in `tenants/<slug>/review-checks.yaml`, read on every
      call. Each is stored against one episode plan, so a new plan starts
      open. They inform; they do not gate `/stage`. Report a broken file,
      never fall back to a built-in list.
    - **Book summaries** (`src/book/`, tables `book_texts`, `book_notes`):
      the text comes from the operator, tied to their edition check. Refuse
      it unless the edition is checked, no rights problem is recorded and the
      rights rule allows a full reading. Nothing goes to the AI before
      `/book <id> run`; a run stops at `BOOK_RUN_MAX_TOKENS`. A point survives
      only if its quote is in its chapter word for word. Never fill a gap.
    - **Database upgrades** (`src/db/client.ts`): `initDb()` saves a checked
      copy first. A new rebuild must add its "is it current" test to
      `pendingUpgrade()`; new tables are found by themselves.
    - **Claim checks** (`src/content/claims.ts`): plain text matching of a
      post's numbers and client names against quotes, the operator's brief
      and the workspace files. Computed when shown, never stored. A match is
      not "verified", and dm's own AI notes never count as a source.
    - **SQLite backups** (`src/db/backup.ts`): always use online
      `db.backup()` (safe under WAL), never raw `cp` of a live DB.

## Conventions

- TypeScript strict, ESM, NodeNext — imports use explicit `.js` extensions.
- File-per-responsibility; pipelines in `src/<module>/pipeline.ts`.
- Naming: `runX()` for pipelines (`runResearch`, `runCreate`), `scoreX()` for
  checkers, `formatX()` for Telegram rendering.
- Errors thrown from pipelines are user-facing: they surface verbatim in
  Telegram job failures, so make them actionable.
- Tenant YAML list items containing `: ` must be quoted, or YAML parses them
  as objects (validation will catch it — fix by quoting).

## Verifying changes

```bash
npm test                # typecheck + smoke + pipeline + render + web + intel + scheduler
npm run smoke           # offline: tenants, DB, scorers, cost/budget, HELP drift, shelf, reliability, backup
npm run test:pipeline   # full pipeline vs mock LLM: research, create, dossier grounding, scout, episode
npm run test:render     # PNG dimensions, Burmese font, dossier PDF, cover/thumb, cleanup, publishers
npm run test:web        # dashboard auth gate, scoping, /books rights proofs, proof labels, reliability panel
npm run test:intel      # Tier A: page diffing, rank maths (EN + MY), scheduler sweep
npm run test:scheduler  # standing topic cadence, due logic, timer lifecycle
npm run backup          # manual online SQLite snapshot + prune
npm run quality         # LIVE: research → content vs the real LLM (uses .env)
npm run route           # LIVE: free-text intent routing vs the real LLM
npm run dev             # only with real .env keys
scripts/verify-eb-stack.sh # Docker: AL2023 + Chromium + full suite, no AWS spend
```

When changing content logic, extend `scripts/smoke.ts` (or
`scripts/pipeline-test.ts` / `scripts/render-test.ts`) with a case that
would have failed before the change. `scripts/pipeline-test.ts` mocks the
LLM so the whole draft → repair → editor chain is asserted offline.

## Phase status

- **Phase 1 (done)**: Telegram bot, tenant config, research + content
  pipeline, SQLite job state, SEO/AEO/GEO scoring, JSON-LD, formatting.
- **Phase 2 (done)**: Playwright HTML→PNG renderer (hero / proof / 4-slide
  carousel, tenant-token styled, Inter bundled as a data URI plus a system
  fallback so every host renders identically with zero network requests,
  on-demand browser with `finally` cleanup), Telegram media delivery + inline
  approval queue
  (approve / regenerate design / regenerate copy / save draft), state
  transitions `awaiting_approval → approved → published → archived`,
  DryRunPublisher bundle output + WebhookPublisher.
- **Phase 3 (done)**: Meta Graph + LinkedIn adapters behind the same
  `PublisherAdapter` interface. `publishAssets()` in
  `src/publishers/index.ts` runs a fixed chain — dry-run bundle first
  (durable local record), then webhook, Meta, LinkedIn for each adapter
  whose env pair is configured. Per-adapter verdicts + permalinks flow
  back into the Telegram confirmation and the `publications` table.
- **Quality layer (done)**: deterministic substance checkers
  (`src/content/substance.ts`) + hard-spec validator
  (`src/content/specs.ts`), one targeted repair call when specs fail, an
  adaptive editor pass that fires only below the substance pass score,
  auto-research grounding for unlinked `/create`, honest scoring
  (`total` is 40% substance), and a retrying JSON parser in
  `src/llm/client.ts`. Verify live with `npm run quality`.
- **Routing & delivery (done)**: free text is classified by
  `src/telegram/intent.ts` (one model call → brief becomes a job, anything
  else gets a short reply; deterministic fast paths for obvious shapes),
  JSON-LD moved to `/jsonld <jobId>`, and design headlines are clamped at a
  sentence/clause boundary instead of mid-phrase. Verify with `npm run route`.
- **Web dashboard (done)**: password-gated, read-only server-rendered views
  over the data the bot already writes — `/`, `/jobs`, `/research`, `/intel`,
  `/assets` for PNGs. Stateless HMAC session, constant-time password check,
  login throttle, everything escaped, assets confined to `OUTPUT_DIR`.
  Disabled unless `DASHBOARD_PASSWORD` is set, and `/` keeps returning the
  plain JSON health body Elastic Beanstalk checks. Verify with
  `npm run test:web`.
- **Tier A intelligence (done)**: `tenants/<slug>/intelligence.yaml` switches
  on competitor page watching (fetch → text → hash → diff → LLM one-liner),
  rank tracking on the tenant's own keywords, and a daily digest queued as a
  normal research job. `src/intel/scheduler.ts` runs due tasks every 15 min,
  one at a time, alerting only on real movement and on failure *transitions*.
  Verify with `npm run test:intel`; discover rivals with `npm run discover`.
- **Research factory (Phases 1–6 & A–G, done)**:
  - **Core & channels**: workspace kinds (`company` / `channel`), `sources.yaml`, `topics.yaml`, `channel.yaml`, fetch → passages → verification gates → `source_registry`, dossier Markdown/PDF export, rights-gated Book Scout & Episode Plan + cover/thumbnail + bilingual metadata, Burmese font bundling (`Noto Sans Myanmar`).
  - **A (trust & correctness)**: workspace-scoped dashboard reads & 403 ownership pages, Burmese script guard, narrator review banner + `/reviewed <id>`, HELP ↔ command drift guard, `stopTopicScheduler()` cleanup.
  - **B (live proof)**: [docs/PROOF.md](docs/PROOF.md) recorded against Tavily + `gemini-2.5-flash`.
  - **C (daily practice)**: Today leads with one decision and its evidence, schedule and cost in Activity, `llm_usage` cost ledger, once-per-month `budget_alerts`.
  - **D (Book Shelf)**: `books` table, forward-only stages, rights gate on `script_ready+`, `/shortlist`, `/stage`, channel-only `/books` (one entry per book, six rights proofs).
  - **E (cross-pipeline links)**: `/create --dossier <id>` grounding, `/library` with repeats grouped under the latest version, clean bilingual `formatEpisode`.
  - **F (reliability panel)**: deterministic `src/dossier/reliability.ts` + configurable env thresholds + **Thin — not presentation-ready** across dashboard, MD/PDF, and Telegram.
  - **G (operations)**: runbook in `README.md`, complete `.env.example`, updated `AGENT.md`, trimmed `docs/FACTORY.md`, daily online SQLite backup (`src/db/backup.ts` + `npm run backup`).
- **Next**: publish scheduling, off-host S3 backup sync on EB, more channel APIs (X/Threads).

Jobs in `awaiting_approval` are waiting on the inline buttons; the state
machine in `src/approvals/queue.ts` is the single source of truth — extend
it, don't bypass it.
