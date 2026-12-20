import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Inter (latin subset, variable weights 400–800, SIL OFL) shipped with the
 * repo and inlined as a data: URI.
 *
 * Why: the tenant asks for Inter, but it is not part of any base OS image.
 * Without this, dev renders on SF Pro and the server renders on whatever
 * sans-serif the box happens to have — different metrics, different auto-fit
 * results, different-looking slides. Inlining keeps rendering deterministic
 * and still makes ZERO network requests at render time.
 */

const FONT_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "fonts",
  "inter-latin.woff2",
);

let cached: string | null = null;

/** The `@font-face` rule to prepend to every slide's stylesheet. */
export function fontFaceCss(): string {
  cached ??= readFileSync(FONT_PATH).toString("base64");
  return `
    @font-face {
      font-family: "Inter";
      font-style: normal;
      font-weight: 400 800;
      font-display: block;
      src: url(data:font/woff2;base64,${cached}) format("woff2");
    }`;
}
