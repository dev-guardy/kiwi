import type { KnownCase } from '../records/store.ts';
import { normName } from '../util/text.ts';

/**
 * The boxes the sources' own forms have beside what every case is read for ("Site", "Priority", "동"), as columns of the
 * table of cases.
 *
 * Many of them are a column there already under the form's own word. Eleven of forty-one cases had come with a form whose
 * box was called "담당부서", the desk they are all read for: asked how many each desk had, a query counted by that box and
 * answered thirty blanks, five, four and two. Which box says what a column says is seen in the cells, not in its name.
 */

type Told = Pick<
  KnownCase,
  'fields' | 'kind' | 'raised_by' | 'role' | 'raised_on' | 'title' | 'outcome_on' | 'handled_by'
>;

/** What a box can be another word for. */
const READ = {
  kind: (c: Told) => c.kind || null,
  who: (c: Told) => c.raised_by,
  role: (c: Told) => c.role,
  on: (c: Told) => c.raised_on,
  title: (c: Told) => c.title,
  outcome_on: (c: Told) => c.outcome_on,
  by: (c: Told) => c.handled_by,
};
export type ReadColumn = keyof typeof READ;
/** Those a form writes longer or shorter: "Dana Reyes, member", the committee without the office held there. */
const NAMES: readonly ReadColumn[] = ['who', 'role', 'by'];

/** The most frequent become columns, each of at least so many cases. */
const BOXES_MOST = 10;
const BOX_CASES = 3;
/** So much of the cases with a box have to say in it what the column says. */
const SAME_SHARE = 0.9;

export interface Boxes {
  /** Boxes with a column of their own, by the name the sources give them. */
  own: string[];
  /** What the sources call the columns every case is read for. */
  called: Partial<Record<ReadColumn, string[]>>;
}

export const inBox = (c: Pick<KnownCase, 'fields'>, name: string): string | null =>
  [...new Set(c.fields.filter((f) => normName(f.name) === normName(name)).map((f) => f.value))].join(', ') || null;

/** The column a box repeats; undefined for one that says something else. */
function repeats(name: string, cases: readonly Told[]): ReadColumn | undefined {
  const boxed = cases.flatMap((c) => {
    const value = normName(inBox(c, name) ?? '');
    return value ? [{ c, value }] : [];
  });
  const enough = boxed.length * SAME_SHARE;
  const agree = (k: ReadColumn, same: (cell: string, value: string) => boolean) =>
    boxed.filter(({ c, value }) => {
      const cell = normName(READ[k](c) ?? '');
      return !!cell && same(cell, value);
    }).length >= enough;
  const columns = Object.keys(READ) as ReadColumn[];
  const equal = columns.find((k) => agree(k, (cell, value) => cell === value));
  if (equal) return equal;
  // Only in part the same, a box says less or more than the column does: it gives way to one that more cases have.
  return NAMES.find(
    (k) =>
      cases.filter((c) => READ[k](c)).length > boxed.length &&
      agree(k, (cell, value) => cell.includes(value) || value.includes(cell)),
  );
}

/** Which boxes become columns, and which are a column already. A name in `taken` stays in the cell of the rest. Pure. */
export function boxesAsColumns(cases: readonly Told[], taken: Iterable<string>): Boxes {
  const names = new Set([...taken].map(normName));
  const seen = new Map<string, { name: string; n: number }>();
  for (const c of cases)
    for (const key of new Set(c.fields.map((f) => normName(f.name)))) {
      const name = c.fields
        .find((f) => normName(f.name) === key)!
        .name.replace(/"/g, '')
        .trim();
      if (!key || names.has(key) || !name) continue;
      const was = seen.get(key);
      if (was) was.n++;
      else seen.set(key, { name, n: 1 });
    }
  const boxes: Boxes = { own: [], called: {} };
  for (const { name, n } of [...seen.values()].sort((a, b) => b.n - a.n)) {
    if (n < BOX_CASES) break;
    const column = repeats(name, cases);
    if (column) boxes.called[column] = [...(boxes.called[column] ?? []), name];
    else if (boxes.own.length < BOXES_MOST) boxes.own.push(name);
  }
  return boxes;
}

/** What a case says in a column every case is read for, or in the box the sources have for it. */
export const saidIn = (c: Told, column: ReadColumn, { called }: Boxes): string | null =>
  READ[column](c) || (called[column] ?? []).map((name) => inBox(c, name)).find(Boolean) || null;
