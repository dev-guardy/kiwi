/**
 * The languages at play in a question: what the wiki's sources are written in, and what the question is. Somebody asks
 * in Russian of a book that is there in English: the search that finds it is one in English, and the answer is wanted in
 * Russian.
 */
import { config } from '../config.ts';
import { sql } from '../db.ts';
import { KeptFresh } from '../util/kept-fresh.ts';

/** A language with fewer of the sources than this share of the largest is not told of: a stray form among two hundred reports. */
const SHARE = 0.02;
const LANGUAGES_MOST = 4;
const KEPT_MS = 10 * 60 * 1000;

const names = new Intl.DisplayNames([config.contentLang], { type: 'language' });
/** What a language is called in the wiki's own ("ja" → "Japanese"); nothing where the code is none. */
export function languageName(code: string): string | undefined {
  try {
    const name = names.of(code);
    return name && name !== code ? name : undefined;
  } catch {
    return undefined;
  }
}

const kept = new KeptFresh<string[]>(KEPT_MS, 6 * KEPT_MS, 1);

/** What the wiki's sources are written in, the most used first, by name. */
export const sourceLanguages = (): Promise<string[]> =>
  kept.get('', async () => {
    const rows = await sql<{ code: string; n: number }[]>`
      select l.code, count(*)::int as n
      from document_profiles p join documents d on d.current_version_id = p.version_id,
        jsonb_array_elements_text(case when jsonb_typeof(p.profile->'languages'->'value') = 'array'
          then p.profile->'languages'->'value' else '[]'::jsonb end) l(code)
      group by l.code order by n desc, l.code limit 12`;
    return rows
      .filter((r) => r.n >= rows[0]!.n * SHARE)
      .slice(0, LANGUAGES_MOST)
      .flatMap((r) => languageName(r.code) ?? []);
  });

/** Words of a sentence in Latin letters: with a small letter, so that "KS X ISO 9001" and "SQLite WAL" are none. */
const WORDS = /(?<![\p{L}\p{N}])\p{Script=Latin}*\p{Ll}\p{Script=Latin}*/gu;
const A_SENTENCE = 3;
/** Words that only an English sentence has: "was" and "in" are German as well. */
const ENGLISH = /\b(?:the|of|and|with|what|which|who|how|when|where|why|does|did|should|are|has|have)\b/i;

/**
 * What a question is written in, by its letters: the code of a language, 'other' where the letters do not say which,
 * and nothing where it is in the wiki's own or is no sentence of any (an abbreviation, a product's name).
 */
export function askedIn(question: string, own: 'en' | 'ko' = config.contentLang): string | undefined {
  const has = (script: RegExp) => question.match(script)?.length ?? 0;
  if (has(/\p{Script=Hangul}/gu)) return own === 'ko' ? undefined : 'ko';
  if (has(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu)) return 'ja';
  // In a Korean wiki a few Chinese characters are a word of a rule's name.
  if (has(/\p{Script=Han}/gu) >= (own === 'ko' ? 6 : 2)) return 'zh';
  if (has(/(?!\p{Script=Latin})\p{L}/gu) >= 3) return 'other';
  if (has(WORDS) < A_SENTENCE || (own === 'en' && ENGLISH.test(question))) return undefined;
  return 'other';
}

/** Letters of an answer that tell what it is written in; before them it may begin with a name or a citation. */
export const TELLING_LETTERS = 30;

/**
 * Whether an answer has turned to the wiki's own language though the question is in another: read off its letters, and
 * said only where the two are written in different ones. Beside passages of Korean a question in Japanese was answered
 * in Korean every other time, whatever the instructions said.
 */
export function turnedToOwn(answer: string, question: string, own: 'en' | 'ko' = config.contentLang): boolean {
  if (!askedIn(question, own)) return false;
  const letters = answer.match(/\p{L}/gu)?.length ?? 0;
  if (letters < TELLING_LETTERS / 2) return false;
  const share = (script: RegExp, text: string, all: number) => (text.match(script)?.length ?? 0) / all;
  if (own === 'ko') return share(/\p{Script=Hangul}/gu, answer, letters) > 0.5;
  const asked = question.match(/\p{L}/gu)?.length ?? 0;
  const latin = /\p{Script=Latin}/gu;
  return !!asked && share(latin, question, asked) < 0.5 && share(latin, answer, letters) > 0.8;
}

/** "Answer in this language", said in it: what a model that has just read another heeds. */
const SAID_IN: Record<string, string> = {
  ja: '回答は必ず日本語で書いてください。',
  zh: '请务必用中文回答。',
  ko: '답은 반드시 한국어로 쓴다.',
};
export const answerInIt = (language: string): string =>
  SAID_IN[language] ?? 'Write the whole answer in the language of the question itself, and in no other.';

/** What puts an answer that turned to the wiki's language twice into the question's: with no passages beside it, the model holds to it. */
export const sayInIt = (o: { language: string; question: string; answer: string }) => ({
  system: `You translate an answer into the language its question was asked in${languageName(o.language) ? ` (${languageName(o.language)})` : ''}. Say all of it and nothing else: every sentence, list and table in its place. Leave marks such as [3] exactly where they stand, and figures, dates, codes and links as they are. Give the name of a person, a body, a law or a title in the question's language with the name as written in parentheses after it the first time. Reply with the translation alone.`,
  user: `Question:\n${o.question}\n\nAnswer:\n${o.answer}\n\n${answerInIt(o.language)}`,
});
