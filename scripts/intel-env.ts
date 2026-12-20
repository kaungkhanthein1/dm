/**
 * Must be imported FIRST by the intel test: pins an isolated database
 * before `src/config.ts` loads `dotenv`. dotenv never overwrites variables
 * already present in process.env, so this beats the real `.env` — the test
 * can never touch production config, and it runs where no `.env` exists.
 */
process.env.TELEGRAM_BOT_TOKEN ??= "smoke-test-token";
process.env.TELEGRAM_ADMIN_CHAT_ID ??= "0";
process.env.DATABASE_PATH ??= "./data/intel-test.db";

export {};
