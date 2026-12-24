/**
 * Must be imported FIRST by test scripts: provides dummy env values so the
 * zod config validator passes without a real .env, and points the database
 * at an isolated test file so automated tests NEVER touch the real .env
 * or the real job history (offline test only).
 */
process.env.TELEGRAM_BOT_TOKEN ??= "smoke-test-token";
process.env.TELEGRAM_ADMIN_CHAT_ID ??= "0";
process.env.DATABASE_PATH ??= "./data/test.db";
// Phase C: priced + a1-cent cap so the budget-claim path is exercised.
// maybeAlertBudget() never claims without a registered notifier, so these
// values can't fire a real alert in any test.
process.env.LLM_COST_USD_PER_1M_INPUT ??= "100";
process.env.LLM_COST_USD_PER_1M_OUTPUT ??= "200";
process.env.MONTHLY_BUDGET_USD ??= "0.01";

export {};
