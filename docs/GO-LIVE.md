# GO-LIVE.md

## 1. Put the live site up

How it works is in the README, "The live site". In short:

1. `scripts/verify-eb-stack.sh` and `npm test` pass.
2. `npm run live -- --look`, then `npm run live`.
3. Merge to `main`. GitHub tests it and deploys it.
4. `/health` shows `"ok":true` and the time of your copy.
5. Once, after the first deploy: remove the keys the site no longer uses.
   ```bash
   eb setenv TELEGRAM_BOT_TOKEN= TELEGRAM_ADMIN_CHAT_ID= LLM_API_KEY= LLM_BASE_URL= LLM_MODEL= SEARCH_API_KEY= SEARCH_PROVIDER=
   ```

## 2. Where the data lives

On the Mac: the database is `data/dm-agent.db`, daily copies are in `data/backups/`, and the work is in `output/`. Copy
`output/` and `data/backups/` to another disk. The first server's old data is still in `/var/app/data` on the instance.

## 3. Restore the database

Stop dm first:
```bash
cp data/dm-agent.db data/dm-agent.db.before-restore
rm -f data/dm-agent.db-wal data/dm-agent.db-shm
cp data/backups/dm-agent-YYYY-MM-DD.db data/dm-agent.db
```

## 4. On the Mac: switch publisher from `dryrun` to live safely

Dry-run **always runs first** (`output/published/<jobId>/`), so live failures never lose the local bundle.

1. Start with `PUBLISHER=dryrun` and no Meta/LinkedIn tokens. Run one `/create` job, approve it, and inspect the generated bundle + captions.
2. Enable **one** adapter at a time in `.env`:
   - **Webhook** (Make/n8n/Zapier): `PUBLISHER=webhook` + `PUBLISHER_WEBHOOK_URL=https://...`
   - **Meta (Facebook Page)**: `PUBLISHER=live` + `META_PAGE_ID` + long-lived `META_ACCESS_TOKEN` (`pages_manage_posts`, `pages_read_user_content`)
   - **LinkedIn**: `PUBLISHER=live` + `LINKEDIN_ORGANIZATION_ID` + `LINKEDIN_ACCESS_TOKEN` (`w_organization_social`, `r_organization_social`)
3. Run a single low-risk test post, approve via Telegram inline button, and verify the returned permalink + `publications` row in the dashboard.
4. If a channel fails, fix the cause and send `/retry <jobId>` in Telegram. Channels that already posted are skipped. After a timeout, check the page first.
5. Rollback: `PUBLISHER=dryrun` in `.env`. This stops the webhook, Meta and LinkedIn even while their tokens are set. No code change required.
