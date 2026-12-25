/**
 * What the team did, one line per job in OUTPUT_ROOT/<ws>/team.jsonl, and who is at work
 * now. The lock is one file for the whole machine: two models at once would not fit in it.
 */
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import { OUTPUT_ROOT } from "../render/renderer.js";

const doneSchema = z.object({
  at: z.string(),
  who: z.string(),
  what: z.string(),
  /** stopped = the checks refused every draft. failed = something broke. Nothing was saved in either. */
  result: z.enum(["done", "stopped", "failed"]),
  why: z.string().default(""),
  href: z.string().default(""),
  seconds: z.number(),
  drafts: z.number().default(0),
});
export type Done = z.infer<typeof doneSchema>;
const fileOf = (ws: string): string => join(OUTPUT_ROOT, ws, "team.jsonl");

/** Oldest first. A damaged line throws. */
export function readTeam(ws: string): Done[] {
  if (!existsSync(fileOf(ws))) return [];
  return readFileSync(fileOf(ws), "utf8").split("\n").flatMap((line, i) => {
    if (!line.trim()) return [];
    try {
      return [doneSchema.parse(JSON.parse(line))];
    } catch {
      throw new Error(`Line ${i + 1} of team.jsonl cannot be read. Correct that line; the others are safe.`);
    }
  });
}
export function addTeam(ws: string, d: Omit<Done, "at">): void {
  mkdirSync(join(OUTPUT_ROOT, ws), { recursive: true });
  appendFileSync(fileOf(ws), `${JSON.stringify({ at: new Date().toISOString(), ...d })}\n`);
}

/** Write a whole file at once, after keeping the version it replaces. */
export function replaceFile(ws: string, path: string, text: string): void {
  if (existsSync(path)) {
    const old = join(OUTPUT_ROOT, ws, "team-old");
    mkdirSync(old, { recursive: true });
    const from = path.slice(join(OUTPUT_ROOT, ws).length + 1).replace(/\//g, "-");
    copyFileSync(path, join(old, `${new Date().toISOString().replace(/[:.]/g, "-")}-${from || basename(path)}`));
  }
  writeFileSync(`${path}.tmp`, text);
  renameSync(`${path}.tmp`, path);
}

// ── At work ──────────────────────────────────────────────────────────────
const lockFile = (): string => join(OUTPUT_ROOT, "team.lock");
const stopFile = (): string => join(OUTPUT_ROOT, "team.stop");
const lockSchema = z.object({ pid: z.number(), ws: z.string(), what: z.string(), since: z.string() });
export type AtWork = z.infer<typeof lockSchema>;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** Null = nobody. A lock left by a program that ended does not count. */
export function atWork(): AtWork | null {
  if (!existsSync(lockFile())) return null;
  try {
    const l = lockSchema.parse(JSON.parse(readFileSync(lockFile(), "utf8")));
    return alive(l.pid) ? l : null;
  } catch {
    return null; // half written, or removed just now
  }
}
/** False = someone else is at work. */
export function takeLock(ws: string): boolean {
  if (atWork()) return false;
  mkdirSync(OUTPUT_ROOT, { recursive: true });
  rmSync(lockFile(), { force: true });
  rmSync(stopFile(), { force: true });
  try {
    writeFileSync(lockFile(), JSON.stringify({ pid: process.pid, ws, what: "Getting ready", since: new Date().toISOString() }), { flag: "wx" });
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
}
export const nowDoing = (ws: string, what: string): void => writeFileSync(lockFile(), JSON.stringify({ pid: process.pid, ws, what, since: new Date().toISOString() }));
export const freeLock = (): void => {
  rmSync(lockFile(), { force: true });
  rmSync(stopFile(), { force: true });
};
export const askStop = (): void => writeFileSync(stopFile(), "");
export const stopAsked = (): boolean => existsSync(stopFile());

// ── Every morning ────────────────────────────────────────────────────────
const dailyFile = (ws: string): string => join(OUTPUT_ROOT, ws, "team-daily");
export const isDaily = (ws: string): boolean => existsSync(dailyFile(ws));
export function setDaily(ws: string, on: boolean): void {
  if (!on) return rmSync(dailyFile(ws), { force: true });
  mkdirSync(join(OUTPUT_ROOT, ws), { recursive: true });
  // Counts from tomorrow: switching it on does not start anything.
  writeFileSync(dailyFile(ws), today());
}
export const today = (): string => new Date().toLocaleDateString("en-CA"); // 2027-01-05, on this machine's clock
/** True once a day, for the first caller. */
export function dueToday(ws: string): boolean {
  if (!isDaily(ws) || readFileSync(dailyFile(ws), "utf8") === today()) return false;
  writeFileSync(dailyFile(ws), today());
  return true;
}
