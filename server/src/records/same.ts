/**
 * One case told in several sources: its own paper, a compilation of a year's papers, a row of the register.
 *
 * Counted by sources, a person who asked ten times asked nineteen. Two tellings are one case where the same person
 * raised it on the same day and they are of the same matter; one source never tells a case twice, so its own records
 * stay apart however alike they are, and tellings are paired off one to one between sources, the likest first. Pure.
 */
import { bigrams, diceSimilarity, normForHash } from '../util/text.ts';

export interface Telling {
  id: string;
  document_id: string;
  title: string;
  asked: string | null;
  raised_norm: string | null;
  raised_on: string | null;
  /** How many cases its source tells: a paper of its own says more of a case than a register. */
  among: number;
  listed: boolean;
}

type Matter = Pick<Telling, 'title' | 'asked'>;

/** Two tellings by the same person on the same day need share only this much; without a day or a person, nearly all. */
const ALIKE = 0.2;
const ALIKE_UNDATED = 0.8;
/** A question's whole text finds a short title in it less often than a title does: the better of the two counts. */
export const alike = (a: Matter, b: Matter): number => {
  const [ta, tb] = [bigrams(normForHash(a.title)), bigrams(normForHash(b.title))];
  const titles = diceSimilarity(ta, tb);
  const held = (title: Map<string, number>, text: string | null) => {
    if (!text || title.size === 0) return 0;
    const all = bigrams(normForHash(text));
    return [...title.keys()].filter((g) => all.has(g)).length / title.size;
  };
  return Math.max(titles, held(ta, b.asked), held(tb, a.asked));
};

/** The person two tellings name: the same letters, or one name with a post left on it ("Kim Garam", "Kim Garam, clerk"). */
const samePerson = (a: string, b: string): boolean =>
  a === b || (a.length > 1 && b.startsWith(a)) || (b.length > 1 && a.startsWith(b));

const keyOf = (t: Telling): string => (t.raised_on?.length === 10 ? t.raised_on : '');

/** The tellings of each case together, the fullest first. */
export function casesTold<T extends Telling>(tellings: readonly T[]): T[][] {
  // The papers that tell one case each first, a register's rows last: each joins what is there.
  const order = [...tellings].sort(
    (a, b) => Number(a.listed) - Number(b.listed) || a.among - b.among || a.id.localeCompare(b.id),
  );
  const cases: T[][] = [];
  const byDay = new Map<string, T[][]>();
  for (const source of groupBy(order, (t) => t.document_id)) {
    // Between this source and the cases known so far, the likest pairs first, each once.
    const pairs = source.flatMap((t) =>
      (byDay.get(keyOf(t)) ?? []).flatMap((c) => {
        const first = c[0]!;
        const known = t.raised_norm && first.raised_norm;
        if (known && !samePerson(t.raised_norm!, first.raised_norm!)) return [];
        const n = Math.max(...c.map((x) => alike(t, x)));
        return n >= (known && keyOf(t) ? ALIKE : ALIKE_UNDATED) ? [{ t, c, n }] : [];
      }),
    );
    pairs.sort((a, b) => b.n - a.n);
    const [placed, taken] = [new Set<T>(), new Set<T[]>()];
    for (const { t, c } of pairs) {
      if (placed.has(t) || taken.has(c)) continue;
      placed.add(t);
      taken.add(c);
      c.push(t);
    }
    for (const t of source) {
      if (placed.has(t)) continue;
      const c = [t];
      cases.push(c);
      byDay.set(keyOf(t), [...(byDay.get(keyOf(t)) ?? []), c]);
    }
  }
  return cases;
}

function groupBy<T>(items: readonly T[], key: (t: T) => string): T[][] {
  const out = new Map<string, T[]>();
  for (const t of items) out.set(key(t), [...(out.get(key(t)) ?? []), t]);
  return [...out.values()];
}
