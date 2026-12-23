/**
 * Must be imported FIRST by the scheduler test: pins an isolated database
 * before `src/config.ts` loads `dotenv`, so the test can never touch the
 * production database or the real `.env`.
 */
process.env.TELEGRAM_BOT_TOKEN ??= "smoke-test-token";
process.env.TELEGRAM_ADMIN_CHAT_ID ??= "0";
process.env.DATABASE_PATH ??= "./data/scheduler-test.db";

export {};
