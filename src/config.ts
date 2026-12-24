import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  TELEGRAM_BOT_TOKEN: z.string().min(1, "TELEGRAM_BOT_TOKEN is required"),
  TELEGRAM_ADMIN_CHAT_ID: z
    .string()
    .min(1, "TELEGRAM_ADMIN_CHAT_ID is required"),

  LLM_BASE_URL: z.string().url().default("https://api.openai.com/v1"),
  LLM_API_KEY: z.string().default(""),
  LLM_MODEL: z.string().default("gpt-4o-mini"),

  // Phase C: cost of one LLM call, in USD per 1M tokens. Left at 0 the
  // dashboard reports raw token counts and says prices are unset — it never
  // guesses a number. Match these to your provider's price list.
  LLM_COST_USD_PER_1M_INPUT: z.coerce.number().min(0).default(0),
  LLM_COST_USD_PER_1M_OUTPUT: z.coerce.number().min(0).default(0),
  /** Month-to-date spend alerts the admin chat once when this is crossed. 0 = no cap. */
  MONTHLY_BUDGET_USD: z.coerce.number().min(0).default(0),
  /** Hard stop for one /book run, tokens in and out together. "run" again continues. */
  BOOK_RUN_MAX_TOKENS: z.coerce.number().int().min(10_000).default(800_000),

  // Phase F: dossier reliability thresholds — below these a dossier is
  // labelled "thin" and never presented as presentation-ready.
  DOSSIER_MIN_DOMAINS: z.coerce.number().int().min(1).default(2),
  DOSSIER_MAX_SINGLE_SOURCE_SHARE: z.coerce.number().min(0).max(1).default(0.5),
  DOSSIER_MIN_CLAIMS: z.coerce.number().int().min(0).default(1),

  SEARCH_PROVIDER: z
    .enum(["", "tavily", "serper", "brave"])
    .default(""),
  SEARCH_API_KEY: z.string().default(""),

  DATABASE_PATH: z.string().default("./data/dm-agent.db"),
  /** Daily SQLite backup directory (default: `<db dir>/backups`). */
  BACKUP_DIR: z.string().default(""),
  /** Days of daily backups to retain before pruning. */
  BACKUP_KEEP_DAYS: z.coerce.number().int().positive().default(14),
  /** Page cache for the research fetch stage (default: `<db dir>/cache`). */
  PAGE_CACHE_DIR: z.string().default(""),
  /** Research fetch caps — hard limits so one job can never run up a bill. */
  FETCH_PAGES: z.coerce.number().int().positive().default(12),
  FETCH_MAX_BYTES: z.coerce.number().int().positive().default(300_000),
  FETCH_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  PAGE_CACHE_TTL_HOURS: z.coerce.number().int().positive().default(24),
  PORT: z.coerce.number().int().default(3000),
  // Web dashboard password. Empty = dashboard disabled (routes 404, `/`
  // keeps serving the plain health string Elastic Beanstalk expects).
  // Never commit a real value — set it with `eb setenv`.
  DASHBOARD_PASSWORD: z.string().default(""),
  // Where Playwright's browsers live. Set by .ebextensions on Elastic
  // Beanstalk (a persistent /opt path); empty locally means Playwright's
  // default user cache is used.
  PLAYWRIGHT_BROWSERS_PATH: z.string().default(""),

  // dryrun  = local bundle only, nothing leaves the machine even with tokens set
  // webhook = webhook, plus Meta/LinkedIn when their tokens are set
  // live    = Meta/LinkedIn when their tokens are set, no webhook
  PUBLISHER: z.enum(["dryrun", "webhook", "live"]).default("dryrun"),
  PUBLISHER_WEBHOOK_URL: z.string().default(""),

  // Meta (Facebook Pages) — adapter activates when both are set
  META_PAGE_ID: z.string().default(""),
  META_ACCESS_TOKEN: z.string().default(""),
  META_GRAPH_BASE_URL: z.string().default("https://graph.facebook.com/v23.0"),

  // LinkedIn — adapter activates when both are set
  LINKEDIN_ORGANIZATION_ID: z.string().default(""),
  LINKEDIN_ACCESS_TOKEN: z.string().default(""),
  LINKEDIN_API_BASE: z.string().default("https://api.linkedin.com"),
});

export type Env = z.infer<typeof envSchema>;

function loadEnv(): Env {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    console.error(`Invalid environment configuration:\n${issues}`);
    console.error("\nCopy .env.example to .env and fill in the values.");
    process.exit(1);
  }
  return parsed.data;
}

export const env: Env = loadEnv();

/** Only this chat id may control the bot. */
export const ADMIN_CHAT_ID = env.TELEGRAM_ADMIN_CHAT_ID;
