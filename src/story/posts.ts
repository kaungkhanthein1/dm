/**
 * One post per platform for a story: OUTPUT_ROOT/<ws>/stories/<id>/posts/<platform>.md.
 * The parts start with "### ": "Picture" or "Picture 2" holds the words drawn on that
 * picture (first paragraph = headline, **words** stand out), every other part is text
 * to copy. The platforms themselves are tenant data (platforms.yaml).
 *
 * Pictures are drawn here with the slide renderer: no AI and no network. A picture's
 * file name holds the fingerprint of all that is on it, so an old one is never shown
 * as if it matched new words.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { EditRefused, TITLE, saveEditIn } from "../pack/edits.js";
import { blocksOf } from "../pack/store.js";
import { OUTPUT_ROOT, renderSlides } from "../render/renderer.js";
import { loadTenant } from "../tenants/loader.js";
import type { Platform } from "../tenants/schemas.js";
import { pictureHtml, sceneSchema } from "./picture.js";

const headSchema = z.strictObject({
  pictures: z
    .array(z.strictObject({ alt: z.string().min(1), scene: sceneSchema.optional() }))
    .min(1),
  /** Always printed small on a picture with a scene in it, such as "Made-up data". */
  small: z.string().default(""),
  /** What only the operator can fill in on the platform. */
  ask: z.array(z.string().min(1)).default([]),
});
export interface Post extends z.infer<typeof headSchema> {
  parts: Array<{ title: string; text: string }>;
}
export const isPicture = (title: string): boolean => /^Picture( \d+)?$/.test(title);

export function parsePost(raw: string): Post {
  const m = raw.replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) throw new Error("it must start with a --- block");
  const head = headSchema.safeParse(parse(m[1]!));
  if (!head.success) throw new Error(head.error.issues.map((i) => `${i.path.join(".") || "first lines"}: ${i.message}`).join("; "));
  const parts = m[2]!
    .split(/^### /m)
    .slice(1)
    .map((s) => ({ title: s.split("\n", 1)[0]!.trim(), text: s.slice(s.split("\n", 1)[0]!.length).trim() }));
  const empty = parts.find((p) => !p.title || !p.text);
  if (empty) throw new Error(`the part "${empty.title}" is empty`);
  const drawn = parts.filter((p) => isPicture(p.title)).length;
  if (drawn !== head.data.pictures.length) throw new Error(`${head.data.pictures.length} pictures are listed, but ${drawn} have words`);
  if (drawn === parts.length) throw new Error("there is no text to post");
  return { ...head.data, parts };
}

const storyDir = (ws: string, id: string): string => join(OUTPUT_ROOT, ws, "stories", id);
const postsDir = (ws: string, id: string): string => join(storyDir(ws, id), "posts");

export function readPosts(ws: string, id: string): Record<string, Post> {
  const dir = postsDir(ws, id);
  if (!existsSync(dir)) return {};
  const known = loadTenant(ws).platforms.map((p) => p.id);
  return Object.fromEntries(
    readdirSync(dir)
      .filter((f) => f.endsWith(".md"))
      .map((f) => {
        try {
          const platform = f.slice(0, -3);
          if (!known.includes(platform)) throw new Error("platforms.yaml has no platform with this name");
          const post = parsePost(readFileSync(join(dir, f), "utf8"));
          return [platform, post];
        } catch (err) {
          throw new Error(`posts/${f}: ${err instanceof Error ? err.message : String(err)}`);
        }
      })
  );
}

// ── Pictures ─────────────────────────────────────────────────────────────
interface Drawn {
  key: string;
  html: string;
  /** Beside the post, whether or not it exists yet. */
  file: string;
  exists: boolean;
  alt: string;
}

export function picturesOf(ws: string, id: string, p: Platform, post: Post): Drawn[] {
  const t = loadTenant(ws);
  const words = post.parts.filter((x) => isPicture(x.title));
  const asset = (f: string): string => (existsSync(join(t.dir, f)) ? dataUri(join(t.dir, f)) : "");
  return post.pictures.map((pic, i) => {
    const html = pictureHtml({
      look: p.look,
      size: p.size,
      words: blocksOf(words[i]!.text),
      scene: pic.scene,
      small: post.small,
      name: t.brand.name,
      colors: t.brand.visual.colors,
      logo: asset("logo.png"),
      mascot: asset("mascot.png"),
      n: i,
    });
    const key = `${p.id}-${i + 1}-${createHash("sha256").update(html).digest("hex").slice(0, 10)}`;
    return { key, html, file: `${key}.png`, exists: existsSync(join(postsDir(ws, id), `${key}.png`)), alt: pic.alt };
  });
}
const dataUri = (path: string): string => `data:image/png;base64,${readFileSync(path).toString("base64")}`;

/** One at a time: each batch opens its own browser. */
let queue: Promise<unknown> = Promise.resolve();

/** Draw what is missing, then remove this platform's older pictures. Returns how many were drawn. */
export function drawPost(ws: string, id: string, platform: string): Promise<number> {
  const run = queue.then(async () => {
    const post = readPosts(ws, id)[platform];
    const p = loadTenant(ws).platforms.find((x) => x.id === platform);
    if (!post || !p) throw new Error("There is no post for this platform.");
    const all = picturesOf(ws, id, p, post);
    const missing = all.filter((x) => !x.exists);
    await renderSlides(loadTenant(ws), join("stories", id, "posts"), missing.map((x) => ({ key: x.key, html: x.html, width: p.size[0], height: p.size[1] })));
    const keep = new Set(all.map((x) => x.file));
    for (const f of readdirSync(postsDir(ws, id))) {
      if (new RegExp(`^${platform}-\\d+-[a-f0-9]{10}\\.png$`).test(f) && !keep.has(f)) rmSync(join(postsDir(ws, id), f));
    }
    return missing.length;
  });
  queue = run.catch(() => undefined);
  return run;
}

/** Save one changed line. True = it was on a picture, so the picture must be drawn again. */
export function savePostEdit(ws: string, id: string, platform: string, at: { scene: number; block: number; before: string; after: string }): boolean {
  if (at.block === TITLE) throw new EditRefused("The names of the parts stay as they are.");
  const path = join(postsDir(ws, id), `${platform}.md`);
  const part = parsePost(readFileSync(path, "utf8")).parts[at.scene];
  saveEditIn(ws, `${id}/${platform}`, path, at, (raw) => void parsePost(raw));
  return Boolean(part && isPicture(part.title));
}
