/**
 * The short answer above the search results, as it is written: streamed, and checked while it streams.
 *
 * It is written once by a small model and read at once, by somebody who will mostly not open the sources. Told to
 * write only figures the sources have, the model still answered a question about how many people were selected, from
 * a rule that says who may be selected, with "1,200, of whom 85% [1]". So every sentence with a figure in it is held
 * until it is whole and looked up in the passages the answer is written from (compile/stated.ts).
 * One that states a figure none of them has is not shown: the answer is asked for once more, with those figures
 * named, and whatever sentence still states one is left out.
 */
import { figureCheck } from '../compile/stated.ts';
import { prompts } from '../content/index.ts';
import { chatStream } from '../llm/client.ts';
import { answerInIt, languageName, sayInIt, TELLING_LETTERS, turnedToOwn } from '../search/languages.ts';
import type { Group } from '../tables/crossed.ts';
import { withoutGuessedCurrency } from '../util/currency.ts';
import { leftOut } from './left-out.ts';
import { marksOf, restsOn } from './rests-on.ts';
import { Spelled, spellingOf } from './spelled.ts';

/**
 * The most an answer comes to. An answer is a few sentences; a list is as long as the rule that lays it down, and one of
 * twenty items stopped at its sixteenth with nine hundred.
 */
export const REPLY_TOKENS = 2000;

/** Where a sentence ends: its full stop, with the citations after it, or the end of its line. */
const SENTENCE_END = /[.!?。]["'”’)*]*(?:\s*(?:[~–—,-]\s*)?\[\d+\])*(?=\s)|\n/g;
/** The citations at the head of what came: they are of the sentence before. A range is one ("[1]~[9]"), as some write it. */
const CITED = /^(?:\s*(?:[~–—,-]\s*)?\[\d+\])+/;

/**
 * Nothing but a citation or a blank line: it belongs to the sentence before it, as a citation set after the full stop
 * does. Of an answer whose every sentence was left out, "~[12]" stood as the answer.
 */
const NO_WORDS = /^(?:\s|\[\d+\]|[.,;:)"'”’*~–—-])*$/;

/**
 * The name of a part of the prompt set as a citation ("… 다섯 건이다 [알림]"): told not to, the model still does it where
 * the answer rests on what the search has to say and on no passage. Of a count, the sources counted are named instead.
 */
const PART_CITED = new RegExp(`(?:[ \\t]*\\[(?:${prompts.answer.parts.join('|')})\\])+`, 'g');

/** A citation, or a range of them as some write it. */
const CITES = /\[\d+(?:\s*[-~–—,]\s*\d+)*\]/;

/** A number with what is written against it: "제10항", "1,200명", "Article 7". */
const WITH_ITS_WORD =
  /(?:제\s?|§\s?|\b(?:article|section|chapter|page|paragraph)\s)?\d[\d,]*(?:\.\d+)?(?:\s?(?:%|[가-힣]|[a-z]+))?/gi;

/**
 * A figure as its sentence writes it. Told "10", the model wrote "제10항" a second time, a paragraph its source gives no
 * number, and an answer that was right but for that was left out whole.
 */
const asWritten = (sentence: string, figure: string): string =>
  sentence.match(WITH_ITS_WORD)?.find((w) => /\d[\d,]*(?:\.\d+)?/.exec(w)![0].replace(/,/g, '') === figure) ?? figure;

/**
 * Text as it arrives, let through as soon as it is known to state nothing its sources do not. Words go through at
 * once; from the first digit of a sentence on, the rest of the sentence waits until it is whole. A sentence with a
 * figure found nowhere waits, and what comes after it, until the text says what it was worked out from: an answer
 * gives its conclusion first ("200.9% 늘었다. 233,598에서 702,835가 되었다.").
 */
export class Checked {
  private held = '';
  private waiting: string[] = [];
  /** What was let through: a figure may be worked out from two that a sentence before gave. */
  private said = '';
  /** The figures found nowhere, in the order they came, and the same as they were written. */
  readonly bad: string[] = [];
  readonly written: string[] = [];

  constructor(
    private readonly unfound: (text: string) => string[],
    private readonly show: (text: string) => void,
    /** Hold every sentence until it is whole, and at the end show the ones that hold beside those that do not. */
    private readonly whole = false,
  ) {}

  push(delta: string): void {
    this.held += delta;
    let from = 0;
    for (const m of this.held.matchAll(SENTENCE_END)) {
      const to = m.index + m[0].length;
      this.pass(this.held.slice(from, to));
      from = to;
    }
    this.held = this.held.slice(from);
    if (this.whole || this.waiting.length || !this.held || /[\d[]/.test(this.held)) return;
    this.let(this.held);
    this.held = '';
  }

  end(): void {
    if (this.held) this.pass(this.held);
    this.held = '';
    // Nothing more comes that they could be worked out from.
    const nowhere = new Set(this.waiting.length ? this.unfound(this.said + this.waiting.join('')) : []);
    const [waited, bad] = [this.waiting, (s: string) => this.unfound(s).filter((n) => nowhere.has(n))];
    this.waiting = [];
    for (const s of waited) {
      const found = bad(s);
      this.bad.push(...found);
      this.written.push(...found.map((n) => asWritten(s, n)));
      if (found.length === 0 && this.whole) this.let(s);
    }
  }

  private pass(arrived: string): void {
    let sentence = arrived;
    if (this.waiting.length) {
      const mark = NO_WORDS.test(sentence) ? sentence : (CITED.exec(sentence)?.[0] ?? '');
      this.waiting.push(`${this.waiting.pop()}${mark}`);
      sentence = sentence.slice(mark.length);
      if (!sentence) return;
    }
    this.waiting.push(sentence);
    const text = this.waiting.join('');
    if (/\d/.test(text) && this.unfound(this.said + text).length > 0) return;
    this.waiting = [];
    this.let(text);
  }

  private let(text: string): void {
    this.said += text;
    this.show(text);
  }
}

/**
 * A reply that notes down what it rests on before it answers ("근거: … 답: …"): what stands after the second word is let
 * through, and the notes are kept to themselves. One that begins otherwise is an answer already.
 *
 * A small model that answers at once takes the row beside the one asked about, or last year's column. Made to copy the
 * thing, the item and the time first, it answered 367 of 405 questions with a short answer right where it had answered
 * 354, for half a second more. An answer that lists or explains gained nothing by it.
 */
export class Noted {
  private held: string | undefined = '';
  private readonly answer: RegExp;

  constructor(
    private readonly marks: { begins: string; answer: string },
    private readonly show: (text: string) => void,
  ) {
    this.answer = new RegExp(`(?:^|\\n)[\\s*#]*${marks.answer}[\\s*]*[:：]\\**\\s*`);
  }

  push(delta: string): void {
    if (this.held === undefined) {
      this.show(delta);
      return;
    }
    this.held += delta;
    const lead = this.held.replace(/^[\s*#]+/, '');
    if (!lead) return;
    const { begins, answer } = this.marks;
    // One without notes may still set the word for the answer before it.
    const opens = begins.startsWith(lead) || lead.startsWith(begins) || lead.startsWith(answer);
    const marked = this.answer.exec(this.held);
    const at = marked ?? (opens && !this.goesOn(lead) ? null : { index: 0, 0: '' });
    // The first letter after the mark says where its spaces end.
    const from = at ? at.index + at[0].length : this.held.length;
    if (from >= this.held.length) return;
    const text = this.held.slice(from);
    this.held = undefined;
    this.show(text);
  }

  /** Whether a reply that begins with the word for the answer means it as a word of its own: "답변은 5일이다". */
  private goesOn(lead: string): boolean {
    const { begins, answer } = this.marks;
    return !lead.startsWith(begins) && lead.startsWith(answer) && !/^[\s*]*$/.test(lead.slice(answer.length));
  }

  /** Whether the reply ended among its notes. */
  end(): boolean {
    return !!this.held?.trim();
  }
}

export interface AnswerAsked {
  /** The passages it is written from, each under its number. */
  passages: string[];
  notes: string[];
  question: string;
  today: string;
  /** What the question is written in, where that is not the wiki's own language (search/languages.ts, askedIn). */
  language?: string | undefined;
  /** The answer is a name, a figure, a date or a yes (search/plan.ts): what it rests on is noted down first (Noted). */
  brief?: boolean;
  /** The numbers of the sources something was counted from, where the notes tell a count (tables/catalogue.ts). */
  counted?: number[];
  /** All that each count in the notes came to, of which an answer may tell the first few. */
  groups?: Group[][] | undefined;
}

/** Letters of a reply that are waited for before any is shown: how it begins says whether it is an answer. */
const OPENING = 12;

/** What the sources come to when they are looked for again in other words: those given already, under their numbers, and more. */
export type Widened = Pick<AnswerAsked, 'passages' | 'notes'>;

/**
 * Writes the answer. `show` is given it piece by piece, and `again` is called when what was shown so far is to be taken
 * away, because it is written anew. Says whether there is none: the model's word that the sources do not answer, or no
 * sentence left standing.
 *
 * That word is not taken the first time. It was said with the answer in the first of the passages, where the question
 * had something beside the point wrong, and it was said because what was found had been looked for in the asker's words
 * and not the source's. So `widen` looks once more in others, and all of it is read again, what comes nearest noted down
 * before it is said again. Of 24 questions told that there was nothing which there was, the second reading answered half
 * as many again; of 40 that nothing answers, all were still told so.
 */
export async function writeAnswer(
  asked: AnswerAsked,
  show: (text: string) => void,
  again: () => void,
  signal?: AbortSignal,
  widen?: () => Promise<Widened | undefined>,
): Promise<{ empty: boolean; again: boolean }> {
  const none = prompts.answer.none;
  const bare = (text: string) => text.trim().replace(/^["“”]+|["“”]+$/g, '');
  const { nothing } = prompts.answer;
  /** That word is in the wiki's own language: to one who asked in another, what comes after it says the same. */
  const forAsker = (text: string) => (asked.language ? text.replace(none, '').replace(/^[\s"“”]+/, '') : text);
  const saysNone = (text: string) => {
    const said = bare(text);
    return said.startsWith(none.replace(/[.。]$/, '')) || (nothing.begins.test(said) && nothing.sentence.test(said));
  };
  /** Whether what came so far may still turn out to say so. */
  const mayBe = (text: string) => {
    const said = bare(text);
    return said.length < OPENING || (nothing.begins.test(said) && !/[.。\n]/.test(said));
  };
  /** What lets a reply through to the reader, sentence by sentence, as far as it holds. */
  const shower = (from: Widened, whole: boolean) => {
    let shown = false;
    let lead = '';
    let given = '';
    const spelled = new Spelled(spellingOf(asked.question, from.passages), show);
    const counted = marksOf(asked.counted ?? []);
    const inItsMoney = withoutGuessedCurrency([asked.question, ...from.notes, ...from.passages]);
    const checked = new Checked(
      figureCheck(from.passages, [asked.question, asked.today, ...from.notes]),
      (sentence) => {
        const text = inItsMoney(sentence.replace(PART_CITED, counted));
        // What a sentence left out leaves behind, a blank line or a lone mark, begins no answer; the mark of a list does,
        // with the item after it.
        if (!shown && NO_WORDS.test(text)) {
          if (!whole) lead += text;
          return;
        }
        given += text;
        spelled.push(shown ? text : (lead + text).trimStart());
        shown = true;
      },
      whole,
    );
    return {
      push: (text: string) => checked.push(text),
      end: () => {
        checked.end();
        if (shown && !saysNone(given)) {
          spelled.push(restsOn(given, from.passages, asked.counted ?? []));
          spelled.push(leftOut(given, asked.groups ?? []));
        }
        spelled.end();
        return { bad: [...new Set(checked.written)], shown };
      },
    };
  };
  const attempt = async (
    from: Widened,
    o: { more?: string[]; whole?: boolean; noting?: boolean; last?: boolean; told?: boolean },
  ): Promise<{ empty: boolean; near: string; bad: string[]; shown: boolean; unanswered: boolean }> => {
    const out = shower(from, o.whole === true);
    // An answer to a question in another language is held back until its letters tell what it is written in: one that
    // has turned to the wiki's own is asked for again, and nobody sees the first. Where the second turns too, it is
    // put into the language of the question instead.
    let opening: string | null = asked.language ? '' : null;
    let inOwn = '';
    let turned = false;
    const begun = (text: string, ended = false) => {
      if (opening === null) return out.push(text);
      opening += text;
      if (!ended && (opening.match(/\p{L}/gu)?.length ?? 0) < TELLING_LETTERS) return;
      turned = turnedToOwn(opening, asked.question);
      if (!turned) out.push(opening);
      if (turned) inOwn = opening;
      opening = null;
    };
    // The prompt names one sentence for "the sources do not answer this". The reply is held back for as long as it could
    // still be that sentence, so that it is never shown and then taken away. One that goes on from it to what comes near
    // is held back too while there is another reading to come.
    let held: string | null = '';
    const said = (delta: string) => {
      let text = delta;
      if (held !== null) {
        held += text;
        if (none.startsWith(bare(held)) || (!o.last && (mayBe(held) || saysNone(held)))) return;
        // The last word that nothing answers goes on to what comes near, with its source, or to nothing worth telling:
        // "the sources discuss restart policies and a court case, but none mentions mooring".
        if (saysNone(held) && !CITES.test(held)) return;
        text = forAsker(held);
        held = null;
      }
      if (turned) inOwn += text;
      else begun(text);
    };
    const noted = o.noting ? new Noted(prompts.answer.noted, said) : undefined;
    await chatStream(
      {
        purpose: 'answer',
        system: o.noting ? prompts.answer.system + prompts.answer.noted.rule : prompts.answer.system,
        user: prompts.answer.user({
          question: asked.question,
          today: asked.today,
          passages: from.passages.join('\n\n'),
          notes: [...from.notes, ...(o.more ?? [])],
          language:
            asked.language &&
            [
              prompts.answer.language({ name: languageName(asked.language), noting: o.noting }),
              ...(o.told ? [answerInIt(asked.language)] : []),
            ].join('\n'),
        }),
        maxTokens: REPLY_TOKENS,
        temperature: 0.1,
      },
      (delta) => (noted ? noted.push(delta) : said(delta)),
      signal,
    );
    const empty = held !== null && saysNone(held);
    const near = empty && CITES.test(held!) ? forAsker(held!) : '';
    const unanswered = noted?.end() === true;
    if (held && !empty && !turned) begun(held);
    if (opening !== null && !turned) begun('', true);
    if (turned && !o.told) return attempt(from, { ...o, noting: false, told: true });
    if (turned) {
      const { system, user } = sayInIt({ language: asked.language!, question: asked.question, answer: inOwn });
      await chatStream(
        { purpose: 'answer', system, user, maxTokens: REPLY_TOKENS, temperature: 0 },
        (delta) => out.push(delta),
        signal,
      );
    }
    return { empty, near, ...out.end(), unanswered };
  };
  let from: Widened = asked;
  let first = await attempt(from, { noting: asked.brief === true });
  // It stopped among its notes: asked for the answer alone.
  if (first.unanswered) first = await attempt(from, {});
  if (first.empty && asked.passages.length) {
    const { near } = first;
    const more = await widen?.();
    if (more) from = more;
    first = await attempt(from, { more: [prompts.answer.look], noting: true, last: true });
    // Nothing the second time either: what the first had to say of what comes near is still worth having.
    if (near && !first.shown && first.bad.length === 0) {
      if (asked.language && turnedToOwn(near, asked.question)) first = await attempt(from, { last: true, told: true });
      else {
        const out = shower(from, false);
        out.push(near);
        first = { ...first, ...out.end(), empty: false };
      }
    }
  }
  if (first.bad.length === 0) return { empty: first.empty || !first.shown, again: false };
  if (first.shown) again();
  const second = await attempt(from, { more: [prompts.answer.again(first.bad)], whole: true, last: true });
  return { empty: second.empty || !second.shown, again: true };
}
