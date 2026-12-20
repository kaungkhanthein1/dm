import { mkdirSync, writeFileSync, copyFileSync, existsSync } from "node:fs";
import { resolve, basename } from "node:path";
import type { PublishAssets, PublishResult, PublisherAdapter } from "./types.js";

/**
 * DryRunPublisher — the working Phase 2 adapter.
 * Writes a ready-to-post bundle to output/published/<jobId>/:
 * captions per channel, image copies, hashtags and JSON-LD.
 * Nothing leaves the machine.
 */
export class DryRunPublisher implements PublisherAdapter {
  readonly name = "dryrun";
  readonly channels = ["linkedin", "facebook", "x", "threads"];

  async publish(assets: PublishAssets): Promise<PublishResult> {
    const { job, tenant, pkg, imagePaths } = assets;
    const outDir = resolve(process.env.OUTPUT_DIR ?? "output", "published", job.id);
    mkdirSync(outDir, { recursive: true });

    const hashtags = deriveHashtags(assets);
    const images: string[] = [];
    for (const p of imagePaths) {
      if (!existsSync(p)) continue;
      const dest = resolve(outDir, basename(p));
      copyFileSync(p, dest);
      images.push(dest);
    }

    const bundle = {
      jobId: job.id,
      tenant: tenant.slug,
      service: pkg.serviceSlug,
      status: "ready-to-post",
      generatedAt: new Date().toISOString(),
      hashtags,
      images,
      captions: pkg.channels.map((c) => ({
        channel: c.channel,
        text: c.caption,
        charLimit: c.charLimit,
        withinLimit: c.withinLimit,
      })),
      shortFormScript: pkg.shortFormScript,
      scores: pkg.scores,
      jsonLd: pkg.jsonLd,
    };

    writeFileSync(resolve(outDir, "bundle.json"), JSON.stringify(bundle, null, 2));
    writeFileSync(resolve(outDir, "jsonld.json"), JSON.stringify(pkg.jsonLd, null, 2));
    for (const c of pkg.channels) {
      const tags = hashtags.map((t) => `#${t}`).join(" ");
      writeFileSync(
        resolve(outDir, `post-${c.channel}.txt`),
        `${c.caption}\n\n${tags}\n`
      );
    }
    writeFileSync(
      resolve(outDir, "MANIFEST.txt"),
      [
        `job: ${job.id}`,
        `tenant: ${tenant.slug}`,
        `service: ${pkg.serviceSlug}`,
        `images: ${images.length}`,
        `captions: ${pkg.channels.map((c) => c.channel).join(", ")}`,
        `scores: SEO ${pkg.scores.seo} · AEO ${pkg.scores.aeo} · GEO ${pkg.scores.geo}`,
        `adapter: dryrun (nothing published externally)`,
      ].join("\n") + "\n"
    );

    return {
      ok: true,
      adapter: this.name,
      detail: `bundle written to output/published/${job.id}/ (${images.length} images, ${pkg.channels.length} captions)`,
    };
  }
}

export function deriveHashtags(assets: PublishAssets): string[] {
  const { tenant, pkg } = assets;
  const words = new Set<string>();
  const add = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 3)
      .slice(0, 2)
      .forEach((w) => words.add(w));

  add(tenant.brand.name);
  tenant.seoAeo.primaryKeywords.slice(0, 2).forEach(add);
  pkg.webSnippet.title.split(/\s+/).forEach((w) => add(w));

  return [...words].slice(0, 5);
}
