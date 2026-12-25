# FACTORY.md: build history

> What dm is for is in [CONCEPT.md](CONCEPT.md). This file records how the
> machinery was built. Names such as Today, Planner, Library and Shelf are the
> old ones: they are now Desk, Work and Archive.

DM is a background research **factory** for one presenter with two workspaces:
- **company** (`co-define`): product/engineering growth desk, English.
- **channel** (`audiobooks`): Burmese-language audiobook channel, Unicode-first (`Noto Sans Myanmar`).

All output is evidence-backed, tenant-agnostic in `src/`, and gated in code
(never prompts).

## Completed phases

| Phase | Scope | Key files |
|---|---|---|
| **1–3** | Workspace kinds (`company`/`channel`), `sources.yaml`/`topics.yaml`/`channel.yaml`, fetch → passages → verification gates → `source_registry`, dossier MD + PDF export, `/dossier` | `src/tenants/`, `src/research/`, `src/dossier/` |
| **4** | Rights hard gate (stale ages to `unknown`), Book Scout ranking, Episode Plan + forced rights mode + cover/thumb + bilingual metadata, `/scout`, `/episode` | `src/channel/rights.ts`, `scout.ts`, `episode.ts`, `cover.ts` |
| **5–6** | Read-only dashboard (`/library`, present view, workspace switcher), Burmese + English rank tracking, standing topic scheduler (`topics.yaml`) | `src/web/`, `src/intel/`, `src/jobs/scheduler.ts` |
| **A** | Workspace-scoped dashboard queries & 403 ownership pages, Burmese script guard (retry once then fail), narrator review banner + `/reviewed <id>`, `/help` ↔ registered commands drift guard, `stopTopicScheduler()` cleanup | `src/content/language.ts`, `src/dossier/review.ts`, `src/web/server.ts` |
| **B** | Live proof run with Tavily + `gemini-2.5-flash` (see [PROOF.md](PROOF.md)) | `scripts/proof-run.ts`, `docs/PROOF.md` |
| **C** | Today leads with New in your Library + Needs you + Factory strip, `llm_usage` cost ledger, once-per-month `budget_alerts` cap notifier | `src/cost/usage.ts`, `src/web/html.ts` |
| **D** | Book Shelf (`books` table): forward-only stages (`scouted → shortlisted → episode_plan → script_ready → recorded → published`), rights gate recomputed on `script_ready+`, re-scouts preserve stage, `/shortlist`, `/stage`, channel-only `/shelf` | `src/channel/shelf.ts`, `src/db/schema.ts`, `src/web/server.ts` |
| **E** | `/create --dossier <id>` grounds company copy in verified findings + talking points; channel `/library` shows copyable next commands; single-step episode outputs cover + bilingual titles/description/keywords | `src/content/copywriter.ts`, `src/jobs/runner.ts`, `src/telegram/format.ts` |
| **F** | Deterministic dossier reliability panel (independent domains, sources by tier, `source_registry` freshness range, single-source claim share) + configurable `DOSSIER_MIN_*` / `DOSSIER_MAX_SINGLE_SOURCE_SHARE` **Thin — not presentation-ready** gate | `src/dossier/reliability.ts`, `src/dossier/export.ts`, `src/web/html.ts` |
| **G** | README operations runbook, complete `.env.example`, updated `AGENT.md`, daily online SQLite backup (`dm-agent-YYYY-MM-DD.db`, WAL-safe, retention pruning) + `npm run backup` | `src/db/backup.ts`, `scripts/backup-db.ts`, `README.md` |

## Open operational items

- **Off-host backup sync on Elastic Beanstalk**: `/var/app/data` survives
  redeploys but not instance replacement. Sync `BACKUP_DIR` to S3 or enable
  EBS snapshots before treating it as full disaster recovery.
- **Burmese search quality**: tracked honestly in [PROOF.md](PROOF.md);
  Burmese-script `searchQueries:` in `channel.yaml` remain essential.
- **Live provider keys**: keep `.env` out of git and check `npm run proof`
  / `docs/PROOF.md` after switching search or LLM providers.
