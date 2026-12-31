/**
 * What a text counts, counted again after the checks. A sentence no passage bears out is taken out alone (ground.ts), and
 * the words around it still count it: "for four reasons" over three of them, "Third, …" with no first and no second.
 */
import { aside } from '../util/code.ts';
import { MARKER, sentencesOf } from './sentences.ts';

const NUMBERS: Record<string, number> = {
  두: 2,
  세: 3,
  네: 4,
  다섯: 5,
  여섯: 6,
  일곱: 7,
  여덟: 8,
  아홉: 9,
  열: 10,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};
/** "네 가지", "4가지", "four reasons": how many of what follows, with the noun it counts looked at and not taken. */
const COUNT =
  /(?<![\p{L}\p{N}])(?:(두|세|네|다섯|여섯|일곱|여덟|아홉|열|\d{1,2})\s?가지|(two|three|four|five|six|seven|eight|nine|ten)(?=\s+(?:\p{L}+\s+)?(?:reasons|grounds|steps|conditions|cases|ways|things|points|rules|exceptions|differences|parts|kinds|options|questions)\b))/iu;
const ORDINALS = [
  ['첫째', '둘째', '셋째', '넷째', '다섯째', '여섯째', '일곱째'],
  ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh'],
] as const;
/** One at the head of a sentence, or right after the words that say whose it is ("2018년 답변에 따르면, 둘째, …"). */
const ORDINAL = new RegExp(`^((?:[^,.]{1,40}(?:따르면|의하면),\\s+)?)(${ORDINALS.flat().join('|')})(,\\s+)`, 'i');

const countOf = (m: RegExpExecArray): number => {
  const word = (m[1] ?? m[2] ?? '').toLowerCase();
  return NUMBERS[word] ?? Number(word);
};

/** Each line that says how many come next, right over a list, with the items the list has. */
function leads(lines: readonly string[]): Array<{ at: number; says: number; has: number }> {
  return lines.flatMap((line, at) => {
    const m = MARKER.test(line) ? null : COUNT.exec(line);
    if (!m) return [];
    let i = at + 1;
    // The lead of a heading may stand between it and its list.
    const heading = /^#{2,6}\s/.test(line);
    let between = 0;
    while (i < lines.length && (!lines[i]!.trim() || (heading && between < 1 && !opens(lines[i]!) && ++between))) i++;
    let has = 0;
    for (; i < lines.length && (!lines[i]!.trim() || MARKER.test(lines[i]!) || /^\s+\S/.test(lines[i]!)); i++)
      if (/^(?:[-*+]|\d{1,2}[.)])\s/.test(lines[i]!)) has++;
    return has ? [{ at, says: countOf(m), has }] : [];
  });
}
const opens = (line: string): boolean => /^\s*(?:#|>|\||\{\{)/.test(line) || MARKER.test(line);

/**
 * A text whose lists are as long as the words over them say. Where the draft led into as many items as it counted and
 * the checks took some, the lead says "several". A list the writer itself counted otherwise is left. Pure.
 */
export function recounted(text: string, written: string): string {
  const whole = new Set(leads(written.split('\n')).flatMap((l) => (l.says === l.has ? [l.says] : [])));
  if (!whole.size) return text;
  const code = aside(text);
  const lines = code.text.split('\n');
  for (const l of leads(lines))
    if (l.has < l.says && whole.has(l.says))
      lines[l.at] = lines[l.at]!.replace(COUNT, (_, ko?: string) => (ko ? '여러 가지' : 'several'));
  return code.back(lines.join('\n'));
}

/**
 * "First, … Second, … Third, …" in a section, in order from the first again; one left alone counts nothing and loses the
 * word. Pure.
 */
export function reordered(text: string): string {
  if (!/첫째|둘째|셋째|넷째|(?:^|[.!?\]]\s+)(?:first|second|third|fourth),/im.test(text)) return text;
  const code = aside(text);
  const lines = code.text.split('\n');
  let from = 0;
  for (let i = 1; i <= lines.length; i++) {
    if (i < lines.length && !/^#{1,6}\s/.test(lines[i]!)) continue;
    inOrder(lines, from, i);
    from = i;
  }
  return code.back(lines.join('\n'));
}

function inOrder(lines: string[], from: number, to: number): void {
  const found: Array<{ line: number; sentence: number; set: number; n: number }> = [];
  const split = new Map<number, { prefix: string; sentences: string[] }>();
  for (let i = from; i < to; i++) {
    if (/^\s*(?:#|>|\||\{\{)/.test(lines[i]!)) continue;
    const prefix = MARKER.exec(lines[i]!)?.[1] ?? '';
    const sentences = sentencesOf(lines[i]!.slice(prefix.length));
    sentences.forEach((s, k) => {
      const word = ORDINAL.exec(s)?.[2]?.toLowerCase();
      const set = ORDINALS.findIndex((o) => word !== undefined && (o as readonly string[]).includes(word));
      if (set < 0) return;
      found.push({ line: i, sentence: k, set, n: (ORDINALS[set] as readonly string[]).indexOf(word!) });
      split.set(i, { prefix, sentences });
    });
  }
  // More than one run in a section ("First … Second … First …") is the writer's own order.
  if (!found.length || found.some((f, k) => k > 0 && f.n <= found[k - 1]!.n)) return;
  if (found.length > 1 && found.every((f, k) => f.n === k)) return;
  for (const [k, f] of found.entries()) {
    const at = split.get(f.line)!;
    at.sentences[f.sentence] = at.sentences[f.sentence]!.replace(
      ORDINAL,
      (_, by: string, word: string, gap: string) => {
        if (found.length === 1) return by;
        const next = ORDINALS[f.set]![k]!;
        return by + (/^[A-Z]/.test(word) ? next[0]!.toUpperCase() + next.slice(1) : next) + gap;
      },
    );
    if (found.length === 1)
      at.sentences[f.sentence] = at.sentences[f.sentence]!.replace(/^[a-z]/, (c) => c.toUpperCase());
  }
  for (const [i, at] of split) lines[i] = at.prefix + at.sentences.join(' ');
}

/** A heading that says which it is in a row of them: "Q3. …", "4단계: …", "Step 2: …". */
const NUMBERED = /^(#{2,6}\s+)((?:\p{L}+\s?)?)(\d{1,2})(?=\s?(?:[.):]|단계|번째)\s?)/u;

/** The headings of a text that are numbered in a row, in order from the first again where one between them went. Pure. */
export function headingsInOrder(text: string): string {
  const code = aside(text);
  const last = new Map<string, number>();
  const lines = code.text.split('\n').map((line) => {
    const m = NUMBERED.exec(line);
    if (!m) return line;
    const [all, hashes, word, n] = m as unknown as [string, string, string, string];
    const row = `${hashes.trim()}${word.trim().toLowerCase()}`;
    const [before = 0, is] = [last.get(row), Number(n)];
    // One that starts over, or is no count of its own ("## 3. 1절" on the page of a law), is left as it is written.
    if (is <= before) return line;
    last.set(row, before + 1);
    return is === before + 1 ? line : `${hashes}${word}${before + 1}${line.slice(all.length)}`;
  });
  return code.back(lines.join('\n'));
}
