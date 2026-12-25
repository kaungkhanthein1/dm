/**
 * The live site shows a copy of the work and changes nothing. The work itself stays on
 * the operator's Mac, so there is only ever one place to approve and edit.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "../config.js";
import { OUTPUT_ROOT } from "../render/renderer.js";

export const viewOnly = (): boolean => env.VIEW_ONLY === "yes";

/** Pages made from the copied files. Every other page needs the Mac (its database, model or Keychain). */
const PAGES = [/^\/$/, /^\/(plan|ready|shows|stories)$/, /^\/stories\/[a-z0-9-]+(\/[a-z]+)?$/, /^\/shows\/[a-z0-9-]+(\/[a-z]+|\/read\/\d+)?$/, /^\/work\/pack\/[a-z0-9-]+$/, /^\/workspace\/[a-z0-9-]+$/, /^\/api\/(pulse|search)$/];
export const mayView = (method: string | undefined, path: string): boolean => (method === "GET" || method === "HEAD") && PAGES.some((r) => r.test(path));

/** When the copy was sent (scripts/send-live.ts). Empty = none has arrived. */
export function copyFrom(): string {
  const file = join(OUTPUT_ROOT, "live.json");
  if (!existsSync(file)) return "";
  try {
    return String((JSON.parse(readFileSync(file, "utf8")) as { at?: unknown }).at ?? "");
  } catch {
    return "";
  }
}

/** Take out what cannot work here. The server refuses it as well, so this is only for the eye. */
export const withoutControls = (html: string): string =>
  html
    .replace(/<form\b(?![^>]*action="\/login")(?=[^>]*(?:method="post"|data-upload=))[^>]*>[\s\S]*?<\/form>/g, "")
    .replace(/<button\b[^>]*data-edit-mode[^>]*>[\s\S]*?<\/button>/g, "")
    .replace(/ data-(?:edit|token)="[^"]*"/g, "")
    .replace(/<details\b[^>]*>\s*<summary>[^<]*<\/summary>\s*<\/details>/g, "")
    // Which pages exist is kept on the Mac, so it is not claimed here.
    .replace(/<p class="pages">[\s\S]*?<\/p>/g, "")
    .replace(/<a\b[^>]*href="\/work"[^>]*>([\s\S]*?)<\/a>/g, "$1")
    .replace(/<a\b[^>]*href="\/(?:team|connect|enquiries|help|library|jobs)(?:[#?/][^"]*)?"[^>]*>([\s\S]*?)<\/a>/g, "$1");
