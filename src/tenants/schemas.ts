import { z } from "zod";

/** brand.yaml — identity, voice, and visual tokens. */
export const brandSchema = z.object({
  slug: z.string().min(1),
  name: z.string().min(1),
  /** Workspace kind: a company brand or a content channel (default: company). */
  kind: z.enum(["company", "channel"]).default("company"),
  tagline: z.string().min(1),
  description: z.string().min(1),
  voice: z.object({
    tone: z.array(z.string()).min(1),
    do: z.array(z.string()).default([]),
    dont: z.array(z.string()).default([]),
  }),
  links: z.record(z.string().url()).default({}),
  visual: z.object({
    colors: z.object({
      bg: z.string().regex(/^#[0-9a-fA-F]{6}$/),
      surface: z.string().regex(/^#[0-9a-fA-F]{6}$/),
      primary: z.string().regex(/^#[0-9a-fA-F]{6}$/),
      text: z.string().regex(/^#[0-9a-fA-F]{6}$/),
      muted: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    }),
    radius: z.string().default("16px"),
    font: z.string().default("Inter, sans-serif"),
  }),
});
export type Brand = z.infer<typeof brandSchema>;

/** services.yaml */
export const serviceSchema = z.object({
  slug: z.string().min(1),
  name: z.string().min(1),
  description: z.string().min(1),
  painPoints: z.array(z.string()).default([]),
  deliverables: z.array(z.string()).default([]),
  techStack: z.array(z.string()).default([]),
  keywordClusters: z.array(z.string()).default([]),
});
export type Service = z.infer<typeof serviceSchema>;
/**
 * services.yaml — a company's offerings. Optional: a channel tenant has no
 * offerings, and an absent file simply means `[]` (callers must handle it).
 */
export const servicesSchema = z.object({
  services: z.array(serviceSchema).default([]),
});

/** case-studies.yaml — GEO verifiable proof. Optional (see services.yaml). */
export const caseStudySchema = z.object({
  slug: z.string().min(1),
  client: z.string().min(1),
  summary: z.string().min(1),
  metrics: z.array(z.string()).default([]),
  tech: z.array(z.string()).default([]),
  url: z.string().url().optional(),
});
export type CaseStudy = z.infer<typeof caseStudySchema>;
export const caseStudiesSchema = z.object({
  caseStudies: z.array(caseStudySchema).default([]),
});

/** seo-aeo.yaml */
export const buyerQuestionSchema = z.object({
  question: z.string().min(1),
  answer: z.string().min(1),
  intent: z.enum(["informational", "commercial", "transactional", "navigational"]),
});

export const seoAeoSchema = z.object({
  primaryKeywords: z.array(z.string()).default([]),
  keywordClusters: z.record(z.array(z.string())).default({}),
  buyerQuestions: z.array(buyerQuestionSchema).default([]),
  entities: z
    .object({
      organizationType: z.string().default("Organization"),
      location: z.string().default(""),
      sameAs: z.array(z.string().url()).default([]),
    })
    .default({ organizationType: "Organization", location: "", sameAs: [] }),
  geo: z
    .object({
      claimableFacts: z.array(z.string()).default([]),
      proofSources: z.array(z.string()).default([]),
    })
    .default({ claimableFacts: [], proofSources: [] }),
});
export type SeoAeo = z.infer<typeof seoAeoSchema>;

/** sources.yaml — where this tenant's research may draw from. */
export const sourceTierSchema = z.object({
  /** e.g. "primary" (first-party/official), "secondary" (reputable). */
  name: z.string().min(1),
  domains: z.array(z.string().min(1)).default([]),
});
export type SourceTier = z.infer<typeof sourceTierSchema>;

export const sourcesSchema = z.object({
  /** Ordered authority tiers; lower index = higher authority. */
  tiers: z.array(sourceTierSchema).default([]),
  /** Domains always allowed regardless of tier. */
  trusted: z.array(z.string().min(1)).default([]),
  /** Domains never used as evidence. */
  blocked: z.array(z.string().min(1)).default([]),
  freshness: z
    .object({
      /** Sources older than this are downranked/flagged. */
      maxAgeDays: z.number().int().positive().default(730),
    })
    .default({ maxAgeDays: 730 }),
});
export type SourcePolicy = z.infer<typeof sourcesSchema>;

/** topics.yaml — standing topics the scheduler refreshes (Phase 6). */
export const standingTopicSchema = z.object({
  topic: z.string().min(1),
  cadence: z.enum(["daily", "weekly", "monthly"]),
  /** Which job kind this topic produces. */
  kind: z.enum(["research", "dossier", "scout"]),
});
export type StandingTopic = z.infer<typeof standingTopicSchema>;

export const topicsSchema = z.object({
  topics: z.array(standingTopicSchema).default([]),
});

/** channel.yaml — editorial config for a `kind: channel` workspace. */
export const channelSchema = z.object({
  /** Language the workspace produces in. */
  language: z.enum(["my", "en"]).default("my"),
  audience: z.string().min(1),
  /**
   * Operator-supplied Burmese-script search queries (Phase B). Topic text is
   * usually English, so a `my` workspace appends these to reach sources in
   * its own language — search quality for Burmese was 0/36 without them.
   */
  searchQueries: z.array(z.string().min(1)).max(6).default([]),
  taste: z
    .object({
      want: z.array(z.string()).default([]),
      avoid: z.array(z.string()).default([]),
    })
    .default({ want: [], avoid: [] }),
  rights: z
    .object({
      /** verifiedAt older than this → status reverts to `unknown` (Phase 4). */
      staleAfterDays: z.number().int().positive().default(365),
      /** Conservative default for a book with no evidence yet. */
      defaultStatus: z
        .enum(["public_domain", "in_copyright", "unknown"])
        .default("unknown"),
    })
    .default({ staleAfterDays: 365, defaultStatus: "unknown" }),
});
export type ChannelConfig = z.infer<typeof channelSchema>;

/** work.yaml: the product lines a workspace makes, in the order Work shows them. */
export const workLineSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().min(1),
  /** One sentence: what the audience gets. */
  promise: z.string().min(1),
  /** Which stored work fills the line. */
  holds: z.enum(["books", "posts", "packs"]),
  state: z.enum(["active", "paused"]).default("active"),
  delivers: z.array(z.string().min(1)).default([]),
  rules: z.array(z.string().min(1)).default([]),
});
export type WorkLine = z.infer<typeof workLineSchema>;

/** platforms.yaml: where a company's client stories are posted, one post each. */
export const platformSchema = z.strictObject({
  id: z.string().regex(/^[a-z]+$/).refine((x) => !["answers", "website", "offer", "demo"].includes(x), "this name is taken by a page"),
  name: z.string().min(1),
  feel: z.string().min(1),
  look: z.enum(["clean", "fun", "settled", "plain"]),
  size: z.tuple([z.number().int().min(300).max(2000), z.number().int().min(300).max(2000)]),
  open: z.string().url().startsWith("https://"),
  rules: z.array(z.string().min(1)).default([]),
  steps: z.array(z.string().min(1)).default([]),
});
export type Platform = z.infer<typeof platformSchema>;
export const platformsSchema = z.object({
  platforms: z.array(platformSchema).refine((l) => new Set(l.map((x) => x.id)).size === l.length, "two platforms share an id"),
});

export const workSchema = z.object({
  lines: z
    .array(workLineSchema)
    .min(1)
    .refine((l) => new Set(l.map((x) => x.id)).size === l.length, "two lines share an id"),
});

/** Aggregate tenant bundle. */
export const tenantSchema = z.object({
  brand: brandSchema,
  services: servicesSchema.optional(),
  caseStudies: caseStudiesSchema.optional(),
  seoAeo: seoAeoSchema,
  sources: sourcesSchema.optional(),
  topics: topicsSchema.optional(),
  channel: channelSchema.optional(),
  work: workSchema.optional(),
  platforms: platformsSchema.optional(),
});
export type TenantBundle = z.infer<typeof tenantSchema>;
