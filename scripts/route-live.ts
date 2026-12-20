import { routeFreeText, looksLikeBrief } from "../src/telegram/intent.js";

const cases = [
  "hi, I've done some quality improvement for you. how do you think about your current situation. it's okay, just reply short",
  "what commands do you have?",
  "thanks, that was helpful",
  "write something about our POS work for cafes",
  "LinkedIn post about QR ordering for cafes",
];
for (const c of cases) {
  const r = await routeFreeText(c);
  const tag = r.intent === "create" ? "CREATE → job" : `CHAT → "${r.reply}"`;
  console.log(`[${looksLikeBrief(c) ? "fast" : "model"}] ${c.slice(0, 55)}\n   ${tag}\n`);
}
