import { chatJson } from "../llm/client.js";

export type Routed =
  | { intent: "create" }
  | { intent: "chat"; reply: string };

/**
 * Deterministic fallback used when the model is unreachable or returns
 * something unusable — never turn casual text into a content job by
 * accident, and never leave the operator with silence.
 */
export const CHAT_FALLBACK =
  "I didn't catch a content brief in that. Send /create <brief> (e.g. /create LinkedIn post about QR ordering for cafes), /research <topic>, /status or /help.";

/** Cheap pre-filter: obviously-a-brief shapes never need a model call. */
const CHANNEL_OR_FORMAT =
  /\b(?:post|posts|caption|carousel|campaign|thread|threads|tweet|tweets|blog|newsletter|email|advert|ads|ad copy|reel|short[- ]form|video script|landing page|announce|announcement|launch|publish)\b/i;
const CREATION_VERB =
  /\b(?:write|draft|create|make|generate|compose|publish|post|announce|promote|advertise|come up with)\b/i;
/** Something the copy would actually be about. */
const TOPIC_NOUN =
  /\b(?:pos|cafe|cafes|menu|qr|product|service|project|brand|business|shop|store|app|website|feature|client|customer|audience|team|company|agency|design|order|payment|pricing|portfolio|case study)\b/i;

export function looksLikeBrief(text: string): boolean {
  const t = text.trim();
  if (t.length > 1500) return true; // long form = almost certainly a brief
  if (/--research\s+\S+/.test(t)) return true;
  if (CHANNEL_OR_FORMAT.test(t)) return true;
  // "write something about our POS work" — a creation verb plus a subject.
  return CREATION_VERB.test(t) && TOPIC_NOUN.test(t);
}

const SYSTEM = `You are DM Agent, the assistant inside a Telegram marketing-ops bot run by a single operator.

Classify the operator's message and answer it in one JSON object:
- {"intent":"create"} — they want CONTENT made: a campaign brief, a topic, or an instruction to write/post/announce something, usually naming a channel (LinkedIn, X, Threads, Facebook) or a format (post, carousel, caption, ad, video script, email). A creation verb (write, draft, make, create, announce) plus a subject (a product, service, project, audience or channel) is a brief even with no channel named.
- {"intent":"chat","reply":"…"} — everything else: greetings, small talk, opinions, questions about the bot, status questions, thanks, or a message that is not a usable brief.

Rules:
- ALWAYS return a non-empty "reply" when intent is "chat" — never omit it.
- "reply" is AT MOST 3 short sentences. Plain text only: no markdown, no headers, no bullet lists, no emoji.
- Match the operator's tone; if they mention length or tone at all ("reply short", "keep it brief", "one line"), obey it literally — one short sentence, nothing else.
- If they seem to want content made, tell them to send /create <brief>.
- Never claim you already created, published or scheduled anything.

Examples:
User: "hi, how do you think about your current situation. it's okay, just reply short" → {"intent":"chat","reply":"All good on my end — send /create <brief> whenever you want content."}
User: "write something about our POS work for cafes" → {"intent":"create"}

Reply with ONLY the JSON object.`;

/**
 * Route one free-text message: one model call that both classifies it and,
 * when it is not a brief, writes the short conversational reply.
 */
export async function routeFreeText(text: string): Promise<Routed> {
  const trimmed = text.trim();

  if (looksLikeBrief(trimmed)) return { intent: "create" };

  try {
    const res = await chatJson<{ intent?: string; reply?: string }>(
      [
        { role: "system", content: SYSTEM },
        { role: "user", content: trimmed.slice(0, 2000) },
      ],
      { temperature: 0, maxTokens: 400 }
    );
    if (res.intent === "create") return { intent: "create" };
    if (res.intent === "chat") {
      const reply = (res.reply ?? "").trim().slice(0, 700);
      if (reply) return { intent: "chat", reply };
    }
  } catch {
    // fall through to the deterministic fallback
  }

  return { intent: "chat", reply: CHAT_FALLBACK };
}
