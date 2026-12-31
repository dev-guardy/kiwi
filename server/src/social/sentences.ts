/**
 * Sentences as the agents' words are weighed and put right: a paragraph's sentences, each with the citations that
 * follow it, and a list item's marker apart from them.
 */

import { aside, outsideCode } from '../util/code.ts';
import { abbreviates } from '../util/stops.ts';

/** A list item's marker, with the space after it. */
export const MARKER = /^(\s*(?:[-*+]|\d{1,2}[.)])\s+)/;
/** An apostrophe inside a word ("don't"), in the scripts that have one: 한글 particles stand right behind a closing quote. */
const APOSTROPHE = /(?<=[\p{Script=Latin}\p{Script=Cyrillic}\p{N}])'(?=[\p{Script=Latin}\p{Script=Cyrillic}\p{N}])/gu;
/** Marks that may close a sentence after its stop. */
const CLOSING = `'"’”」』)）`;
const OPENING_PAIRS: Record<string, string> = { '‘': '’', '“': '”', '「': '」', '『': '』', '(': ')', '（': '）' };

/**
 * The sentences of a paragraph, each with the citations that follow it. A stop inside quotes or brackets, a number's
 * point, a dotted date ("2024. 10. 30.") and an ellipsis end nothing. Pure.
 */
export function sentencesOf(text: string): string[] {
  // Straight quotes are followed only where they pair up: an apostrophe that closes nothing ("the makers' mark") would
  // hide every stop after it. One inside a word ("don't") is none.
  const count = (c: string) => text.split(c).length - 1;
  const inWord = new Set([...text.matchAll(APOSTROPHE)].map((m) => m.index));
  const [singles, doubles] = [(count("'") - inWord.size) % 2 === 0, count('"') % 2 === 0];
  // Pairs are followed only where they close: an unclosed bracket would likewise hide every stop after it.
  const pairs = Object.fromEntries(Object.entries(OPENING_PAIRS).filter(([o, c]) => count(o) === count(c)));
  const out: string[] = [];
  const open: string[] = [];
  let inSingle = false;
  let inDouble = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (text.startsWith('[[', i)) {
      open.push(']]');
      i++;
      continue;
    }
    if (open.length && text.startsWith(open[open.length - 1]!, i)) {
      i += open.pop()!.length - 1;
      continue;
    }
    if (pairs[ch]) {
      open.push(pairs[ch]);
      continue;
    }
    if (singles && ch === "'" && !inWord.has(i)) inSingle = !inSingle;
    if (doubles && ch === '"') inDouble = !inDouble;
    if (!'.!?。！？'.includes(ch) || open.length || inSingle || inDouble) continue;
    if (ch === '.' && (text[i + 1] === '.' || text[i - 1] === '.')) continue;
    if (ch === '.' && /\d/.test(text[i - 1] ?? '') && /^\s*\d/.test(text.slice(i + 1))) continue;
    // The last dot of a dotted date ("2024. 10. 30.") closes the date, not the sentence.
    if (ch === '.' && /\d{2,4}\.\s?\d{1,2}\.\s?\d{1,2}$/.test(text.slice(Math.max(0, i - 14), i))) continue;
    if (ch === '.' && abbreviates(text.slice(Math.max(0, i - 24), i + 1), text.slice(i + 1, i + 40).trimStart()))
      continue;
    let j = i + 1;
    while (j < text.length && CLOSING.includes(text[j]!)) j++;
    const marks = /^(?:\s*(?:\[@[a-z0-9_]+\]|\{\{(?!원문:)[^{}]*\}\}))+/.exec(text.slice(j));
    if (marks) j += marks[0].length;
    const space = /^\s+/.exec(text.slice(j));
    if (!space || j + space[0].length >= text.length) continue;
    out.push(text.slice(start, j).trim());
    start = j + space[0].length;
    i = start - 1;
  }
  const rest = text.slice(start).trim();
  if (rest) out.push(rest);
  return out;
}

/**
 * A comment named by its number ("댓글 #2의 지적", "#2 says"), as the comments were numbered for the model: no reader
 * sees those numbers. The number named first, and the words without it. Pure.
 */
export function unnumbered(text: string): { n: number | null; text: string } {
  const m = /#(\d{1,2})(?!\d)/.exec(text);
  if (!m) return { n: null, text };
  const out = text
    .replace(
      /(?:댓글\s*|comment\s*)?#\d{1,2}(?!\d)(?:\s*번)?(?:\s*댓글)?(?:\s*(?:님의|님이|님은|님|의|에서|에|이|가|은|는|에서의))?(?=[\s,.]|$)\s*/gi,
      '',
    )
    .replace(/^[\s,.]+/, '')
    .trim();
  return { n: Number(m[1]), text: out };
}

/** A name as an address may carry it: one to three words, before "님". */
const NAME = '[가-힣A-Za-z]+(?: [가-힣A-Za-z]+){0,2}';

/**
 * Addresses to someone by a name nobody here has, taken out ("혜진님, …", "지역센터장님, …", "답변님의 지적처럼"): an
 * agent addresses only those whose names it was given (`known`), and a model that was given none makes one up. A
 * vocative at the start of a sentence goes; "X님의 말씀" becomes "앞선 말씀". Pure.
 */
export function unaddressed(text: string, known: readonly string[]): string {
  const ok = new Set(known.flatMap((n) => [n.trim(), n.replace(/\s+/g, '')]));
  // The words before "님" may start before the name: a name is known where the last one, two or three are one.
  const knownTail = (words: string) => {
    const w = words.trim().split(/\s+/);
    return w.some((_, i) => ok.has(w.slice(i).join(' ')) || ok.has(w.slice(i).join('')));
  };
  return (
    text
      .replace(
        new RegExp(String.raw`(^|[.!?]\s+|\n)(${NAME}) ?님(?:[,!]|,? 안녕하세요[.!]?)\s*`, 'g'),
        (m, lead: string, name: string) => (knownTail(name) ? m : lead),
      )
      .replace(
        new RegExp(`(${NAME}) ?님의? (답변|답|말씀|지적|질문|설명|의견)`, 'g'),
        (m, name: string, what: string) => {
          if (knownTail(name)) return m;
          // The made-up name is the last word; the words before it are the sentence's own.
          const before = name.trim().split(/\s+/).slice(0, -1).join(' ');
          return `${before ? `${before} ` : ''}앞선 ${what}`;
        },
      )
      // An honorific left with no name before it ("감사해요, 님."): a name the model was not given, or one taken out.
      .replace(/(^|[.!?]\s+|\n)님,?\s*/g, '$1')
      .replace(/,\s*님(?=[.!?])/g, '')
  );
}

/**
 * A sentence that tells what the post is going to do ("In this post we will look at …", "이번 글에서는 …를 살펴볼게요."), as
 * a model opens nearly every one. It says nothing the title and the headings do not.
 */
const SIGNPOST = new RegExp(
  [
    String.raw`^(?:(?:그래서|그럼|자|오늘),?\s+)?(?:이번|이|오늘)\s*(?:글|포스트)(?:에서는|에서|은|을)\s`,
    String.raw`^오늘은\s.*(?:볼게요|봐요|볼까요\?|보겠어요|보겠습니다|본다|봅니다|(?:보려|하려)고?\s*(?:해요|한다|합니다))[.!]?$`,
    String.raw`(?:정리해|모아|살펴|풀어|짚어)\s?(?:봤|보았|두었|놓았|뒀|놨)(?:어요|습니다|다)[.!]?$|(?:살펴|알아|짚어|들여다|풀어|정리해)\s?(?:봐요|봅니다)[.!]?$|(?:정리|소개|설명)(?:했|해\s?둔\s?것이에)(?:어요|습니다|요)[.!]?$`,
    // One about the sentence it is itself.
    String.raw`^첫\s?(?:문장|문단|줄)(?:에서|에는|에서는|은|의)\s`,
    String.raw`^(?:in (?:the|this|my|our) (?:first|opening) (?:sentence|paragraph|line)\b|the (?:first|opening) (?:sentence|paragraph) (?:says|said|asks|claims)\b)`,
    String.raw`^(?:in|over the course of|by the end of|after reading) this (?:post|article|piece|guide)\b`,
    String.raw`^this (?:post|article|piece|guide) (?:will |then )?(?:looks?|walks?|explains?|explores?|covers?|shows?|breaks?|unpacks?|examines?|goes|takes|lays|traces|answers?|is about|sets out)\b`,
    String.raw`^(?:today,?|here,?|below,?|so,?)?\s*(?:we|i)(?:['’]ll| will)\s+(?:look|walk|explore|cover|break|unpack|show|explain|dive|dig|go)\b`,
    String.raw`^let(?:['’]s| us)\s+(?:look|walk|explore|break|unpack|dive|dig|take|find out|see)\b`,
  ].join('|'),
  'i',
);
/** One that only says the writer goes on to tell it, wherever it stands: "조건을 하나씩 살펴볼게요.", "Let's take them one by one." */
const GOES_ON =
  /(?:살펴|알아|짚어|들여다|풀어|따져|정리해|훑어|설명해|알려)\s?(?:볼게요|보겠(?:습니다|어요)|볼까(?:요|합니다)|보자|봅시다|보죠|드릴게요|드리겠(?:습니다|어요)|줄게요)[.!?]?$|^(?:now,?\s+)?let(?:['’]s| us)\s+(?:look|walk|explore|break|unpack|dive|dig|take|go through|find out|see)\b[^:]*[.!]$/i;

/**
 * A post's text without the sentences that only tell what the post will do: in its opening, which is what stands before
 * the first heading, and those that say in any paragraph that the writer goes on. A sentence that cites a passage says
 * something. An opening that says nothing else is left as it is, unless a new one is to be written (`all`). Pure.
 */
export const withoutSignposts = (text: string, all = false): string =>
  outsideCode(text, (words) => unposted(words, all));

function unposted(text: string, all: boolean): string {
  const lines = text.split('\n');
  const heading = lines.findIndex((l) => /^\s*#{1,6}\s/.test(l));
  const body = heading < 0 ? lines.length : heading;
  const next = lines.map((line, i) => {
    if (!line.trim() || /^\s*(?:#|>|\||\{\{|\uE010)/.test(line) || MARKER.test(line)) return line;
    const sentences = sentencesOf(line);
    const kept = sentences.filter(
      (s) => /\[@[a-z0-9_]+\]/.test(s) || !(GOES_ON.test(s.trim()) || (i < body && SIGNPOST.test(s.trim()))),
    );
    return kept.length === sentences.length ? line : kept.join(' ');
  });
  if (next.every((l, i) => l === lines[i])) return text;
  const opens = (list: readonly string[]) => list.slice(0, body).some((l) => l.trim());
  if (!all && opens(lines) && !opens(next)) for (let i = 0; i < body; i++) next[i] = lines[i]!;
  return next
    .filter((l, i) => l.trim() || !lines[i]!.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+/, '');
}

/** A post or the line under its title that sets out with "Yes, …": nobody asked, and what comes after it says it. Pure. */
export const withoutYes = (text: string): string =>
  text.replace(
    /^(\s*)(?:네|예|맞아요|그럼요|아니(?:요|오)|yes|no)[,.!]\s+(\S)/i,
    (_, before: string, next: string) => before + next.toUpperCase(),
  );

/**
 * A post's headings on the level its last ones have. A writer now and then sets every section but the closing one a
 * level down ("### … ### … ## In short"): what stands before the first heading of the top level is raised to it. Pure.
 */
export function evenHeadings(text: string): string {
  const code = aside(text);
  const lines = code.text.split('\n');
  const level = (line: string) => /^(#{2,6})\s/.exec(line)?.[1]?.length ?? 0;
  const levels = lines.map(level).filter(Boolean);
  if (!levels.length) return text;
  const top = Math.min(...levels);
  const first = lines.findIndex((l) => level(l) === top);
  const before = lines.slice(0, first).map(level).filter(Boolean);
  // A post none of whose headings is of the second level is raised whole.
  const up = before.length ? Math.min(...before) - top : 0;
  if (!up && top === 2) return text;
  return code.back(lines.map((l, i) => (level(l) ? l.slice(top - 2 + (i < first ? up : 0)) : l)).join('\n'));
}

/**
 * A text's lines with each paragraph broken into its sentences, and how to put them back: the checks then weigh one
 * sentence at a time, and a sentence its passage does not bear out goes alone, not with the paragraph around it. A
 * heading, a table, a quotation and a passage shown whole stay whole. Pure.
 */
export function bySentence(lines: readonly string[]): {
  units: string[];
  groups: Array<{ from: number; to: number; prefix: string }>;
} {
  const units: string[] = [];
  const groups: Array<{ from: number; to: number; prefix: string }> = [];
  for (const line of lines) {
    const bare = line.trim();
    const whole =
      !bare ||
      /^#{1,6}\s/.test(bare) ||
      /^\|/.test(bare) ||
      /^>/.test(bare) ||
      /^\{\{/.test(bare) ||
      /^\*\*[^*]+\*\*\s*[:：]?$/.test(bare);
    const prefix = whole ? '' : (MARKER.exec(line)?.[1] ?? '');
    const sentences = whole ? [line] : sentencesOf(line.slice(prefix.length));
    if (sentences.length <= 1) {
      groups.push({ from: units.length, to: units.length + 1, prefix: '' });
      units.push(line);
    } else {
      groups.push({ from: units.length, to: units.length + sentences.length, prefix });
      units.push(...sentences);
    }
  }
  return { units, groups };
}

/**
 * The lines again from their checked sentences: a paragraph keeps what stood of it, a passage shown whole in place of a
 * sentence stands on a line of its own, and a paragraph none of whose sentences stood is gone (null). Pure.
 */
export function rejoin(
  checked: ReadonlyArray<string | null>,
  groups: ReadonlyArray<{ from: number; to: number; prefix: string }>,
): Array<string | null> {
  const out: Array<string | null> = [];
  for (const g of groups) {
    if (g.to - g.from === 1 && !g.prefix) {
      out.push(checked[g.from] ?? null);
      continue;
    }
    const kept = checked.slice(g.from, g.to).filter((s): s is string => !!s?.trim());
    if (kept.length === 0) {
      out.push(null);
      continue;
    }
    let run: string[] = [];
    let first = true;
    const flush = () => {
      if (!run.length) return;
      out.push((first ? g.prefix : '') + run.join(' '));
      first = false;
      run = [];
    };
    for (const s of kept) {
      if (/^\{\{원문:[a-z0-9_]+\}\}$/.test(s.trim())) {
        flush();
        out.push(s.trim());
      } else run.push(s.trim());
    }
    flush();
  }
  return out;
}
