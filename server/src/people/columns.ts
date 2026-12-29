/**
 * Columns of several lists that hold the same thing under different names (people/): "Intake" in one company's list and
 * "Intake class" in another's.
 *
 * Nobody says so, and the names alone do not tell: "Work site" and "Home site" are two things. What stands in them does,
 * the way tables of different databases are matched by their contents (Rahm and Bernstein, A survey of approaches to
 * automatic schema matching, 2001): most of what is in either is in the other too, and the names have a word in common. Two
 * columns of one list are two, whatever is in them. Pure.
 */
import { plain } from './short.ts';

/** Under this many different values anything overlaps: yes and no, A and B. */
const VALUES_LEAST = 3;
/** Of what stands in one, how much is to be found in the other. */
const OVERLAP = 0.6;

interface Column {
  name: string;
  of: Map<string, number>;
  lists: Set<string>;
  n: number;
}
const alike = (a: Column, b: Column): number =>
  [...a.of].reduce((n, [value, times]) => n + (b.of.has(value) ? times : 0), 0) / a.n;
const pairs = (name: string) => {
  const p = plain(name);
  return Array.from({ length: Math.max(0, p.length - 1) }, (_, i) => p.slice(i, i + 2));
};

/** The name each column goes by, for those that go by another's: the one most often used. By the name as `plain` has it. */
export function columnsAlike(told: Iterable<{ list: string; name: string; value: string }>): Map<string, string> {
  const all = new Map<string, Column>();
  for (const { list, name, value } of told) {
    const key = plain(name);
    const c = all.get(key) ?? { name, of: new Map(), lists: new Set(), n: 0 };
    c.of.set(plain(value), (c.of.get(plain(value)) ?? 0) + 1);
    c.lists.add(list);
    c.n++;
    all.set(key, c);
  }
  const out = new Map<string, string>();
  const kept: Column[] = [];
  for (const [key, c] of [...all].sort(([, a], [, b]) => b.n - a.n)) {
    const words = new Set(pairs(c.name));
    const same = kept.find(
      (k) =>
        Math.min(k.of.size, c.of.size) >= VALUES_LEAST &&
        ![...c.lists].some((l) => k.lists.has(l)) &&
        pairs(k.name).some((w) => words.has(w)) &&
        alike(c, k) >= OVERLAP &&
        alike(k, c) >= OVERLAP,
    );
    if (!same) kept.push(c);
    else {
      out.set(key, same.name);
      for (const l of c.lists) same.lists.add(l);
    }
  }
  return out;
}
