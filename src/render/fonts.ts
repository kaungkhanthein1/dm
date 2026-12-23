import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Fonts shipped with the repo and inlined as data: URIs.
 *
 * - Inter (latin subset, variable weights 400–800, SIL OFL): the company
 *   brand asks for Inter, but it is not part of any base OS image.
 * - Noto Sans Myanmar (Myanmar subset U+1000–109F etc., SIL OFL): the
 *   channel workspace writes Burmese; without a bundled font the server
 *   renders tofu boxes.
 *
 * Without bundling, dev renders on SF Pro and the server renders on whatever
 * sans-serif the box happens to have — different metrics, different auto-fit
 * results, different-looking slides. Inlining keeps rendering deterministic
 * and still makes ZERO network requests at render time.
 */

const FONTS_DIR = dirname(fileURLToPath(import.meta.url));

function dataUri(file: string): string {
  return readFileSync(resolve(FONTS_DIR, "fonts", file)).toString("base64");
}

let cachedInter: string | null = null;
let cachedMyanmar: string | null = null;

/**
 * The `@font-face` rules to prepend to every slide's stylesheet.
 * The Myanmar face is included only when `fontFamily` asks for it, so
 * company slides don't carry the extra ~150 KB.
 */
export function fontFaceCss(fontFamily = ""): string {
  cachedInter ??= dataUri("inter-latin.woff2");
  const inter = `
    @font-face {
      font-family: "Inter";
      font-style: normal;
      font-weight: 400 800;
      font-display: block;
      src: url(data:font/woff2;base64,${cachedInter}) format("woff2");
    }`;
  if (!/noto sans myanmar/i.test(fontFamily)) return inter;
  cachedMyanmar ??= dataUri("notosans-myanmar.woff2");
  return `${inter}
    @font-face {
      font-family: "Noto Sans Myanmar";
      font-style: normal;
      font-weight: 400 700;
      font-display: block;
      src: url(data:font/woff2;base64,${cachedMyanmar}) format("woff2");
    }`;
}

/**
 * Only the Myanmar face — for dashboard pages whose body contains Burmese
 * (the dashboard's own UI fonts don't need Inter re-declared). Same zero
 * network guarantee: the subset woff2 rides along as a data URI.
 */
export function myanmarFaceCss(): string {
  cachedMyanmar ??= dataUri("notosans-myanmar.woff2");
  return `
    @font-face {
      font-family: "Noto Sans Myanmar";
      font-style: normal;
      font-weight: 400 700;
      font-display: block;
      src: url(data:font/woff2;base64,${cachedMyanmar}) format("woff2");
    }`;
}
