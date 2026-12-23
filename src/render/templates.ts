import type { Tenant } from "../tenants/loader.js";
import { fontFaceCss } from "./fonts.js";
import {
  escapeHtml,
  type CarouselRole,
  type SlideContent,
} from "./design.js";

/**
 * HTML/CSS slide templates — pure functions of tenant visual tokens.
 * NO external fonts or network requests: system font stack only,
 * so rendering never blocks on font CDNs.
 *
 * Text blocks that can overflow carry `data-scale` (+ `data-scale-min`);
 * `renderer.ts` shrinks the largest of them until the card fits, so long
 * copy can never spill out of a card.
 */

function baseStyles(tenant: Tenant): string {
  const c = tenant.brand.visual.colors;
  return `${fontFaceCss(tenant.brand.visual.font)}
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html, body { width: 100%; height: 100%; }
    body {
      font-family: ${tenant.brand.visual.font.replace(/;/g, ",")}, -apple-system,
        BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
      background: ${c.bg};
      color: ${c.text};
      -webkit-font-smoothing: antialiased;
      text-rendering: optimizeLegibility;
      overflow: hidden;
      position: relative;
    }
    /* subtle technical grid */
    .grid {
      position: absolute; inset: 0;
      background-image:
        linear-gradient(rgba(255,255,255,0.035) 1px, transparent 1px),
        linear-gradient(90deg, rgba(255,255,255,0.035) 1px, transparent 1px);
      background-size: 60px 60px;
      mask-image: radial-gradient(ellipse 90% 80% at 50% 30%, #000 40%, transparent 100%);
    }
    /* mint glow */
    .glow {
      position: absolute; width: 700px; height: 700px; border-radius: 50%;
      background: radial-gradient(circle, ${c.primary}26 0%, transparent 65%);
      top: -220px; right: -180px; filter: blur(20px);
    }
    .glow.bottom { top: auto; right: auto; bottom: -280px; left: -220px; opacity: .7; }
    .card {
      position: relative; z-index: 2;
      background: ${c.surface}e6;
      border: 1px solid rgba(255,255,255,0.09);
      border-radius: ${tenant.brand.visual.radius};
      backdrop-filter: blur(12px);
      box-shadow: 0 30px 80px rgba(0,0,0,0.45);
    }
    .brandbar {
      position: absolute; top: 64px; left: 72px; right: 72px; z-index: 3;
      display: flex; align-items: center; justify-content: space-between;
    }
    .wordmark { display: flex; align-items: center; gap: 18px; }
    .dot {
      width: 22px; height: 22px; border-radius: 50%;
      background: ${c.primary};
      box-shadow: 0 0 24px ${c.primary}aa;
    }
    .wordmark span {
      font-size: 40px; font-weight: 700; letter-spacing: -0.5px; color: ${c.text};
    }
    .wordmark span em { color: ${c.primary}; font-style: normal; }
    .chip {
      font-size: 26px; font-weight: 600; letter-spacing: 3px; text-transform: uppercase;
      color: ${c.primary}; background: ${c.primary}1a;
      border: 1px solid ${c.primary}55;
      padding: 12px 26px; border-radius: 999px;
    }
    .muted { color: ${c.muted}; }
    .accent { color: ${c.primary}; }
    .label {
      font-size: 28px; letter-spacing: 4px; text-transform: uppercase;
      font-weight: 600; color: ${c.muted};
    }
    /* balance headline lines so no orphan word dangles on its own */
    .bal { text-wrap: balance; }
    .footer {
      position: absolute; bottom: 60px; left: 72px; right: 72px; z-index: 3;
      display: flex; align-items: center; justify-content: space-between;
      font-size: 30px; color: ${c.muted};
    }
    .footer .site { color: ${c.text}; font-weight: 600; }
    .rule { height: 3px; width: 96px; background: ${c.primary}; border-radius: 2px; }
  `;
}

function shell(tenant: Tenant, width: number, height: number, inner: string): string {
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><style>${baseStyles(tenant)}</style></head>
<body style="width:${width}px;height:${height}px">
  <div class="grid"></div>
  <div class="glow"></div>
  <div class="glow bottom"></div>
  ${inner}
</body>
</html>`;
}

function footer(tenant: Tenant, content: SlideContent, right: string): string {
  return `
    <div class="footer">
      <div class="site">${escapeHtml(content.website.replace(/^https?:\/\//, ""))}</div>
      <div>${escapeHtml(right)}</div>
    </div>`;
}

/** Numbered or checked list rows that shrink as one unit. */
function listRows(items: string[], marker: "number" | "check", primary: string): string {
  return items
    .map((item, i) => {
      const glyph = marker === "number" ? String(i + 1) : "✓";
      return `
      <div style="display:flex; align-items:flex-start; gap:26px; margin-top:34px;">
        <div style="min-width:56px; height:56px; border-radius:14px; background:${primary}1f;
             border:1px solid ${primary}55; color:${primary}; font-size:30px; font-weight:700;
             display:flex; align-items:center; justify-content:center;">${glyph}</div>
        <div class="bal" data-scale data-scale-min="30"
             style="font-size:42px; line-height:1.4; font-weight:600;">${escapeHtml(item)}</div>
      </div>`;
    })
    .join("");
}

function metricChips(metrics: string[], tenant: Tenant): string {
  return metrics
    .map(
      (m) =>
        `<div style="font-size:30px; color:${tenant.brand.visual.colors.text}; background:rgba(255,255,255,0.05);
             border:1px solid rgba(255,255,255,0.09); padding:18px 28px; border-radius:14px;">
           ${escapeHtml(m)}
         </div>`
    )
    .join("");
}

function techChips(tech: string[], tenant: Tenant): string {
  const c = tenant.brand.visual.colors;
  return tech
    .map(
      (t) =>
        `<span style="font-size:28px; color:${c.primary};
              background:${c.primary}14;
              border:1px solid ${c.primary}44;
              padding:10px 22px; border-radius:999px;">${escapeHtml(t)}</span>`
    )
    .join("");
}

/** 1080×1080 — cover / hero card. */
export function heroSlide(tenant: Tenant, content: SlideContent): string {
  const inner = `
    <div class="brandbar">
      <div class="wordmark"><div class="dot"></div><span>${escapeHtml(content.brand)}</span></div>
      <div class="chip">${escapeHtml(content.service)}</div>
    </div>
    <div class="card" style="position:absolute; left:72px; right:72px; top:200px; bottom:200px;
                padding:72px 68px; display:flex; flex-direction:column; justify-content:center;">
      <div class="rule" style="margin-bottom:44px"></div>
      <div class="bal" data-scale data-scale-min="46"
           style="font-size:78px; line-height:1.12; font-weight:800; letter-spacing:-2px;">
        ${escapeHtml(content.headline)}
      </div>
      <div class="bal muted" data-scale data-scale-min="26"
           style="font-size:38px; line-height:1.5; margin-top:40px; font-weight:400;">
        ${escapeHtml(content.subline)}
      </div>
    </div>
    ${footer(tenant, content, content.tagline)}`;
  return shell(tenant, 1080, 1080, inner);
}

/** 1080×1350 — case study / proof card. */
export function proofSlide(tenant: Tenant, content: SlideContent): string {
  const inner = `
    <div class="brandbar">
      <div class="wordmark"><div class="dot"></div><span>${escapeHtml(content.brand)}</span></div>
      <div class="chip">Proof</div>
    </div>
    <div class="card" style="position:absolute; left:72px; right:72px; top:200px; bottom:190px;
                padding:72px 68px; display:flex; flex-direction:column;">
      <div class="rule" style="margin-bottom:40px"></div>
      <div class="label">Case study</div>
      <div class="bal" data-scale data-scale-min="56"
           style="font-size:84px; font-weight:800; letter-spacing:-2px; margin-top:18px;">
        ${escapeHtml(content.proof.client)}
      </div>
      <div class="bal muted" data-scale data-scale-min="28"
           style="font-size:38px; line-height:1.55; margin-top:34px;">
        ${escapeHtml(content.proof.summary)}
      </div>
      <div style="display:flex; flex-wrap:wrap; gap:18px; margin-top:48px;">${metricChips(
        content.proof.metrics,
        tenant
      )}</div>
      <div style="display:flex; flex-wrap:wrap; gap:16px; margin-top:auto;">${techChips(
        content.proof.tech,
        tenant
      )}</div>
    </div>
    ${footer(tenant, content, content.service)}`;
  return shell(tenant, 1080, 1350, inner);
}

/**
 * 1080×1350 — one carousel slide. `role` decides the body so four
 * slides never repeat each other; `n`/`total` drive the counter chip.
 */
export function carouselSlide(
  tenant: Tenant,
  content: SlideContent,
  role: CarouselRole,
  n: number,
  total: number
): string {
  const c = tenant.brand.visual.colors;

  const body = ((): string => {
    switch (role) {
      case "hook":
        return `
      <div class="bal" data-scale data-scale-min="48"
           style="font-size:82px; font-weight:800; letter-spacing:-2px; line-height:1.14;">
        ${escapeHtml(content.headline)}
      </div>
      <div class="bal muted" data-scale data-scale-min="26"
           style="font-size:38px; line-height:1.5; margin-top:40px;">
        ${escapeHtml(content.subline)}
      </div>`;
      case "insight":
        return `
      <div class="label">Why it matters</div>
      <div style="margin-top:14px;">${listRows(content.bullets, "number", c.primary)}</div>`;
      case "proof":
        return `
      <div class="label">Proof</div>
      <div class="bal" data-scale data-scale-min="52"
           style="font-size:76px; font-weight:800; letter-spacing:-2px; margin-top:16px;">
        ${escapeHtml(content.proof.client)}
      </div>
      <div class="bal muted" data-scale data-scale-min="26"
           style="font-size:36px; line-height:1.5; margin-top:26px;">
        ${escapeHtml(content.proof.summary)}
      </div>
      <div style="display:flex; flex-wrap:wrap; gap:18px; margin-top:40px;">${metricChips(
        content.proof.metrics,
        tenant
      )}</div>
      <div style="display:flex; flex-wrap:wrap; gap:16px; margin-top:36px;">${techChips(
        content.proof.tech,
        tenant
      )}</div>`;
      case "deliverables":
        return `
      <div class="label">What you get</div>
      <div style="margin-top:14px;">${listRows(
        content.deliverables.length ? content.deliverables : content.bullets,
        "check",
        c.primary
      )}</div>`;
      case "detail":
        return `
      <div class="label">The answer</div>
      <div class="bal" data-scale data-scale-min="30"
           style="font-size:46px; font-weight:700; line-height:1.3; margin-top:22px;">
        ${escapeHtml(content.answer.question)}
      </div>
      <div class="bal muted" data-scale data-scale-min="26"
           style="font-size:38px; line-height:1.55; margin-top:30px;">
        ${escapeHtml(content.answer.answer)}
      </div>`;
      case "cta":
        return `
      <div class="bal" data-scale data-scale-min="44"
           style="font-size:76px; font-weight:800; letter-spacing:-2px; line-height:1.15;">
        ${escapeHtml(content.cta)}
      </div>
      <div class="accent" data-scale data-scale-min="30"
           style="font-size:44px; font-weight:700; margin-top:44px;">
        ${escapeHtml(content.website.replace(/^https?:\/\//, ""))}
      </div>
      <div class="muted" data-scale data-scale-min="24"
           style="font-size:34px; margin-top:22px;">${escapeHtml(content.tagline)}</div>`;
    }
  })();

  const inner = `
    <div class="brandbar">
      <div class="wordmark"><div class="dot"></div><span>${escapeHtml(content.brand)}</span></div>
      <div class="chip">${n} / ${total}</div>
    </div>
    <div class="card" style="position:absolute; left:72px; right:72px; top:200px; bottom:190px;
                padding:76px 68px; display:flex; flex-direction:column; justify-content:center;">
      <div class="rule" style="margin-bottom:44px"></div>
      ${body}
    </div>
    ${footer(tenant, content, content.service)}`;
  return shell(tenant, 1080, 1350, inner);
}
