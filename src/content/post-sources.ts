import { eq, inArray } from "drizzle-orm";
import { db } from "../db/client.js";
import { dossiers, jobs, researchBriefs } from "../db/schema.js";

/** Research a post was written from, as stored. */
export interface PostSource {
  kind: "dossier" | "brief";
  id: string;
  topic: string;
  payload: Record<string, unknown>;
}

function parse(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    return (JSON.parse(raw) as Record<string, unknown> | null) ?? {};
  } catch (err) {
    console.error("[claims] stored JSON could not be read:", err);
    return {};
  }
}

/** Follows the same links the job runner used to ground the post. */
export function postSources(j: Pick<typeof jobs.$inferSelect, "id" | "inputJson" | "outputJson">): PostSource[] {
  const input = parse(j.inputJson) as { dossierId?: string; researchJobId?: string; regenerateOf?: string };
  const pkg = parse(j.outputJson) as { grounding?: { dossierId?: string } };
  const found: PostSource[] = [];
  const dossierId = input.dossierId ?? pkg.grounding?.dossierId;
  const d = dossierId ? db.select().from(dossiers).where(eq(dossiers.id, dossierId)).get() : undefined;
  if (d) found.push({ kind: "dossier", id: d.id, topic: d.topic, payload: parse(d.payloadJson) });

  const jobIds = [input.researchJobId, input.regenerateOf, j.id].filter((x): x is string => Boolean(x));
  const briefs = db.select().from(researchBriefs).where(inArray(researchBriefs.jobId, jobIds)).all();
  for (const id of jobIds) {
    const b = briefs.find((x) => x.jobId === id);
    if (b) found.push({ kind: "brief", id: b.id, topic: b.topic, payload: parse(b.briefJson) });
  }
  return found;
}
