/**
 * A post whose opening the checks took is given one again, from what the post says, and one that opens by putting
 * questions to the reader is made to tell. What is written so is held to the passages like the rest: asked why a question
 * is not simple, a model found a reason no source gave ("behind it lies a careful calculation"). What is only said again,
 * here and in lean.ts, keeps its citations and brings no figure of its own.
 */
import { z } from 'zod';
import { citedIds } from '../compile/markup.ts';
import { hardNumbers } from '../compile/write/lines.ts';
import type { DocInfo, Ev } from '../compile/write/types.ts';
import { prompts } from '../content/index.ts';
import { chatJson } from '../llm/client.ts';
import { errorMessage, log } from '../util/log.ts';
import { borneOut } from './borne.ts';
import { bySentence, MARKER, sentencesOf, withoutSignposts } from './sentences.ts';

const MARK = /\[@[a-z0-9_]+\]/g;

/**
 * Whether words said again say what they said: its citations, no figure of its own, and not more than it was. A figure
 * of what stands `over` it, a title, is known to the reader. Pure.
 */
export function saysTheSame(before: string, after: string, over = ''): boolean {
  const marks = (s: string) => [...new Set(s.match(MARK) ?? [])].sort().join();
  if (marks(before) !== marks(after)) return false;
  const had = new Set(hardNumbers(`${before.replace(MARK, '')}\n${over}`));
  if (hardNumbers(after.replace(MARK, '')).some((n) => !had.has(n))) return false;
  const [a, b] = [before.replace(MARK, '').trim().length, after.replace(MARK, '').trim().length];
  return b >= a * 0.5 && b <= a * 1.4 + 40;
}

/** Citations as the model is shown them, [1], [2], and back. Pure. */
export function numbered(text: string): { shown: string; back: (s: string) => string } {
  const ids = [...new Set(text.match(MARK) ?? [])];
  return {
    shown: text.replace(MARK, (m) => `[${ids.indexOf(m) + 1}]`),
    back: (s) => s.replace(/\[(\d{1,2})\]/g, (_, n: string) => ids[Number(n) - 1] ?? ''),
  };
}

/** Whether a post begins with a heading, a table or a passage and not with words that lead into it. Pure. */
export function opensBare(text: string): boolean {
  const first = text.split('\n').find((l) => l.trim() && !/^>/.test(l.trim())) ?? '';
  return /^\s*(?:#|\||\{\{)/.test(first) || MARKER.test(first);
}

/** An opening the checks left with next to nothing: "The reason is simple." and then a heading. */
const THIN = 45;
/** Whether what stands before a post's first heading is one short paragraph that cites nothing. Pure. */
export function opensThin(text: string): boolean {
  const [first = '', next = ''] = text.trim().split(/\n\s*\n/);
  return !opensBare(text) && /^#{2,6}\s/.test(next) && !citedIds(first).length && first.trim().length < THIN;
}

const Opening = z.object({ opening: z.string().default('') });

/** Questions nobody is asked: "…다는 사실, 알고 계셨나요?", "…한 적 있나요?", "Did you know …?" */
const STOCK =
  /알고\s?(?:계셨|있었|계신|있)[^?.]{0,8}\?|(?:적|경험)(?:이|도)?\s?있(?:나|으신|으세|었|을까)[^?.]{0,6}\?|\b(?:did you know|have you ever|ever wondered)\b[^?.]*\?/i;

/** What asking a reader turns into when it is taken for the writer's own: "막막했던 적이 있어요.", "I once stood there …" */
const LIVED = /적(?:이|도)?\s?있(?:다|어|었|습|을)|\bI(?:'ve|'d)?\s+(?:have|had|once|was|did|\w+ed)\b/;

/**
 * "세어 본 적이 있을 때가 있다", a question of whether one ever did and its answer of what happens, both kept: "세어 볼 때가 있다". Pure.
 */
export const atTimes = (text: string): string =>
  text
    .replace(/했던\s적(?:이|도)?\s?있(?:을|는)\s때(?=[가도])/g, '할 때')
    .replace(/([가-힣])\s적(?:이|도)?\s?있(?:을|는)\s때(?=[가도])/g, (all, last: string) => {
      // "본", "한", "받은" close on ㄴ, and what is still to be done on ㄹ, four further on.
      const code = last.charCodeAt(0);
      return last !== '던' && (code - 0xac00) % 28 === 4 ? `${String.fromCharCode(code + 4)} 때` : all;
    });

/** Asked again once where what came back asks still, or lost a citation. */
const STRAIGHT = [0, 0.5];

/**
 * A post whose first paragraph does not put questions to the reader, where it set out to tell (`asks` is the way of
 * opening that may ask one). It says what it said: the same citations, no figure of its own. Else it is left.
 */
export async function saidStraight(text: string, o: { title: string; asks: boolean; taskId: string }): Promise<string> {
  const at = text.search(/\S/);
  if (at < 0 || opensBare(text)) return text;
  const cut = text.indexOf('\n', at);
  const opening = cut < 0 ? text.slice(at) : text.slice(at, cut);
  const asking = o.asks ? STOCK : /[?？]/;
  if (!asking.test(opening)) return text;
  // As far as it asks, and the sentence that answers: given the whole paragraph to say again, the model left out the
  // citations of the sentences after it, and nothing it said could be used.
  const sentences = sentencesOf(opening);
  const upTo = sentences.findLastIndex((x) => asking.test(x)) + 2;
  const first = sentences.slice(0, upTo).join(' ');
  const rest = sentences.slice(upTo).join(' ');
  const { shown, back } = numbered(first);
  const { system, user } = prompts.social.straight;
  try {
    for (const temperature of STRAIGHT) {
      const reply = await chatJson(
        {
          purpose: 'social.mend',
          taskId: o.taskId,
          maxTokens: 200 + first.length * 2,
          temperature,
          system,
          user: user(o.title, shown),
        },
        Opening,
      );
      const said = atTimes(back(reply.opening.replace(/\s+/g, ' ').trim()));
      if (said && !/[?？]/.test(said) && !LIVED.test(said) && saysTheSame(first, said))
        return `${said}${rest ? ` ${rest}` : ''}${cut < 0 ? '' : text.slice(cut)}`;
    }
    return text;
  } catch (e) {
    log.warn('mend: an opening left asking', { error: errorMessage(e) });
    return text;
  }
}

/** Asked again once where the first opening said nothing that holds. */
const OPENINGS = [0.3, 0.7];

/**
 * A post with an opening where the checks left it none. What it says is the post's and the passages' it was written from;
 * it states no figure. Its first sentence has to stand: the ones after it speak of what it opens with.
 */
export async function withOpening(
  text: string,
  o: {
    title: string;
    dek: string;
    voice: string;
    taskId: string;
    shown: { ev: Ev[]; docs: Map<string, DocInfo> };
  },
): Promise<string> {
  if (!text.trim()) return text;
  const thin = opensThin(text);
  if (!thin && !opensBare(text)) return text;
  const post = thin ? text.slice(text.indexOf('\n\n')).trim() : text;
  for (const temperature of OPENINGS) {
    const opening = await openingFor(post, o, temperature);
    if (!opening) continue;
    const { units, groups } = bySentence([opening, ...post.split('\n')]);
    const said = groups[0]!.to;
    const held = (await borneOut(units, o.shown, o.taskId, { of: said })).slice(0, said);
    if (held[0]) return `${held.filter((u) => u).join(' ')}\n\n${post}`;
  }
  return text;
}

async function openingFor(
  text: string,
  o: { title: string; dek: string; voice: string; taskId: string },
  temperature: number,
): Promise<string> {
  const { system, user } = prompts.social.opening;
  try {
    const reply = await chatJson(
      {
        purpose: 'social.mend',
        taskId: o.taskId,
        maxTokens: 400,
        temperature,
        system: system(o.voice),
        user: user(
          o.title,
          o.dek,
          text
            .replace(MARK, '')
            .replace(/\{\{[^{}]*\}\}\n?/g, '')
            .slice(0, 5000),
        ),
      },
      Opening,
    );
    const opening = withoutSignposts(reply.opening.replace(/\s+/g, ' ').trim(), true);
    const fits = opening.length >= 30 && opening.length <= 600 && sentencesOf(opening).length <= 4;
    // It cites nothing, so it may state nothing that would need it: no figure but those over it, in the title.
    const over = new Set(hardNumbers(`${o.title}\n${o.dek}`));
    return fits && hardNumbers(opening).every((n) => over.has(n)) && !/[[\]{}#|]/.test(opening) ? opening : '';
  } catch (e) {
    log.warn('mend: a post left without an opening', { error: errorMessage(e) });
    return '';
  }
}
