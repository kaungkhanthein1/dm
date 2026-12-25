/**
 * Your pages: make each one, tell dm its address, and let dm post where the platform
 * allows it. Posting happens only when the operator presses the button on an approved post.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FacebookError, choices, choose, disconnect, finishSignIn, postPicture, postingOff, saveApp, signInUrl, SWITCHED_OFF } from "../connect/facebook.js";
import { pageOf, platformsOf, readAddress, savePage, type MyPage, type PlatformFacts } from "../connect/pages.js";
import { secrets } from "../connect/secrets.js";
import { OUTPUT_ROOT } from "../render/renderer.js";
import { isPicture, picturesOf } from "../story/posts.js";
import { addLog, listStories, permission, pieceState, planOf, readLog } from "../story/store.js";
import { loadTenant } from "../tenants/loader.js";
import { copyBtn, errorPage, layout, safeLink } from "./html.js";
import { esc } from "./labels.js";
import { day, plain, token, type Page, type Saved, type StoryCtx } from "./story.js";

const BACK = "/connect/facebook/back";
/** Facebook only comes back to an address it was given, so it is always this one. */
export const localOrigin = (host: string | undefined): string | null => (/^localhost(:\d+)?$/.test(host ?? "") ? `http://${host}` : null);

const form = (c: StoryCtx, id: string, action: string, inner: string): string => `<form method="post" action="/connect/${id}/${action}">${token(c)}${inner}</form>`;
const status = (f: PlatformFacts, p: MyPage): string =>
  p.page ? `<span class="st st-approved">Connected</span>` : p.address ? `<span class="st st-approved">Added</span>` : `<span class="st st-none">Not added yet</span>`;

function facebookSteps(c: StoryCtx, p: MyPage, origin: string | null): string {
  if (p.page) {
    return `<p><strong>${postingOff() ? `${esc(p.page.name)} is connected.` : `dm can post to ${esc(p.page.name)}.`}</strong> Since ${day(p.page.at)}. ${postingOff() ? esc(SWITCHED_OFF) : "It posts only when you press the button on a post you approved."}</p>
      <div class="act"><a class="btn" href="/ready">Ready to post</a><details><summary>Disconnect</summary>${form(c, "facebook", "off", `<p>dm forgets the access at once. Posts already on your Page stay.</p><button class="btn" name="action" value="off">Disconnect</button>`)}</details></div>`;
  }
  if (!origin || !secrets()) return `<p class="hint">dm keeps the access to your Page in your Mac’s Keychain. To connect, open the dashboard on your Mac at an address that starts with localhost.</p>`;
  const several = choices(c.ws);
  if (several.length) {
    return `<h3>Which Page?</h3>${form(c, "facebook", "choose", `${several.map((x, i) => `<label class="pick"><input type="radio" name="page" value="${esc(x.id)}"${i ? "" : " checked"}> ${esc(x.name)}</label>`).join("")}<button class="btn">Use this Page</button>`)}`;
  }
  const again = p.app ? `<div class="act">${form(c, "facebook", "start", `<button class="btn">Connect with Facebook</button>`)}</div>` : "";
  const setup = `<ol class="todo"><li>${safeLink("https://developers.facebook.com/apps/", "Open Meta for Developers")} and create an app that manages a Page. It is free, and it is yours.</li>
      <li>In its Facebook Login settings, add this as a valid redirect address: <code>${origin}${BACK}</code> ${copyBtn(origin + BACK)}</li>
      <li>In its basic settings, copy the App ID and the App secret to here.
      ${form(c, "facebook", "start", `<label for="app">App ID</label><input id="app" name="app" inputmode="numeric" autocomplete="off" required><label for="secret">App secret</label><input id="secret" name="secret" type="password" autocomplete="off" required><p class="hint">Kept in your Mac’s Keychain, never in a file.</p><button class="btn">Connect with Facebook</button>`)}</li>
      <li>If Meta shows the app as “In development”, switch it to Live. Until then only you can see what it posts.</li></ol>`;
  return `<h3>Let dm post for you</h3>${again}${again ? `<details><summary>Change the setup</summary>${setup}</details>` : `<p class="hint">You do this once. Without it, dm still prepares everything and you post it yourself.</p>${setup}`}`;
}

export function connectPage(c: StoryCtx, host: string | undefined): string {
  const t = loadTenant(c.ws);
  const logo = join(t.dir, "logo.png");
  const one = (f: PlatformFacts): string => {
    const p = pageOf(c.ws, f.id);
    const address = form(c, f.id, "address", `<label for="a-${f.id}">Address of your ${f.thing}</label><span class="line"><input id="a-${f.id}" name="address" value="${esc(p.address)}" placeholder="${esc(f.example)}" required><button class="copy">Save</button></span>`);
    return `<section class="kit" id="${f.id}"><h2>${f.name} ${status(f, p)}</h2>
      ${p.address ? `<p>${safeLink(p.address)}</p><details><summary>Change the address</summary>${address}</details>` : `<ol class="todo"><li>${safeLink(f.create, `Create your ${f.thing}`)}</li><li>${address}</li></ol>`}
      ${f.why ? `<p class="hint">${esc(f.why)}</p>` : p.address || p.page ? facebookSteps(c, p, localOrigin(host)) : `<p class="hint">After this, you can let dm post here for you.</p>`}</section>`;
  };
  // A channel workspace is named after what it makes, which is not the channel's own name.
  const same = t.brand.kind === "channel" ? "" : `<section class="kit"><h2>Use the same on every page</h2><ol class="todo"><li>${copyBtn(t.brand.name, "Copy the name")} ${esc(t.brand.name)}</li><li>${copyBtn(t.brand.tagline, "Copy the short line")} ${esc(t.brand.tagline)}</li><li>${copyBtn(t.brand.description.trim(), "Copy the description")}</li>${existsSync(logo) ? `<li><a class="copy" href="data:image/png;base64,${readFileSync(logo).toString("base64")}" download="${esc(c.ws)}-logo.png">Save the logo</a></li>` : ""}</ol></section>`;
  return layout("Your pages", `<p class="kick"><a href="/ready">Ready to post</a></p><h1>Your pages</h1><p class="lead">Create each page once, then add it here. You always sign in on the platform itself, never in dm.</p>${same}${platformsOf(c.ws).map(one).join("")}`, "/ready");
}

const refuse = (code: number, title: string, why: string, back = "/connect"): Page => ({ code, html: errorPage(code, title, why, back, "Go back") });
const failed = (err: unknown, title: string, back?: string): Page => {
  if (err instanceof FacebookError) return refuse(502, title, err.message, back);
  throw err;
};

export async function saveConnect(ws: string, id: string, action: string, f: URLSearchParams, host: string | undefined): Promise<Saved> {
  const facts = platformsOf(ws).find((x) => x.id === id);
  if (!facts) return refuse(404, "Platform not found", "This workspace does not post there.");
  if (action === "address") {
    try {
      savePage(ws, id, { address: readAddress(facts, f.get("address") ?? "") });
    } catch (err) {
      return refuse(400, "That is not the address", `Nothing was saved. ${err instanceof Error ? err.message : String(err)}`);
    }
    return { to: `/connect#${id}` };
  }
  if (id !== "facebook") return refuse(400, "That cannot be done here", "Nothing was saved.");
  try {
    if (action === "start") {
      const origin = localOrigin(host);
      if (!origin || !secrets()) return refuse(409, "Connect from your Mac", "The access to your Page is kept in your Mac’s Keychain. Open the dashboard there, at an address that starts with localhost.");
      const app = { id: (f.get("app") ?? "").trim(), secret: (f.get("secret") ?? "").trim() };
      if (f.has("app")) {
        if (!/^\d{5,25}$/.test(app.id) || !/^[a-f0-9]{16,64}$/i.test(app.secret)) return refuse(400, "The App ID or secret does not look right", "Nothing was saved. The ID is only digits. The secret is letters a to f and digits.");
        await saveApp(ws, app);
      }
      return { to: await signInUrl(ws, origin + BACK) };
    }
    if (action === "choose") await choose(ws, f.get("page") ?? "");
    else if (action === "off") await disconnect(ws);
    else return refuse(400, "That cannot be done here", "Nothing was saved.");
  } catch (err) {
    return failed(err, "Facebook is not connected");
  }
  return { to: "/connect#facebook" };
}

/** Facebook sends the operator back here after its own sign-in page. */
export async function backFromFacebook(ws: string, q: URLSearchParams): Promise<Saved> {
  if (q.has("error")) return refuse(400, "Facebook is not connected", q.get("error") === "access_denied" ? "You did not allow it, so nothing was saved." : "Facebook stopped the sign-in. Nothing was saved.");
  try {
    await finishSignIn(ws, q.get("state") ?? "", q.get("code") ?? "");
  } catch (err) {
    return failed(err, "Facebook is not connected");
  }
  return { to: "/connect#facebook" };
}

const posting = new Set<string>();
/** Post one approved Facebook post, now. The only place in the dashboard that publishes. */
export async function postToFacebook(ws: string, f: URLSearchParams): Promise<Saved> {
  const id = f.get("story") ?? "";
  const back = "/ready";
  const no = (why: string): Page => refuse(409, "It was not posted", why, back);
  const e = listStories(ws).find((x) => x.id === id);
  const platform = loadTenant(ws).platforms.find((p) => p.id === "facebook");
  const post = e && "story" in e ? e.story.posts.facebook : undefined;
  if (!e || !("story" in e) || !post || !platform) return refuse(404, "Post not found", "There is no Facebook post at this address.", back);
  const page = pageOf(ws, "facebook").page;
  if (!page) return no("Connect your Page first.");
  if (postingOff()) return no(SWITCHED_OFF);
  const key = `${ws}/${id}`;
  if (posting.has(key)) return no("It is already being posted. Look at your Page in a moment.");
  posting.add(key);
  try {
    const log = readLog(ws);
    const st = pieceState(e.story, log, "facebook");
    if (permission(e.story, log) !== "yes" || planOf(e.story, log).aside || st.is !== "approved" || st.print !== f.get("print")) return no("It changed since this page opened, or it is not approved any more.");
    if (st.posted) return no("It was posted already.");
    const drawn = picturesOf(ws, id, platform, post);
    if (drawn.length !== 1 || !drawn[0]!.exists) return no("A Facebook post needs exactly one finished picture.");
    const text = post.parts.filter((x) => !isPicture(x.title)).map((x) => plain(x.text)).join("\n\n");
    const url = await postPicture(ws, page.id, join(OUTPUT_ROOT, ws, "stories", id, "posts", drawn[0]!.file), text);
    addLog(ws, [{ story: id, action: "posted", on: "facebook", note: url, print: st.print }]);
    return { to: `/stories/${id}/facebook#decide` };
  } catch (err) {
    if (err instanceof FacebookError && err.unsure) return refuse(502, "dm cannot tell whether it was posted", `${err.message} Look at your Page first. If the post is there, press “I posted it”. If not, try again.`, back);
    return failed(err, "It was not posted", back);
  } finally {
    posting.delete(key);
  }
}
