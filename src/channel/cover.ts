import type { Slide } from "../render/design.js";
import { renderSlides } from "../render/renderer.js";
import { fontFaceCss } from "../render/fonts.js";
import type { EpisodePlan } from "./episode.js";
import type { Tenant } from "../tenants/loader.js";

/**
 * Channel covers/thumbnails — rendered through the existing HTML→PNG
 * pipeline (zero network requests, bundled fonts only, browser closed by
 * the renderer's `finally`).
 *
 * Two sizes per episode plan:
 *  - `cover.png`    1000×1500 (portrait audiobook cover)
 *  - `thumb.png`    1080×1080 (square thumbnail for feeds)
 */

const COVER_W = 1000;
const COVER_H = 1500;
const THUMB = 1080;

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function coverCss(tenant: Tenant): string {
  const c = tenant.brand.visual.colors;
  // Channel covers are always bilingual — always embed the Myanmar face.
  const family = `${tenant.brand.visual.font}, Noto Sans Myanmar, sans-serif`;
  return `${fontFaceCss(family)}
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: ${family}; background: ${c.bg}; color: ${c.text}; }
  .kicker { color: ${c.primary}; letter-spacing: 6px; text-transform: uppercase; font-weight: 700; }
  h1 { color: ${c.primary}; font-weight: 800; line-height: 1.18; }
  .en { color: ${c.muted}; }
  .author { font-weight: 600; }
  .footer { color: ${c.muted}; border-top: 2px solid ${c.surface}; }
  .badge { background: ${c.primary}; color: ${c.bg}; font-weight: 700; border-radius: 999px; }`;
}

function badgeText(plan: EpisodePlan): string {
  return plan.mode === "full-reading" ? "FULL READING" : "COMMENTARY";
}

/** Portrait cover slide (1000×1500). */
export function coverSlide(tenant: Tenant, plan: EpisodePlan): Slide {
  const c = tenant.brand.visual.colors;
  const html = `<!doctype html>
<html lang="${plan.language}">
<head><meta charset="utf-8"><style>
${coverCss(tenant)}
  body { width: ${COVER_W}px; height: ${COVER_H}px; display: flex; flex-direction: column; justify-content: space-between; padding: 80px 70px; }
  .kicker { font-size: 28px; }
  h1 { font-size: 92px; margin-top: 26px; }
  .en { font-size: 40px; margin-top: 26px; line-height: 1.35; }
  .author { font-size: 44px; margin-top: 44px; }
  .footer { display: flex; justify-content: space-between; align-items: center; padding-top: 30px; font-size: 26px; gap: 20px; }
  .badge { font-size: 24px; padding: 12px 26px; }
</style></head>
<body>
  <div class="kicker">${esc(tenant.brand.name)} · audiobook</div>
  <div>
    <h1>${esc(plan.titles.my || plan.book.title)}</h1>
    <div class="en">${esc(plan.titles.en || plan.book.title)}</div>
    <div class="author">${esc(plan.book.author)}</div>
  </div>
  <div class="footer">
    <span class="badge">${badgeText(plan)}</span>
    <span>${plan.episodes.length} episodes · ${plan.language === "my" ? "မြန်မာ" : "English"}</span>
  </div>
</body>
</html>`;
  return { key: "cover", variant: "hero", width: COVER_W, height: COVER_H, html };
}

/** Square thumbnail slide (1080×1080). */
export function thumbSlide(tenant: Tenant, plan: EpisodePlan): Slide {
  const html = `<!doctype html>
<html lang="${plan.language}">
<head><meta charset="utf-8"><style>
${coverCss(tenant)}
  body { width: ${THUMB}px; height: ${THUMB}px; display: flex; flex-direction: column; justify-content: space-between; padding: 70px 64px; }
  .kicker { font-size: 26px; }
  h1 { font-size: 76px; margin-top: 20px; }
  .en { font-size: 34px; margin-top: 20px; line-height: 1.3; }
  .author { font-size: 38px; margin-top: 30px; }
  .footer { display: flex; justify-content: space-between; align-items: center; padding-top: 26px; font-size: 24px; gap: 16px; }
  .badge { font-size: 22px; padding: 10px 22px; }
</style></head>
<body>
  <div class="kicker">${esc(tenant.brand.name)} · audiobook</div>
  <div>
    <h1>${esc(plan.titles.my || plan.book.title)}</h1>
    <div class="en">${esc(plan.titles.en || plan.book.title)}</div>
    <div class="author">${esc(plan.book.author)}</div>
  </div>
  <div class="footer">
    <span class="badge">${badgeText(plan)}</span>
    <span>${plan.episodes.length} eps</span>
  </div>
</body>
</html>`;
  return { key: "thumb", variant: "proof", width: THUMB, height: THUMB, html };
}

/** Render cover + thumbnail to output/<tenant>/<jobId>/. Returns both paths. */
export async function renderCover(
  tenant: Tenant,
  jobId: string,
  plan: EpisodePlan
): Promise<string[]> {
  return renderSlides(tenant, jobId, [coverSlide(tenant, plan), thumbSlide(tenant, plan)]);
}
