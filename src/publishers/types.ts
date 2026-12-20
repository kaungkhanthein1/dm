import type { Job } from "../db/schema.js";
import type { Tenant } from "../tenants/loader.js";
import type { ContentPackage } from "../content/copywriter.js";

/** Everything a publisher needs to put a post live. */
export interface PublishAssets {
  job: Job;
  tenant: Tenant;
  pkg: ContentPackage;
  /** Absolute PNG paths, already rendered under output/<tenant>/<jobId>/. */
  imagePaths: string[];
}

export interface PublishResult {
  ok: boolean;
  adapter: string;
  externalId?: string;
  channels?: string[];
  detail: string;
}

/**
 * Publisher adapter contract — Phase 3 Meta Graph / LinkedIn adapters
 * implement exactly this, next to dry-run and webhook.
 */
export interface PublisherAdapter {
  readonly name: string;
  readonly channels: string[]; // which channel variants it can handle
  publish(assets: PublishAssets): Promise<PublishResult>;
}
