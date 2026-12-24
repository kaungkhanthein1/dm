import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { dossiers, jobs } from "../db/schema.js";
import { loadTenant } from "../tenants/loader.js";
import { exportDossier } from "./export.js";
import { dossierSchema } from "./pipeline.js";

/**
 * Narrator review flag (Phase A3).
 *
 * A Burmese dossier is a DRAFT until the narrator says otherwise — the UI and
 * the PDF both say so, and `/reviewed <id>` is the only thing that clears it.
 * The flag lives in code (a timestamp column), never in the model's payload.
 */

export type ReviewResult =
  | { ok: true; id: string; regenerated: boolean }
  | { ok: false; reason: string };

/** Mark a Burmese dossier reviewed and rebuild its PDF without the banner. */
export async function markReviewed(id: string): Promise<ReviewResult> {
  const row = (
    await db
      .select({ d: dossiers, tenantSlug: jobs.tenantSlug })
      .from(dossiers)
      .innerJoin(jobs, eq(jobs.id, dossiers.jobId))
      .where(eq(dossiers.id, id))
      .limit(1)
  )[0];
  if (!row) return { ok: false, reason: `no dossier ${id} in the Library` };
  if (row.d.kind !== "dossier" || row.d.language !== "my") {
    return {
      ok: false,
      reason: `${id} is a ${row.d.kind} (${row.d.language}) — only Burmese dossiers carry the draft banner`,
    };
  }

  db.update(dossiers).set({ reviewedAt: new Date() }).where(eq(dossiers.id, id)).run();

  // The PDF carries the same banner — rebuild it without one. Failure here
  // never rolls the flag back: the dashboard banner is already gone, and the
  // caller reports the stale PDF honestly.
  try {
    const payload = dossierSchema.parse(JSON.parse(row.d.payloadJson));
    await exportDossier(payload, loadTenant(row.tenantSlug), row.d.jobId, true);
    return { ok: true, id, regenerated: true };
  } catch (err) {
    console.warn(
      `[review] ${id}: flag set but PDF rebuild failed:`,
      err instanceof Error ? err.message : err
    );
    return { ok: true, id, regenerated: false };
  }
}
