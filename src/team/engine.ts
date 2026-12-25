/**
 * The team's own AI engine: a small model on this computer. dm starts it (llama.cpp's
 * llama-server) when the team begins and closes it when the team is done, so nothing
 * stays in memory. It never uses the LLM_* settings, which are a paid service. An address
 * outside this computer is refused until the operator sets TEAM_PAID=yes, so nothing
 * costs money or leaves the machine by accident.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { z } from "zod";
import { env } from "../config.js";
import { parseJson } from "../llm/client.js";

/** The engine cannot work now. No draft was judged. */
export class EngineError extends Error {}

/** Where the server dm started itself answers. Empty = the address in the settings. */
let own = "";
const base = (): string => own || env.TEAM_BASE_URL.replace(/\/+$/, "");
const isLocal = (): boolean => ["localhost", "127.0.0.1", "[::1]"].includes(new URL(base()).hostname);
const PROGRAM = ["/opt/homebrew/bin/llama-server", "/usr/local/bin/llama-server"];
/** Where LM Studio keeps models, so one download serves both. */
const MODELS = join(homedir(), ".lmstudio", "models");
/** Known only to this program while its own server runs, so no web page can use the model. */
let key = env.TEAM_API_KEY;
const headers = (): Record<string, string> => ({ "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) });

function allowed(): void {
  if (isLocal()) return;
  if (env.TEAM_PAID !== "yes") throw new EngineError("TEAM_BASE_URL is not on this computer. That can cost money and sends your text away, so it stays off until you set TEAM_PAID=yes.");
  if (!base().startsWith("https://")) throw new EngineError("TEAM_BASE_URL must start with https when it is not on this computer.");
}

async function models(ms: number): Promise<string[] | null> {
  try {
    const res = await fetch(`${base()}/models`, { headers: headers(), signal: AbortSignal.timeout(ms) });
    if (!res.ok) return null;
    const found = z.object({ data: z.array(z.object({ id: z.string() })) }).safeParse(await res.json());
    return found.success ? found.data.data.map((m) => m.id).filter((id) => !/embed/i.test(id)) : null;
  } catch {
    return null; // not running: the caller says so
  }
}

/** The program and the model file, when both are here. TEAM_MODEL can name one file. */
function onDisk(): { program?: string; model?: string } {
  const program = PROGRAM.find((f) => existsSync(f));
  if (isAbsolute(env.TEAM_MODEL)) return { program, model: existsSync(env.TEAM_MODEL) ? env.TEAM_MODEL : undefined };
  const files = existsSync(MODELS) ? readdirSync(MODELS, { recursive: true }).map(String).filter((f) => f.endsWith(".gguf") && !/mmproj|embed/i.test(f) && basename(f).includes(env.TEAM_MODEL)).sort() : [];
  return { program, model: files[0] && join(MODELS, files[0]) };
}
/** Only at its own usual address: another one means the operator runs a server of their own. */
const mayStart = (): boolean => isLocal() && new URL(base()).port === "1238";

export type EngineState = { ok: true; line: string } | { ok: false; line: string };

/** What the Team page says about it. Starts nothing. */
export async function engineState(): Promise<EngineState> {
  try {
    allowed();
  } catch (err) {
    return { ok: false, line: (err as Error).message };
  }
  const found = await models(800);
  if (found?.length) return { ok: true, line: isLocal() ? FREE : `Works through ${new URL(base()).hostname}. Each job can cost money.` };
  if (!mayStart()) return { ok: false, line: "The team’s model is not running here." };
  const { program, model } = onDisk();
  if (program && model) return { ok: true, line: FREE };
  return { ok: false, line: program ? "The team has no model on this computer yet." : "The team works on your Mac. It needs llama.cpp there (brew install llama.cpp)." };
}
const FREE = "Works on this Mac. Free, and nothing you write leaves it.";

/** Room for the rules, an example and the draft. A small Mac cannot hold much more. */
const CONTEXT = "8192";

const freePort = (): Promise<number> =>
  new Promise((done, fail) => {
    const s = createServer().once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => done(port));
    });
  });

async function wake(): Promise<{ model: string; close: () => void }> {
  allowed();
  const found = await models(3000);
  if (found?.length) {
    const model = env.TEAM_MODEL && !isAbsolute(env.TEAM_MODEL) ? env.TEAM_MODEL : found[0]!;
    if (!found.includes(model)) throw new EngineError(`TEAM_MODEL names ${model}, which is not there. It has: ${found.join(", ")}.`);
    return { model, close: () => undefined };
  }
  const { program, model } = mayStart() ? onDisk() : {};
  if (!program || !model) throw new EngineError((await engineState()).line);
  const before = key;
  key = randomBytes(24).toString("hex");
  const port = await freePort();
  own = `http://127.0.0.1:${port}/v1`;
  const child: ChildProcess = spawn(
    program,
    ["-m", model, "--host", "127.0.0.1", "--port", String(port), "-c", CONTEXT, "-np", "1", "-rea", "off", "--cache-ram", "0", "--offline", "--no-ui"],
    { env: { ...process.env, LLAMA_API_KEY: key }, stdio: ["ignore", "ignore", "pipe"] }
  );
  let said = "";
  let ended = false;
  child.stderr?.on("data", (d: Buffer) => (said = (said + d.toString()).slice(-2000)));
  child.on("error", (err) => { ended = true; said += err.message; });
  child.on("exit", () => (ended = true));
  const end = (): void => void child.kill();
  // Never left behind: not when dm ends, and not when it is stopped with Ctrl-C.
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  const stop = (s: NodeJS.Signals): void => { close(); process.kill(process.pid, s); };
  const close = (): void => {
    process.off("exit", end);
    for (const s of signals) process.off(s, stop);
    end();
    key = before;
    own = "";
  };
  process.once("exit", end);
  for (const s of signals) process.once(s, stop);
  for (let i = 0; i < 180 && !ended; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    if ((await models(2000))?.length) {
      // Its health address says no until the model is in memory.
      const ready = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
      if (ready) return { model: basename(model), close };
    }
  }
  close();
  throw new EngineError(`The model could not be started. Close some apps to free memory and try again. ${said.split("\n").filter((l) => /error|fail/i.test(l)).slice(-2).join(" ").slice(0, 300)}`);
}

/** The few zod shapes the team uses, as the JSON Schema that holds the model to them. */
export function toSchema(t: z.ZodTypeAny): Record<string, unknown> {
  if (t instanceof z.ZodObject) {
    const shape = t.shape as Record<string, z.ZodTypeAny>;
    return { type: "object", properties: Object.fromEntries(Object.entries(shape).map(([k, v]) => [k, toSchema(v)])), required: Object.keys(shape), additionalProperties: false };
  }
  if (t instanceof z.ZodArray) return { type: "array", items: toSchema(t.element), ...(t._def.minLength ? { minItems: t._def.minLength.value } : {}), ...(t._def.maxLength ? { maxItems: t._def.maxLength.value } : {}) };
  if (t instanceof z.ZodEnum) return { type: "string", enum: t.options };
  if (t instanceof z.ZodNumber) return { type: "integer" };
  if (t instanceof z.ZodString) return { type: "string" };
  throw new Error("toSchema does not know this shape");
}

export interface Message {
  role: "system" | "user" | "assistant";
  content: string;
}
export interface Engine {
  model: string;
  /** Free the memory. */
  close: () => void;
  ask<T extends z.ZodTypeAny>(messages: Message[], shape: T, opts?: { maxTokens?: number; temperature?: number }): Promise<z.output<T>>;
}

export async function openEngine(): Promise<Engine> {
  const { model, close } = await wake();
  return {
    model,
    close,
    async ask(messages, shape, opts = {}) {
      let why = "";
      for (let i = 0; i < 2; i++) {
        let res: Response;
        try {
          res = await fetch(`${base()}/chat/completions`, {
            method: "POST",
            headers: headers(),
            body: JSON.stringify({
              model,
              messages,
              temperature: opts.temperature ?? 0.4,
              max_tokens: opts.maxTokens ?? 3000,
              chat_template_kwargs: { enable_thinking: false },
              response_format: { type: "json_schema", json_schema: { name: "answer", strict: true, schema: toSchema(shape) } },
            }),
            signal: AbortSignal.timeout(600_000),
          });
        } catch (err) {
          throw new EngineError(`The model stopped answering. ${err instanceof Error ? err.message : String(err)}`);
        }
        if (!res.ok) throw new EngineError(`The model refused the job (${res.status}). ${(await res.text().catch(() => "")).slice(0, 200)}`);
        const data = (await res.json()) as { choices?: Array<{ finish_reason?: string; message?: { content?: string } }> };
        const said = data.choices?.[0];
        if (said?.finish_reason === "length") {
          why = "its answer was cut off";
          continue;
        }
        try {
          const r = shape.safeParse(parseJson((said?.message?.content ?? "").replace(/<think>[\s\S]*?<\/think>/g, "")));
          if (r.success) return r.data;
          why = r.error.issues.map((x) => `${x.path.join(".")}: ${x.message}`).slice(0, 3).join("; ");
        } catch {
          why = "it was not in the agreed form";
        }
      }
      throw new Error(`The model's answer could not be used: ${why}.`);
    },
  };
}
