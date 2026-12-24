import { createServer } from "node:http";
import { existsSync, readdirSync } from "node:fs";
import {
  connect as tcpConnect,
  setDefaultAutoSelectFamily,
  getDefaultAutoSelectFamily,
} from "node:net";
import { lookup as dnsLookup } from "node:dns/promises";
import { networkInterfaces } from "node:os";
import { connect as tlsConnect } from "node:tls";
import { get as httpsGet } from "node:https";
import { chromium } from "playwright";

/**
 * This instance has a global IPv6 address on ens5 but no IPv6 route, so
 * Node's happy-eyeballs (autoSelectFamily, on by default since v20) picks the
 * IPv6 candidate for api.telegram.org and dies at its 250 ms attempt timeout
 * instead of falling back — every request failed with ETIMEDOUT while a plain
 * IPv4 connect succeeded instantly. Disabling it forces the first DNS answer,
 * which --dns-result-order=ipv4first already makes the working IPv4 one.
 * Must run before any socket is opened.
 */
setDefaultAutoSelectFamily(false);
import { env, ADMIN_CHAT_ID } from "./config.js";
import { enqueue, recoverInterruptedJobs, syncTenants } from "./jobs/runner.js";
import { createBot } from "./telegram/bot.js";
import { splitMessage } from "./telegram/format.js";
import { setBudgetNotifier } from "./cost/usage.js";
import { startScheduler } from "./intel/scheduler.js";
import { startTopicScheduler, stopTopicScheduler } from "./jobs/scheduler.js";
import { startBackupScheduler, stopBackupScheduler } from "./db/backup.js";
import { listTenants, loadTenant, defaultTenantSlug } from "./tenants/loader.js";
import { searchEnabled } from "./research/search.js";
import { createHandler } from "./web/server.js";
import { activeAdapters } from "./publishers/index.js";

/**
 * Boot state, reported by the health endpoint.
 *
 * This box has no SSH keypair, so the health endpoint is the ONLY way to see
 * what the process is doing — without it a stuck bot looks identical to a
 * healthy one (the HTTP server starts before Telegram is ever contacted).
 */
interface BootStatus {
  startedAt: number;
  bot: "starting" | "online" | "error";
  botUsername: string;
  /** Redacted — never echo the token, even in an error string. */
  botError: string;
  slow: boolean;
  tenants: string[];
  /**
   * Independent getMe probe. grammY swallows network errors into an
   * infinite retry loop, so its own silence can't tell us WHY it is stuck —
   * this runs alongside it with a hard timeout and reports the real error.
   */
  probe?: { ok: boolean; ms: number; error?: string };
  /** Per-family reachability: DNS answers + raw TCP to :443. */
  net?: {
    dns: string[];
    tcp4: string;
    tcp6: string;
    /** Did the ipv4first option actually reach the process? */
    nodeOptions: string;
    /** TLS to the IPv4 literal with Telegram's SNI — isolates TLS from DNS. */
    tls4: string;
    /** fetch to an IPv4-only control host (1.1.1.1) — is fetch itself broken? */
    fetchCf: string;
    /** fetch to Telegram's IPv4 literal — DNS-free fetch to the real target. */
    fetchIp: string;
    /** Default-order lookup: is the app seeing IPv6 first despite ipv4first? */
    dnsDefault: string;
    /** Hostname fetch to an unrelated dual-stack site — is this Telegram-only? */
    fetchGoogle: string;
    /** Does the instance even have an IPv6 address to send from? */
    ipv6Ifaces: string;
    /** Is Node's happy-eyeballs (autoSelectFamily) on, and does it connect? */
    autoFamily: string;
    rawAsfOn: string;
    rawAsfOff: string;
    /** Same request via node:https instead of fetch — isolates fetch itself. */
    httpsGet: string;
  };
}

const boot: BootStatus = {
  startedAt: Date.now(),
  bot: "starting",
  botUsername: "",
  botError: "",
  slow: false,
  tenants: [],
};

/** Strip the token from anything that could end up in an HTTP response. */
function redact(text: string): string {
  return text.split(env.TELEGRAM_BOT_TOKEN).join("<redacted>");
}

/**
 * Ask Telegram directly, with a timeout, and record what happened.
 * Repeats every 30s until the bot reports online, so a transient network
 * blip and a permanent blockage look different.
 */
async function probeTelegram(): Promise<void> {
  const t0 = Date.now();
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getMe`, {
      signal: AbortSignal.timeout(8_000),
    });
    const data = (await res.json()) as { ok?: boolean };
    boot.probe = { ok: res.ok && data.ok === true, ms: Date.now() - t0 };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const cause = (err as { cause?: { message?: string; code?: string } }).cause;
    const detail = [cause?.code, cause?.message].filter(Boolean).join(": ");
    boot.probe = {
      ok: false,
      ms: Date.now() - t0,
      error: redact(detail ? `${msg} (${detail})` : msg),
    };
  }
}

function startProbeLoop(): void {
  const tick = async (): Promise<void> => {
    if (boot.bot === "online") return;
    await probeTelegram();
    setTimeout(tick, 30_000);
  };
  void tick();
}

/** Raw TCP connect to one address family — isolates IPv4 vs IPv6. */
function tcpProbe(host: string, family: 4 | 6): Promise<string> {
  return new Promise((resolve) => {
    const sock = tcpConnect({ host, port: 443, family, timeout: 5_000 });
    const done = (result: string): void => {
      sock.destroy();
      resolve(result);
    };
    sock.once("connect", () => done("connected"));
    sock.once("timeout", () => done("timeout"));
    sock.once("error", (err: NodeJS.ErrnoException) => done(`error:${err.code ?? err.message}`));
  });
}

/** One-shot network fingerprint, run at boot. */
async function networkDiag(): Promise<void> {
  const host = "api.telegram.org";
  const dns4 = await dnsLookup(host, { family: 4, all: true }).catch((e: NodeJS.ErrnoException) => [
    { address: `error:${e.code ?? e.message}`, family: 0 },
  ]);
  const dns6 = await dnsLookup(host, { family: 6, all: true }).catch((e: NodeJS.ErrnoException) => [
    { address: `error:${e.code ?? e.message}`, family: 0 },
  ]);
  const ipv4 = dns4[0]?.address ?? "";

  // TLS straight to the IPv4 literal — bypasses DNS ordering entirely.
  const tls4 = await new Promise<string>((resolve) => {
    const sock = tlsConnect({ host: ipv4, port: 443, servername: host, timeout: 5_000 }, () => {
      resolve("secure");
      sock.destroy();
    });
    sock.once("timeout", () => {
      resolve("timeout");
      sock.destroy();
    });
    sock.once("error", (err: NodeJS.ErrnoException) => {
      resolve(`error:${err.code ?? err.message}`);
      sock.destroy();
    });
  });

  // fetch against IPv4-only control + the real target by literal address.
  const fetchProbe = async (url: string): Promise<string> => {
    const t0 = Date.now();
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(6_000) });
      return `status:${res.status} in ${Date.now() - t0}ms`;
    } catch (err) {
      const cause = (err as { cause?: { code?: string } }).cause;
      return `ERR ${cause?.code ?? (err as Error).message} in ${Date.now() - t0}ms`;
    }
  };

  boot.net = {
    dns: [...dns4, ...dns6].map((a) => (a.family === 6 ? `6:${a.address}` : `4:${a.address}`)),
    tcp4: await tcpProbe(host, 4),
    tcp6: await tcpProbe(host, 6),
    nodeOptions: process.env.NODE_OPTIONS ?? "(unset)",
    tls4,
    fetchCf: await fetchProbe("https://1.1.1.1/"),
    fetchIp: ipv4 ? await fetchProbe(`https://${ipv4}/`) : "no IPv4 answer",
    dnsDefault: (
      await dnsLookup(host, { all: true }).catch((e: NodeJS.ErrnoException) => [
        { address: `error:${e.code ?? e.message}`, family: 0 },
      ])
    )
      .map((a) => (a.family === 6 ? `6:${a.address}` : `4:${a.address}`))
      .join(","),
    fetchGoogle: await fetchProbe("https://www.google.com/"),
    ipv6Ifaces: Object.entries(networkInterfaces())
      .flatMap(([name, addrs]) =>
        (addrs ?? []).filter((a) => a.family === "IPv6" && !a.internal).map((a) => name)
      )
      .join(",") || "(none)",
    autoFamily: String(
      typeof getDefaultAutoSelectFamily === "function" ? getDefaultAutoSelectFamily() : "n/a"
    ),
    rawAsfOn: await rawConnect(host, true),
    rawAsfOff: await rawConnect(host, false),
    httpsGet: await httpsProbe(),
  };
}

/** Raw TLS-capable TCP connect with happy-eyeballs explicitly on/off. */
function rawConnect(host: string, asf: boolean): Promise<string> {
  return new Promise((resolve) => {
    const sock = tcpConnect({ host, port: 443, autoSelectFamily: asf, timeout: 5_000 }, () => {
      resolve(`connected family=${sock.remoteFamily ?? "?"}`);
      sock.destroy();
    });
    sock.once("timeout", () => {
      resolve("timeout");
      sock.destroy();
    });
    sock.once("error", (err: NodeJS.ErrnoException) => {
      resolve(`error:${err.code ?? err.message}`);
      sock.destroy();
    });
  });
}

/** The same Telegram GET via node:https — if this works, fetch is the culprit. */
function httpsProbe(): Promise<string> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const req = httpsGet(
      "https://api.telegram.org/",
      { timeout: 6_000 },
      (res) => {
        resolve(`status:${res.statusCode} in ${Date.now() - t0}ms`);
        res.destroy();
      }
    );
    req.once("timeout", () => {
      req.destroy(new Error("timeout"));
    });
    req.once("error", (err: NodeJS.ErrnoException) => {
      resolve(`ERR ${err.code ?? err.message} in ${Date.now() - t0}ms`);
    });
  });
}

/** Is the browser this renderer depends on actually on disk? */
function chromiumState(): "present" | "missing" {
  try {
    if (existsSync(chromium.executablePath())) return "present";
  } catch {
    /* fall through to the browsers-root check */
  }
  const root = env.PLAYWRIGHT_BROWSERS_PATH;
  if (root && existsSync(root)) {
    try {
      if (readdirSync(root).some((d) => d.startsWith("chromium"))) return "present";
    } catch {
      /* unreadable root → missing */
    }
  }
  return "missing";
}

/**
 * One HTTP server for the whole box: Elastic Beanstalk health checks, the
 * web dashboard and the rendered PNGs. The bot itself uses Telegram
 * long-polling — this exists so the platform always sees a 200.
 */
function startHealthServer(status: BootStatus): void {
  const getSystem = () => ({
    bot: status.bot,
    ...(status.botUsername ? { botUser: status.botUsername } : {}),
    ...(status.botError ? { botError: status.botError } : {}),
    ...(status.slow ? { slow: true } : {}),
    ...(status.probe ? { probe: status.probe } : {}),
    ...(status.net ? { net: status.net } : {}),
    chromium: chromiumState(),
    tenants: status.tenants,
    uptimeSec: Math.round((Date.now() - status.startedAt) / 1000),
  });

  const handler = createHandler(getSystem);
  const server = createServer((req, res) => {
    void handler(req, res);
  });
  server.listen(env.PORT, () => {
    console.log(`🩺 http server on :${env.PORT} (health / · dashboard / · health JSON /health)`);
  });
}

async function main(): Promise<void> {
  // 1. Validate tenant configs + create DB tables.
  syncTenants();

  const tenants = listTenants();
  boot.tenants = tenants;
  console.log(`✅ tenants loaded: ${tenants.join(", ") || "(none)"}`);
  for (const slug of tenants) {
    const t = loadTenant(slug);
    console.log(
      `   • ${slug}: ${t.services.length} services, ${t.caseStudies.length} case studies, ${t.seoAeo.buyerQuestions.length} buyer Q&A`
    );
  }
  if (!tenants.length) {
    console.error("No tenants found under tenants/ — aborting.");
    process.exit(1);
  }
  // EB health check target (also usable locally).
  startHealthServer(boot);
  startProbeLoop();
  void networkDiag();
  console.log(`🧠 LLM: ${env.LLM_MODEL} @ ${env.LLM_BASE_URL}`);
  console.log(
    searchEnabled()
      ? `🔍 web search: ${env.SEARCH_PROVIDER}`
      : "🔍 web search: disabled (LLM knowledge fallback)"
  );

  // 2. Telegram bot (strict admin auth inside).
  // grammY awaits getMe + deleteWebhook before onStart; if those hang the
  // HTTP server stays up and everything looks healthy, so flag it loudly.
  const watchdog = setTimeout(() => {
    if (boot.bot === "starting") {
      boot.slow = true;
      console.error("⚠️ Telegram still connecting after 30s — check outbound access to api.telegram.org");
    }
  }, 30_000);

  const bot = createBot();
  // Phase C: the monthly budget cap alerts through the same admin chat.
  // Registered here (not in the cost module) so cost code never owns a bot.
  setBudgetNotifier(async (text) => {
    for (const chunk of splitMessage(text)) {
      await bot.api.sendMessage(Number(ADMIN_CHAT_ID), chunk);
    }
  });
  bot
    .start({
      onStart: (info) => {
        clearTimeout(watchdog);
        boot.bot = "online";
        boot.botUsername = info.username ?? "";
        console.log(`🤖 Telegram bot online as @${info.username}`);
        console.log(`   admin chat: ${env.TELEGRAM_ADMIN_CHAT_ID}`);
        console.log(`   default tenant: ${defaultTenantSlug()}`);
        console.log("   waiting for commands…");
      },
    })
    .catch((err: unknown) => {
      clearTimeout(watchdog);
      const msg = err instanceof Error ? err.message : String(err);
      boot.bot = "error";
      // The token appears inside Telegram URLs — never expose it over HTTP.
      boot.botError = redact(msg);
      console.error(`❌ Could not connect to Telegram: ${msg}`);
      console.error("   Check TELEGRAM_BOT_TOKEN in .env (get a fresh token from @BotFather).");
      process.exit(1);
    });

  console.log(`📤 publishing (PUBLISHER=${env.PUBLISHER}): ${activeAdapters().join(" → ")}`);

  // Jobs cut off by the last shutdown. After createBot(), which registers
  // the delivery handlers, and before the schedulers look for due topics.
  void recoverInterruptedJobs()
    .then(({ rerun, failed }) => {
      if (rerun.length + failed.length > 0) {
        console.log(`[jobs] after restart: ${rerun.length} rerun, ${failed.length} failed`);
      }
    })
    .catch((err) => console.error("[jobs] restart recovery failed:", err));

  // Tier A: competitor watch, rank tracking and the daily digest. Alerts go
  // to the same admin chat the bot uses; the digest is queued as a normal
  // research job so it is delivered and stored like any other brief.
  startScheduler({
    notify: async (text: string) => {
      for (const chunk of splitMessage(text)) {
        await bot.api.sendMessage(Number(ADMIN_CHAT_ID), chunk);
      }
    },
    runDigest: (tenantSlug, prompt) => enqueue(tenantSlug, "research", prompt, { source: "schedule" }),
    log: (message) => console.log(message),
  });

  // Standing topics: topics.yaml decides WHAT refreshes on cadence, this
  // loop only queues it — as a normal job, delivered like any other.
  startTopicScheduler({
    enqueue: (tenantSlug, type, prompt, input) => enqueue(tenantSlug, type, prompt, input),
    log: (message) => console.log(message),
  });

  // Daily online SQLite backup (safe under WAL, keeps BACKUP_KEEP_DAYS days).
  startBackupScheduler((message) => console.log(message));

  const shutdown = (): void => {
    console.log("\nShutting down…");
    stopTopicScheduler();
    stopBackupScheduler();
    bot.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
