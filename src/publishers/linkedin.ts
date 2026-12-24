import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { env } from "../config.js";
import type { PublishAssets, PublishResult, PublisherAdapter } from "./types.js";
import { pickPrimaryImage } from "./meta.js";

const LINKEDIN_VERSION = "202506";

/**
 * LinkedInPublisher — organization post via the LinkedIn REST API.
 *
 * Requires LINKEDIN_ORGANIZATION_ID + LINKEDIN_ACCESS_TOKEN (OAuth with
 * w_organization_social + r_organization_social).
 *
 * Flow: register media upload → PUT binary → create post with the asset.
 * If media upload/attach fails, falls back to a text-only post (still
 * reports honestly in `detail`) so copy never gets stuck on upload issues.
 * Base URL is env-overridable for offline mock testing.
 */
export class LinkedInPublisher implements PublisherAdapter {
  readonly name = "linkedin";
  readonly channels = ["linkedin"];

  static isConfigured(): boolean {
    return Boolean(env.LINKEDIN_ORGANIZATION_ID && env.LINKEDIN_ACCESS_TOKEN);
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      authorization: `Bearer ${env.LINKEDIN_ACCESS_TOKEN}`,
      "linkedin-version": LINKEDIN_VERSION,
      "x-restli-protocol-version": "2.0.0",
      ...extra,
    };
  }

  async publish(assets: PublishAssets): Promise<PublishResult> {
    const caption = assets.pkg.channels.find((c) => c.channel === "linkedin");
    if (!caption) {
      return { ok: false, adapter: this.name, detail: "no linkedin caption in package" };
    }
    const base = env.LINKEDIN_API_BASE.replace(/\/+$/, "");
    const owner = `urn:li:organization:${env.LINKEDIN_ORGANIZATION_ID}`;

    // ── 1. media (best effort) ────────────────────────────────────────
    let mediaNote = "text-only";
    let asset: string | undefined;
    const image = pickPrimaryImage(assets.imagePaths);
    if (image) {
      try {
        asset = await this.uploadImage(base, image);
        mediaNote = asset ? "image attached" : "text-only (upload gave no asset)";
      } catch (err) {
        mediaNote = `text-only (media failed: ${err instanceof Error ? err.message : String(err)})`;
      }
    }

    // ── 2. create post ────────────────────────────────────────────────
    try {
      const body: Record<string, unknown> = {
        author: owner,
        commentary: caption.caption,
        visibility: "PUBLIC",
        distribution: {
          feedDistribution: "ENABLED",
          targetEntities: [],
          thirdPartyDistributionChannels: [],
        },
        lifecycleState: "PUBLISHED",
        isReshareDisabledByAuthor: false,
      };
      if (asset) {
        body.content = { media: { id: asset, status: "READY" } };
      }

      const res = await fetch(`${base}/rest/posts`, {
        method: "POST",
        headers: this.headers({ "content-type": "application/json" }),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
      // A created post answers 201 with its URN in the x-restli-id header and
      // may send no body at all, so the body must never decide success.
      const data = (await res.json().catch(() => ({}))) as {
        id?: string;
        status?: number;
        message?: string;
        serviceErrorCode?: number;
        detail?: string;
      };

      if (!res.ok) {
        const msg = data.message ?? data.detail ?? `HTTP ${res.status}`;
        return {
          ok: false,
          adapter: this.name,
          detail: `linkedin error ${data.serviceErrorCode ?? res.status}: ${msg}`,
        };
      }

      const postId = res.headers.get("x-restli-id") ?? data.id;
      const link = postId
        ? `https://www.linkedin.com/feed/update/${postId}`
        : "published (post id unavailable)";
      return {
        ok: true,
        adapter: this.name,
        externalId: postId,
        channels: ["linkedin"],
        detail: `${mediaNote} → ${link}`,
      };
    } catch (err) {
      return {
        ok: false,
        adapter: this.name,
        detail: `linkedin request failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  /** registerUpload → PUT binary → returns the asset URN. */
  private async uploadImage(base: string, image: string): Promise<string | undefined> {
    const owner = `urn:li:organization:${env.LINKEDIN_ORGANIZATION_ID}`;

    const regRes = await fetch(`${base}/v2/assets?action=registerUpload`, {
      method: "POST",
      headers: this.headers({ "content-type": "application/json" }),
      body: JSON.stringify({
        registerUploadRequest: {
          owner,
          serviceProviders: ["STORAGE_UPLOAD"],
        },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const reg = (await regRes.json()) as {
      value?: {
        asset?: string;
        uploadMechanisms?: Array<{ uploadUrl?: string }>;
      };
      errorCode?: number;
      message?: string;
    };
    if (!regRes.ok || !reg.value?.asset) {
      throw new Error(reg.message ?? `registerUpload ${regRes.status}`);
    }

    const uploadUrl = reg.value.uploadMechanisms?.[0]?.uploadUrl;
    if (uploadUrl) {
      const bytes = await readFile(image);
      const putRes = await fetch(uploadUrl, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${env.LINKEDIN_ACCESS_TOKEN}`,
          "content-type": "image/png",
          "x-restli-protocol-version": "2.0.0",
        },
        body: new Uint8Array(bytes),
        signal: AbortSignal.timeout(30_000),
      });
      if (!putRes.ok) {
        throw new Error(`binary upload ${putRes.status} (${basename(image)})`);
      }
    }
    return reg.value.asset;
  }
}
