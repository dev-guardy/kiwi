/**
 * What a sentence leaned on, once that is gone. The checks take out a sentence its sources do not bear out (ground.ts),
 * and the one after it then reads of something nobody said: "However, the terms differ.", "The reason is that …", "Right."
 * Asked to look over such a paragraph, a small model gave back 14 of 17 as they stood; asked whether a sentence leans on
 * anything, it named a word in nearly every one. Which words join a sentence to the one before it, and which point back,
 * is grammar and a short list, so code finds them: a joining word is taken off, a bare "Right." goes, and only a word
 * that points is put to the model, one sentence at a time.
 */
import { z } from 'zod';
import { support } from '../compile/amend.ts';
import { citedIds } from '../compile/markup.ts';
import { prompts } from '../content/index.ts';
import { chatJson } from '../llm/client.ts';
import { mapLimit } from '../util/concurrency.ts';
import { errorMessage, log } from '../util/log.ts';
import { numbered, saysTheSame } from './mend.ts';

const MARKS = /\[@[a-z0-9_]+\]/g;

/** Words that join a sentence to what was said before it. Where nothing was, they join it to nothing. */
const JOINS = [
  /^(?:그러나|하지만|그렇지만|그런데도?|그럼에도(?: 불구하고)?|다만|단,|반면(?:에)?|물론|막상|특히|한편|그렇다면)[,，]?\s+(?=\S)/,
  /^(?:(?:그 ?다음|그 ?뒤|그 ?후|이후)(?:에는?|엔|으로)?|이어서?|그러고(?: ?나서)?)[,，]?\s+(?=\S)/,
  /^(?:but|and|however|by contrast|in contrast|conversely|nevertheless|nonetheless|even so|(?:still|yet|instead|then|next|afterwards|after that),)[,，]?\s+(?=\S)/i,
];
/** Those that add to or conclude from the very sentence that went: what stands before it is not what they go on from. */
const GOES_ON = [
  /^(?:따라서|그래서|그러므로|그러니까?|즉|다시 말해서?|결국|왜냐하면|또한|또(?!\s+(?:다른|하나))|게다가|더구나|더욱이|(?:이|그) ?(?:밖|외)에도?|여기서)[,，]?\s+(?=\S)/,
  /^(?:therefore|thus|hence|consequently|as a result|in other words|that is|in short|also|moreover|furthermore|in addition|additionally|likewise|similarly|so(?!\s+(?:far|long|many|much)\b)|besides,)[,，]?\s+(?=\S)/i,
];

/** Words at the head of a sentence that point at something said before it. */
const POINTS = [
  /^(?:이|그|저|위|해당|이런|그런|이러한|그러한|이 같은|이와 같은)\s+(?=[\p{L}'‘“「])|^(?:이는|이것|그것|이를|이에|이로|이와|그와|이때|그때|이렇게|그렇게|이처럼|그처럼|이들|그들|여기(?:에|에서|에는|서는|서도)?\s)/u,
  /^같은 (?:조|항|호|법|영|훈령|예규|규정|규칙|지침|답변|회신|해석|판결|문서|자료|보고서|날|해|달|이유|표|별표)(?=[은는이가의에도과와을를]|\s)/,
  /^(?:this|that|these|those|it|its|they|their|them|he|she|his|her|such|both|neither|here|the (?:same|former|latter|reason)|there(?!\s+(?:is|are|was|were|has|have|will|may|can)\b)|doing (?:so|this|that))\b/i,
];
/** A sentence that says what another meant, or what comes after it: "…라는 뜻이다.", "위원회 심의는 그다음이다." */
const MEANS =
  /(?:(?:다|라)는 (?:뜻|말|얘기|이야기)|그 ?다음)(?:이다|입니다|이에요|예요|이죠|이지요|이었다|이었어요)[.!]?$|(?:^|\s)(?:이|그) 점(?:을|은|이|에|도)\s/;
/** One that says in its midst that something was so, where nothing has been said yet: "Section 2 provides so, and …", "The deal solved this by …". */
const SO =
  /(?:^|\s)그렇게\s|^\S+(?:\s\S+){0,6}\s(?:provides?|says?|does|do|did) so\b|\bthis(?=\s+(?:by|with|through|when|because|and|but)\b|[.,;])/i;
/** One that says what something is, whose something was in the sentence before: "…기 때문이에요.", "…한다는 점이다." */
const TELLS_OF =
  /(?:때문|까닭|덕분|셈|(?:다|라)는 (?:점|것|거))(?:이다|입니다|이에요|예요|이죠|이지요|이었다|이었어요)[.!]?$/;
/** One that gives the reason for what was just said, by how it ends: "…도 다르거든요.", "…하니까요." */
const REASON = /(?:거든요?|잖아요?|니까요)[.!]?$/;
/** A word with a topic marker, and not a verb before a noun ("요구하는", "한다는", "남은"). */
const TOPIC =
  /(?:^|\s)(?!(?:작|적|입)은\s)\S*(?:[^\s하되있없않받주보오나지리치키기다라자냐또]는|[^\s많같높낮좋넓짧길깊남받맡넘잃얻찾앉늦굳붙읽]은|건)[,\s]/;

/** Said to somebody who had just said something, or asked of what was just said, and nothing by itself. */
const ANSWERS =
  /^(?:왜(?:일까요?|죠|냐고요|냐면요?)?|궁금하(?:시죠|죠|신가요|시나요|지 않나요)|정말(?:일까요?|요)?|why(?: is that| so)?|really|맞(?:아요|습니다|다)|그(?:래요|렇습니다|렇다|렇죠|렇지요|렇지 않다|렇지 않아요)|아니(?:에요|다)|아닙니다|네|예|아니요|right|yes|no|exactly|not (?:quite|so|exactly)|that['’]s right)[.!?~]*$/i;

export type Leaning = 'joins' | 'points' | 'answers';

const bare = (sentence: string) => sentence.replace(MARKS, '').trim();
const some = (list: readonly RegExp[], s: string) => list.some((r) => r.test(s));

/**
 * How a sentence leans on the one that went before it: by a word that joins them, by one that points at it, or by being
 * no more than an answer to it. `after` is whether something of its paragraph still stands before it. Pure.
 */
export function leaning(sentence: string, after: boolean): Leaning | null {
  const s = bare(sentence);
  if (ANSWERS.test(s)) return 'answers';
  if (some(GOES_ON, s) || (!after && some(JOINS, s))) return 'joins';
  if (some(POINTS, s) || MEANS.test(s)) return 'points';
  if (!after && (SO.test(s) || REASON.test(s) || (TELLS_OF.test(s) && !TOPIC.test(s)))) return 'points';
  return null;
}

/** A sentence without the words that joined it to what went, with a capital where it begins now. Pure. */
export function unjoined(sentence: string): string {
  let s = sentence.trim();
  for (let more = true; more; ) {
    const r = [...GOES_ON, ...JOINS].find((x) => x.test(s));
    more = !!r;
    if (r) s = s.replace(r, '');
  }
  return s.replace(/^[a-z]/, (c) => c.toUpperCase());
}

/** Sentences of one text put to the model, at the most, and how often a text is gone through: what goes leaves a new gap. */
const AT_ONCE = 8;
const ROUNDS = 3;
/** Letters in a row from what went, or from what stands before, that a sentence said again may not have taken up. */
const RUN = 16;

type Group = { from: number; to: number };
type Lines = ReadonlyArray<string | null>;
/** A sentence that leans on one that went: where it is, what a reader has read before it, and what went. */
type Gap = { at: number; heading: string; before: string; gone: string; inPlace: boolean };

const letters = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, '');

/** Whether `said` has a run of letters of `from` that is not in `had`. Pure. */
export function takesUp(said: string, from: string, had: string): boolean {
  const [a, b, own] = [letters(said), letters(from), letters(had)];
  for (let i = 0; i + RUN <= a.length; i++) {
    const run = a.slice(i, i + RUN);
    if (b.includes(run) && !own.includes(run)) return true;
  }
  return false;
}

/** Words said again may bring in that stand nowhere a reader has read: a name's worth. */
const NEW_WORDS = 3;

/** How many words of `said` begin like none in `had`. Pure. */
function newWords(said: string, had: string): number {
  const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  const stem = (w: string) => w.slice(0, /[가-힣]/.test(w) ? 2 : 4);
  const known = new Set(words(had).map(stem));
  return new Set(
    words(said)
      .map(stem)
      .filter((w) => !known.has(w)),
  ).size;
}

/** The sentences that stand right after one that went, with what is before each. A paragraph that went whole counts. Pure. */
export function gapsIn(written: readonly string[], out: Lines, groups: readonly Group[]): Gap[] {
  const gaps: Gap[] = [];
  let heading = '';
  let before: string[] = [];
  let gone: string[] = [];
  for (const g of groups) {
    const head = /^#{1,6}\s+(.*)$/.exec(written[g.from] ?? '');
    if (head) {
      [heading, before, gone] = [head[1]!, [], []];
      continue;
    }
    const units = out.slice(g.from, g.to);
    const set = units.some((u) => u && /^\s*(?:\||>|\{\{)|\uE010/.test(u));
    let inPlace = false;
    units.forEach((u, k) => {
      if (u === null) gone.push(written[g.from + k]!);
      if (!u?.trim()) return;
      if (gone.length && !set)
        gaps.push({ at: g.from + k, heading, before: before.join(' '), gone: gone.join(' '), inPlace });
      before.push(u);
      gone = [];
      inPlace = true;
    });
  }
  return gaps;
}

/** A question, whatever closes it. */
const ASKS = /[?？]["'”’)\]*]*$/;

/**
 * The sentences without a question of the writer's own whose answer went: "So why is it so?" and then the next point, or
 * nothing. One a text opens with stands: it is put to the reader, and the whole text goes on from it. Pure.
 */
export function withoutUnanswered(written: readonly string[], out: Lines): Array<string | null> {
  const next = [...out];
  let opened = false;
  out.forEach((u, i) => {
    if (!u?.trim() || /^\s*#/.test(u)) return;
    if (opened && ASKS.test(bare(u)) && !citedIds(u).length) {
      let j = i + 1;
      while (j < out.length && !written[j]!.trim()) j++;
      if (j < out.length && out[j] === null) next[i] = null;
    }
    opened = true;
  });
  return next;
}

/** A sentence whose first words are "이 조건은", "이는", "This rule": what it is about is what it points at. */
const POINTS_FIRST = /^(?:이는\s|(?:이|그|이런|그런|이러한|그러한|해당)\s+\S+[은는]\s)/;

/**
 * Whether a sentence that pointed at what went, said again, says what it said and stands: its citations, no figure but
 * its own and those of what it stands under, no question, most of its words, nothing of what went or stands before it, and what it is about. Pure.
 */
export function standsAgain(sentence: string, said: string, gap: Omit<Gap, 'at'>, title: string): boolean {
  if (!said || !saysTheSame(sentence, said, `${title} ${gap.heading}`) || leaning(said, gap.inPlace)) return false;
  const [was, now] = [bare(sentence), bare(said)];
  if (/[?？]/.test(now) && !/[?？]/.test(was)) return false;
  if (support(was, now) < 0.5) return false;
  if (POINTS_FIRST.test(was) && letters(was).endsWith(letters(now)) && !TOPIC.test(now)) return false;
  const had = `${was} ${gap.heading} ${title}`;
  if (newWords(now, `${had} ${gap.before}`) > NEW_WORDS) return false;
  return !takesUp(now, bare(gap.gone), had) && !takesUp(now, bare(gap.before), had);
}

const Said = z.object({ text: z.string().default('') });

/** A sentence that points at what went, said so that it stands; empty where nothing it could point at has a name. */
async function namedAgain(sentence: string, gap: Gap, title: string, taskId: string): Promise<string> {
  const { shown, back } = numbered(sentence);
  const { system, user } = prompts.social.mend;
  // Shown what went, it finds the name there, and now and then says it all over again: then once more without.
  for (const gone of [bare(gap.gone), '']) {
    const reply = await chatJson(
      {
        purpose: 'social.mend',
        taskId,
        maxTokens: 200 + shown.length * 2,
        temperature: 0,
        system,
        user: user({ title, heading: gap.heading, before: bare(gap.before).slice(-600), gone, sentence: shown }),
      },
      Said,
    );
    const said = back(reply.text.replace(/\s+/g, ' ').trim());
    if (standsAgain(sentence, said, gap, title)) return said;
  }
  return '';
}

/**
 * The checked sentences, with those that leaned on one that went made to stand by themselves. One that cites nothing and
 * cannot be is let go: it tells a reader of something that is not there. One that cites a passage is left as it is.
 */
export async function mendCuts(
  written: readonly string[],
  out: Lines,
  groups: readonly Group[],
  o: { title?: string; taskId: string },
): Promise<Array<string | null>> {
  const next = [...out];
  const tried = new Set<number>();
  for (let round = 0; round < ROUNDS; round++) {
    const points: Gap[] = [];
    let went = false;
    for (const gap of gapsIn(written, next, groups)) {
      let sentence = next[gap.at]!;
      let leans = leaning(sentence, gap.inPlace);
      if (leans === 'joins') {
        sentence = unjoined(sentence);
        next[gap.at] = sentence;
        leans = leaning(sentence, gap.inPlace);
      }
      if (leans === 'answers' && !citedIds(sentence).length) {
        next[gap.at] = null;
        went = true;
      } else if (leans && !tried.has(gap.at)) points.push(gap);
    }
    const now = points.slice(0, AT_ONCE);
    await mapLimit(now, 4, async (gap) => {
      tried.add(gap.at);
      const sentence = next[gap.at]!;
      try {
        const said = await namedAgain(sentence, gap, o.title ?? '', o.taskId);
        if (said) next[gap.at] = said;
        else if (!citedIds(sentence).length) {
          next[gap.at] = null;
          went = true;
        }
      } catch (e) {
        log.warn('mend: a sentence left leaning on what went', { error: errorMessage(e) });
      }
    });
    if (!went) break;
  }
  return withoutUnanswered(written, next);
}
