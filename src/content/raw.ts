import { z } from "zod";

export const CHANNELS = ["linkedin", "facebook", "x", "threads"] as const;
export type Channel = (typeof CHANNELS)[number];

export const CHAR_LIMITS: Record<Channel, number> = {
  linkedin: 3000,
  facebook: 2000, // practical feed limit for readability
  x: 280,
  threads: 500,
};

/** Raw LLM output shape for a content package (pre-scoring). */
export const contentPackageSchema = z.object({
  serviceSlug: z.string(),
  channelVariants: z.array(
    z.object({
      channel: z.enum(CHANNELS),
      caption: z.string(),
    })
  ),
  shortFormScript: z.string(),
  webSnippet: z.object({
    title: z.string(),
    metaDescription: z.string(),
    headings: z.array(z.string()),
    body: z.string(),
  }),
  answerBlock: z.object({
    question: z.string(),
    answer: z.string(),
  }),
  targetCommunities: z.array(
    z.object({
      name: z.string(),
      platform: z.string(),
      url: z.string().optional(),
      why: z.string(),
    })
  ),
});

export type RawContent = z.infer<typeof contentPackageSchema>;
