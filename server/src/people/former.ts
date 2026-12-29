/**
 * Who on a list is there no longer (people/read.ts).
 *
 * "Former directors", "Previous post", "Left on", a status that says "resigned": a list tells in its heading, its columns or
 * its cells that somebody is not where it has them. Read like any other, the list of all chief executives there have been
 * gives a company nine at once. A model says of each list whether those on it are there still and which columns tell, and
 * then what the cells of those say; a day is taken only as the cell has it, and whether it is over is reckoned from it.
 */
import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { chatJson } from '../llm/client.ts';
import { daySaid } from '../records/check.ts';
import { describeColumn } from '../tables/reckon.ts';
import { mapLimit } from '../util/concurrency.ts';
import { normForHash } from '../util/text.ts';
import { type Columns, cellOf, type Former, heldIn, type Table, type Time } from './rows.ts';
import { plain, wordsOf } from './short.ts';

const PURPOSE = 'ingest.people';
const AT_ONCE = 4;
/** Lists shown at once, and rows of each. */
const LISTS = 6;
const ROWS_SHOWN = 5;
const CELLS = 60;
/** More different ends than these in one column are no list of those who left but a figure in a roster. */
const CELLS_MOST = 600;
const REPLY_TOKENS = 4000;

/** What a cell says of somebody's time in a place: whether they are there still, where no day tells, and the days. */
interface Term {
  there: boolean | null;
  from: string | null;
  until: string | null;
}
export interface List {
  t: Table;
  over: string;
}

const names = z.array(z.string().nullable()).nullish().catch([]);
const Lists = z.object({
  lists: z
    .array(
      z
        .object({
          n: z.coerce.number().int(),
          now: z.boolean().catch(true),
          was: names,
          ends: names,
          office: z.string().trim().max(60).nullish().catch(null),
        })
        .nullable(),
    )
    .catch([]),
});
const day = z.string().nullish().catch(null);
const Terms = z.object({
  cells: z
    .array(
      z
        .object({ n: z.coerce.number().int(), there: z.boolean().nullish().catch(null), from: day, until: day })
        .nullable(),
    )
    .catch([]),
});

/** Two readings, and where they differ a third: what most of them say. */
async function mostSay<T>(read: () => Promise<T[]>): Promise<T[]> {
  const [one, two] = await Promise.all([read(), read()]);
  const same = (a: T | undefined, b: T | undefined) => JSON.stringify(a) === JSON.stringify(b);
  if (one.every((x, i) => same(x, two[i]))) return one;
  const three = await read();
  return one.map((x, i) => (same(two[i], three[i]) ? two[i]! : x));
}
const batchesOf = <T>(all: readonly T[], n: number): T[][] =>
  Array.from({ length: Math.ceil(all.length / n) }, (_, i) => all.slice(i * n, (i + 1) * n));

export async function formerIn(title: string, lists: readonly List[], taskId?: string): Promise<Former[]> {
  const told = await mapLimit(batchesOf(lists, LISTS), AT_ONCE, (batch) =>
    mostSay(() => whoLeft(title, batch, taskId)),
  );
  return mapLimit(told.flat(), AT_ONCE, async ({ now, was, ends, office }, i) => {
    const { t, over } = lists[i]!;
    const terms = await mapLimit(ends, AT_ONCE, async (k) => {
      const cells = [...new Set(t.rows.flatMap((_, r) => cellOf(t, r, k) ?? []))];
      if (cells.length > CELLS_MOST) return [k, new Map<string, Term>()] as const;
      const column = t.columns[k]!.name;
      const said = await mapLimit(batchesOf(cells, CELLS), AT_ONCE, (batch) =>
        mostSay(() => termsOf({ title, over, column }, batch, taskId)),
      );
      return [k, new Map(said.flat().map((x, j) => [cells[j]!, x]))] as const;
    });
    const times = t.rows.map((_, r) =>
      timeOf(
        terms.flatMap(([k, of]) => of.get(cellOf(t, r, k) ?? '') ?? []),
        now,
      ),
    );
    return { now, was: new Set(was), times, office };
  });
}

/** Whether a heading has a post, be it of several who held it: "Past presidents" of "President". */
const named = (office: string, heading: string): boolean => wordsOf(office).every((w) => heading.includes(plain(w)));

async function whoLeft(title: string, lists: readonly List[], taskId?: string) {
  const u = prompts.people.former;
  const shown = lists.map(({ t, over }) => ({
    over,
    total: t.rows.length,
    columns: t.columns.map((c, k) =>
      describeColumn(
        c,
        t.rows.map((r) => r[k] ?? null),
        '',
      ),
    ),
    rows: t.rows.slice(0, ROWS_SHOWN).map((_, r) => `| ${t.columns.map((_, k) => t.written(r, k)).join(' | ')} |`),
  }));
  const reply = await chatJson(
    {
      purpose: PURPOSE,
      system: u.system,
      user: u.user({ title, lists: shown }),
      maxTokens: REPLY_TOKENS,
      temperature: 0,
      taskId,
    },
    Lists,
  );
  return lists.map(({ t, over }, i) => {
    const said = reply.lists.find((x) => x?.n === i + 1);
    const at = (columns: ReadonlyArray<string | null> | null | undefined) => {
      const those = new Set(columns?.map((c) => normForHash(c ?? '')));
      return t.columns.flatMap((c, k) => (those.has(normForHash(c.name)) ? [k] : []));
    };
    const heads = [title, over, ...t.columns.map((c) => c.name)].map(plain);
    const office = said?.office && heads.some((h) => named(said.office!, h)) ? said.office : null;
    return { now: said?.now ?? true, was: at(said?.was), ends: at(said?.ends), office };
  });
}

async function termsOf(
  about: { title: string; over: string; column: string },
  cells: readonly string[],
  taskId?: string,
): Promise<Term[]> {
  const u = prompts.people.terms;
  const reply = await chatJson(
    {
      purpose: PURPOSE,
      system: u.system,
      user: u.user({ ...about, cells }),
      maxTokens: REPLY_TOKENS,
      temperature: 0,
      taskId,
    },
    Terms,
  );
  return cells.map((cell, i): Term => {
    const said = reply.cells.find((x) => x?.n === i + 1);
    const [from, until] = [said?.from, said?.until].map((d) => daySaid(d ?? null, cell)) as [
      string | null,
      string | null,
    ];
    return { there: said?.there ?? null, from, until };
  });
}

/**
 * The columns of a list as they are to be read where some of them say what somebody was before: beside the place they have
 * now it is a second one. Where there is no other, or nobody on the list is there still, it is the place the list is of.
 */
export function withFormer(is: Columns, t: Table, former: Former | undefined): Columns {
  if (!former?.now || !former.was.size) return is;
  const held = heldIn(t, is);
  const places = held.flatMap((h, k) => (h.has('unit') || h.has('post') ? [k] : []));
  if (places.every((k) => former.was.has(k)) || held.some((h) => h.has('to_unit') || h.has('to_post'))) return is;
  const before = new Set([...former.was].map((k) => normForHash(t.columns[k]!.name)));
  const second = { unit: 'to_unit', post: 'to_post', room: 'more' } as const;
  return {
    ...is,
    columns: is.columns.map((c) =>
      before.has(normForHash(c.column)) ? { ...c, is: c.is.map((h) => second[h as keyof typeof second] ?? h) } : c,
    ),
  };
}

/**
 * What a list says of the time of somebody in one of its rows, by the cells that tell. Those on a list of former ones have
 * left, but for the one whose cell says they are there still.
 */
function timeOf(terms: readonly Term[], now: boolean): Time {
  const day = (x: 'from' | 'until') => terms.map((s) => s[x]).find(Boolean) ?? null;
  const [from, until] = [day('from'), day('until')];
  const left = terms.some((s) => s.there === false);
  // "2023. 3. ~": begun, and no end to it.
  const still = terms.some((s) => s.there || (s.from && !s.until));
  return { from, until, past: left || (!now && !until && !still) };
}
