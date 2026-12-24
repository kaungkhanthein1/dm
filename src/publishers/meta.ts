import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { env } from "../config.js";
import type { PublishAssets, PublishResult, PublisherAdapter } from "./types.js";

/**
 * MetaPublisher — Facebook Pages photo post via the Graph API.
 *
 * Requires META_PAGE_ID + META_ACCESS_TOKEN (long-lived Page token with
 * pages_manage_posts / pages_read_user_content / pages_read_engagement).
 * Publishes the `facebook` channel variant with a single branded PNG
 * (hero card when present, else the first render).
 *
 * Base URL is env-overridable so offline tests can target a mock server.
 */
export class MetaPublisher implements PublisherAdapter {
  readonly name = "meta";
  readonly channels = ["facebook"];

  static isConfigured(): boolean {
    return Boolean(env.META_PAGE_ID && env.META_ACCESS_TOKEN);
  }

  async publish(assets: PublishAssets): Promise<PublishResult> {
    const caption = assets.pkg.channels.find((c) => c.channel === "facebook");
    if (!caption) {
      return { ok: false, adapter: this.name, detail: "no facebook caption in package" };
    }
    const image = pickPrimaryImage(assets.imagePaths);
    if (!image) {
      return { ok: false, adapter: this.name, detail: "no rendered PNGs to attach" };
    }

    const base = env.META_GRAPH_BASE_URL.replace(/\/+$/, "");
    const photoUrl = `${base}/${env.META_PAGE_ID}/photos`;

    try {
      const form = new FormData();
      const bytes = await readFile(image);
      form.append(
        "source",
        new Blob([new Uint8Array(bytes)], { type: "image/png" }),
        basename(image)
      );
      form.append("message", caption.caption);
      form.append("access_token", env.META_ACCESS_TOKEN);

      const res = await fetch(photoUrl, {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(30_000),
      });
      const data = (await res.json()) as {
        id?: string;
        post_id?: string;
        error?: { message?: string; code?: number };
      };

      if (!res.ok || data.error) {
        return {
          ok: false,
          adapter: this.name,
          detail: `graph error ${data.error?.code ?? res.status}: ${
            data.error?.message ?? "unknown"
          }`,
        };
      }

      // Resolve a clickable permalink (post object first, photo as fallback).
      const target = data.post_id ?? data.id;
      let permalink: string | undefined;
      if (target) {
        // The post is live from here on: a failed lookup only loses the link.
        // Reporting it as a failure would make a retry post it twice.
        try {
          const permRes = await fetch(
            `${base}/${target}?fields=permalink_url&access_token=${encodeURIComponent(
              env.META_ACCESS_TOKEN
            )}`,
            { signal: AbortSignal.timeout(15_000) }
          );
          const perm = (await permRes.json()) as { permalink_url?: string };
          permalink = perm.permalink_url;
        } catch {
          /* permalink stays unset and is reported as unavailable */
        }
      }

      return {
        ok: true,
        adapter: this.name,
        externalId: data.post_id ?? data.id,
        channels: ["facebook"],
        detail: permalink
          ? `published → ${permalink}`
          : `published (post ${data.post_id ?? data.id}, permalink unavailable)`,
      };
    } catch (err) {
      return {
        ok: false,
        adapter: this.name,
        detail: `graph request failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}

/** Hero card first (square feed-friendly), else first render in order. */
export function pickPrimaryImage(paths: string[]): string | undefined {
  return paths.find((p) => p.includes("hero")) ?? paths[0];
}
