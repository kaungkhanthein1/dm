/**
 * A part's recording and its video, in shows/<id>/audio beside the pictures.
 * The recording is the presenter's: a new one never deletes the one before.
 * The video is made from it on this Mac: no AI, no network, nothing is published.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import type { Readable } from "node:stream";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { OUTPUT_ROOT } from "../render/renderer.js";
import type { Show } from "./store.js";

export const RECORDING_LIMIT = 1024 ** 3;
const TYPES = [".m4a", ".mp3", ".wav"];
const showDir = (ws: string, id: string): string => join(OUTPUT_ROOT, ws, "shows", id);
const audioDir = (ws: string, id: string): string => join(showDir(ws, id), "audio");

export interface Recording {
  file: string;
  size: number;
  at: number;
  /** Changes when another recording takes its place. */
  print: string;
}

export function recordingOf(ws: string, id: string, part: number): Recording | null {
  for (const type of TYPES) {
    const file = `part-${part}${type}`;
    const path = join(audioDir(ws, id), file);
    if (!existsSync(path)) continue;
    const { size, mtimeMs } = statSync(path);
    return { file, size, at: mtimeMs, print: createHash("sha256").update(`${file}:${size}:${mtimeMs}`).digest("hex").slice(0, 16) };
  }
  return null;
}

/** Why a recording was not kept, in words for the page. */
export class RecordingRefused extends Error {}

/** Keep a recording. The old one stays in the folder under another name. */
export async function saveRecording(ws: string, id: string, part: number, name: string, body: Readable): Promise<void> {
  const type = extname(name).toLowerCase();
  if (!TYPES.includes(type)) throw new RecordingRefused("Use an m4a, mp3 or wav file.");
  const dir = audioDir(ws, id);
  mkdirSync(dir, { recursive: true });
  const half = join(dir, `.${part}-${process.pid}-${Date.now()}.part`);
  let size = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _, next) {
      size += chunk.length;
      next(size > RECORDING_LIMIT ? new RecordingRefused("That file is over 1 GB. Save it as m4a and try again.") : null, chunk);
    },
  });
  try {
    await pipeline(body, limit, createWriteStream(half));
    if (!size) throw new RecordingRefused("That file is empty.");
    const old = recordingOf(ws, id, part);
    if (old) renameSync(join(dir, old.file), join(dir, `old-${Date.now()}-${old.file}`));
    renameSync(half, join(dir, `part-${part}${type}`));
  } finally {
    rmSync(half, { force: true });
  }
}

/** The picture a part is shown with: its own, or the cover. */
export const artOf = (show: Show, part: number): string | undefined => show.plan?.parts[part - 1]?.art ?? show.cover;

export interface Video {
  file: string;
  seconds: number;
}
/** part-1-<print of the recording and the picture>- : a video of anything else no longer counts. */
function videoStem(ws: string, show: Show, part: number): string | null {
  const recording = recordingOf(ws, show.id, part);
  const art = artOf(show, part);
  const path = art && join(showDir(ws, show.id), art);
  if (!recording || !path || !existsSync(path)) return null;
  const { size, mtimeMs } = statSync(path);
  return `part-${part}-${createHash("sha256").update(`${recording.print}:${art}:${size}:${mtimeMs}`).digest("hex").slice(0, 12)}-`;
}
export function videoOf(ws: string, show: Show, part: number): Video | null {
  const stem = videoStem(ws, show, part);
  const file = stem && readdirSync(audioDir(ws, show.id)).find((f) => f.startsWith(stem) && f.endsWith(".mp4"));
  return file ? { file, seconds: Number(file.slice(stem.length, -4)) } : null;
}

const making = new Map<string, Promise<void>>();
/** Make the part's video. Pressing the button twice makes it once. */
export function makeVideo(ws: string, show: Show, part: number): Promise<void> {
  const stem = videoStem(ws, show, part);
  if (!stem) return Promise.reject(new Error(recordingOf(ws, show.id, part) ? "This part has no picture." : "There is no recording yet."));
  if (videoOf(ws, show, part)) return Promise.resolve();
  const key = `${ws}/${show.id}/${stem}`;
  const running = making.get(key) ?? run(ws, show, part, stem).finally(() => making.delete(key));
  making.set(key, running);
  return running;
}

async function run(ws: string, show: Show, part: number, stem: string): Promise<void> {
  if (process.platform !== "darwin") throw new Error("Videos can only be made on your Mac. Open the dashboard there.");
  const dir = audioDir(ws, show.id);
  const half = join(dir, `.${stem}${process.pid}.mp4`);
  try {
    const { stdout } = await promisify(execFile)(
      "/usr/bin/swift",
      [fileURLToPath(new URL("./still-video.swift", import.meta.url)), join(showDir(ws, show.id), artOf(show, part)!), join(dir, recordingOf(ws, show.id, part)!.file), half],
      { timeout: 10 * 60_000 }
    );
    const seconds = Number(stdout.trim());
    if (!(seconds > 0)) throw new Error("The video has no length.");
    const before = readdirSync(dir).filter((f) => new RegExp(`^part-${part}-[a-f0-9]{12}-\\d+\\.mp4$`).test(f));
    renameSync(half, join(dir, `${stem}${seconds}.mp4`));
    for (const f of before) rmSync(join(dir, f));
  } catch (err) {
    const e = err as { killed?: boolean; code?: unknown; stderr?: string; message?: string };
    if (e.killed) throw new Error("It took longer than 10 minutes and was stopped.");
    if (e.code === "ENOENT") throw new Error("This Mac has no Swift. Install it once with: xcode-select --install");
    throw new Error(e.stderr?.trim().split("\n").at(-1) || e.message || String(err));
  } finally {
    rmSync(half, { force: true });
  }
}

export const clock = (s: number): string =>
  `${s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}` : Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** YouTube shows chapters only from 0:00, three or more, in order, ten seconds or longer. */
export function readTimes(typed: string[], length: number): number[] {
  const out = typed.map((t, i) => {
    const m = t.trim().match(/^(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d)$/);
    if (!m || (m[1] && Number(m[2]) > 59)) throw new Error(`Write time ${i + 1} like 4:30.`);
    return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  });
  if (out.length < 3) throw new Error("YouTube needs three scenes or more.");
  if (out[0] !== 0) throw new Error("The first scene starts at 0:00.");
  out.forEach((t, i) => {
    if ((out[i + 1] ?? length) - t < 10) throw new Error(i + 1 < out.length ? `Scene ${i + 2} must start at least 10 seconds after scene ${i + 1}.` : `The recording is ${clock(length)} long. The last scene must start at least 10 seconds before the end.`);
  });
  return out;
}
