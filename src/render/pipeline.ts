import { readdirSync, rmSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Tenant } from "../tenants/loader.js";
import type { ContentPackage } from "../content/copywriter.js";
import {
  DESIGN_SETS,
  buildSlideContent,
  carouselRoles,
  type Slide,
  type Variant,
} from "./design.js";
import { heroSlide, proofSlide, carouselSlide } from "./templates.js";
import { renderSlides, jobOutputDir } from "./renderer.js";

export interface DesignBatch {
  setName: string;
  setIndex: number;
  slides: Slide[];
  paths: string[];
}

/** Build slide HTML for one design set (no rendering yet). */
export function buildSlides(
  tenant: Tenant,
  pkg: ContentPackage,
  setIndex: number
): { setName: string; slides: Slide[] } {
  const set = DESIGN_SETS[setIndex % DESIGN_SETS.length]!;
  const content = buildSlideContent(pkg, tenant);
  const slides: Slide[] = [];

  const push = (variant: Variant, key: string, html: string, width: number, height: number) =>
    slides.push({ key, variant, width, height, html });

  if (set.variants.includes("hero")) {
    push("hero", "hero-1080x1080", heroSlide(tenant, content), 1080, 1080);
  }
  if (set.variants.includes("proof")) {
    push("proof", "proof-1080x1350", proofSlide(tenant, content), 1080, 1350);
  }
  if (set.variants.includes("carousel")) {
    // Four distinct roles per set — never the same slide four times.
    const roles = carouselRoles(set);
    const total = roles.length;
    roles.forEach((role, i) => {
      const n = i + 1;
      push(
        "carousel",
        `carousel-${n}-of-${total}-${role}`,
        carouselSlide(tenant, content, role, n, total),
        1080,
        1350
      );
    });
  }
  return { setName: set.name, slides };
}

/** Build + render a design set to output/<tenant>/<jobId>/. */
export async function renderDesign(
  tenant: Tenant,
  jobId: string,
  pkg: ContentPackage,
  setIndex: number
): Promise<DesignBatch> {
  const { setName, slides } = buildSlides(tenant, pkg, setIndex);

  // One design set per job at a time: clear stale PNGs from a previous
  // set so publish/approval never picks up outdated renders.
  const outDir = jobOutputDir(tenant.slug, jobId);
  if (existsSync(outDir)) {
    for (const f of readdirSync(outDir).filter((n) => n.endsWith(".png"))) {
      rmSync(resolve(outDir, f));
    }
  }

  const paths = await renderSlides(tenant, jobId, slides);
  return { setName, setIndex, slides, paths };
}
