import { env } from "../config.js";
import { recordUsage, maybeAlertBudget } from "../cost/usage.js";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatOptions {
  /** Ask for a JSON object response and parse it. */
  json?: boolean;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  /** Told what each answered call used, retries included. */
  onUsage?: (used: { promptTokens: number; completionTokens: number }) => void;
}

const DEFAULT_TIMEOUT_MS = 90_000;

/**
 * Minimal OpenAI-compatible chat client (works with OpenAI, DeepSeek,
 * Groq, Ollama, or any /v1/chat/completions endpoint via env vars).
 */
export async function chat(
  messages: ChatMessage[],
  opts: ChatOptions = {}
): Promise<string> {
  // Tolerate base URLs with a trailing slash (e.g. Google's OpenAI-compat
  // endpoint ends in "/openai/") — never emit a double slash.
  const baseUrl = env.LLM_BASE_URL.replace(/\/+$/, "");
  const body: Record<string, unknown> = {
    model: env.LLM_MODEL,
    messages,
    temperature: opts.temperature ?? 0.7,
    max_tokens: opts.maxTokens ?? 4096,
  };
  if (opts.json) {
    body.response_format = { type: "json_object" };
  }

  const url = `${baseUrl}/chat/completions`;
  const doFetch = (payload: Record<string, unknown>): Promise<Response> =>
    fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${env.LLM_API_KEY}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });

  // Transient backends (Gemini demand spikes, rate limits) → backoff.
  // 503s on this key arrive in sustained bursts, not single blips: a 15 s
  // window still lost a run. Retry six times over ~45 s before failing the
  // job — content generation is asynchronous, so waiting beats a red job.
  let res: Response | null = null;
  for (let attempt = 1; ; attempt++) {
    res = await doFetch(body);
    const transient = res.status === 429 || res.status === 503;
    if (!transient || attempt > 5) break;
    await res.text().catch(() => "");
    const delay = Math.min(1500 * 2 ** (attempt - 1), 20_000);
    // Phase B: retries used to be invisible — every extra call costs money.
    console.warn(`[llm] ${env.LLM_MODEL} ${res.status} — retry ${attempt}/5 in ${delay} ms`);
    await new Promise((r) => setTimeout(r, delay));
  }

  // Some OpenAI-compatible backends reject response_format — retry once
  // without it (parseJson tolerates fenced/plain JSON anyway).
  if (res.status === 400 && opts.json) {
    const detail = await res.text().catch(() => "");
    if (/response_format|structured|json/i.test(detail)) {
      console.warn(`[llm] ${env.LLM_MODEL} rejected response_format — retrying without it`);
      delete body.response_format;
      res = await doFetch(body);
    }
  }

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const where = `${res.status} ${res.statusText} — ${url.replace(baseUrl, "")}`;
    throw new Error(
      `LLM request failed (${where}): ${text.slice(0, 300) || "(empty body)"}`
    );
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error("LLM returned an empty response");
  // Phase B: one usage line per call — cost visibility for EVERY job type,
  // not just research (which already reports estimatedInputTokens).
  console.log(
    `[llm] ${env.LLM_MODEL} · ok · prompt=${data.usage?.prompt_tokens ?? "?"} completion=${
      data.usage?.completion_tokens ?? "?"
    }`
  );
  opts.onUsage?.({ promptTokens: data.usage?.prompt_tokens ?? 0, completionTokens: data.usage?.completion_tokens ?? 0 });
  // Phase C: same numbers go to the ledger that powers month-to-date cost.
  if (data.usage?.prompt_tokens !== undefined || data.usage?.completion_tokens !== undefined) {
    recordUsage({
      model: env.LLM_MODEL,
      promptTokens: data.usage?.prompt_tokens ?? 0,
      completionTokens: data.usage?.completion_tokens ?? 0,
    });
    // Fire-and-forget: the cap check is one indexed insert, and a slow
    // Telegram send must never sit in front of the generation.
    void maybeAlertBudget();
  }
  return content;
}

/** Chat and parse the reply as JSON (tolerates code-fenced replies).
 *  A malformed reply is retried once with an explicit reminder — a single
 *  stray quote or truncated array should never kill a content job. */
export async function chatJson<T = unknown>(
  messages: ChatMessage[],
  opts: ChatOptions = {}
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    const attemptMessages =
      attempt === 0
        ? messages
        : [
            ...messages,
            {
              role: "user" as const,
              content:
                "Your previous reply was not valid JSON. Return ONLY the JSON object — no commentary, no code fences, no trailing text.",
            },
          ];
    try {
      const raw = await chat(attemptMessages, { ...opts, json: true });
      return parseJson<T>(raw);
    } catch (err) {
      lastError = err;
      // Phase B: chatJson retries (bad JSON or a flaky call) were silent —
      // each retry is a paid extra call the operator never saw.
      console.warn(
        `[llm] chatJson attempt ${attempt + 1}/3 failed: ${
          err instanceof Error ? err.message.slice(0, 120) : String(err)
        }`
      );
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`Could not parse LLM JSON response: ${String(lastError)}`);
}

/** First balanced `{…}` in the text, string-aware (never cuts mid-string). */
function balancedObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null; // truncated output — caller retries the request
}

export function parseJson<T>(raw: string): T {
  let text = raw.trim();
  if (text.startsWith("```")) {
    text = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    const slice = balancedObject(text);
    if (slice) {
      try {
        return JSON.parse(slice) as T;
      } catch {
        /* fall through to a clear error */
      }
    }
    throw new Error(`Could not parse LLM JSON response: ${text.slice(0, 200)}`);
  }
}
