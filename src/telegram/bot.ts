import { Bot, GrammyError, HttpError, InputFile, InlineKeyboard } from "grammy";
import { readdirSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { and, desc, eq } from "drizzle-orm";
import { env, ADMIN_CHAT_ID } from "../config.js";
import { db } from "../db/client.js";
import { dossiers, jobs } from "../db/schema.js";
import { enqueue, getJob, recentJobs, researchForJob, runJob, setJobHandlers } from "../jobs/runner.js";
import { loadTenant, listTenants, defaultTenantSlug, type Tenant } from "../tenants/loader.js";
import type { ContentPackage } from "../content/copywriter.js";
import { bookKey, currentChecks, openRights, postClaims, runCheck, runUncheck } from "../checks/checks.js";
import { addText, MAX_FILE_BYTES, runBook } from "../book/commands.js";
import { renderDesign, type DesignBatch } from "../render/pipeline.js";
import { isFile, jobOutputDir, shortReason } from "../render/renderer.js";
import {
  approveAndPublish,
  retryPublish,
  saveDraft,
  regenerateCopy,
  loadPackage,
  getDesignVersion,
  setDesignVersion,
  ApprovalError,
} from "../approvals/queue.js";
import {
  splitMessage,
  formatResearch,
  formatDossier,
  formatScout,
  formatEpisode,
  formatContent,
  formatJsonLd,
  formatStatus,
  scoreLine,
  qualityLine,
  claimLines,
} from "./format.js";
import type { Dossier } from "../dossier/pipeline.js";
import { markReviewed } from "../dossier/review.js";
import type { ScoutReport } from "../channel/scout.js";
import type { EpisodePlan } from "../channel/episode.js";
import {
  shortlistFromReport,
  findBook,
  advanceStage,
  setStage,
  nextStep,
  type ShelfBook,
} from "../channel/shelf.js";
import { routeFreeText } from "./intent.js";

/** jobId → chat that triggered it (results are delivered back there). */
const pendingChats = new Map<string, number>();
/** jobId → summary message carrying the inline approval keyboard. */
const summaries = new Map<string, { chatId: number; messageId: number; text: string }>();

/** The first thing dm says. Commands wait in /help. */
export const startText = (tenant: string): string => `I find, check and draft. You choose, correct and present.

Tell me what you need in plain words, for example "Write a LinkedIn post about the new menu for Ramon Cafe". I ask before I start anything.

What needs you, and what you are making, is on the dashboard: Desk and Work.

You are in ${tenant}. Every command: /help`;

export const HELP = `Plain words work for a post. These are the exact commands.

BOOKS
/scout <topic>       Suggest books to consider, best first
/shortlist <n>        Keep book #n from the newest scout report
/check <id>            List what a book or post still needs from you
/check <id> <n> <note> [link]   Record your own check (put problem before the note if it fails)
/uncheck <id> <n>      Take a check back
/book <id>             A book’s chapters, summaries and AI estimate. Add run, stop or redo <n>. Add a text: send a .txt with this as the caption
/episode <scoutJobId> [#n]  Episode plan, Burmese script opening and cover
/stage <book> <stage> Move a book on: scouted → shortlisted → episode_plan → script_ready → recorded → published (rights-gated)

POSTS
/create <brief>        Write a post for each channel, with images
/create <brief> --research <jobId>   Reuse a research brief
/create <brief> --dossier <id>       Build it on a dossier’s quoted findings
/retry <jobId>         Retry a failed publish (channels that already posted are skipped)
/jsonld <jobId>        The JSON-LD block of a finished post

RESEARCH
/research <topic>      Look a topic up and keep the sources
/dossier <topic|briefId>  Findings with quotes, as PDF and Markdown (add --my/--en)
/reviewed <dossierId>  You have read a Burmese dossier: drops its draft banner

DM
/status                Recent jobs and their states
/tenants               Your workspaces
/tenant <slug>         Switch workspace
/start                 The short welcome
/help                  This list

A finished post arrives with buttons:
✅ Approve & Publish · 🔄 Regenerate Design · ✍️ Regenerate Copy · 💾 Save Draft`;

function defaultTenantSlugSafe(): string {
  try {
    return defaultTenantSlug();
  } catch {
    return "(none)";
  }
}

/** Rendered PNGs for a job, from disk (survives bot restarts). */
function renderedImages(tenantSlug: string, jobId: string): string[] {
  const dir = jobOutputDir(tenantSlug, jobId);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".png"))
    .sort()
    .map((f) => resolve(dir, f));
}

function summaryText(
  job: NonNullable<ReturnType<typeof getJob>>,
  pkg: ContentPackage,
  batch: DesignBatch | null,
  /** Why the images could not be rendered or sent, when they could not. */
  imageProblem?: string
): string {
  const { id: jobId, prompt } = job;
  const claims = postClaims(job, pkg);
  const lines = [
    `🎨 DESIGN PREVIEW · job ${jobId}`,
    batch
      ? `set "${batch.setName}" · ${batch.paths.length} PNG · 1080px wide`
      : `⚠️ no new images (text-only delivery)`,
    ...(imageProblem ? [`⚠️ ${imageProblem}`] : []),
    `🧩 ${pkg.serviceSlug} · ${prompt.slice(0, 60)}${prompt.length > 60 ? "…" : ""}`,
    scoreLine(pkg),
    qualityLine(pkg),
    ``,
    ...claimLines(claims, jobId),
    ``,
    `Full copy + checklists below. Choose an action:`,
    `🧾 JSON-LD on demand: /jsonld ${jobId}`,
  ];
  return lines.join("\n");
}

/** Rights items this shelf book still needs from the operator. */
const rightsOpen = (b: ShelfBook): string[] =>
  openRights(currentChecks(b.tenantSlug, "book", bookKey(b.title, b.author)));

const retryHint = (jobId: string): string =>
  `Retry only what failed: /retry ${jobId}\nIf the error was a timeout, check the page first: the post may already be live.`;

const approvalKeyboard = (jobId: string): InlineKeyboard =>
  new InlineKeyboard()
    .text("✅ Approve & Publish", `ap:${jobId}`)
    .text("🔄 Regenerate Design", `rd:${jobId}`)
    .row()
    .text("✍️ Regenerate Copy", `rc:${jobId}`)
    .text("💾 Save Draft", `sv:${jobId}`);

/**
 * Every command name createBot() registers. The smoke test cross-checks this
 * against HELP, so a new command can never ship undocumented (and HELP can
 * never promise a command that doesn't exist).
 */
const REGISTERED = new Set<string>();
export function registeredCommandNames(): string[] {
  return [...REGISTERED].sort();
}

export function createBot(): Bot {
  const bot = new Bot(env.TELEGRAM_BOT_TOKEN);

  /** Register a command AND record it for the HELP drift check. */
  const cmd = (name: string, handler: Parameters<Bot["command"]>[1]): void => {
    REGISTERED.add(name);
    bot.command(name, handler);
  };

  // ── Strict admin auth: only TELEGRAM_ADMIN_CHAT_ID may talk to us.
  // Covers message handlers AND callback_query handlers alike.
  bot.use(async (ctx, next) => {
    const chatId = ctx.chat?.id;
    if (chatId === undefined || String(chatId) !== ADMIN_CHAT_ID) {
      return; // silently ignore everyone else
    }
    await next();
  });

  const deliver = async (chatId: number, text: string): Promise<void> => {
    for (const chunk of splitMessage(text)) {
      await bot.api.sendMessage(chatId, chunk).catch((err) => {
        console.error("[telegram] failed to deliver result:", err);
      });
    }
  };

  /** Send the rendered PNGs as an album (chunks of ≤10). */
  const sendDesignMedia = async (
    chatId: number,
    paths: string[]
  ): Promise<void> => {
    for (let i = 0; i < paths.length; i += 10) {
      const chunk = paths.slice(i, i + 10);
      if (chunk.length === 1) {
        await bot.api.sendPhoto(chatId, new InputFile(chunk[0]!), {
          caption: chunk[0]!.split("/").pop(),
        });
      } else {
        await bot.api.sendMediaGroup(
          chatId,
          chunk.map((p) => ({
            type: "photo" as const,
            media: new InputFile(p),
            caption: p.split("/").pop(),
          }))
        );
      }
    }
  };

  /** Deliver a finished content package: media + buttons + detail + JSON-LD. */
  const deliverContent = async (jobId: string, pkg: ContentPackage): Promise<void> => {
    const job = getJob(jobId);
    if (!job) return;
    const chatId = pendingChats.get(jobId) ?? Number(ADMIN_CHAT_ID);
    const tenant = loadTenant(job.tenantSlug);

    // 1. Render design (on-demand Chromium, closed in finally).
    let batch: DesignBatch | null = null;
    let imageProblem: string | undefined;
    try {
      batch = await renderDesign(tenant, jobId, pkg, getDesignVersion(job));
    } catch (err) {
      console.error(`[render] job ${jobId} design failed:`, err);
      imageProblem = `Images could not be rendered: ${shortReason(err)}`;
    }

    // 2. Media + summary with approval keyboard.
    const paths = batch?.paths ?? renderedImages(tenant.slug, jobId);
    try {
      if (paths.length) await sendDesignMedia(chatId, paths);
    } catch (err) {
      // Keep going: the approval buttons must arrive even without the images.
      console.error(`[telegram] job ${jobId} image delivery failed:`, err);
      imageProblem = `Images could not be sent: ${shortReason(err)}. See them on the dashboard.`;
    }
    const text = summaryText(job, pkg, batch, imageProblem);
    try {
      const msg = await bot.api.sendMessage(chatId, text, {
        reply_markup: approvalKeyboard(jobId),
      });
      summaries.set(jobId, { chatId, messageId: msg.message_id, text });
    } catch (err) {
      console.error(`[telegram] job ${jobId} preview delivery failed:`, err);
      await deliver(chatId, text);
    }

    // 3. Full copy + checklists. JSON-LD is fetched on demand with
    //    /jsonld <jobId> — dumping raw schema every time is noise.
    await deliver(chatId, formatContent(pkg, jobId, job.prompt));
  };

  /** Send a built file, or say in the chat why it did not arrive. */
  const sendFile = async (
    chatId: number,
    jobId: string,
    name: string,
    send: (file: InputFile) => Promise<unknown>
  ): Promise<void> => {
    const job = getJob(jobId);
    const path = job ? resolve(jobOutputDir(job.tenantSlug, jobId), name) : "";
    if (!path || !isFile(path)) return; // not built: the message above says why
    try {
      await send(new InputFile(path));
    } catch (err) {
      console.error(`[telegram] job ${jobId} ${name} delivery failed:`, err);
      await deliver(
        chatId,
        `⚠️ ${name} for job ${jobId} was created but could not be sent: ${shortReason(err)}\nIt is saved with the job on the server.`
      );
    }
  };

  setJobHandlers({
    onCompleted: async (jobId, type, output, fileError) => {
      const chatId = pendingChats.get(jobId) ?? Number(ADMIN_CHAT_ID);
      pendingChats.delete(jobId);
      if (type === "research") {
        await deliver(chatId, formatResearch(output as never, jobId));
      } else if (type === "dossier") {
        await deliver(chatId, formatDossier(output as Dossier, jobId, fileError));
        await sendFile(chatId, jobId, "dossier.pdf", (file) =>
          bot.api.sendDocument(chatId, file, { caption: "dossier.pdf" })
        );
      } else if (type === "scout") {
        await deliver(chatId, formatScout(output as ScoutReport, jobId));
      } else if (type === "episode") {
        await deliver(chatId, formatEpisode(output as EpisodePlan, jobId, fileError));
        await sendFile(chatId, jobId, "cover.png", (file) =>
          bot.api.sendPhoto(chatId, file, { caption: "cover.png" })
        );
      } else {
        await deliverContent(jobId, output as ContentPackage);
      }
    },
    onFailed: async (jobId, error) => {
      const chatId = pendingChats.get(jobId) ?? Number(ADMIN_CHAT_ID);
      pendingChats.delete(jobId);
      await deliver(
        chatId,
        `❌ Job ${jobId} failed:\n${error.slice(0, 1500)}\n\nFix the input or try again with /create or /research.`
      );
    },
  });

  // ── Simple commands ────────────────────────────────────────────────
  cmd("start", (ctx) => ctx.reply(startText(activeTenant)));
  cmd("help", (ctx) => ctx.reply(HELP));

  cmd("tenants", (ctx) => {
    const lines = listTenants().map((s) => {
      const t = loadTenant(s);
      return `• ${s} — ${t.brand.name} (${t.services.length} services)`;
    });
    ctx.reply(`🏗 TENANTS\n${lines.join("\n") || "(none)"}`);
  });

  cmd("tenant", async (ctx) => {
    const slug = (ctx.match ?? "").toString().trim();
    if (!slug) return ctx.reply(`Usage: /tenant <slug>\nAvailable: ${listTenants().join(", ")}`);
    try {
      loadTenant(slug); // validates
      activeTenant = slug;
      await ctx.reply(`✅ Active tenant switched to "${slug}" for this session.`);
    } catch (err) {
      await ctx.reply(`⚠️ ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  cmd("status", (ctx) => {
    const rows = recentJobs(12).map((j) => ({
      id: j.id,
      type: j.type,
      status: j.status,
      prompt: j.prompt,
      createdAt: j.createdAt,
      error: j.error,
    }));
    return ctx.reply(formatStatus(rows));
  });

  // ── /jsonld <jobId> (raw schema is opt-in, not part of every delivery)
  cmd("jsonld", async (ctx) => {
    const jobId = (ctx.match ?? "").toString().trim();
    if (!jobId) {
      return ctx.reply("Usage: /jsonld <jobId>\ne.g. /jsonld a94705ca");
    }
    const job = getJob(jobId);
    if (!job?.outputJson) {
      return ctx.reply(`❌ No stored content for job ${jobId}.`);
    }
    try {
      const pkg = JSON.parse(job.outputJson) as ContentPackage;
      await deliver(ctx.chat.id, formatJsonLd(pkg));
    } catch (err) {
      await ctx.reply(`⚠️ ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  // ── /research ──────────────────────────────────────────────────────
  cmd("research", async (ctx) => {
    const topic = (ctx.match ?? "").toString().trim();
    if (!topic) return ctx.reply("Usage: /research <topic>\ne.g. /research custom POS for cafes");
    try {
      const jobId = await enqueue(activeTenant, "research", topic);
      pendingChats.set(jobId, ctx.chat.id);
      await ctx.reply(
        `🔬 Research queued · job ${jobId}\nTenant: ${activeTenant}\nI'll post the brief here when it's done.`
      );
    } catch (err) {
      await ctx.reply(`⚠️ ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  // ── /dossier (topic or existing research job id) ─────────────────────
  cmd("dossier", async (ctx) => {
    let arg = (ctx.match ?? "").toString().trim();
    if (!arg) {
      return ctx.reply(
        "Usage: /dossier <topic|researchJobId> [--my|--en]\ne.g. /dossier custom POS for cafes"
      );
    }
    let language: "en" | "my" | undefined;
    const langMatch = arg.match(/\s--(en|my)$/);
    if (langMatch) {
      language = langMatch[1] as "en" | "my";
      arg = arg.replace(/\s--(en|my)$/, "").trim();
    }
    try {
      const tenant = loadTenant(activeTenant);
      const input: Record<string, unknown> = {};
      let topic = arg;
      if (/^[0-9a-f]{8}$/.test(arg)) {
        const brief = researchForJob(arg);
        if (!brief) {
          return ctx.reply(
            `No research brief found for job ${arg} — use a research job id or a free-text topic.`
          );
        }
        input.researchJobId = arg;
        topic = brief.topic;
      }
      input.language = language ?? tenant.channel?.language ?? "en";
      const jobId = await enqueue(activeTenant, "dossier", topic, input);
      pendingChats.set(jobId, ctx.chat.id);
      await ctx.reply(
        `📑 Dossier queued · job ${jobId}\nTenant: ${activeTenant}\nLanguage: ${input.language}\nPDF + Markdown will arrive here when it's done.`
      );
    } catch (err) {
      await ctx.reply(`⚠️ ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  // ── /reviewed <dossierId>: the narrator approved a Burmese dossier ──
  // Clears the draft banner on the dashboard AND rebuilds the PDF without it.
  cmd("reviewed", async (ctx) => {
    const id = (ctx.match ?? "").toString().trim();
    if (!id) {
      return ctx.reply(
        "Usage: /reviewed <dossierId>\ne.g. /reviewed a1b2c3d4 (the id on the dossier's present page)"
      );
    }
    const result = await markReviewed(id);
    if (!result.ok) return ctx.reply(`❌ ${result.reason}`);
    return ctx.reply(
      `✅ Dossier ${result.id} marked reviewed — the draft banner is gone from the dashboard${
        result.regenerated ? " and the PDF" : " (PDF rebuild failed: banner may remain in the file)"
      }.`
    );
  });

  // ── /scout: rank candidate books (channel workspace) ────────────────
  cmd("scout", async (ctx) => {
    const arg = (ctx.match ?? "").toString().trim();
    if (!arg) {
      return ctx.reply(
        "Usage: /scout <topic>\ne.g. /scout public-domain books suitable for Burmese narration"
      );
    }
    try {
      const jobId = await enqueue(activeTenant, "scout", arg);
      pendingChats.set(jobId, ctx.chat.id);
      await ctx.reply(
        `🔍 Book scout queued · job ${jobId}\nTenant: ${activeTenant}\nRanked books + rights arrive here.`
      );
    } catch (err) {
      await ctx.reply(`⚠️ ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  // ── /shortlist <n> — pull #n from the newest scout report onto the Shelf ─
  cmd("shortlist", async (ctx) => {
    const arg = (ctx.match ?? "").toString().trim();
    const n = Number(arg);
    if (!Number.isInteger(n) || n < 1) {
      return ctx.reply(
        "Usage: /shortlist <n>\ne.g. /shortlist 2 — shortlists book #2 from the newest scout report."
      );
    }
    try {
      const tenant = loadTenant(activeTenant);
      if (tenant.brand.kind !== "channel") {
        return ctx.reply("Books belong to a channel workspace. Send /tenant audiobooks first.");
      }
      const row = db
        .select({ payloadJson: dossiers.payloadJson, jobId: dossiers.jobId })
        .from(dossiers)
        .innerJoin(jobs, eq(jobs.id, dossiers.jobId))
        .where(and(eq(jobs.tenantSlug, activeTenant), eq(dossiers.kind, "scout")))
        .orderBy(desc(dossiers.createdAt))
        .limit(1)
        .get();
      if (!row) {
        return ctx.reply("No scout report for this workspace yet — run /scout <topic> first.");
      }
      const report = JSON.parse(row.payloadJson) as ScoutReport;
      const res = shortlistFromReport(report, activeTenant, n, row.jobId);
      if ("error" in res) return ctx.reply(`⚠️ ${res.error}`);
      const b = res.book;
      const step = nextStep(b, tenant.channel ?? null, rightsOpen(b));
      const stepLine =
        step.kind === "command"
          ? `Next: ${step.command}`
          : step.kind === "blocked"
            ? `Next: blocked — ${step.reason}`
            : "Next: nothing — already published.";
      await ctx.reply(
        `⭐ Shortlisted · ${b.title} — ${b.author}\n` +
          `Stage: ${b.stage} · shelf id: ${b.id}\n${stepLine}`
      );
    } catch (err) {
      await ctx.reply(`⚠️ ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  // ── /episode: plan episodes for a scouted book ──────────────────────
  cmd("episode", async (ctx) => {
    let arg = (ctx.match ?? "").toString().trim();
    if (!arg) {
      return ctx.reply(
        "Usage: /episode <scoutJobId> [#n] [--my|--en]\ne.g. /episode a1b2c3d4 #2"
      );
    }
    let language: "en" | "my" | undefined;
    const langMatch = arg.match(/\s--(en|my)$/);
    if (langMatch) {
      language = langMatch[1] as "en" | "my";
      arg = arg.replace(/\s--(en|my)$/, "").trim();
    }
    const m = arg.match(/^([0-9a-f]{8})(?:\s+#(\d+))?$/);
    if (!m) {
      return ctx.reply(
        "Expected a scout job id: /episode <scoutJobId> [#n] — run /scout first."
      );
    }
    try {
      const input: Record<string, unknown> = { scoutJobId: m[1] };
      if (m[2]) input.rank = Number(m[2]);
      if (language) input.language = language;
      const jobId = await enqueue(activeTenant, "episode", "episode plan", input);
      pendingChats.set(jobId, ctx.chat.id);
      await ctx.reply(
        `🎧 Episode plan queued · job ${jobId}\nScout job: ${m[1]}${m[2] ? ` · book #${m[2]}` : " · top-ranked book"}\nPlan + cover arrive here.`
      );
    } catch (err) {
      await ctx.reply(`⚠️ ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  // ── /stage <book> <stage> — advance a shelf book (rights-gated in code) ─
  cmd("stage", async (ctx) => {
    const arg = (ctx.match ?? "").toString().trim();
    const m = arg.match(/^(.+?)\s+([A-Za-z_]+)$/);
    if (!m) {
      return ctx.reply(
        "Usage: /stage <book> <stage>\n<book> = shelf id or title · stages: scouted → shortlisted → episode_plan → script_ready → recorded → published\ne.g. /stage ab12cd34 script_ready"
      );
    }
    try {
      const tenant = loadTenant(activeTenant);
      if (tenant.brand.kind !== "channel") {
        return ctx.reply("Books belong to a channel workspace. Send /tenant audiobooks first.");
      }
      const book = findBook(activeTenant, m[1]!.trim());
      if (!book) {
        return ctx.reply(`No shelf book matches "${m[1]!.trim()}" — see Work on the dashboard.`);
      }
      const res = advanceStage(book, m[2]!, tenant.channel ?? null, rightsOpen(book));
      if (!res.ok) return ctx.reply(`❌ ${book.title}: ${res.reason}${rightsOpen(book).length ? `\nSee the list: /check ${book.id}` : ""}`);
      setStage(book.id, res.stage); // jobId kept — only the stage changes
      const moved: ShelfBook = { ...book, stage: res.stage };
      const step = nextStep(moved, tenant.channel ?? null, rightsOpen(book));
      const stepLine =
        step.kind === "command"
          ? `Next: ${step.command}`
          : step.kind === "blocked"
            ? `Next: blocked — ${step.reason}`
            : "Next: nothing — this book is published.";
      await ctx.reply(`✅ ${book.title} → ${res.stage}\n${stepLine}`);
    } catch (err) {
      await ctx.reply(`⚠️ ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  // ── /check, /uncheck: the operator's own checks ─────────────────────
  for (const [name, run] of [["check", runCheck], ["uncheck", runUncheck]] as const) {
    cmd(name, async (ctx) => {
      const arg = (ctx.match ?? "").toString();
      let reply: string;
      try {
        reply = arg.trim()
          ? run(activeTenant, arg, String(ctx.chat.id))
          : "Usage: /check <id> to list, /check <id> <number> <what you found> <link> to record, /uncheck <id> <number> to take back.\nThe ID is on the book’s or post’s dashboard page.";
      } catch (err) {
        console.error(`[checks] /${name} failed:`, err);
        reply = `⚠️ Not saved: ${shortReason(err)}`;
      }
      for (const chunk of splitMessage(reply)) await ctx.reply(chunk, { link_preview_options: { is_disabled: true } });
    });
  }

  // ── /book: a book's text, chapter summaries and core concepts ───────
  const say = async (chatId: number, text: string): Promise<void> => {
    for (const chunk of splitMessage(text)) await bot.api.sendMessage(chatId, chunk, { link_preview_options: { is_disabled: true } });
  };
  cmd("book", async (ctx) => {
    const chatId = ctx.chat.id;
    let reply: string;
    try {
      reply = runBook(activeTenant, (ctx.match ?? "").toString(), (text) => say(chatId, text));
    } catch (err) {
      console.error("[book] /book failed:", err);
      reply = `⚠️ ${shortReason(err)}`;
    }
    await say(chatId, reply);
  });

  bot.on("message:document", async (ctx) => {
    const { document: doc, caption = "" } = ctx.message;
    const id = caption.trim().match(/^\/book(?:@\w+)?\s+(\S+)$/i)?.[1]?.toLowerCase();
    if (!id) return ctx.reply("To add a book’s text, send the .txt file with the caption /book <id>. The ID is on the book’s dashboard page.");
    const name = doc.file_name ?? "book.txt";
    if (!/\.txt$/i.test(name)) return ctx.reply("⚠️ Not saved: send a plain .txt file.");
    if ((doc.file_size ?? 0) > MAX_FILE_BYTES) return ctx.reply("⚠️ Not saved: the file is over 5 MB.");
    const tenant = activeTenant;
    let reply: string;
    try {
      const file = await ctx.getFile();
      const res = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${file.file_path}`, {
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) throw new Error(`Telegram did not hand over the file (${res.status}).`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length > MAX_FILE_BYTES) throw new Error("The file is over 5 MB.");
      reply = addText(tenant, id, name, bytes);
    } catch (err) {
      // The download address holds the bot token: it must reach neither the chat nor the log.
      const why = shortReason(err).split(env.TELEGRAM_BOT_TOKEN).join("<token>");
      console.error(`[book] text for ${id} not saved: ${why}`);
      reply = `⚠️ Not saved: ${why}`;
    }
    await say(ctx.chat.id, reply);
  });

  // ── /retry <jobId>: rerun only the publishers that failed ───────────
  cmd("retry", async (ctx) => {
    const jobId = (ctx.match ?? "").toString().trim();
    if (!jobId) return ctx.reply("Usage: /retry <jobId>");
    try {
      const job = getJob(jobId);
      const pkg = job?.type === "create" ? loadPackage(job) : null;
      if (!job || !pkg) return ctx.reply(`No content job "${jobId}".`);
      const outcome = await retryPublish(job.id, pkg, renderedImages(job.tenantSlug, job.id));
      const details = outcome.results
        .map((r) => `${r.ok ? "✅" : "❌"} ${r.adapter}: ${r.detail}`)
        .join("\n");
      await deliver(
        ctx.chat.id,
        outcome.published
          ? `🚀 Job ${job.id} published.\n${details}`
          : `⚠️ Job ${job.id} still not fully published:\n${details}\n\n${retryHint(job.id)}`
      );
    } catch (err) {
      await ctx.reply(`⚠️ ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  // ── /create (also handles free text) ───────────────────────────────
  interface ReplyCtx {
    reply(text: string): Promise<unknown>;
    chat: { id: number };
  }
  const handleCreate = async (ctx: ReplyCtx, raw: string): Promise<void> => {
    let brief = raw.trim();
    let researchJobId: string | undefined;
    let dossierId: string | undefined;

    const withResearch = brief.match(/--research\s+(\S+)/);
    if (withResearch) {
      researchJobId = withResearch[1];
      brief = brief.replace(withResearch[0], "").trim();
    }
    const withDossier = brief.match(/--dossier\s+(\S+)/);
    if (withDossier) {
      dossierId = withDossier[1];
      brief = brief.replace(withDossier[0], "").trim();
    }
    if (!brief) {
      await ctx.reply(
        "Usage: /create <campaign brief>\ne.g. /create LinkedIn post about our QR ordering system for cafes\nOptional: --research <jobId> · --dossier <id>"
      );
      return;
    }
    try {
      const input =
        researchJobId || dossierId
          ? {
              ...(researchJobId ? { researchJobId } : {}),
              ...(dossierId ? { dossierId } : {}),
            }
          : undefined;
      const jobId = await enqueue(activeTenant, "create", brief, input);
      pendingChats.set(jobId, ctx.chat.id);
      await ctx.reply(
        `✍️ Content job queued · job ${jobId}\nTenant: ${activeTenant}` +
          `${researchJobId ? `\nUsing research brief: ${researchJobId}` : ""}` +
          `${dossierId ? `\nUsing dossier: ${dossierId}` : ""}` +
          `\nCopy + design preview + approval buttons will arrive here shortly.`
      );
    } catch (err) {
      await ctx.reply(`⚠️ ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  cmd("create", async (ctx) => {
    await handleCreate(ctx, (ctx.match ?? "").toString());
  });

  /** Free-text briefs waiting for a yes, by message id. Lost on a restart, and then the button says so. */
  const askedBriefs = new Map<string, { text: string; tenant: string }>();

  bot.on("message:text", async (ctx) => {
    const text = ctx.message.text.trim();
    if (text.startsWith("/")) {
      await ctx.reply("Unknown command. Try /help.");
      return;
    }
    // Route by intent: a brief is offered as a job, anything else gets a short
    // reply. Free text never starts paid work without a yes: a chatty message
    // can look like a brief. /create still starts at once.
    try {
      const routed = await routeFreeText(text);
      if (routed.intent === "create") {
        const key = String(ctx.message.message_id);
        askedBriefs.set(key, { text, tenant: activeTenant });
        await ctx.reply(`Shall I write a post from this for ${activeTenant}? It uses paid AI.`, {
          reply_markup: new InlineKeyboard().text("Yes, write it", `go:${key}`).text("No", `no:${key}`),
        });
      } else {
        await ctx.reply(routed.reply);
      }
    } catch (err) {
      await ctx.reply(`⚠️ ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  // ── Approval queue callbacks ───────────────────────────────────────
  const finalizeSummary = async (
    jobId: string,
    statusLine: string,
    keepKeyboard = false
  ): Promise<void> => {
    const summary = summaries.get(jobId);
    if (!summary) return;
    try {
      await bot.api.editMessageText(summary.chatId, summary.messageId, `${summary.text}\n\n${statusLine}`, keepKeyboard
        ? { reply_markup: approvalKeyboard(jobId) }
        : { reply_markup: { inline_keyboard: [] } });
    } catch (err) {
      console.error(`[telegram] summary edit failed for ${jobId}:`, err);
    }
  };

  bot.on("callback_query:data", async (ctx) => {
    const data = ctx.callbackQuery.data;
    const [action, jobId] = data.split(":");
    const chatId = ctx.chat?.id ?? Number(ADMIN_CHAT_ID);

    try {
      if (action === "go" || action === "no") {
        const asked = askedBriefs.get(jobId ?? "");
        askedBriefs.delete(jobId ?? ""); // first: a double tap must not start two jobs
        await ctx.answerCallbackQuery();
        await ctx.editMessageReplyMarkup().catch((err) => console.error("[telegram] could not remove the buttons:", err));
        if (!asked) await deliver(chatId, "That question is no longer open. Send the message again.");
        else if (action === "no") await deliver(chatId, "Okay, nothing started.");
        else if (asked.tenant !== activeTenant) {
          await deliver(chatId, `You have switched from ${asked.tenant} to ${activeTenant} since. Nothing started. Send the message again.`);
        } else await handleCreate({ reply: (t) => ctx.reply(t), chat: { id: chatId } }, asked.text);
        return;
      }
      const job = getJob(jobId ?? "");
      if (!job || job.type !== "create") {
        await ctx.answerCallbackQuery({ text: `❌ Unknown content job "${jobId}"` });
        return;
      }
      const pkg = loadPackage(job);
      if (!pkg) {
        await ctx.answerCallbackQuery({ text: `❌ Job ${jobId} has no stored content` });
        return;
      }

      switch (action) {
        case "ap": {
          await ctx.answerCallbackQuery({ text: "🚀 Publishing…" });
          const images = renderedImages(job.tenantSlug, job.id);
          const outcome = await approveAndPublish(job.id, chatId, pkg, images);
          const details = outcome.results
            .map((r) => `${r.ok ? "✅" : "❌"} ${r.adapter}: ${r.detail}`)
            .join("\n");
          await finalizeSummary(
            job.id,
            outcome.published
              ? `✅ PUBLISHED · ${new Date().toISOString().slice(0, 16).replace("T", " ")}\n${details}`
              : `⚠️ APPROVED, publish had issues:\n${details}`,
            false
          );
          await deliver(chatId, outcome.published
            ? `🚀 Job ${job.id} published via ${outcome.results.map((r) => r.adapter).join(", ")}.\n${details}`
            : `⚠️ Job ${job.id} approved but not fully published:\n${details}\n\n${retryHint(job.id)}`);
          break;
        }

        case "sv": {
          await ctx.answerCallbackQuery({ text: "💾 Saved as draft (archived)" });
          saveDraft(job.id, chatId);
          await finalizeSummary(job.id, `💾 SAVED DRAFT · archived locally, nothing published.`, false);
          break;
        }

        case "rd": {
          await ctx.answerCallbackQuery({ text: "🎨 Rendering a new design set…" });
          const version = (getDesignVersion(job) + 1) % 3;
          setDesignVersion(job.id, version);
          const tenant = loadTenant(job.tenantSlug);
          const batch = await renderDesign(tenant, job.id, pkg, version);
          await finalizeSummary(
            job.id,
            `🔄 REGENERATED DESIGN · set "${batch.setName}" below (old buttons stay valid).`,
            true
          );
          await sendDesignMedia(chatId, batch.paths);
          const msg = await bot.api.sendMessage(
            chatId,
            summaryText(job, pkg, batch),
            { reply_markup: approvalKeyboard(job.id) }
          );
          summaries.set(job.id, { chatId, messageId: msg.message_id, text: summaryText(job, pkg, batch) });
          break;
        }

        case "rc": {
          await ctx.answerCallbackQuery({ text: "✍️ Regenerating copy…" });
          const childId = regenerateCopy(job.id);
          pendingChats.set(childId, chatId);
          await finalizeSummary(job.id, `✍️ COPY REGENERATING · new job ${childId} will arrive with fresh copy + design.`, false);
          void runJob(childId);
          break;
        }

        default:
          await ctx.answerCallbackQuery({ text: `Unknown action "${action}"` });
      }
    } catch (err) {
      const msg =
        err instanceof ApprovalError || err instanceof Error ? err.message : String(err);
      console.error(`[approval] ${data} failed:`, err);
      await ctx
        .answerCallbackQuery({ text: `❌ ${msg.slice(0, 180)}` })
        .catch(() => undefined);
    }
  });

  // ── Error handling ─────────────────────────────────────────────────
  bot.catch((err) => {
    const e = err.error;
    if (e instanceof GrammyError) {
      console.error("[telegram] API error:", e.description);
    } else if (e instanceof HttpError) {
      console.error("[telegram] network error:", e);
    } else {
      console.error("[telegram] unknown error:", e);
    }
  });

  return bot;
}

/** Session-level active tenant (first configured tenant by default). */
let activeTenant = defaultTenantSlugSafe();

export function getActiveTenant(): string {
  return activeTenant;
}
