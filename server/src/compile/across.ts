/**
 * Concepts that may be one under names in two scripts: "퀼론모빌리티" in the papers of its Korean office and "Quillon Mobility
 * Co., Ltd." in its English report. No letter of the one is in the other, so neither trigrams nor initials bring them
 * together; the wiki's multilingual vectors do, a name being near its own sound in the other script. Only a reason to
 * ask: whether the two are one thing is for the model to say, shown what each stands for (compile/resolve.ts).
 */
import { config } from '../config.ts';
import { embeddingsEnabled } from '../llm/client.ts';
import { vectorsFor } from '../search/vectors.ts';
import { errorMessage, log } from '../util/log.ts';
import { HANGUL, LATIN } from '../util/text.ts';

/**
 * How near two names in two scripts are where they are worth asking about. Over a wiki of 449 concepts, nine of them in
 * Latin letters, no pair of two things came to .59; a company under its two names is .71.
 */
const ACROSS_NEAR = 0.62;
/** Names held against each other at the most, the newest first: the older ones were when they were new. */
const NAMES_MOST = 3000;
/** Rows held against the others before anything else is let in. */
const AT_ONCE = 50;

interface Named {
  id: string;
  name: string;
}

/**
 * Two concepts found to be one: the one that keeps its name and page, and the one that goes into it. Of two names with no
 * script in common it is the one the wiki's own language is written in; else the one more documents speak of, and the
 * first of the two where they are level. Pure.
 */
export function keptOf<T extends { name: string; documents: number }>(a: T, b: T): [into: T, from: T] {
  const [korean, latin] = [[a, b].filter((x) => HANGUL.test(x.name)), [a, b].filter((x) => LATIN.test(x.name))];
  const own = config.contentLang === 'ko' ? korean : latin;
  if (korean.length === 1 && latin.length === 1 && korean[0] !== latin[0]) return own[0] === a ? [a, b] : [b, a];
  return b.documents > a.documents ? [b, a] : [a, b];
}

/**
 * Pairs of one of `names` and one of `among` whose names are in two scripts and near each other in meaning, by their ids,
 * the lower first. `among`: the newest first.
 */
export async function acrossScripts(
  names: readonly Named[],
  among: readonly Named[] = names,
): Promise<Array<[string, string]>> {
  if (!embeddingsEnabled()) return [];
  try {
    const out = new Map<string, [string, string]>();
    await hold(names.filter(isKorean), among.filter(isLatin), out);
    if (among !== names) await hold(names.filter(isLatin), among.filter(isKorean), out);
    return [...out.values()];
  } catch (e) {
    log.warn('names in two scripts could not be held against each other', { error: errorMessage(e) });
    return [];
  }
}
const isKorean = (n: Named): boolean => HANGUL.test(n.name);
const isLatin = (n: Named): boolean => LATIN.test(n.name) && !HANGUL.test(n.name);

async function hold(
  some: readonly Named[],
  others: readonly Named[],
  out: Map<string, [string, string]>,
): Promise<void> {
  if (!some.length || !others.length) return;
  const [a, b] = await Promise.all([some, others].map((names) => withVectors(names.slice(0, NAMES_MOST))));
  for (const [i, x] of a!.entries()) {
    if (i % AT_ONCE === AT_ONCE - 1) await new Promise((next) => setImmediate(next));
    for (const y of b!) {
      if (x.id === y.id || dot(x.vector, y.vector) < ACROSS_NEAR) continue;
      const pair: [string, string] = x.id < y.id ? [x.id, y.id] : [y.id, x.id];
      out.set(pair.join(' '), pair);
    }
  }
}

async function withVectors(names: readonly Named[]): Promise<Array<{ id: string; vector: Float32Array }>> {
  const vectors = await vectorsFor(names.map((n) => n.name));
  return names.flatMap(({ id }, i) => {
    const v = vectors[i];
    if (!v) return [];
    const length = Math.hypot(...v) || 1;
    return [{ id, vector: Float32Array.from(v, (x) => x / length) }];
  });
}
function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
}
