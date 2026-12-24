# GO-LIVE.md — Elastic Beanstalk Deployment Checklist

Short operational guide to deploying DM Agent safely.

## 1. Deploy on Elastic Beanstalk

1. Verify the stack locally first (AL2023 + Chromium + full test suite, zero AWS spend):
   ```bash
   scripts/verify-eb-stack.sh
   ```
2. Ensure `.ebextensions/10-runtime.config` and `.ebextensions/20-chromium.config` are present:
   - Never set `PORT` in `.ebextensions` or `eb setenv` (EB injects it).
   - Keep `NODE_OPTIONS=--dns-result-order=ipv4first` (alongside `setDefaultAutoSelectFamily(false)` in `src/index.ts`).
   - Keep all secrets out of `.ebextensions`.
3. Set secrets and config via `eb setenv`:
   - Required: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ADMIN_CHAT_ID`, `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`.
   - Recommended: `SEARCH_PROVIDER`, `SEARCH_API_KEY`, `DASHBOARD_PASSWORD` (≥8 chars; empty keeps `/` as plain JSON health), `LLM_COST_USD_PER_1M_INPUT`, `LLM_COST_USD_PER_1M_OUTPUT`, `MONTHLY_BUDGET_USD`.
   - Optional reliability tuning: `DOSSIER_MIN_DOMAINS`, `DOSSIER_MAX_SINGLE_SOURCE_SHARE`, `DOSSIER_MIN_CLAIMS`.
4. Deploy:
   ```bash
   eb deploy
   ```
5. Check `GET /health`: confirm `ok: true`, `bot: "online"`, and `probe.ok: true`. (Do not rely on SSH.)

## 2. Where the SQLite database lives

- Production path (set in `.ebextensions/10-runtime.config`): **`/var/app/data/dm-agent.db`**
- Generated assets (PNGs, PDFs): **`/var/app/data/output/`**
- Disposable page cache (24 h TTL): **`/var/app/data/cache/`**
- Daily online backups: **`/var/app/data/backups/dm-agent-YYYY-MM-DD.db`** (override with `BACKUP_DIR`, retention via `BACKUP_KEEP_DAYS`, default `14`)

- Copy made before each database upgrade: **`/var/app/data/backups/dm-agent-before-upgrade-<time>.db`**. Never pruned. If it cannot be made, the app refuses to start and leaves the database as it was.

`/var/app/data` survives **redeploys** (version swaps), but **not** instance replacement.

## 3. Enable off-host backups

The app writes a WAL-safe daily snapshot automatically (`src/db/backup.ts`, or manually via `npm run backup`). To survive instance replacement, add **one** of:

1. **S3 sync (recommended)**: grant the EB instance role `s3:PutObject` on your private backup bucket, then run a daily cron on the host:
   ```bash
   0 3 * * * aws s3 sync /var/app/data/backups/ s3://<your-bucket>/dm-agent-backups/ --sse AES256
   ```
   (Optionally sync `/var/app/data/output/` if you want rendered PDFs/PNGs off-host too.)
2. **EBS snapshots**: enable AWS Backup / Data Lifecycle Manager daily snapshots on the instance root/data volume.

**Restore** (stop the process first):
```bash
cp /var/app/data/dm-agent.db /var/app/data/dm-agent.db.before-restore
rm -f /var/app/data/dm-agent.db-wal /var/app/data/dm-agent.db-shm
cp /var/app/data/backups/dm-agent-YYYY-MM-DD.db /var/app/data/dm-agent.db
# restart EB app / process and verify /health + /status
```

## 4. Switch publisher from `dryrun` to live safely

Dry-run **always runs first** (`output/published/<jobId>/`), so live failures never lose the local bundle.

1. Start with `PUBLISHER=dryrun` and no Meta/LinkedIn tokens. Run one `/create` job, approve it, and inspect the generated bundle + captions.
2. Enable **one** adapter at a time via `eb setenv`:
   - **Webhook** (Make/n8n/Zapier): `PUBLISHER=webhook` + `PUBLISHER_WEBHOOK_URL=https://...`
   - **Meta (Facebook Page)**: `PUBLISHER=live` + `META_PAGE_ID` + long-lived `META_ACCESS_TOKEN` (`pages_manage_posts`, `pages_read_user_content`)
   - **LinkedIn**: `PUBLISHER=live` + `LINKEDIN_ORGANIZATION_ID` + `LINKEDIN_ACCESS_TOKEN` (`w_organization_social`, `r_organization_social`)
3. Run a single low-risk test post, approve via Telegram inline button, and verify the returned permalink + `publications` row in the dashboard.
4. If a channel fails, fix the cause and send `/retry <jobId>` in Telegram. Channels that already posted are skipped. After a timeout, check the page first.
5. Rollback: `eb setenv PUBLISHER=dryrun`. This stops the webhook, Meta and LinkedIn even while their tokens are set. No code change required.
