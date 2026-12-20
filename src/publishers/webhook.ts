import { env } from "../config.js";
import type { PublishAssets, PublishResult, PublisherAdapter } from "./types.js";
import { deriveHashtags } from "./dry-run.js";

/**
 * WebhookPublisher — POSTs the publish bundle to Make / n8n / Zapier
 * (or any HTTP endpoint) which then drives the real channel APIs.
 * Configure PUBLISHER=webhook + PUBLISHER_WEBHOOK_URL.
 */
export class WebhookPublisher implements PublisherAdapter {
  readonly name = "webhook";
  readonly channels = ["linkedin", "facebook", "x", "threads"];

  async publish(assets: PublishAssets): Promise<PublishResult> {
    if (!env.PUBLISHER_WEBHOOK_URL) {
      return {
        ok: false,
        adapter: this.name,
        detail: "PUBLISHER_WEBHOOK_URL is not set",
      };
    }

    const { job, tenant, pkg, imagePaths } = assets;
    const payload = {
      event: "dm-agent.publish",
      jobId: job.id,
      tenant: tenant.slug,
      service: pkg.serviceSlug,
      hashtags: deriveHashtags(assets),
      images: imagePaths, // host paths; your workflow can fetch/upload them
      captions: pkg.channels.map((c) => ({
        channel: c.channel,
        text: c.caption,
        withinLimit: c.withinLimit,
      })),
      shortFormScript: pkg.shortFormScript,
      scores: pkg.scores,
      jsonLd: pkg.jsonLd,
    };

    try {
      const res = await fetch(env.PUBLISHER_WEBHOOK_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        return {
          ok: false,
          adapter: this.name,
          detail: `webhook responded ${res.status}: ${(await res.text()).slice(0, 200)}`,
        };
      }
      return {
        ok: true,
        adapter: this.name,
        externalId: res.headers.get("x-request-id") ?? undefined,
        detail: `bundle posted to ${redact(env.PUBLISHER_WEBHOOK_URL)} (${res.status})`,
      };
    } catch (err) {
      return {
        ok: false,
        adapter: this.name,
        detail: `webhook failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}

function redact(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname}`;
  } catch {
    return url;
  }
}
