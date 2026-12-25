/**
 * Facebook, through its official Graph API: sign in on Facebook's own page, choose one
 * Page, post a picture there when the operator presses the button. dm never sees the
 * password. Docs: developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow
 * and /docs/pages-api.
 */
import { createHmac, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { env } from "../config.js";
import { savePage } from "./pages.js";
import { secrets } from "./secrets.js";

const SCOPES = "pages_show_list,pages_read_engagement,pages_manage_posts";
const base = (): string => env.META_GRAPH_BASE_URL.replace(/\/+$/, "");
const TEN_MINUTES = 10 * 60_000;

interface App {
  id: string;
  secret: string;
}
interface Access {
  page: string;
  token: string;
  secret: string;
}
export interface Choice {
  id: string;
  name: string;
  link: string;
  token: string;
}

/** `unsure` = Facebook may have the post even though the answer did not arrive. */
export class FacebookError extends Error {
  constructor(message: string, readonly unsure = false) {
    super(message);
  }
}

function store(): NonNullable<ReturnType<typeof secrets>> {
  const s = secrets();
  if (!s) throw new FacebookError("Page access can only be kept on your Mac. Open the dashboard there.");
  return s;
}
const appKey = (ws: string): string => `${ws}.facebook-app`;
const accessKey = (ws: string): string => `${ws}.facebook-page`;

async function call(path: string, init: { query?: Record<string, string>; form?: FormData }, ms = 20_000): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    // Nothing here may be logged: the address holds the access.
    res = await fetch(`${base()}/${path}?${new URLSearchParams(init.query ?? {})}`, { ...(init.form ? { method: "POST", body: init.form } : {}), signal: AbortSignal.timeout(ms) });
  } catch {
    throw new FacebookError("Facebook did not answer. Check your internet connection.", Boolean(init.form));
  }
  const data = (await res.json().catch(() => null)) as (Record<string, unknown> & { error?: { message?: string; code?: number } }) | null;
  if (data?.error?.code === 190) throw new FacebookError("Facebook no longer accepts the connection. Connect again.");
  if (data?.error) throw new FacebookError(`Facebook said: ${data.error.message ?? "no reason given"}`);
  if (!res.ok || !data) throw new FacebookError(`Facebook answered with an error (${res.status}).`, Boolean(init.form) && res.status >= 500);
  return data;
}

// ── Connect ──────────────────────────────────────────────────────────────
const waiting = new Map<string, { ws: string; back: string; until: number }>();
const choosing = new Map<string, { pages: Choice[]; app: App; until: number }>();

export async function saveApp(ws: string, app: App): Promise<void> {
  await store().set(appKey(ws), JSON.stringify(app));
  savePage(ws, "facebook", { app: app.id });
}

/** Facebook's own sign-in page. `back` must be the address the operator gave the app. */
export async function signInUrl(ws: string, back: string): Promise<string> {
  const app = await readApp(ws);
  const state = randomBytes(24).toString("base64url");
  for (const [k, v] of waiting) if (v.until < Date.now()) waiting.delete(k);
  waiting.set(state, { ws, back, until: Date.now() + TEN_MINUTES });
  const version = base().match(/v\d+\.\d+$/)?.[0] ?? "v23.0";
  return `https://www.facebook.com/${version}/dialog/oauth?${new URLSearchParams({ client_id: app.id, redirect_uri: back, state, scope: SCOPES, response_type: "code" })}`;
}
async function readApp(ws: string): Promise<App> {
  const saved = await store().get(appKey(ws));
  if (!saved) throw new FacebookError("Add the App ID and the App secret first.");
  return JSON.parse(saved) as App;
}

/** Back from Facebook. One Page connects at once; with several, the operator chooses. */
export async function finishSignIn(ws: string, state: string, code: string): Promise<"connected" | "choose"> {
  const mine = waiting.get(state);
  waiting.delete(state);
  if (!mine || mine.ws !== ws || mine.until < Date.now()) throw new FacebookError("This sign-in is too old, or did not start here. Try again.");
  const app = await readApp(ws);
  const auth = { client_id: app.id, client_secret: app.secret };
  const short = await call("oauth/access_token", { query: { ...auth, redirect_uri: mine.back, code } });
  // A Page's access does not run out when it comes from a long-lived sign-in.
  const long = await call("oauth/access_token", { query: { ...auth, grant_type: "fb_exchange_token", fb_exchange_token: String(short.access_token) } });
  const token = String(long.access_token);
  const found = await call("me/accounts", { query: { fields: "id,name,link,tasks,access_token", limit: "100", access_token: token, appsecret_proof: proof(token, app.secret) } });
  const pages = ((found.data ?? []) as Array<{ id: string; name: string; link?: string; tasks?: string[]; access_token?: string }>)
    .filter((p) => p.access_token && (!p.tasks || p.tasks.includes("CREATE_CONTENT")))
    .map((p) => ({ id: p.id, name: p.name, link: p.link ?? "", token: p.access_token! }));
  if (!pages.length) throw new FacebookError("Facebook showed no Page you may post to. Create your Page first, then connect again and tick it.");
  if (pages.length === 1) {
    await keep(ws, pages[0]!, app);
    return "connected";
  }
  choosing.set(ws, { pages, app, until: Date.now() + TEN_MINUTES });
  return "choose";
}
const proof = (token: string, secret: string): string => createHmac("sha256", secret).update(token).digest("hex");

export function choices(ws: string): Array<Pick<Choice, "id" | "name">> {
  const c = choosing.get(ws);
  return c && c.until > Date.now() ? c.pages.map(({ id, name }) => ({ id, name })) : [];
}
export async function choose(ws: string, id: string): Promise<void> {
  const c = choosing.get(ws);
  const page = c && c.until > Date.now() ? c.pages.find((p) => p.id === id) : undefined;
  if (!c || !page) throw new FacebookError("That choice is too old. Connect again.");
  await keep(ws, page, c.app);
  choosing.delete(ws);
}
async function keep(ws: string, page: Choice, app: App): Promise<void> {
  await store().set(accessKey(ws), JSON.stringify({ page: page.id, token: page.token, secret: app.secret } satisfies Access));
  savePage(ws, "facebook", { page: { id: page.id, name: page.name, at: new Date().toISOString() }, ...(/^https:\/\/([a-z-]+\.)?facebook\.com\//.test(page.link) ? { address: page.link } : {}) });
}

export async function disconnect(ws: string): Promise<void> {
  await store().remove(accessKey(ws));
  await store().remove(appKey(ws));
  choosing.delete(ws);
  savePage(ws, "facebook", { page: null, app: "" });
}

/** PUBLISHER=dryrun is the switch that keeps everything on this computer. It covers this page too. */
export const postingOff = (): boolean => env.PUBLISHER === "dryrun";
export const SWITCHED_OFF = "Posting is switched off. To turn it on, change PUBLISHER=dryrun to PUBLISHER=live in the .env file, then restart the dashboard.";

// ── Post ─────────────────────────────────────────────────────────────────
/** One picture with its text, public at once. Returns the post's address, or "" when Facebook did not give one. */
export async function postPicture(ws: string, page: string, picture: string, caption: string): Promise<string> {
  if (postingOff()) throw new FacebookError(SWITCHED_OFF);
  const saved = await store().get(accessKey(ws));
  const access = saved ? (JSON.parse(saved) as Access) : null;
  if (!access || access.page !== page) throw new FacebookError("The access to your Page is gone. Connect again.");
  const bytes = await readFile(picture);
  if (bytes.length > 4_000_000) throw new FacebookError("The picture is over 4 MB, which Facebook does not take.");
  const auth = { access_token: access.token, appsecret_proof: proof(access.token, access.secret) };
  const form = new FormData();
  for (const [k, v] of Object.entries({ ...auth, caption })) form.append(k, v);
  form.append("source", new Blob([new Uint8Array(bytes)], { type: "image/png" }), basename(picture));
  const done = await call(`${page}/photos`, { form }, 60_000);
  const id = String(done.post_id ?? done.id ?? "");
  if (!id) throw new FacebookError("Facebook did not say whether it was posted.", true);
  // It is public from here on. A missing address must not look like a failure, or a retry posts it twice.
  try {
    const url = String((await call(id, { query: { fields: "permalink_url", ...auth } })).permalink_url ?? "");
    return /^https:\/\/([a-z-]+\.)?facebook\.com\//.test(url) ? url : "";
  } catch {
    return "";
  }
}
