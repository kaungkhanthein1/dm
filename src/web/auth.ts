import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../config.js";

/**
 * Stateless session for the web dashboard.
 *
 * The token is an expiry plus an HMAC of that expiry keyed to the dashboard
 * password — no server-side session store, so a restart neither logs you out
 * nor lets anyone mint a token they could not already forge. The password
 * itself is never echoed, stored in the cookie, or compared with `===`.
 */

export const SESSION_COOKIE = "dm_dash";
const TTL_MS = 24 * 60 * 60 * 1000;
const MIN_PASSWORD = 8;

/** Dashboard is off unless a real password is configured. */
export function dashboardEnabled(): boolean {
  if (env.DASHBOARD_PASSWORD.length === 0) return false;
  if (env.DASHBOARD_PASSWORD.length < MIN_PASSWORD) {
    console.warn(
      `⚠️ DASHBOARD_PASSWORD is under ${MIN_PASSWORD} chars — dashboard disabled. ` +
        `Set a longer one with \`eb setenv DASHBOARD_PASSWORD=…\`.`
    );
    return false;
  }
  return true;
}

function key(): Buffer {
  return createHash("sha256").update(`dm-dashboard:v1:${env.DASHBOARD_PASSWORD}`).digest();
}

function sign(value: string): string {
  return createHmac("sha256", key()).update(value).digest("base64url");
}

/** Constant-time password check (hash both sides first). */
export function checkPassword(input: string): boolean {
  const a = createHash("sha256").update(input).digest();
  const b = createHash("sha256").update(env.DASHBOARD_PASSWORD).digest();
  return timingSafeEqual(a, b);
}

/** Issue a token valid for the next 24 hours. */
export function issueSession(now = Date.now()): string {
  const expires = now + TTL_MS;
  return `${expires}.${sign(String(expires))}`;
}

/** Proof that a form came from this session's own page in this workspace (CSRF). */
export function formToken(session: string, workspace: string): string {
  return sign(`form:${workspace}:${session}`);
}

export function checkFormToken(token: string, session: string, workspace: string): boolean {
  const a = createHash("sha256").update(token).digest();
  const b = createHash("sha256").update(formToken(session, workspace)).digest();
  return timingSafeEqual(a, b);
}

export function verifySession(token: string | undefined, now = Date.now()): boolean {
  if (!token) return false;
  const dot = token.indexOf(".");
  if (dot <= 0) return false;
  const expires = Number(token.slice(0, dot));
  const mac = token.slice(dot + 1);
  if (!Number.isFinite(expires) || expires <= now) return false;
  const expected = sign(String(expires));
  if (mac.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(mac), Buffer.from(expected));
}

/** `dm_dash=<token>; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400` */
export function sessionCookie(): string {
  return `${SESSION_COOKIE}=${issueSession()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${TTL_MS / 1000}`;
}

export function clearCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

/** Read a cookie out of a `Cookie` header. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}
