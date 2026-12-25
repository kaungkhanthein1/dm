import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import {
  tenantSchema,
  type TenantBundle,
  type Brand,
  type Service,
  type CaseStudy,
  type SeoAeo,
  type SourcePolicy,
  type StandingTopic,
  type ChannelConfig,
  type WorkLine,
  type Platform,
} from "./schemas.js";

const TENANTS_DIR = resolve("tenants");

export interface Tenant {
  slug: string;
  dir: string;
  brand: Brand;
  /** `company` or `channel` — from brand.yaml (default: company). */
  kind: "company" | "channel";
  /** Offerings; empty when services.yaml is absent (channel tenants). */
  services: Service[];
  caseStudies: CaseStudy[];
  seoAeo: SeoAeo;
  /** Source policy from sources.yaml; empty policy when absent. */
  sources: SourcePolicy;
  /** Standing topics from topics.yaml; empty when absent. */
  topics: StandingTopic[];
  /** channel.yaml for `kind: channel` tenants; null for companies. */
  channel: ChannelConfig | null;
  /** What this workspace makes, from work.yaml; a plain default when absent. */
  lines: WorkLine[];
  /** Where client stories are posted, from platforms.yaml; empty when absent. */
  platforms: Platform[];
}

const defaultLine = (kind: Tenant["kind"]): WorkLine => ({
  id: kind === "channel" ? "books" : "posts",
  name: kind === "channel" ? "Books" : "Posts",
  promise: kind === "channel" ? "Books on their way to a recording." : "Posts on their way out.",
  holds: kind === "channel" ? "books" : "posts",
  state: "active",
  delivers: [],
  rules: [],
});

const cache = new Map<string, Tenant>();

function loadYaml<T>(path: string): unknown {
  if (!existsSync(path)) {
    throw new Error(`Missing tenant config file: ${path}`);
  }
  return parse(readFileSync(path, "utf8"));
}

/** Optional file: absent → `undefined` (never throws). */
function loadYamlOptional(path: string): unknown {
  if (!existsSync(path)) return undefined;
  return parse(readFileSync(path, "utf8"));
}

/** Load + validate one tenant folder. Throws with readable zod errors. */
export function loadTenant(slug: string): Tenant {
  const cached = cache.get(slug);
  if (cached) return cached;

  const dir = join(TENANTS_DIR, slug);
  if (!existsSync(dir)) {
    throw new Error(`Unknown tenant "${slug}" (no folder at ${dir})`);
  }

  const raw = {
    brand: loadYaml(join(dir, "brand.yaml")),
    services: loadYamlOptional(join(dir, "services.yaml")),
    caseStudies: loadYamlOptional(join(dir, "case-studies.yaml")),
    seoAeo: loadYaml(join(dir, "seo-aeo.yaml")),
    sources: loadYamlOptional(join(dir, "sources.yaml")),
    topics: loadYamlOptional(join(dir, "topics.yaml")),
    channel: loadYamlOptional(join(dir, "channel.yaml")),
    work: loadYamlOptional(join(dir, "work.yaml")),
    platforms: loadYamlOptional(join(dir, "platforms.yaml")),
  };

  const result = tenantSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid tenant config for "${slug}":\n${issues}`);
  }
  const parsed: TenantBundle = result.data;

  if (parsed.brand.slug !== slug) {
    throw new Error(
      `Tenant folder "${slug}" does not match brand.yaml slug "${parsed.brand.slug}"`
    );
  }
  if (parsed.brand.kind === "channel" && !parsed.channel) {
    throw new Error(
      `Tenant "${slug}" is kind: channel but has no channel.yaml`
    );
  }

  const tenant: Tenant = {
    slug,
    dir,
    brand: parsed.brand,
    kind: parsed.brand.kind,
    services: parsed.services?.services ?? [],
    caseStudies: parsed.caseStudies?.caseStudies ?? [],
    seoAeo: parsed.seoAeo,
    sources: parsed.sources ?? { tiers: [], trusted: [], blocked: [], freshness: { maxAgeDays: 730 } },
    topics: parsed.topics?.topics ?? [],
    channel: parsed.brand.kind === "channel" ? parsed.channel ?? null : null,
    lines: parsed.work?.lines ?? [defaultLine(parsed.brand.kind)],
    platforms: parsed.platforms?.platforms ?? [],
  };
  cache.set(slug, tenant);
  return tenant;
}

/** All available tenant slugs. */
export function listTenants(): string[] {
  if (!existsSync(TENANTS_DIR)) return [];
  return readdirSync(TENANTS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .filter((name) => existsSync(join(TENANTS_DIR, name, "brand.yaml")));
}

/**
 * Default tenant — used by free-text prompts. Prefers a `company` tenant so
 * adding a channel workspace never changes which brand the bot answers as.
 */
export function defaultTenantSlug(): string {
  const all = listTenants();
  const first = all[0];
  if (!first) throw new Error("No tenants configured under tenants/");
  const company = all.find((slug) => {
    try {
      return loadTenant(slug).kind === "company";
    } catch {
      return false;
    }
  });
  return company ?? first;
}
