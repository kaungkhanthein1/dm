/** Finds a quote again in the raw text, whatever its line breaks, italics marks and quote marks. */
export function findQuote(text: string, quote: string): [number, number] | null {
  const words = quote.match(/[\p{L}\p{M}\p{N}]+/gu);
  if (!words) return null;
  const hit = new RegExp(words.join("[^\\p{L}\\p{M}\\p{N}]+"), "iu").exec(text);
  return hit ? [hit.index, hit.index + hit[0].length] : null;
}
