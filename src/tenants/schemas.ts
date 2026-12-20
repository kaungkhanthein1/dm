import { z } from "zod";

/** brand.yaml — identity, voice, and visual tokens. */
export const brandSchema = z.object({
  slug: z.string().min(1),
  name: z.string().min(1),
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
export const servicesSchema = z.object({
  services: z.array(serviceSchema).min(1),
});

/** case-studies.yaml — GEO verifiable proof. */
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
  caseStudies: z.array(caseStudySchema).min(1),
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
  entities: z.object({
    organizationType: z.string().default("Organization"),
    location: z.string().default(""),
    sameAs: z.array(z.string().url()).default([]),
  }),
  geo: z.object({
    claimableFacts: z.array(z.string()).default([]),
    proofSources: z.array(z.string()).default([]),
  }),
});
export type SeoAeo = z.infer<typeof seoAeoSchema>;

/** Aggregate tenant bundle. */
export const tenantSchema = z.object({
  brand: brandSchema,
  services: servicesSchema,
  caseStudies: caseStudiesSchema,
  seoAeo: seoAeoSchema,
});
export type TenantBundle = z.infer<typeof tenantSchema>;
