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
 * The adapters the current env allows, in run order:
 *
 * 1. **DryRunPublisher, always first**: the local bundle under
 *    `output/published/` is the durable record even when a live channel fails.
 * 2. **WebhookPublisher** when `PUBLISHER=webhook` and a URL is set.
 * 3. **MetaPublisher** / 4. **LinkedInPublisher** when their tokens are set
 *    AND `PUBLISHER` is `webhook` or `live`.
 *
 * `PUBLISHER=dryrun` is the kill switch: it returns only the dry run, no
 * matter which tokens are present.
 */
function enabledAdapters(): PublisherAdapter[] {
  const adapters: PublisherAdapter[] = [new DryRunPublisher()];
  if (env.PUBLISHER === "dryrun") return adapters;
  if (env.PUBLISHER === "webhook" && env.PUBLISHER_WEBHOOK_URL) {
    adapters.push(new WebhookPublisher());
  }
  if (MetaPublisher.isConfigured()) adapters.push(new MetaPublisher());
  if (LinkedInPublisher.isConfigured()) adapters.push(new LinkedInPublisher());
  return adapters;
}

export interface PublishHooks {
  /** Adapters that already succeeded for this job, never run twice. */
  skip?: ReadonlySet<string>;
  onStart?: (adapter: string) => void;
  onResult?: (result: PublishResult) => void;
}

/**
 * Runs every enabled adapter in order. `ok` is true when all that ran
 * succeeded; each result carries that adapter's verdict for the Telegram
 * confirmation and the publications table. A throwing adapter is a failed
 * result, so it can neither block the others nor strand the job.
 */
export async function publishAssets(
  assets: PublishAssets,
  hooks: PublishHooks = {}
): Promise<PublishOutcome> {
  const results: PublishResult[] = [];
  for (const adapter of enabledAdapters()) {
    if (hooks.skip?.has(adapter.name)) continue;
    hooks.onStart?.(adapter.name);
    let result: PublishResult;
    try {
      result = await adapter.publish(assets);
    } catch (err) {
      result = {
        ok: false,
        adapter: adapter.name,
        detail: `${adapter.name} threw: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    hooks.onResult?.(result);
    results.push(result);
  }
  return { results, ok: results.every((r) => r.ok) };
}

/** Names of the adapters that would run with the current env. */
export function activeAdapters(): string[] {
  return enabledAdapters().map((a) => a.name);
}
