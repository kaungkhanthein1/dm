import { chromium, type Browser } from "playwright";
import { mkdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { Tenant } from "../tenants/loader.js";
import type { Slide } from "./design.js";

/**
 * On-demand HTML→PNG renderer.
 *
 * Memory discipline: Chromium is launched per render batch and ALWAYS
 * closed in a `finally` block — no resident browser process is kept
 * alive between jobs (zero background RAM on macOS).
 */

/**
 * Where rendered PNGs and published bundles go. Overridable via OUTPUT_DIR
 * so on Elastic Beanstalk it can point at persistent storage outside
 * /var/app/current (which is replaced on every deploy).
 */
export const OUTPUT_ROOT = resolve(process.env.OUTPUT_DIR ?? "output");

/** True only for a real file: a folder or a missing path is not a deliverable. */
export function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

/** First line of an error, short enough for a chat message. */
export function shortReason(err: unknown): string {
  const line = (err instanceof Error ? err.message : String(err)).split("\n")[0]!.trim();
  return line.length > 200 ? `${line.slice(0, 199)}…` : line || "unknown error";
}

export function jobOutputDir(tenantSlug: string, jobId: string): string {
  return resolve(OUTPUT_ROOT, tenantSlug, jobId);
}

function assertRenderable(browser: Browser): void {
  if (!browser.isConnected()) {
    throw new Error("Chromium disconnected before rendering completed");
  }
}

/**
 * Render slides to PNGs under output/<tenant>/<jobId>/.
 * Returns absolute paths, in slide order.
 */
export async function renderSlides(
  tenant: Tenant,
  jobId: string,
  slides: Array<Omit<Slide, "variant"> & Partial<Slide>>
): Promise<string[]> {
  if (!slides.length) return [];
  const outDir = jobOutputDir(tenant.slug, jobId);
  mkdirSync(outDir, { recursive: true });

  let browser: Browser | null = null;
  try {
    browser = await chromium.launch({
      headless: true,
      args: ["--disable-dev-shm-usage", "--hide-scrollbars"],
    });
    assertRenderable(browser);

    const page = await browser.newPage({
      viewport: { width: slides[0]!.width, height: slides[0]!.height },
      deviceScaleFactor: 1,
    });

    const paths: string[] = [];
    for (const slide of slides) {
      await page.setViewportSize({ width: slide.width, height: slide.height });
      await page.setContent(slide.html, { waitUntil: "load" });
      // System fonts only — give layout one frame to settle.
      await page.evaluate("document.fonts.ready.then(() => undefined)");
      // Auto-fit: shrink any [data-scale] block that overflows its card so
      // copy can never spill past the rounded corners. (String form: this
      // project's tsconfig has no DOM lib — the code runs in the page.)
      await page.evaluate(`(() => {
        document.querySelectorAll("[data-scale]").forEach((el) => {
          const card = el.closest(".card") || el.parentElement;
          if (!card) return;
          const min = Number(el.dataset.scaleMin || 24);
          let size = parseFloat(getComputedStyle(el).fontSize);
          const overflows = () => {
            const a = el.getBoundingClientRect();
            const b = card.getBoundingClientRect();
            return a.bottom > b.bottom + 1 || a.top < b.top - 1;
          };
          for (let i = 0; i < 60 && overflows() && size > min; i++) {
            size = Math.max(min, size - 2);
            el.style.fontSize = size + "px";
          }
        });
      })()`);
      const path = resolve(outDir, `${slide.key}.png`);
      await page.screenshot({
        path,
        clip: { x: 0, y: 0, width: slide.width, height: slide.height },
      });
      paths.push(path);
    }
    return paths;
  } finally {
    if (browser) {
      try {
        await browser.close();
      } catch (err) {
        console.error("[render] browser close failed:", err);
        // Belt & braces: never leave a stray Chromium behind.
        const proc = (
          browser as unknown as { process?: () => { kill: (s: string) => void } | null }
        ).process?.();
        proc?.kill("SIGKILL");
      }
    }
  }
}
