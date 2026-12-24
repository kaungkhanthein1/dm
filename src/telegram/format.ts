import type { ResearchBrief } from "../research/pipeline.js";
import { hasQuotedEvidence } from "../research/evidence.js";
import type { ContentPackage, ChannelVariant } from "../content/copywriter.js";
import { isOpen, type CheckedClaim } from "../checks/checks.js";
import type { Dossier } from "../dossier/pipeline.js";
import { computeReliability, formatTiers } from "../dossier/reliability.js";
import type { ScoutReport } from "../channel/scout.js";
import type { EpisodePlan } from "../channel/episode.js";
import type { SeoCheck, SeoReport } from "../content/seo.js";
import type { AeoReport } from "../content/aeo.js";
import type { GeoReport } from "../content/geo.js";

const TG_LIMIT = 4096;

/** Split a long string into Telegram-safe chunks on line boundaries. */
export function splitMessage(text: string, limit = TG_LIMIT - 200): string[] {
  if (text.length <= limit) return [text];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > limit) {
    let cut = remaining.lastIndexOf("\n", limit);
    if (cut < limit * 0.5) cut = limit;
    chunks.push(remaining.slice(0, cut));
    remaining = remaining.slice(cut).replace(/^\n+/, "");
  }
  if (remaining.trim()) chunks.push(remaining);
  return chunks;
}

function failedChecks(checks: SeoCheck[]): string {
  const failed = checks.filter((c) => !c.passed);
  if (!failed.length) return "✅ all checks passed";
  return failed.map((c) => `  ✗ ${c.name} — ${c.detail}`).join("\n");
}

function reportLine(name: string, r: { score: number; maxScore: number }): string {
  return `${name}: ${r.score}/${r.maxScore}`;
}

export function formatScout(report: ScoutReport, jobId: string): string {
  const lines: string[] = [];
  lines.push(
    `🔍 BOOK SCOUT  ·  job ${jobId}  ·  ${report.language === "my" ? "Burmese (my)" : "English (en)"}`
  );
  lines.push(`📌 ${report.topic}`);
  lines.push("");
  if (!report.books.length) {
    lines.push(
      "No verified sources were read, so no books are shipped — never pad, never invent."
    );
    return lines.join("\n");
  }
  for (const b of report.books) {
    const rights = `${b.rights.status} · ${b.rights.jurisdiction} · ${b.rights.textProvenance.kind}`;
    lines.push(
      `${b.rank}. ${b.title} — ${b.author}  _(${b.compositeScore}/10)_`
    );
    lines.push(`   story ${b.scores.storyStrength} · fit ${b.scores.burmeseFit} · edition ${b.scores.existingBurmeseEdition}`);
    lines.push(
      `   📜 ${rights} → ${b.reading.mode === "full-reading" ? "✅ full reading" : "⚠️ commentary only"}`
    );
    lines.push(`   ${b.reading.reason}`);
    lines.push(`   🔗 ${b.source.url}`);
    lines.push("");
  }
  lines.push(
    `📚 On the Shelf: /shortlist <n> shortlists #n (1–${report.books.length}); stages advance with /stage <book> <stage>.`
  );
  return lines.join("\n").trimEnd();
}

export function formatEpisode(plan: EpisodePlan, jobId: string, fileError?: string): string {
  const lines: string[] = [];
  lines.push(
    `🎧 EPISODE PLAN  ·  job ${jobId}  ·  ${plan.language === "my" ? "Burmese (my)" : "English (en)"}`
  );
  lines.push(`📌 ${plan.book.title} — ${plan.book.author}`);
  lines.push(
    `Mode: ${plan.mode === "full-reading" ? "✅ full reading" : "⚠️ commentary only"}`
  );
  lines.push("");
  lines.push(`📺 EPISODES (${plan.episodes.length})`);
  for (const e of plan.episodes) {
    lines.push(
      `${e.n}. ${e.title} (${e.minutes} min)${e.verbatim ? " · verbatim" : ""} — ${e.summary}`
    );
  }
  lines.push("");
  lines.push("🗣 SCRIPT OPENING (draft — needs the narrator's review)");
  lines.push(plan.scriptOpening || "—");
  lines.push("");
  lines.push(`Title my: ${plan.titles.my}`);
  lines.push(`Title en: ${plan.titles.en}`);
  if (plan.description.my || plan.description.en) {
    if (plan.description.my) lines.push(`Desc my: ${plan.description.my}`);
    if (plan.description.en) lines.push(`Desc en: ${plan.description.en}`);
  }
  lines.push(`Keywords my: ${plan.keywords.my.join(", ")}`);
  lines.push(`Keywords en: ${plan.keywords.en.join(", ")}`);
  lines.push("");
  lines.push(`📝 NOTES\n${plan.notes || "—"}`);
  lines.push("");
  lines.push(
    fileError
      ? `⚠️ COVER NOT CREATED: ${fileError}\nThe plan above is saved on the dashboard. Run /episode again to retry the cover.`
      : "Cover + thumbnail saved with the job's outputs."
  );
  return lines.join("\n");
}

export function formatDossier(d: Dossier, jobId: string, fileError?: string): string {
  const lines: string[] = [];
  const rel = computeReliability(d);
  lines.push(
    `📑 DOSSIER  ·  job ${jobId}  ·  ${d.language === "my" ? "Burmese (my)" : "English (en)"}`
  );
  lines.push(`📌 ${d.topic}`);
  if (rel.thin) {
    lines.push(`⚠️ THIN — NOT PRESENTATION-READY: ${rel.reasons.join("; ")}`);
  }
  lines.push(
    `Reliability: ${rel.independentDomains} domains · tiers: ${formatTiers(rel.sourcesByTier)} · freshness: ${rel.freshnessRange.label} · single-source: ${Math.round(rel.singleSourceShare * 100)}% (${rel.singleSourceClaims}/${rel.totalClaims})`
  );
  lines.push("");
  lines.push(d.summary);
  lines.push("");
  lines.push(`🔎 KEY FINDINGS (${d.findings.length})`);
  if (!d.findings.length) lines.push("  (none verified — nothing to claim)");
  d.findings.forEach((f, i) => {
    const tag = f.confidence + (f.singleSource ? " · ⚠ single source" : "");
    lines.push(`${i + 1}. ${f.claim}  _(${tag})_`);
    for (const e of f.evidence) lines.push(`   “${e.excerpt.slice(0, 120)}” — ${e.url}`);
  });
  lines.push("");
  lines.push(`📚 TOP REFERENCES (${d.references.length})`);
  d.references.slice(0, 8).forEach((r) =>
    lines.push(`${r.rank}. ${r.domain} · ${r.authorityScore}/100 · ${r.why}\n   ${r.url}`)
  );
  lines.push("");
  lines.push(`🎤 TALKING POINTS`);
  d.talkingPoints.forEach((t, i) => lines.push(`${i + 1}. ${t}`));
  lines.push("");
  lines.push(`✍️ SAMPLES (${d.samples.kind})`);
  for (const s of d.samples.items) lines.push(`• ${s.title}`);
  lines.push("");
  lines.push(`⚠️ NOTES\n${d.notes || "—"}`);
  lines.push("");
  lines.push(
    fileError
      ? `⚠️ PDF NOT CREATED: ${fileError}\nThe dossier above is saved on the dashboard. Run /dossier again to retry the PDF.`
      : "PDF + Markdown saved with the job's outputs."
  );
  return lines.join("\n");
}

export function formatResearch(brief: ResearchBrief, jobId: string): string {  const lines: string[] = [];
  lines.push(`🔬 RESEARCH BRIEF  ·  job ${jobId}`);
  lines.push(`📌 ${brief.topic}`);
  if (!hasQuotedEvidence(brief)) {
    lines.push(`⚠️ NO QUOTED SOURCES: ${brief.sourceNote ?? "No claim in this brief has a quoted passage behind it."}`);
    lines.push("Treat everything below as the AI's general knowledge. Do not quote it as fact.");
  } else if (brief.sourceNote) {
    lines.push(`⚠️ ${brief.sourceNote}`);
  }
  lines.push("");
  lines.push(`🎯 ${brief.objective}`);
  lines.push("");
  lines.push(`😖 PAIN POINTS (${brief.painPoints.length})`);
  brief.painPoints.forEach((p, i) => lines.push(`${i + 1}. ${p}`));
  lines.push("");
  lines.push(`📈 TRENDING ANGLES`);
  brief.trendingAngles.forEach((a, i) => lines.push(`${i + 1}. ${a}`));
  lines.push("");
  lines.push(`🔑 KEYWORD CLUSTERS`);
  for (const c of brief.keywordClusters) {
    lines.push(`• ${c.cluster}: ${c.keywords.join(", ")}`);
  }
  lines.push("");
  lines.push(`🌐 HIGH-SIGNAL COMMUNITIES (${brief.communities.length})`);
  brief.communities.forEach((c, i) => {
    lines.push(`${i + 1}. ${c.name} (${c.platform})${c.url ? `\n   ${c.url}` : ""}`);
    lines.push(`   → ${c.why}`);
  });
  lines.push("");
  lines.push(`💬 OUTREACH ANGLES`);
  brief.outreachAngles.forEach((a, i) => lines.push(`${i + 1}. ${a}`));
  lines.push("");
  lines.push(`💡 CONTENT IDEAS`);
  brief.contentIdeas.forEach((a, i) => lines.push(`${i + 1}. ${a}`));
  if (brief.sources.length) {
    lines.push("");
    lines.push(`📚 SOURCES`);
    brief.sources.slice(0, 10).forEach((s) => lines.push(`• ${s.title} — ${s.url}`));
  }
  lines.push("");
  lines.push(`Status: completed · full JSON stored in DB`);
  return lines.join("\n");
}

function formatChannel(v: ChannelVariant): string {
  return [
    `━━ ${v.channel.toUpperCase()} ━━ ${v.caption.length}/${v.charLimit} chars${v.withinLimit ? " ✅" : " ❌ OVER LIMIT"}`,
    `Score: ${v.report.score}/${v.report.maxScore}`,
    "",
    v.caption,
    "",
  ].join("\n");
}

export function formatContent(pkg: ContentPackage, jobId: string, brief: string): string {
  const lines: string[] = [];
  lines.push(`✍️ CONTENT PACKAGE  ·  job ${jobId}`);
  lines.push(`📝 ${brief.slice(0, 120)}${brief.length > 120 ? "…" : ""}`);
  lines.push(`🧩 service: ${pkg.serviceSlug}`);
  const q = pkg.quality ?? {
    grounded: false,
    repaired: false,
    editorApplied: false,
    specFailures: [] as string[],
    substanceIssues: [] as string[],
  };
  const groundingInfo = pkg.grounding ?? { source: "none" as const, topic: "" };
  const substance: number | undefined = pkg.scores.substance;
  lines.push(
    `📊 scores — SEO ${pkg.scores.seo}/100 · AEO ${pkg.scores.aeo}/100 · GEO ${pkg.scores.geo}/100 · SUBSTANCE ${
      substance === undefined ? "n/a" : `${substance}/100`
    } · overall ${pkg.scores.total}/100`
  );
  const grounding =
    groundingInfo.source === "none"
      ? "⚠️ no research brief"
      : !q.grounded
        ? `⚠️ NOT GROUNDED: no quoted sources. ${groundingInfo.note ?? ""}`.trim()
      : `🔎 grounded: ${groundingInfo.source === "auto" ? "auto-research" : "linked brief"}${groundingInfo.topic ? ` (${groundingInfo.topic})` : ""}`;
  const passes = [
    q.repaired ? "🔧 spec-repair" : null,
    q.editorApplied ? "🩺 editor pass" : null,
    q.specFailures.length ? `❌ ${q.specFailures.length} spec failure(s)` : "✅ specs met",
    q.substanceIssues.length
      ? `⚠️ ${q.substanceIssues.length} substance issue(s)`
      : "✅ substance clean",
  ]
    .filter(Boolean)
    .join(" · ");
  lines.push(`${grounding}\n${passes}`);
  if (q.specFailures.length) {
    q.specFailures.slice(0, 5).forEach((f) => lines.push(`  ✗ ${f}`));
  }
  if (q.substanceIssues.length) {
    q.substanceIssues.slice(0, 5).forEach((f) => lines.push(`  ✗ ${f}`));
  }
  lines.push("");

  for (const v of pkg.channels) lines.push(formatChannel(v));

  lines.push("━━ SHORT-FORM SCRIPT ━━");
  lines.push(pkg.shortFormScript);
  lines.push("");

  lines.push("━━ WEB / BLOG SNIPPET ━━");
  lines.push(`Title: ${pkg.webSnippet.title}`);
  lines.push(`Meta:  ${pkg.webSnippet.metaDescription}`);
  lines.push(`H2/H3: ${pkg.webSnippet.headings.join(" | ")}`);
  lines.push("");
  lines.push(pkg.webSnippet.body);
  lines.push("");

  lines.push("━━ AEO ANSWER BLOCK ━━");
  lines.push(`Q: ${pkg.aeoReport.answerBlock.question}`);
  lines.push(`A: ${pkg.aeoReport.answerBlock.answer}`);
  lines.push("");

  lines.push("━━ CHECKLISTS ━━");
  lines.push(
    `SEO ${reportLine("", pkg.seoReport)} — failed:\n${failedChecks(pkg.seoReport.checks)}`
  );
  lines.push("");
  lines.push(
    `AEO ${reportLine("", pkg.aeoReport)} — failed:\n${failedChecks(pkg.aeoReport.checks)}`
  );
  lines.push("");
  lines.push(
    `GEO ${reportLine("", pkg.geoReport)} — failed:\n${failedChecks(pkg.geoReport.checks)}`
  );
  lines.push("");

  lines.push(`🌐 TARGET COMMUNITIES (${pkg.targetCommunities.length})`);
  pkg.targetCommunities.forEach((c, i) => {
    lines.push(`${i + 1}. ${c.name} (${c.platform})${c.url ? ` — ${c.url}` : ""}`);
    lines.push(`   → ${c.why}`);
  });

  lines.push("");
  lines.push(
    "🧬 JSON-LD follows in the next message · 🎨 design preview + approval buttons were sent above"
  );
  return lines.join("\n");
}

/** Scores line — tolerant of packages stored before substance existed. */
export function scoreLine(pkg: ContentPackage): string {
  const s = pkg.scores as Partial<ContentPackage["scores"]>;
  const substance = s.substance;
  return `📊 SEO ${s.seo} · AEO ${s.aeo} · GEO ${s.geo}${
    typeof substance === "number" ? ` · substance ${substance}` : ""
  } · overall ${s.total}/100`;
}

/** Grounding/quality provenance line — same tolerance for old jobs. */
export function qualityLine(pkg: ContentPackage): string {
  const q = pkg.quality as Partial<ContentPackage["quality"]> | undefined;
  if (!q || typeof q.grounded !== "boolean") {
    return "🔎 legacy package (no quality metadata)";
  }
  return q.grounded
    ? `🔎 grounded · ${q.repaired ? "🔧 repaired" : "specs met"}${q.editorApplied ? " · 🩺 edited" : ""}`
    : `⚠️ NOT GROUNDED: no quoted sources behind this post. Check every claim before approving.${
        pkg.grounding?.note ? ` ${pkg.grounding.note}` : ""
      }`;
}

/** Numbers and client names with nothing behind them, for the approval message. */
export function claimLines(claims: CheckedClaim[], jobId: string): string[] {
  const missing = claims.filter(isOpen);
  const rest = "Only numbers and client names are checked. Read everything else yourself.";
  if (!missing.length) return [`🔢 No number or client name without a source. ${rest}`];
  const clip = (s: string): string => (s.length > 140 ? `${s.slice(0, 139)}…` : s);
  return [
    `⚠️ ${missing.length} WITHOUT A SOURCE. Fix or cut before approving:`,
    ...missing.slice(0, 6).map((c) => `${c.n ?? "•"}. ${c.text} (${c.where.join(", ")}): “${clip(c.sentences[0] ?? "")}”`),
    ...(missing.length > 6 ? [`• and ${missing.length - 6} more: ${clip(missing.slice(6).map((c) => c.text).join(", "))}`] : []),
    `Checked one? /check ${jobId} <number> <what you found> <link>`,
    rest,
  ];
}

export function formatJsonLd(pkg: ContentPackage): string {
  return `🧬 JSON-LD STRUCTURED DATA (paste into <head>)\n\n${JSON.stringify(pkg.jsonLd, null, 2)}`;
}

export function formatStatus(
  rows: Array<{ id: string; type: string; status: string; prompt: string; createdAt: Date; error: string | null }>
): string {
  if (!rows.length) return "📭 No jobs yet. Try /research <topic> or /create <brief>.";
  const lines = ["📊 RECENT JOBS", ""];
  for (const r of rows) {
    const icon =
      r.status === "failed" ? "❌" :
      r.status === "awaiting_approval" ? "🟡" :
      r.status === "completed" ? "✅" :
      r.status === "running" ? "🔄" :
      r.status === "published" ? "🚀" :
      r.status === "approved" ? "🟢" :
      r.status === "archived" ? "💾" :
      r.status === "regenerating" ? "✍️" :
      r.status === "draft" ? "📝" : "⏳";
    lines.push(
      `${icon} ${r.id} · ${r.type} · ${r.status} · ${r.createdAt.toISOString().slice(0, 16).replace("T", " ")}`
    );
    lines.push(`   ${r.prompt.slice(0, 90)}${r.prompt.length > 90 ? "…" : ""}`);
    if (r.error) lines.push(`   error: ${r.error.slice(0, 120)}`);
  }
  lines.push("");
  lines.push("Use /research <topic> · /create <brief> · /status");
  return lines.join("\n");
}

export type { SeoReport, AeoReport, GeoReport };
