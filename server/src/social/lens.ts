/**
 * Who an agent reads as when it writes for people: the blog, the community, an answer to a comment.
 *
 * An agent is no person and has no rights of its own. What it writes is read by people, so it is written from what a
 * class of readers may read (auth/acl.ts, loadViewerClasses: the distinct sets of audiences people hold), and is then
 * for everyone who may read all of it (the rule of every page: the audiences of everything shown). A post or a
 * question takes one class as its lens; an answer under a thread, or under a comment, reads as what every reader of
 * that thread may read, so that the answer is read by the thread's readers and not fewer.
 *
 * Pure but for loading the classes.
 */
import { type Guarded, isKept, loadViewerClasses, readersOf, type Viewer } from '../auth/acl.ts';

export interface ReaderClass {
  audiences: string[];
  clearance: number;
  users: number;
}

/** A class of reader as a viewer the search and the permission checks take. Nobody's name, no principals. */
export const lensOf = (c: Pick<ReaderClass, 'audiences' | 'clearance'>): Viewer => ({
  userId: '',
  login: '',
  name: '',
  isAdmin: false,
  clearance: c.clearance,
  principals: [],
  audiences: [...new Set(c.audiences)].sort(),
});

/** The classes widest first: the fewest audiences held (what is open to the most), then the lower clearance, then the most people. */
export function widestFirst(classes: readonly ReaderClass[]): ReaderClass[] {
  // What is worked from and not shown opens nothing to anyone: it does not make a class narrower.
  const held = (c: ReaderClass) => c.audiences.filter((a) => !isKept(a)).length;
  return classes
    .filter((c) => c.audiences.length > 0)
    .slice()
    .sort(
      (a, b) =>
        held(a) - held(b) ||
        a.clearance - b.clearance ||
        b.users - a.users ||
        a.audiences.join('+').localeCompare(b.audiences.join('+')),
    );
}

/**
 * The class a round reads as, by its turn. Two rounds in three read as the widest class, since what it may read serves
 * the most people; the third goes round the narrower classes in turn, so that what only some may read (a security
 * group's sources) is written about and asked about too. Pure.
 */
export function classForTurn(classes: readonly ReaderClass[], turn: number): ReaderClass | null {
  const ordered = widestFirst(classes);
  if (ordered.length === 0) return null;
  if (ordered.length === 1 || turn % 3 !== 2) return ordered[0]!;
  const rest = ordered.slice(1);
  return rest[Math.floor(turn / 3) % rest.length]!;
}

export async function lensForTurn(turn: number): Promise<Viewer | null> {
  const c = classForTurn(await loadViewerClasses(), turn);
  return c ? lensOf(c) : null;
}

/**
 * What every class of reader that may read `item` may read: the audiences they all hold, at the lowest of their
 * clearances. Null when no class may read it (nobody would read what is written under it). Pure.
 */
export function commonLens(classes: readonly ReaderClass[], item: Guarded): Viewer | null {
  const able = classes.filter(
    (c) =>
      item.required_audiences.length > 0 &&
      item.level <= c.clearance &&
      item.required_audiences.every((a) => c.audiences.includes(a)),
  );
  if (able.length === 0) return null;
  const common = able.map((c) => c.audiences).reduce((acc, a) => acc.filter((x) => a.includes(x)));
  return lensOf({ audiences: common, clearance: Math.min(...able.map((c) => c.clearance)) });
}

export async function lensFor(item: Guarded): Promise<Viewer | null> {
  return commonLens(await loadViewerClasses(), item);
}

/**
 * The permission of what was written from these: everything shown to the model, a passage by its document's
 * audience, a page by the audiences it requires. Sorted, so that equal sets are equal keys. Pure.
 */
export function permissionOf(
  documents: ReadonlyArray<{ audience_id: string; level: number }>,
  pages: ReadonlyArray<{ required_audiences: string[]; level: number }> = [],
): Guarded & { variant_key: string } {
  const required = [
    ...new Set([...documents.map((d) => readersOf(d.audience_id)), ...pages.flatMap((p) => p.required_audiences)]),
  ].sort();
  const level = Math.max(0, ...documents.map((d) => d.level), ...pages.map((p) => p.level));
  return { required_audiences: required, level, variant_key: required.join('+') };
}
