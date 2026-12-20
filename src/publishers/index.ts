import type { PublishAssets, PublishResult, PublisherAdapter } from "./types.js";
import { DryRunPublisher } from "./dry-run.js";
import { WebhookPublisher } from "./webhook.js";
import { MetaPublisher } from "./meta.js";
import { LinkedInPublisher } from "./linkedin.js";
import { env } from "../config.js";

export type { PublisherAdapter, PublishAssets, PublishResult } from "./types.js";

export interface PublishOutcome {
  results: PublishResult[];
  ok: boolean;
}

/**
 * Publishes through the configured adapters in order:
 *
 * 1. **DryRunPublisher — always runs first** (local bundle under
 *    `output/published/` is the durable record, even when a live channel
 *    fails mid-publish).
 * 2. **WebhookPublisher** — when `PUBLISHER=webhook` and a URL is set.
 * 3. **MetaPublisher** — when `META_PAGE_ID` + `META_ACCESS_TOKEN` are set.
 * 4. **LinkedInPublisher** — when `LINKEDIN_ORGANIZATION_ID` +
 *    `LINKEDIN_ACCESS_TOKEN` are set.
 *
 * `ok` is true when every *configured* adapter succeeded (the dry-run
 * always counts); each result carries the adapter's per-channel verdict
 * for the Telegram confirmation message and the publications table.
 */
export async function publishAssets(
  assets: PublishAssets
): Promise<PublishOutcome> {
  const adapters: PublisherAdapter[] = [new DryRunPublisher()];

  if (env.PUBLISHER === "webhook" && env.PUBLISHER_WEBHOOK_URL) {
    adapters.push(new WebhookPublisher());
  }
  if (MetaPublisher.isConfigured()) adapters.push(new MetaPublisher());
  if (LinkedInPublisher.isConfigured()) adapters.push(new LinkedInPublisher());

  const results: PublishResult[] = [];
  for (const adapter of adapters) {
    results.push(await adapter.publish(assets));
  }

  return { results, ok: results.every((r) => r.ok) };
}

/** Adapters that are live with the current env (for /status display). */
export function activeAdapters(): string[] {
  const active = ["dryrun"];
  if (env.PUBLISHER === "webhook" && env.PUBLISHER_WEBHOOK_URL) active.push("webhook");
  if (MetaPublisher.isConfigured()) active.push("meta");
  if (LinkedInPublisher.isConfigured()) active.push("linkedin");
  return active;
}
