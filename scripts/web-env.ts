/**
 * Must be imported FIRST by the web test: pins the dashboard password, an
 * isolated database and dummy Telegram credentials before `src/config.ts`
 * loads `dotenv`. dotenv never overwrites variables already present in
 * process.env, so values set here beat the real `.env` — the test can never
 * touch production config, and it still runs where no `.env` exists at all
 * (the AL2023 preflight container excludes `.env` from the bundle).
 */
process.env.TELEGRAM_BOT_TOKEN ??= "smoke-test-token";
process.env.TELEGRAM_ADMIN_CHAT_ID ??= "0";
process.env.DASHBOARD_PASSWORD ??= "web-test-password-123";
process.env.DATABASE_PATH ??= "./data/web-test.db";
process.env.OUTPUT_DIR ??= "./output";

export {};
