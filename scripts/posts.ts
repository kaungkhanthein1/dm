/**
 * Draw the pictures of the platform posts that are missing or out of date.
 * Usage: npm run posts -- <workspace>
 * Local and free: no AI, no network, nothing is published.
 */
import { drawPost } from "../src/story/posts.js";
import { listStories } from "../src/story/store.js";
import { listTenants } from "../src/tenants/loader.js";

const [ws = ""] = process.argv.slice(2);
if (!listTenants().includes(ws)) {
  console.error(`Name a workspace: ${listTenants().join(", ")}`);
  process.exit(1);
}
let failed = false;
for (const e of listStories(ws)) {
  if (!("story" in e)) {
    failed = true;
    console.error(`${e.id} cannot be read. ${e.error}`);
    continue;
  }
  for (const platform of Object.keys(e.story.posts)) console.log(`${e.id}/${platform}: ${await drawPost(ws, e.id, platform)} drawn`);
}
if (failed) process.exit(1);
