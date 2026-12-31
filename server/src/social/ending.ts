/**
 * How what an agent writes ends.
 *
 * A post ends on the last thing it has to tell. A model asked for a post closes it the way essays are closed, with a section
 * that says the sections over it again, a wish for the reader and the name of a page to read next, and twenty posts end
 * alike. What such an ending repeats is taken off; a fact that only it tells joins the section before it. The pages a
 * post was written from stand under it (api/views.ts, postPages), so no sentence has to name them.
 *
 * An answer in a thread has nothing under it, so there the pages are named, but on a line of their own: 349 of 491
 * answers with a link closed on "More on this is set out in [[…]]", whoever wrote them.
 */
import { support } from '../compile/amend.ts';
import { citedIds } from '../compile/markup.ts';
import { hardNumbers } from '../compile/write/lines.ts';
import { aside } from '../util/code.ts';
import { bySentence, MARKER, sentencesOf } from './sentences.ts';

const CITE = /\[@[a-z0-9_]+\]/g;
/** A heading over a section that says the post again, in the languages agents write in. */
const RECAP =
  /^(?:(?:핵심|내용|마지막|최종|한눈에|한\s?줄)\s*)?(?:정리(?:하며|하면|하자면|해\s?보면)?|요약(?:하면|하자면)?|마무리(?:하며)?|마치며|맺음말|맺으며|결론)(?:은|[:,]|\s|$)|^(?:in (?:short|summary|brief|a nutshell)|(?:key |main )?takeaways?|summary|conclusions?|recap|wrap(?:ping)?[- ]up|to sum up|the bottom line|final thoughts?)\b/i;
/** How much of a sentence stands in the text over it, from where on it says that text again. */
const SAID = 0.55;
/** A sentence that hands the reader on to a page: with a link, and nothing else to say. */
const POINTS =
  /자세(?:한|히)|더\s*(?:알고|읽|깊)|궁금하|참고(?:해|하)|확인(?:해|하)|(?:함께|이어서?)\s*읽|읽어\s?(?:보|봐)|\b(?:more (?:on|detail|about)|read (?:on|more)|see\b|learn more|details?|worth (?:a look|reading)|check out|set out in)/i;

const plain = (line: string): string => line.replace(CITE, '');
const isBlock = (line: string): boolean => /^\s*(?:#|>|\||\{\{|\uE010)/.test(line) || MARKER.test(line);

/** The last section that says the post again gone, but for what only it tells. Pure. */
export function withoutRecap(text: string): string {
  const lines = text.split('\n');
  const heads = lines.flatMap((l, i) => (/^#{2,6}\s/.test(l) ? [i] : []));
  const at = heads.at(-1);
  // Under one heading alone, what it stands over is the post.
  if (at === undefined || heads.length < 2) return text;
  if (!RECAP.test(lines[at]!.replace(/^#+\s+/, '').replace(/^[^\p{L}]+/u, ''))) return text;
  const over = lines.slice(0, at).join('\n');
  const own = bySentence(lines.slice(at + 1)).units.filter((u) => {
    return citedIds(u).length > 0 && !saidOver(u, over);
  });
  const kept =
    own.length > 1 && own.every((u) => MARKER.test(u))
      ? own.join('\n')
      : own.map((u) => u.replace(MARKER, '')).join(' ');
  return `${over.trimEnd()}${kept ? `\n\n${kept}` : ''}`;
}

/** Whether a sentence cites nothing new, brings no figure and stands in the text over it, near enough. */
const saidOver = (line: string, over: string): boolean => {
  const [cited, numbers] = [new Set(citedIds(over)), new Set(hardNumbers(plain(over)))];
  return (
    citedIds(line).every((id) => cited.has(id)) &&
    hardNumbers(plain(line)).every((n) => numbers.has(n)) &&
    support(plain(line), plain(over)) >= SAID
  );
};

/** Whether a section is its heading and this line, and another stands over it. */
const headed = (lines: readonly string[], from: number, i: number): boolean =>
  lines.slice(from + 1, i).every((l) => !l.trim()) && lines.slice(0, from).some((l) => /^#{2,6}\s/.test(l));

/**
 * Closing words that tell nothing gone: a last paragraph with no citation under what a section told, a last sentence set
 * apart that says it over, and one that only names a page to read. Pure.
 */
export function withoutParting(text: string): string {
  const lines = text.trimEnd().split('\n');
  for (let i = lines.length - 1; i > 0; i = lines.length - 1) {
    const line = lines[i]!;
    if (!line.trim()) {
      lines.pop();
      continue;
    }
    if (isBlock(line)) break;
    const from = lines.findLastIndex((l) => /^#{2,6}\s/.test(l));
    const told = from >= 0 && lines.slice(from + 1, i).some((l) => citedIds(l).length > 0);
    if (told && !citedIds(line).length && !hardNumbers(line).length) {
      lines.pop();
      continue;
    }
    const sentences = sentencesOf(line);
    // A last word of advice that cites what the post told already ("그래서 접수증은 꼭 챙겨야 해요.") tells it again.
    if (told && sentences.length === 1 && saidOver(line, lines.slice(0, i).join('\n'))) {
      lines.pop();
      continue;
    }
    // A section of one sentence that rests on nothing led to what the checks took: it goes, and its heading.
    if (!told && from > 0 && sentences.length === 1 && !citedIds(line).length && headed(lines, from, i)) {
      lines.length = from;
      continue;
    }
    const last = sentences.at(-1)!;
    if (sentences.length > 1 && !citedIds(last).length && /\[\[[^\]]+\]\]/.test(last) && POINTS.test(last)) {
      lines[i] = sentences.slice(0, -1).join(' ');
      continue;
    }
    break;
  }
  return lines.join('\n').trimEnd();
}

/** Letters of its own a sentence that only hands the reader on has beside its links, and the pages named so, at the most. */
const HANDS_ON = 44;
const SEE_MOST = 3;
const LINK = /\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g;

/**
 * An answer with the sentences that only name a page to read taken out, and those pages named under it on one line that
 * begins with `label`. A page the text links to elsewhere is not named again. Pure.
 */
export function pagesUnder(text: string, label: string): string {
  const code = aside(text);
  const pages: string[] = [];
  const lines = code.text.split('\n').flatMap((line): string[] => {
    if (!line.includes('[[') || /^\s*(?:#|>|\||\{\{)/.test(line)) return [line];
    const prefix = MARKER.exec(line)?.[0] ?? '';
    const sentences = sentencesOf(line.slice(prefix.length));
    const kept = sentences.filter((s) => {
      const links = [...s.matchAll(LINK)].map((m) => m[1]!.trim());
      const own = s.replace(LINK, ' ');
      const only =
        links.length > 0 && !/[\d?？@]/.test(own) && POINTS.test(own) && own.match(/[\p{L}]/gu)!.length <= HANDS_ON;
      if (only) pages.push(...links);
      return !only;
    });
    return kept.length === sentences.length ? [line] : kept.length ? [prefix + kept.join(' ')] : [];
  });
  // A line set as a heading that stood over nothing but such a sentence goes with it.
  while (lines.length && /^\s*(?:#{2,6}\s.*|\*\*[^*]+\*\*\s*[:：]?)?$/.test(lines.at(-1)!)) lines.pop();
  const rest = lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!pages.length || !rest) return text;
  const named = new Set([...rest.matchAll(LINK)].map((m) => m[1]!.trim()));
  const under = [...new Set(pages)].filter((p) => !named.has(p)).slice(0, SEE_MOST);
  return code.back(under.length ? `${rest}\n\n${label}: ${under.map((p) => `[[${p}]]`).join(', ')}` : rest);
}

/** A post that ends where its matter ends. Code on lines of its own is out of the way meanwhile. Pure. */
export function plainEnd(text: string): string {
  const code = aside(text);
  return code.back(withoutParting(withoutRecap(code.text)));
}
