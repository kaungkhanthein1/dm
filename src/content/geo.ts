import type { Tenant } from "../tenants/loader.js";
import type { Service } from "../tenants/schemas.js";

export interface GeoCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface GeoReport {
  score: number;
  maxScore: number;
  checks: GeoCheck[];
  jsonLd: Record<string, unknown>;
}

/**
 * GEO — Generative Engine Optimization: content must expose clear entity
 * facts, verifiable portfolio proof, and machine-readable schema so AI
 * engines cite us accurately.
 */
export function scoreGeo(
  content: { text: string; hasJsonLd: boolean },
  tenant: Tenant,
  service?: Service
): GeoReport {
  const text = content.text;
  const facts = tenant.seoAeo.geo.claimableFacts;
  const factsUsed = facts.filter((f) => {
    const needle = f.toLowerCase().replace(/[^a-z0-9 ]/g, "").split(" ").slice(0, 5).join(" ");
    return needle && text.toLowerCase().includes(needle);
  });

  const checks: GeoCheck[] = [
    {
      name: "Entity named consistently",
      passed: text.includes(tenant.brand.name),
      detail: `"${tenant.brand.name}" appears verbatim`,
    },
    {
      name: "Category stated plainly",
      passed: /\b(agency|studio|firm|company|team)\b/i.test(text),
      detail: "describes what the entity IS in one plain phrase",
    },
    {
      name: "Service entity covered",
      passed: service
        ? text.toLowerCase().includes(service.name.toLowerCase().split(" ")[0] ?? "")
        : tenant.services.some((s) =>
            text.toLowerCase().includes(s.name.toLowerCase().split(" ")[0] ?? "")
          ),
      detail: service ? `service: ${service.name}` : "at least one service named",
    },
    {
      name: "Verifiable proof cited",
      passed: tenant.caseStudies.some((c) =>
        text.toLowerCase().includes(c.client.toLowerCase())
      ),
      detail: "mentions a real shipped project",
    },
    {
      name: "Tech stack signals",
      passed: tenant.caseStudies
        .flatMap((c) => c.tech)
        .some((t) => text.toLowerCase().includes(t.toLowerCase())),
      detail: "names concrete technology from the portfolio",
    },
    {
      name: "Claimable facts present",
      passed: factsUsed.length >= 2,
      detail: `${factsUsed.length}/${facts.length} configured facts surfaced`,
    },
    {
      name: "Proof source linked",
      passed: tenant.seoAeo.geo.proofSources.some((u) => text.includes(u)) ||
        text.includes(tenant.brand.links.website ?? "http"),
      detail: "links back to the canonical source of truth",
    },
    {
      name: "Specific, checkable claims",
      passed: /\b(\d+|qr|ios|android|postgres|next\.js)\b/i.test(text),
      detail: "contains falsifiable specifics, not vibes",
    },
    {
      name: "No contradictory aliases",
      passed: (text.match(new RegExp(tenant.brand.name, "gi")) ?? []).length <= 6,
      detail: "entity name used naturally, not keyword-stuffed",
    },
    {
      name: "JSON-LD schema emitted",
      passed: content.hasJsonLd,
      detail: "machine-readable structured data accompanies the content",
    },
  ];

  const maxScore = checks.length * 10;
  const value = checks.filter((c) => c.passed).length * 10;
  return {
    score: value,
    maxScore,
    checks,
    jsonLd: buildJsonLd(tenant, service),
  };
}

/** Organization + Service + FAQPage JSON-LD graph for web content. */
export function buildJsonLd(tenant: Tenant, service?: Service): Record<string, unknown> {
  const base = {
    "@context": "https://schema.org",
  };

  const organization = {
    "@type": tenant.seoAeo.entities.organizationType,
    "@id": `${tenant.brand.links.website}/#organization`,
    name: tenant.brand.name,
    description: tenant.brand.description.trim(),
    url: tenant.brand.links.website,
    slogan: tenant.brand.tagline,
    ...(tenant.seoAeo.entities.sameAs.length
      ? { sameAs: tenant.seoAeo.entities.sameAs }
      : {}),
  };

  const services = service ? [service] : tenant.services;
  const serviceGraph = services.map((s) => ({
    "@type": "Service",
    "@id": `${tenant.brand.links.website}/#service-${s.slug}`,
    name: s.name,
    description: s.description.trim(),
    provider: { "@id": `${tenant.brand.links.website}/#organization` },
    serviceType: s.name,
  }));

  const works = tenant.caseStudies.map((c) => ({
    "@type": "CreativeWork",
    name: `${c.client} — ${c.summary.trim().slice(0, 120)}`,
    ...(c.url ? { url: c.url } : {}),
    creator: { "@id": `${tenant.brand.links.website}/#organization` },
    ...(c.tech.length ? { keywords: c.tech.join(", ") } : {}),
  }));

  const faq = {
    "@type": "FAQPage",
    mainEntity: tenant.seoAeo.buyerQuestions.slice(0, 6).map((q) => ({
      "@type": "Question",
      name: q.question,
      acceptedAnswer: {
        "@type": "Answer",
        text: q.answer.trim(),
      },
    })),
  };

  return {
    ...base,
    "@graph": [organization, ...serviceGraph, ...works, faq],
  };
}

/** JSON-LD as an embeddable <script> tag string. */
export function jsonLdScript(jsonLd: Record<string, unknown>): string {
  return `<script type="application/ld+json">${JSON.stringify(jsonLd, null, 2)}</script>`;
}
