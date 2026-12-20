/**
 * Must be imported FIRST by test scripts: provides dummy env values so the
 * zod config validator passes without a real .env, and points the database
 * at an isolated test file so automated tests NEVER touch the real .env
 * or the real job history (offline test only).
 */
process.env.TELEGRAM_BOT_TOKEN ??= "smoke-test-token";
process.env.TELEGRAM_ADMIN_CHAT_ID ??= "0";
process.env.DATABASE_PATH ??= "./data/test.db";

export {};
