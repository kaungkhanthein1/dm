# DM Agent — Multi-tenant Digital Marketing & Growth Agent

The content team behind one presenter. dm finds, checks and drafts; the
presenter chooses, corrects and presents. What it is meant to make, and why,
is in [docs/CONCEPT.md](docs/CONCEPT.md). Read that first: a feature that does
not serve it is not built.

**How it is organized**

| Place | What it is |
|---|---|
| Telegram | Where you talk to dm. Plain words work; it asks before it starts paid work. |
| Desk (`/`) | The one thing that needs you now. |
| Work (`/work`) | What each workspace makes, line by line, from `tenants/<slug>/work.yaml`. |
| Archive (`/library`) | The research and drafts behind the work. |

When a channel has books from the team (`OUTPUT_DIR/<slug>/shows/<id>/show.yaml`,
format in `src/show/store.ts`), it opens on the chosen book: why, inspiration,
whole book, plan, channel. You choose, approve and ask for changes on the
page. Decisions are kept in `shows/decisions.jsonl`.
A script can be edited on its page: the change goes into the file and into `edits.jsonl`, and `npm run edits -- <workspace>` lists them. These files are not in git
and not in the daily backup, so copy `OUTPUT_DIR` yourself.

**Team** (`/team`, or `npm run team -- <workspace>`) does small daily jobs with a free model on your Mac
(`brew install llama.cpp`, and one `.gguf` file in LM Studio's models folder): it learns from your edits, plans the next idea and makes a post shorter by leaving out sentences. New posts and scripts are
written in Claude Code, because the small model changed what was meant (`TEAM_WRITES=yes` lets a stronger model write). Nothing is approved or posted
without you. "Work every morning" is off until you switch it on, and needs the dashboard open.

A finished piece is a Pack: one Markdown file in `OUTPUT_DIR/<slug>/packs/`
(format in `src/pack/store.ts`).

**Current status: Factory Phases A–G complete.** Two workspaces (`co-define`
company + `audiobooks` Burmese-language channel), evidence-gated research &
dossiers with reliability/"thin" checks, rights-gated Book Shelf, read-only
password-protected dashboard, monthly cost/budget tracking, standing topic
scheduler, and daily online SQLite backups. See [docs/FACTORY.md](docs/FACTORY.md)
for current status and [docs/PROOF.md](docs/PROOF.md) for the live provider proof.

## Architecture

```
Telegram (you, admin-only)
   │  /research  /create  /status  + inline approval buttons
   ▼
src/telegram/        grammY bot, strict chat-id auth, callback handlers
src/jobs/            job state machine (SQLite via Drizzle)
src/research/        web search + LLM → structured research brief
src/content/         copywriter + deterministic SEO/AEO/GEO scorers
src/render/          deterministic slide builder + Playwright HTML→PNG
src/approvals/       approve / regenerate / draft state transitions
src/publishers/      PublisherAdapter: dry-run + webhook + Meta + LinkedIn
src/tenants/         zod-validated YAML loader  ← tenants/<slug>/ is DATA
src/db/              schema + bootstrap DDL + CHECK migrations
```

Adding a new tenant (cafe, retail shop, …) = create `tenants/<name>/` with
four YAML files. No core code changes.

## Setup

### 1. Telegram bot

1. Message [@BotFather](https://t.me/BotFather) → `/newbot` → copy the token.
2. Message [@userinfobot](https://t.me/userinfobot) → copy your numeric user id.
   (This becomes `TELEGRAM_ADMIN_CHAT_ID`; only this chat can control the bot.)

### 2. Environment

```bash
cp .env.example .env
```

| Variable | Required | Purpose |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | ✅ | BotFather token |
| `TELEGRAM_ADMIN_CHAT_ID` | ✅ | Your numeric Telegram id — strict auth |
| `LLM_API_KEY` | ✅ | OpenAI-compatible API key |
| `LLM_BASE_URL` | | defaults to `https://api.openai.com/v1` (works with DeepSeek, Groq, Ollama, …) |
| `LLM_MODEL` | | defaults to `gpt-4o-mini` |
| `SEARCH_PROVIDER` | | `tavily` \| `serper` \| `brave` — enables live web research |
| `SEARCH_API_KEY` | | key for the chosen provider (optional; falls back to LLM knowledge) |
| `DATABASE_PATH` | | defaults to `./data/dm-agent.db` (SQLite) |
| `BACKUP_DIR` | | defaults to `<db dir>/backups` (daily online SQLite snapshots) |
| `BACKUP_KEEP_DAYS` | | days of daily backups to retain (default `14`) |
| `PAGE_CACHE_DIR` | | defaults to `<db dir>/cache` (24h fetch cache) |
| `FETCH_PAGES` / `FETCH_MAX_BYTES` / `FETCH_TIMEOUT_MS` / `PAGE_CACHE_TTL_HOURS` | | research fetch caps (defaults `12` / `300000` / `10000` / `24`) |
| `LLM_COST_USD_PER_1M_INPUT` / `LLM_COST_USD_PER_1M_OUTPUT` | | USD per 1M tokens for dashboard spend (default `0` = unpriced) |
| `MONTHLY_BUDGET_USD` | | sends one Telegram alert per month when crossed (`0` = no cap) |
| `DOSSIER_MIN_DOMAINS` / `DOSSIER_MAX_SINGLE_SOURCE_SHARE` / `DOSSIER_MIN_CLAIMS` | | reliability thresholds; below these a dossier is marked `thin` (defaults `2` / `0.5` / `1`) |
| `DASHBOARD_PASSWORD` | | enables the read-only dashboard; empty leaves `/` as EB JSON health |
| `PLAYWRIGHT_BROWSERS_PATH` | | optional browser cache path (used on Elastic Beanstalk) |
| `PUBLISHER` | | `dryrun` (default: nothing is posted, even with tokens set or a Page connected on the dashboard), `live` (Meta/LinkedIn) or `webhook` (webhook plus Meta/LinkedIn) |
| `PUBLISHER_WEBHOOK_URL` | | Make/n8n/Zapier endpoint when `PUBLISHER=webhook` |
| `META_PAGE_ID` | | Facebook Page id — Meta adapter activates when set with the token |
| `META_ACCESS_TOKEN` | | long-lived Page token (`pages_manage_posts`, `pages_read_user_content`) |
| `META_GRAPH_BASE_URL` | | defaults to `https://graph.facebook.com/v23.0` |
| `LINKEDIN_ORGANIZATION_ID` | | organization id — LinkedIn adapter activates when set with the token |
| `LINKEDIN_ACCESS_TOKEN` | | OAuth token with `w_organization_social` + `r_organization_social` |
| `LINKEDIN_API_BASE` | | defaults to `https://api.linkedin.com` |

### 3. Playwright (design renderer)

```bash
npx playwright install chromium   # one-time ~200 MB download
```

Chromium is launched **on demand per render batch** and always closed in a
`finally` block — no browser process stays resident between jobs.

### 4. Run

```bash
npm install
npm test           # typecheck + smoke + pipeline + render tests (offline)
npm run dev        # starts the Telegram bot (long polling)
```

## Commands

| Command | What it does |
|---|---|
| `/research <topic>` | Fetch + verify pages, build structured brief with evidence & ranked sources |
| `/dossier <topic\|briefId>` | Build presentation dossier (summary, findings, references, talking points, PDF + Markdown; add `--my`/`--en`) |
| `/book <id>` | A book's chapters, estimate and progress. Add `run`, `stop` or `redo <n>`. Send a UTF-8 `.txt` with `/book <id>` as the caption to add the text (the edition check comes first) |
| `/check <id>` | List what a book or post still needs from you. Add a number and a note (and a link) to record a check; put `problem` before the note if it fails. Your own script and cover checks come from `tenants/audiobooks/review-checks.yaml`; edits apply at once |
| `/uncheck <id> <n>` | Take a check back. The history is kept |
| `/reviewed <id>` | Clear the `Draft: needs narrator review` flag on a Burmese dossier and rebuild its PDF |
| `/scout <topic>` | Rank candidate books for a channel workspace (rights-gated, auto-shelved) |
| `/shortlist <n>` | Shortlist book `#n` from the newest scout report onto the Shelf |
| `/episode <scoutJobId> [#n]` | Episode plan + Burmese script draft + cover/thumbnail + bilingual titles/description/keywords in one step |
| `/stage <book> <stage>` | Advance a shelf book (`scouted → shortlisted → episode_plan → script_ready → recorded → published`, rights-gated) |
| `/create <brief>` | Multi-channel captions (LinkedIn/Facebook/X/Threads) + short-form script + web snippet + AEO answer block |
| `/create <brief> --research <jobId>` | Reuse a research brief's pain points & communities |
| `/create <brief> --dossier <id>` | Ground copy in a dossier's verified findings & talking points |
| `/jsonld <jobId>` | Fetch the JSON-LD block for a finished content job |
| `/retry <jobId>` | Retry a failed publish; channels that already posted are skipped |
| `/status` | Recent jobs and states |
| `/tenants`, `/tenant <slug>` | List / switch the active workspace |
| `/help` | List all registered commands |
| free text | **Routed by intent** (`src/telegram/intent.ts`): a brief becomes a `/create` job, anything else gets a short conversational reply |

## Operations Runbook

### Daily checks
1. Open the dashboard. **Today** (`/`) leads with your next decision and what stands behind it, then lists what waits after it. Failures, the standing-topic schedule and month-to-date cost are in **Activity** (`/jobs`, linked at the foot of every page).
2. Before approving a post, fix or cut every number and client name listed as **without a source** (approval message, Today and the post's page). Only numbers and client names are checked, so read the rest yourself.
3. Do not present a dossier marked **Quoted, not cross-checked** (`/dossier` PDFs and Telegram still call this "Thin"); find a second source rather than overriding the gate.
4. Open the **Planner** (`/planner`) for the queue. In the channel workspace it also shows the active book’s five stages, starting with the six things to prove before recording. dm never marks a book cleared: its rights notes are AI-written.
5. Labels mean the same everywhere and are explained in **Help** (`/help`). Only your own `/check` shows as "Verified by you". It records your judgement, not legal clearance, and notes are stored as plain text, so keep private details out.

### Backups & restore (SQLite)
The bot runs `startBackupScheduler()` (`src/db/backup.ts`) automatically: it takes one online SQLite snapshot per UTC day via `better-sqlite3`'s `backup()` API (safe under WAL mode) into `BACKUP_DIR` (default `<dirname(DATABASE_PATH)>/backups/dm-agent-YYYY-MM-DD.db`) and prunes snapshots older than `BACKUP_KEEP_DAYS` (default `14`).

Manual snapshot on demand:
```bash
npm run backup
```

Restore from a snapshot:
```bash
# 1. Stop the bot/server process first so no writers are open.
# 2. Keep a copy of the current DB (and remove stale -wal/-shm sidecars).
cp data/dm-agent.db data/dm-agent.db.before-restore
rm -f data/dm-agent.db-wal data/dm-agent.db-shm
# 3. Restore the chosen daily snapshot.
cp data/backups/dm-agent-YYYY-MM-DD.db data/dm-agent.db
# 4. Restart the bot/server and verify /health + /status + dashboard.
```

> Off-host durability: on Elastic Beanstalk, `/var/app/data` survives redeploys but **not** instance replacement. Sync `<BACKUP_DIR>` to S3 or enable EBS snapshots before relying on it as your sole disaster-recovery copy.

### Approval queue (inline buttons)

Every content job arrives as: **rendered PNG album → summary message with
buttons (+ `/jsonld` hint) → full copy + SEO/AEO/GEO checklists**.

| Button | Transition |
|---|---|
| ✅ Approve & Publish | `awaiting_approval → approved → published` (runs `PUBLISHER` adapter, writes `output/published/<jobId>/`) |
| 🔄 Regenerate Design | Re-renders the next design set (`full → cards → carousel-only`), same job, buttons stay valid |
| ✍️ Regenerate Copy | Spawns a child job with the same brief; parent → `regenerating` |
| 💾 Save Draft | `awaiting_approval → archived` (local only, nothing published) |

Job states: `queued → running → awaiting_approval → approved / published /
archived`, plus `regenerating`, `completed` (research) and `failed`.

### Design renderer

- `hero` 1080×1080 insight card · `proof` 1080×1350 case-study card ·
  `carousel` 4-slide 1080×1350 set (hook → insight → proof → CTA)
- Slide copy is extracted **deterministically** from the content package +
  tenant YAML — no extra LLM calls, no fabricated proof.
- Styled purely from `brand.yaml` tokens (Co-define: `#0E1512` / `#16201B`
  surface, `#4ADE80` mint, `#A3B3AC` sage) with a subtle grid, mint glow
  and glass card. **System font stack only — zero network font fetches.**
- PNGs land in `output/<tenant>/<jobId>/`; a re-render clears the previous
  set so publishing never picks up stale images.

### Publishers

The approval button runs **every configured adapter in order** (chain in
`src/publishers/index.ts`), and the Telegram confirmation lists each
adapter's verdict with its permalink:

1. **dry-run — always first**: writes a ready-to-post bundle to
   `output/published/<jobId>/` — `bundle.json`, `post-<channel>.txt` per
   channel, `jsonld.json`, copied PNGs, hashtags, `MANIFEST.txt`. This is
   the durable local record even if a live channel fails mid-publish.
2. **webhook** — when `PUBLISHER=webhook`: POSTs the same payload to
   `PUBLISHER_WEBHOOK_URL` (Make / n8n / Zapier).
3. **Meta** — when `PUBLISHER` is `live` or `webhook` and `META_PAGE_ID` + `META_ACCESS_TOKEN` are set:
   `POST /<page>/photos` with the hero PNG + Facebook caption, then
   resolves the `permalink_url`.
4. **LinkedIn** — when `PUBLISHER` is `live` or `webhook` and
   `LINKEDIN_ORGANIZATION_ID` + `LINKEDIN_ACCESS_TOKEN` are set: register upload → PUT the PNG → `POST /rest/posts` with the
   LinkedIn caption; **falls back to text-only** if media upload fails so
   copy never gets stuck. Permalink: `linkedin.com/feed/update/<urn>`.

If an adapter fails, the job stays `approved`: `/retry <jobId>` reruns only
the adapters that have not succeeded. After a timeout, check the page first.

Each adapter implements `PublisherAdapter` (`publish(assets) →
PublishResult`) from `src/publishers/types.ts`; `DryRunPublisher` is the
reference implementation. New channels register in
`src/publishers/index.ts`.

### Going live (Phase 3)

**Meta (Facebook Page):** Graph Explorer → your app → add
`pages_manage_posts` + `pages_read_user_content` + `pages_read_engagement`
→ get a user token → exchange for a **long-lived Page token**
(`GET /oauth/access_token?grant_type=fb_exchange_token…` then
`GET /<page>?fields=access_token`). Put the Page id + token in `.env`.

**LinkedIn (organization page):** create an app at
`developer.linkedin.com` → add the *Sign In with LinkedIn using OpenID*
product if needed → OAuth 2 with `w_organization_social` +
`r_organization_social` → copy the organization id from
`/v2/organizationMembers?q=me` → put id + token in `.env`.

Adapters activate once their env pair is present and `PUBLISHER` is `live`
(or `webhook`). With `PUBLISHER=dryrun` they never run. Unconfigured adapters simply never run.

## Deployment (AWS Elastic Beanstalk)

The bot long-polls Telegram from a single `t3.micro` in `ap-southeast-2`
(Node.js 22 platform), so it keeps answering without the Mac awake. The
existing `tourapp-server` application is untouched.

**What ships, and what deliberately doesn't**

| File | Role |
|---|---|
| `.ebignore` | Keeps `.env`, `node_modules/`, `data/` and `output/` out of the source bundle. **Secrets are never uploaded.** |
| `.ebextensions/10-runtime.config` | Persistent paths (`DATABASE_PATH`/`OUTPUT_DIR` → `/var/app/data`, which survives redeploys), `PLAYWRIGHT_BROWSERS_PATH`, 1 GB swap for Chromium on 1 GB RAM, and a one-time Chromium install to `/opt`. |
| `.ebextensions/20-chromium.config` | The RPM list Chromium needs. Playwright's `install-deps` only speaks apt, so Amazon Linux 2023 needs these names by hand — each one verified against the `amazonlinux:2023` image. |

**Deploy**

```bash
scripts/verify-eb-stack.sh        # local preflight: same packages, same Node
                                  #   major, real PNG rendering in Docker —
                                  #   catches config errors before AWS charges
eb init dm-agent --region ap-southeast-2 --platform node.js-22   # once
eb create dm-agent-env --single --instance_type t3.micro --timeout 30 \
        --envvars TELEGRAM_BOT_TOKEN=… TELEGRAM_ADMIN_CHAT_ID=… \
                  LLM_BASE_URL=… LLM_API_KEY=… LLM_MODEL=… \
                  SEARCH_PROVIDER=tavily SEARCH_API_KEY=…   # from .env
eb deploy
eb events                          # deploy progress
eb health                          # per-instance health, no log perms needed
```

Secrets (`TELEGRAM_*`, `LLM_API_KEY`, `SEARCH_API_KEY`) go in `.env` and are
passed with `--envvars` / `eb setenv` — never committed, never in
`.ebextensions`. Add or change them later with `eb setenv KEY=value`, which
restarts the app.

`eb logs` fails with **403** under the current IAM user (`Chase` has no
`elasticbeanstalk:RetrieveLogs`), and there is no key pair for `eb ssh`
(`ec2:CreateKeyPair` is denied too). Read application output this way instead
— `retrieve-environment-info` returns a pre-signed S3 URL, fetched directly
with `s3:GetObject`, which the same user does have:

```bash
aws elasticbeanstalk request-environment-info \
  --environment-name dm-agent-env --info-type tail --region ap-southeast-2
aws elasticbeanstalk retrieve-environment-info \
  --environment-name dm-agent-env --info-type tail --region ap-southeast-2 \
  --query 'EnvironmentInfo[0].Message' --output text > /tmp/url.txt
KEY=$(sed 's|https://[^/]*/||' /tmp/url.txt | cut -d'?' -f1)
aws s3 cp "s3://elasticbeanstalk-ap-southeast-2-544341920404/$KEY" /tmp/tail.log
grep 'web\[' /tmp/tail.log        # app stdout
```

The tail is **cached** — if it looks stale, re-run `request-environment-info`
first, and expect `None` back if a snapshot isn't ready yet.

Four platform behaviours worth knowing before changing anything:

- **Do not set `PORT`.** The platform injects it with the port nginx
  proxies to; overriding it fails the health check. It comes up as `:8080`.
- **`/var/app/current` is replaced on every deploy.** The SQLite database
  and rendered PNGs live in `/var/app/data` for that reason.
- **Run one long-poller.** Once AWS is polling, stop the local
  `npm run dev` — two pollers on one token fight over updates.
- **The box is IPv4-only but has an IPv6 address.** `ens5` carries a global
  IPv6 with no route, so Node's happy-eyeballs (`autoSelectFamily`, default
  on since v20) picks the IPv6 candidate for `api.telegram.org` and dies at
  its 250 ms attempt timeout — grammY then retries forever and the bot never
  comes online while `/health` stays 200. `src/index.ts` calls
  `setDefaultAutoSelectFamily(false)` at import time, and
  `.ebextensions/10-runtime.config` sets `NODE_OPTIONS=--dns-result-order=ipv4first`.
  Remove either and the bot silently stops. `/health` reports `bot`,
  `probe` and `net` so this is visible without SSH.

## Continuous deployment (GitHub Actions)

`.github/workflows/deploy.yml` deploys on every push to `main`:

1. `npm ci` + Chromium install
2. `npm test` — the same full suite as a local deploy (typecheck, smoke,
   pipeline, render, web, intel). **A red test stops the deploy.**
3. `eb deploy dm-agent-env` with a unique version label per run
4. Polls `/health` until the environment reports `ok:true`, fails otherwise

Docs-only pushes (`*.md`) are ignored, and runs are serialized per
environment — a deploy already in flight is never cancelled halfway.

Required repository secrets (Settings → Secrets and variables → Actions):

| Secret | Value |
|---|---|
| `AWS_ACCESS_KEY_ID` | access key of a **deploy-only** IAM user |
| `AWS_SECRET_ACCESS_KEY` | its secret key |

Use a dedicated IAM user, not a personal one — policy needs
`elasticbeanstalk:*`, `s3:*` on `elasticbeanstalk-*` buckets,
`iam:PassRole` on `aws-elasticbeanstalk-*` roles, plus `cloudformation:*`
and read/write on `ec2`/`autoscaling`/`elasticloadbalancing`/`logs` for
EB's environment updates. Never commit these keys; they live only in
GitHub secrets.

## Content quality

Deterministic scores can be fooled — copy with a hook, a CTA and a number
still reads like soup. `/create` therefore runs a three-stage loop:

1. **Draft** — one LLM call, strict JSON shape.
2. **Hard-spec repair** — `src/content/specs.ts` checks the things an LLM
   happily requests and then ignores: char limits per channel, 3+ line
   structure, hook length, explicit CTA, 400–1200-word body, 30–110-word
   AEO answer, 3–5 headings, and communities copied from the research
   brief. Failures are sent back **once** as an exact, numbered list.
3. **Substance → adaptive editor** — `src/content/substance.ts` scores
   what the copy actually *says*: clichéd openers, corporate filler,
   claimable-fact boilerplate splices, naked fact sentences in the body,
   concrete-vs-abstract density, sentence variety and vague sentences.
   Only parts below `SUBSTANCE_PASS_SCORE` (90) get rewritten, and the
   rewrite is kept only if it scores better and still passes the specs.
   A clean draft costs **zero** extra calls.

**Grounding is mandatory.** `/create` without `--research` runs a
lightweight research pass first, and `targetCommunities` is filtered to
brief entries only — venues can never be invented.

**Scoring is honest:** `total = 0.4 × substance + 0.6 × avg(seo, aeo, geo)`,
so vague copy cannot report 96/100. Telegram shows the substance score,
whether the brief was linked/auto, and which repair/editor passes ran.

```bash
npm run quality                 # live run against the real LLM (uses .env)
npm run quality "your topic"    # …with a custom topic
DEBUG_QUALITY=1 npm run quality # also prints why a pass was skipped
```

## Tenant configuration

```
tenants/co-define/
├── brand.yaml         identity, voice rules, visual tokens (#0E1512 / #4ADE80 …)
├── services.yaml      service catalog: pains, deliverables, stack, keywords
├── case-studies.yaml  verifiable portfolio proof (GEO)
└── seo-aeo.yaml       primary keywords, clusters, buyer Q&A, entities, JSON-LD facts
```

All four files are validated with zod at startup — a broken tenant fails
fast with a readable error instead of producing bad content.

> ⚠️ YAML gotcha: quote any list item containing `: ` (e.g. `- "scaling problems: …"`),
> otherwise YAML parses it as an object and validation fails.

## Web dashboard

The same Node process that runs the bot also serves a dashboard (read-only, except
choosing, approving and noting changes on a channel's book)
over the SQLite history the bot already writes — research briefs, content
packages, scores, rendered PNGs, approval decisions and publications.

```bash
# enable it on Elastic Beanstalk (never commit a real value)
eb setenv DASHBOARD_PASSWORD='<a long random password>'

# locally
DASHBOARD_PASSWORD=… npm run dev
```

- `DASHBOARD_PASSWORD` unset or shorter than 8 characters → dashboard off:
  `/` keeps returning the plain JSON health body Elastic Beanstalk checks,
  everything else 404s. Nothing changes for the platform.
- Sign-in is a single password checked in constant time; the session is a
  24-hour HMAC-signed `HttpOnly` cookie, so a restart neither logs you out
  nor lets anyone forge one. Ten wrong passwords in ten minutes → 429.
- Routes: `/` Today · `/planner` (+ `?book=<key>`) · `/library` · `/books` and `/books/<key>`, `/books/<key>/inside`, `/books/<key>/read/<n>` (channel
  workspaces) · `/dossiers/<id>` · `/research/<briefId>` · `/intel` ·
  `/help` · `/jobs` (+ `?status=`) · `/jobs/<id>` · `/assets/<path>` for
  PNGs · `/logout`. `/shelf` and `/guide` redirect to `/books` and `/help`. `/health` stays public JSON diagnostics.

Guarantees enforced by `scripts/web-test.ts`: no data is
served before sign-in, every database/LLM value is HTML-escaped (captions
are model output), assets cannot escape `OUTPUT_DIR`, and the EB health
contract holds with the dashboard disabled.

## Tier A intelligence

Internal, read-only monitoring tuned to Co-define. Config lives in
`tenants/<slug>/intelligence.yaml` — a tenant without that file simply has
no monitoring, so the file is the switch.

```yaml
enabled: true
site: https://co-define.vercel.app
competitors:            # fetched daily; a copy change becomes an alert
  - { name: Monterail, url: https://monterail.com/ }
rankKeywords: [...]     # omitted → seo-aeo.yaml primaryKeywords
digest: { enabled: true, topic: "…" }
schedule: { competitorsHours: 24, ranksHours: 24, digestHours: 24 }
```

| Task | What it does | Alert |
|---|---|---|
| `competitors` | fetch → strip tags → hash → diff against stored text | one message per site that actually changed, with an LLM one-liner |
| `ranks` | live search per keyword, position of your own domain | only on movement (▲/▼, entered, left top 10) |
| `digest` | queues a normal `research` job on the existing pipeline | delivered by the usual job handlers |

Design notes: a snapshot is only stored when it says something new (first
baseline, a real change, or a status flip), identical failures are not
repeated daily, and a task that starts failing notifies **once** — silence
after that until it recovers, so a dead API can't spam the chat. All three
share the LLM/search quota with the bot, so the sweep runs tasks one at a
time every 15 minutes and checks cadence from the last recorded run.

```bash
npm run discover        # live search → which domains rank for your keywords
npm run test:intel      # offline: extraction, diffing, rank maths, sweep
```

Dashboard: **`/intel`** — current rank per keyword with the sites above
you, competitor status and last change, a change log, and the scheduler's
run history.

## Testing

```bash
npm test                # everything below, in order
npm run typecheck       # strict TypeScript (src + scripts)
npm run smoke           # offline: tenant YAML, DB, scorers, formatters
npm run test:pipeline   # full pipeline vs mock LLM: research, create, quality
                        #   loop (draft → repair → editor), free-text intent
                        #   routing, auto-research grounding, job states
npm run test:render     # renders all design sets, verifies PNG dimensions
                        #   (IHDR), Chromium cleanup, approval transitions,
                        #   and the full publisher chain against local mock
                        #   endpoints (webhook + Meta Graph + LinkedIn REST)
npm run test:web        # dashboard: auth gate, routes, escaping, traversal
npm run test:intel      # Tier A: extraction, diffing, rank maths, scheduler
```

Live paths (LLM, Telegram) need real `.env` values; run `npm run dev` and
send `/research qr ordering for cafes` from your admin account, or exercise
one path directly:

```bash
npm run quality "QR ordering for cafes"   # research → content, prints the package
npm run route                             # free-text intent routing, 5 messages
```

## Roadmap

- **Phase 3 (done)** — Meta Graph + LinkedIn adapters, chained publishing,
  per-adapter verdicts and permalinks back in Telegram.
- Later: publish scheduling, per-tenant font bundling, carousel copy
  variants, more channels (X/Threads APIs).

See `AGENT.md` for the rules that keep this codebase consistent.
