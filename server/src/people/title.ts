/**
 * What a thing to be done is called where it stands by itself (people/). Minutes say "the next meeting is on the 21st", and
 * on the page of a calendar nobody knows whose; a title is asked for again where it says nothing without its source, and may
 * have no word that is neither the thing's own nor its source's. So is one that takes a whole sentence of a rule to say it.
 */
import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { chatJson } from '../llm/client.ts';
import { mapLimit } from '../util/concurrency.ts';
import type { Duty } from './said.ts';
import { joins, plain, wordsOf } from './short.ts';

const PURPOSE = 'ingest.people';
const AT_ONCE = 4;
const BATCH = 40;
const REPLY_TOKENS = 3000;
/** A longer one has the whole of its source's title before it. */
const WORDS_MOST = 6;
/** Letters that go on one line of a calendar, those as wide as they are high counted twice. */
const LONG = 60;
const WIDE = /[\p{sc=Hangul}\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/gu;
const WIDE_ONE = new RegExp(WIDE.source, 'u');
const isLong = (title: string) => title.length + (title.match(WIDE)?.length ?? 0) > LONG;

const Title = z.object({
  n: z.coerce.number().int(),
  clear: z.boolean().catch(true),
  title: z.string().trim().max(120).nullish().catch(null),
});
const Reply = z.object({ titles: z.array(Title.nullable().catch(null)).catch([]) });

/** The duties of a source, each by a title that says what it is. A roster's turns go by what the turn is for. */
export async function withTitles(
  title: string,
  said: readonly Duty[],
  overOf: (segment: string) => string,
  taskId?: string,
): Promise<Duty[]> {
  const duties = said.map((d) => ({ ...d, what: untimed(d.what, d.when) }));
  // What a rule lays down at length says enough, and its conditions are not to be lost: short, it may say nothing.
  const asked = duties.filter((d) => !d.turn && (d.due.length > 0 || !isLong(d.what)));
  const batches: Duty[][] = [];
  for (let i = 0; i < asked.length; i += BATCH) batches.push(asked.slice(i, i + BATCH));
  const t = prompts.people.titles;
  const named = new Map<Duty, string>();
  await mapLimit(batches, AT_ONCE, async (batch) => {
    const items = batch.map((d, i) => ({
      n: i + 1,
      what: d.what,
      long: isLong(d.what),
      who: d.who,
      over: overOf(d.segment_id),
    }));
    const reply = await chatJson(
      {
        purpose: PURPOSE,
        system: t.system,
        user: t.user({ title, items }),
        maxTokens: REPLY_TOKENS,
        temperature: 0,
        taskId,
      },
      Reply,
    );
    for (const x of reply.titles) {
      const d = x && batch[x.n - 1];
      if (!d || x.clear || !x.title || x.title.split(/\s+/).length > WORDS_MOST) continue;
      // On no page of a calendar it needs not be short, only told what it is about.
      if (!d.due.length && x.title.length <= d.what.length) continue;
      if (saidIn(x.title, [title, d.what, d.who ?? '', overOf(d.segment_id)])) named.set(d, saidOnce(x.title));
    }
  });
  return duties.map((d) => ({ ...d, what: begun(named.get(d) ?? d.what) }));
}

/** "submit expense claims", as English has it in the middle of a sentence. "eHR training" and "npm 점검" stay as they are. */
export const begun = (title: string): string =>
  /^[a-z]+ [^\p{L}]*[a-z]/u.test(title) && !WIDE_ONE.test(title) ? title[0]!.toUpperCase() + title.slice(1) : title;

/** "Claims reach Payroll by the 10th" that are due "by the 10th": the time stands under the title and is not said in it. */
export function untimed(what: string, when: string | null): string {
  const at = when ? what.toLowerCase().indexOf(when.toLowerCase()) : -1;
  // "매 분기별로 집행 현황 보고": what hangs on the time is not left behind without it.
  if (at < 0 || /^\p{L}/u.test(what.slice(at + when!.length))) return what;
  const left = [what.slice(0, at), what.slice(at + when!.length)].map((s) => s.replace(EDGES, '')).filter(Boolean);
  const rest = left.join(' ');
  return rest.split(/\s+/).length > 1 ? rest[0]!.toUpperCase() + rest.slice(1) : what;
}
/** What is left at the ends of a text something was taken out of. */
const EDGES = /^[\s,;:()[\]–—-]+|[\s,;:()[\]–—-]+$/g;

/** Whether a title has only words that are there, in whatever form: "meeting" of a body that "meets". */
const saidIn = (title: string, words: readonly string[]): boolean => {
  const all = plain(words.join(' '));
  const each = words.flatMap(wordsOf).map(plain);
  const alike = (w: string) => LATIN.test(w) && each.some((x) => x.slice(0, STEM) === w.slice(0, STEM));
  return wordsOf(title).every((w) => joins(w) || all.includes(plain(w)) || (w.length >= STEM && alike(plain(w))));
};
const LATIN = /^[a-z]+$/;
/** Letters two forms of one English word begin with alike. */
const STEM = 4;
/** "협조회의 회의": what the word before ends with is not said again. */
const saidOnce = (title: string): string => {
  const words = title.split(/\s+/);
  const [last, before] = [words.at(-1)!, words.at(-2)];
  return before && plain(last).length > 1 && plain(before).endsWith(plain(last)) ? words.slice(0, -1).join(' ') : title;
};
