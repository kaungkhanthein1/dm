/**
 * The operator's own pages. OUTPUT_ROOT/<ws>/pages.json holds their addresses and
 * names, nothing secret. Which platforms dm can post to is a fact about the
 * platform's rules, checked on 2026-12-25 (docs in the comments below).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { OUTPUT_ROOT } from "../render/renderer.js";
import { loadTenant } from "../tenants/loader.js";

export interface PlatformFacts {
  id: string;
  name: string;
  /** What the operator makes there. */
  thing: string;
  create: string;
  host: string;
  example: string;
  /** A post is made on the page itself. Otherwise the platform has one upload address for everyone. */
  postOnPage: boolean;
  /** Why dm does not post there. Empty = it can, once connected. */
  why: string;
}

const FACTS: PlatformFacts[] = [
  { id: "facebook", name: "Facebook", thing: "Page", create: "https://www.facebook.com/pages/create", host: "facebook.com", example: "https://www.facebook.com/yourpage", postOnPage: true, why: "" },
  // developers.tiktok.com/doc/content-sharing-guidelines: tools for one's own accounts are not accepted.
  { id: "tiktok", name: "TikTok", thing: "account", create: "https://www.tiktok.com/signup", host: "tiktok.com", example: "https://www.tiktok.com/@yourname", postOnPage: false, why: "TikTok does not accept tools made for one company’s own account. dm prepares the pictures and the caption, and you post them." },
  { id: "linkedin", name: "LinkedIn", thing: "company page", create: "https://www.linkedin.com/company/setup/new/", host: "linkedin.com", example: "https://www.linkedin.com/company/yourcompany", postOnPage: true, why: "LinkedIn must approve an app before it may post for a company page. Until then dm prepares the post, and you post it." },
  { id: "clutch", name: "Clutch", thing: "company profile", create: "https://clutch.co/get-listed", host: "clutch.co", example: "https://clutch.co/profile/yourcompany", postOnPage: false, why: "Clutch has no way for a program to add a project. dm prepares the words and the picture, and you fill in the form." },
  // support.google.com/youtube/answer/7300965: uploads through an unaudited app are locked as private, with no appeal.
  { id: "youtube", name: "YouTube", thing: "channel", create: "https://www.youtube.com/create_channel", host: "youtube.com", example: "https://www.youtube.com/@yourchannel", postOnPage: false, why: "YouTube locks videos as private when a program it has not audited uploads them, and you cannot unlock them. dm makes the video and the words, and you upload it." },
];

/** A company's platforms are its own list; a channel is on YouTube. */
export function platformsOf(ws: string): PlatformFacts[] {
  const t = loadTenant(ws);
  const ids = t.platforms.length ? t.platforms.map((p) => p.id) : ["youtube"];
  return FACTS.filter((f) => ids.includes(f.id));
}

const pageSchema = z.object({
  address: z.string().default(""),
  /** Facebook only: the app that connects, and the Page it may post to. The secret and the access are in the Keychain. */
  app: z.string().default(""),
  page: z.object({ id: z.string(), name: z.string(), at: z.string() }).nullable().default(null),
});
export type MyPage = z.infer<typeof pageSchema>;
const fileOf = (ws: string): string => join(OUTPUT_ROOT, ws, "pages.json");

export function readPages(ws: string): Record<string, MyPage> {
  if (!existsSync(fileOf(ws))) return {};
  try {
    return z.record(pageSchema).parse(JSON.parse(readFileSync(fileOf(ws), "utf8")));
  } catch {
    throw new Error("pages.json cannot be read. Correct it, or remove it and add your pages again.");
  }
}
export const pageOf = (ws: string, id: string): MyPage => readPages(ws)[id] ?? pageSchema.parse({});

export function savePage(ws: string, id: string, change: Partial<MyPage>): void {
  const all = { ...readPages(ws), [id]: { ...pageOf(ws, id), ...change } };
  mkdirSync(join(OUTPUT_ROOT, ws), { recursive: true });
  writeFileSync(`${fileOf(ws)}.new`, `${JSON.stringify(all, null, 2)}\n`);
  renameSync(`${fileOf(ws)}.new`, fileOf(ws));
}

/** The address of a page on that platform, or why it is not one. */
export function readAddress(f: PlatformFacts, typed: string): string {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(typed.trim()) ? typed.trim() : `https://${typed.trim()}`);
  } catch {
    throw new Error(`Copy the address from your browser. It looks like ${f.example}`);
  }
  if (url.hostname !== f.host && !url.hostname.endsWith(`.${f.host}`)) throw new Error(`That address is not on ${f.name}. It looks like ${f.example}`);
  if (url.pathname.length < 2) throw new Error(`That is ${f.name} itself, not your ${f.thing}. It looks like ${f.example}`);
  url.protocol = "https:";
  url.hash = "";
  // Everything after ? is tracking, except on profile.php, where it is the Page.
  if (!url.pathname.endsWith("profile.php")) url.search = "";
  return url.toString();
}
