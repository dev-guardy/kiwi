/** Where a pasted sentence stands in a passage: compared by letters and figures alone, as the server found it (server: search/quoted.ts). */
const LETTER = /[\p{L}\p{N}]/u;

/** The stretch of `text` that says `quote`, or nothing. */
export function quoteIn(text: string, quote: string): { from: number; to: number } | undefined {
  const at: number[] = [];
  let letters = '';
  for (let i = 0; i < text.length; i++) {
    if (!LETTER.test(text[i]!)) continue;
    letters += text[i]!.toLowerCase();
    at.push(i);
  }
  const wanted = [...quote.toLowerCase()].filter((c) => LETTER.test(c)).join('');
  const found = wanted ? letters.indexOf(wanted) : -1;
  return found < 0 ? undefined : { from: at[found]!, to: at[found + wanted.length - 1]! + 1 };
}

/** The passage from the line before the quoted one on, and the quoted words line by line, to mark them where they are drawn. */
export function aroundQuote(text: string, quote: string): { text: string; parts: string[]; cut: boolean } {
  const q = quoteIn(text, quote);
  if (!q) return { text, parts: [], cut: false };
  const parts = text
    .slice(q.from, q.to)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const line = text.lastIndexOf('\n', q.from - 1);
  const before = line > 0 ? text.lastIndexOf('\n', line - 1) + 1 : 0;
  return { text: text.slice(before), parts, cut: before > 0 };
}
