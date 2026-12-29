/**
 * What a question means where it is not spelled the way the lists are: "폰번호" asks for a "전화번호", and "컴퓨터가 고장 났는데 어디로
 * 전화해?" is for the desk listed as "IT 헬프데스크: PC·계정·네트워크". Told by the wiki's own vectors (search/vectors.ts); without
 * them, and while they are being made, a question goes by its words alone.
 */
import { asked } from '../content/index.ts';
import { embeddingsEnabled } from '../llm/client.ts';
import { queryVectors, vectorsFor } from '../search/vectors.ts';
import { errorMessage, log } from '../util/log.ts';
import { HANGUL } from '../util/text.ts';
import { withinTime } from '../util/within-time.ts';
import type { Card } from './find.ts';
import { plain, wordsOf } from './short.ts';
import type { Known } from './store.ts';
import type { Unit } from './units.ts';

/** How alike a word and what a directory can be asked for have to be: "폰번호" and "전화번호" are .95, "진급" and "직급" .75. */
const MEANS_FIELD = 0.76;
/** Words of a question that are looked into this way: with more left over than this, it is about something else. */
const WORDS_MOST = 6;
/** Different things people look after that are told apart by meaning, and how long a question waits for them the first time. */
const TEXTS_MOST = 20_000;
const WAIT_MS = 400;

const unit = (v: readonly number[]): Float32Array => {
  const out = Float32Array.from(v);
  const length = Math.hypot(...v) || 1;
  for (let i = 0; i < out.length; i++) out[i]! /= length;
  return out;
};
const dot = (a: Float32Array, b: Float32Array): number => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
};

/** Which words say much the same as one of these in their own script: across two languages a short word is close to many. */
export async function alike(words: readonly string[], as: readonly string[], least = MEANS_FIELD): Promise<boolean[]> {
  const [known, own] = await Promise.all([vectorsFor([...as]), queryVectors([...words])]);
  const all = known.flatMap((v, k) => (v ? [{ vector: unit(v), korean: HANGUL.test(as[k]!) }] : []));
  return words.map((w, i) => {
    const word = own[i] && unit(own[i]);
    return !!word && all.some((x) => x.korean === HANGUL.test(w) && dot(x.vector, word) >= least);
  });
}
/** What a directory can be asked for, and the words that is made of: "휴대폰" and "번호" of "휴대폰 번호". */
const FIELDS = new Set(asked.fields.flatMap((x) => [x, ...wordsOf(x)]).map(plain));
const IN_CHARGE = new Set(asked.inCharge.map(plain));
/** Whether a word asks for one of them: "전화번호", "office". */
export const asksField = (word: string): boolean => FIELDS.has(plain(word));
/** Of words nobody answers to, those that ask for nothing a directory has: "연락처" asks for a number, "보고서" for something else. */
export async function unmet(rest: readonly string[]): Promise<string[]> {
  const left = rest.filter((w) => !asksField(w) && !IN_CHARGE.has(plain(w)));
  if (!left.length || left.length > WORDS_MOST || !embeddingsEnabled()) return left;
  try {
    const asks = await alike(left, asked.fields);
    return left.filter((_, i) => !asks[i]);
  } catch (e) {
    log.warn('what a question asks of the directory could not be told', { error: errorMessage(e) });
    return left;
  }
}

/**
 * Of words that a post or a piece of work is called by, those that say no more than "whoever looks after it": the "담당" of
 * "출장비 담당" is no post, though there are people whose post is called so and others whose work is told as "문의 담당", and
 * the "반장" of "정비 반장" is one.
 */
export async function onlyInCharge(words: readonly string[]): Promise<Set<string>> {
  const only = new Set(words.filter((w) => IN_CHARGE.has(plain(w))));
  const left = words.filter((w) => !only.has(w));
  if (!left.length || !embeddingsEnabled()) return only;
  try {
    const so = await alike(left, asked.inCharge);
    return new Set([...only, ...left.filter((_, i) => so[i])]);
  } catch (e) {
    log.warn('whether a post is only whoever looks after it could not be told', { error: errorMessage(e) });
    return only;
  }
}

/** Something people look after or call about, with whoever does; or a unit, by its name. */
export interface Matter {
  text: string;
  cards: Card[];
  units: Unit[];
}

/** Texts something is known by, with their vectors: read once for a directory. */
type Meant<T> = Array<{ of: T; vector: Float32Array }>;
const kept = new WeakMap<Known, Map<string, Promise<Meant<unknown>>>>();
async function meantBy<T>(texts: ReadonlyArray<{ text: string; of: T }>): Promise<Meant<T>> {
  const some = texts.slice(0, TEXTS_MOST);
  const vectors = await vectorsFor(
    some.map((x) => x.text),
    { partly: true },
  );
  return some.flatMap(({ of }, i) => (vectors[i] ? [{ of, vector: unit(vectors[i]) }] : []));
}

/** Of what a directory has under some name, that closest to a question in meaning, the closest first. */
export async function nearestOf<T>(
  known: Known,
  name: string,
  texts: () => ReadonlyArray<{ text: string; of: T }>,
  question: string,
  most: number,
): Promise<T[]> {
  if (!embeddingsEnabled() || !question.trim()) return [];
  const own = kept.get(known) ?? new Map<string, Promise<Meant<unknown>>>();
  kept.set(known, own);
  const reading = (own.get(name) ?? meantBy(texts())) as Promise<Meant<T>>;
  if (!own.has(name)) {
    own.set(name, reading);
    reading.catch(() => own.delete(name));
  }
  const [all, [asked]] = await Promise.all([withinTime(reading, WAIT_MS), queryVectors([question])]);
  if (!all || !asked) return [];
  const q = unit(asked);
  return all
    .map(({ of, vector }) => ({ of, near: dot(q, vector) }))
    .sort((a, b) => b.near - a.near)
    .slice(0, most)
    .map((x) => x.of);
}

function mattersOf(known: Known): Array<{ text: string; of: Matter }> {
  const by = new Map<string, Matter>();
  const at = (text: string) => {
    const matter = by.get(text) ?? { text, cards: [], units: [] };
    by.set(text, matter);
    return matter;
  };
  for (const card of known.directory.cards)
    for (const about of new Set(card.stands.map((s) => s.place.row.said.about?.trim() ?? ''))) {
      const text = card.desk ? [card.person.name, about].filter(Boolean).join(': ') : about;
      if (text) at(text).cards.push(card);
    }
  for (const u of known.directory.members.keys()) at(u.name).units.push(u);
  return [...by.values()].map((of) => ({ text: of.text, of }));
}

/** What posts and units are called, each post with whoever holds it now (otherwise.ts). */
export function namesOf(known: Known): Array<{ text: string; of: Matter }> {
  const by = new Map<string, Matter>();
  for (const card of known.directory.cards) {
    if (card.desk) continue;
    const held = card.stands.flatMap((s) => (s.when === 'now' && s.place.post ? [s.place.post] : []));
    for (const text of new Set(held)) by.set(text, { text, cards: [...(by.get(text)?.cards ?? []), card], units: [] });
  }
  const units = new Map<string, Matter>();
  for (const u of known.directory.members.keys())
    units.set(u.name, { text: u.name, cards: [], units: [...(units.get(u.name)?.units ?? []), u] });
  return [...by.values(), ...units.values()].map((of) => ({ text: of.text, of }));
}

const NEAR = { matters: mattersOf, names: namesOf };
/** What the lists have that is closest to what a question is about, the closest first: whether it is near enough is for a reader to say. */
export async function closest(
  known: Known,
  what: keyof typeof NEAR,
  question: string,
  most: number,
): Promise<Matter[]> {
  try {
    return await nearestOf(known, what, () => NEAR[what](known), question, most);
  } catch (e) {
    log.warn('what a question is about could not be told by its meaning', { error: errorMessage(e) });
    return [];
  }
}
