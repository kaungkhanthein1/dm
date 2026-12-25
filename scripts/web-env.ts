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
// Not the real ./output: the operator's books, scripts and decisions live there.
process.env.OUTPUT_DIR ??= "./data/web-test-output";
// Phase C: priced spend + a cap, so the Today cost/budget lines render.
process.env.LLM_COST_USD_PER_1M_INPUT ??= "100";
process.env.LLM_COST_USD_PER_1M_OUTPUT ??= "200";
process.env.MONTHLY_BUDGET_USD ??= "1000";

// Nobody listens there: a test must never wake the real model on this computer.
process.env.TEAM_BASE_URL = "http://127.0.0.1:9/v1";
process.env.TEAM_WRITES = "";
process.env.VIEW_ONLY = "";

export {};
