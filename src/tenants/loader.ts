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
} from "./schemas.js";

const TENANTS_DIR = resolve("tenants");

export interface Tenant {
  slug: string;
  dir: string;
  brand: Brand;
  services: Service[];
  caseStudies: CaseStudy[];
  seoAeo: SeoAeo;
}

const cache = new Map<string, Tenant>();

function loadYaml<T>(path: string): unknown {
  if (!existsSync(path)) {
    throw new Error(`Missing tenant config file: ${path}`);
  }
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
    services: loadYaml(join(dir, "services.yaml")),
    caseStudies: loadYaml(join(dir, "case-studies.yaml")),
    seoAeo: loadYaml(join(dir, "seo-aeo.yaml")),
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

  const tenant: Tenant = {
    slug,
    dir,
    brand: parsed.brand,
    services: parsed.services.services,
    caseStudies: parsed.caseStudies.caseStudies,
    seoAeo: parsed.seoAeo,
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

/** Default tenant (first available) — used by free-text prompts. */
export function defaultTenantSlug(): string {
  const all = listTenants();
  const first = all[0];
  if (!first) throw new Error("No tenants configured under tenants/");
  return first;
}
