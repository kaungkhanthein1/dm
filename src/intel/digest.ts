import type { Intelligence } from "./config.js";

/**
 * The daily market digest is not a new pipeline: it is a normal research
 * job, queued on the existing scheduler so it lands in the job table, gets
 * grounded by live search, and is delivered by the same Telegram handlers
 * as a manually requested brief. Tier A only decides *when* it runs.
 */
export function digestPrompt(cfg: Intelligence): string {
  return cfg.digest.topic.trim();
}

export function digestEnabled(cfg: Intelligence): boolean {
  return cfg.digest.enabled && cfg.digest.topic.trim().length >= 10;
}
