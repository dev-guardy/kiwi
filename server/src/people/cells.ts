/**
 * Cells that hold several things, taken apart (people/).
 *
 * "가온상사 대리 김하늘" is a company, a rank and a name; "영업본부 영업1팀" is two units and "고객 지원팀" one; and "법 무실" is
 * one word that a narrow column broke in two. Letters do not tell which. Whoever knows what companies call things sees it at once, the
 * more so with the other cells of the column beside it: a model says it, a cell at a time, and what it says is believed
 * where it is made of the cell's own letters. A rank and a name alone are told apart by what comes round (rows.ts).
 *
 * Where a column has names alone, one of three hundred may be "to be hired" or "Night desk", which whoever is shown a few
 * of the rows does not see. So the names are looked through by themselves.
 */
import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { chatJson } from '../llm/client.ts';
import { mapLimit } from '../util/concurrency.ts';
import { type Apart, type CellsApart, type Columns, cellOf, type Holds, heldIn, type Table } from './rows.ts';
import { plain } from './short.ts';

const PURPOSE = 'ingest.people';
const AT_ONCE = 4;
const BATCH = 50;
const REPLY_TOKENS = 6000;
/** Different cells of one column asked about: more are a list of a size nobody writes so. */
const CELLS_MOST = 4000;
/** How much of a cell's letters its parts have between them: a remark in brackets may be left out, a name may not. */
const HELD = 0.7;

const word = z
  .string()
  .nullish()
  .catch(null)
  .transform((v) => v?.replace(/\s+/g, ' ').trim() || null);
const Reply = z.object({
  cells: z
    .array(
      z
        .object({
          n: z.coerce.number().int(),
          unit: z
            .union([z.array(word), word.transform((v) => [v])])
            .nullish()
            .catch([])
            .transform((v) => (v ?? []).filter((x): x is string => !!x)),
          from: word,
          post: word,
          rank: word,
          name: word,
        })
        .nullable()
        .catch(null),
    )
    .catch([]),
});

/** Whether the parts are what the cell says: letters of its own, each once, and nearly all of them; a unit in whole words. */
export function madeOf(cell: string, { unit, from, post, rank, name }: Apart): boolean {
  const words = cell.split(/[\s,，/·|()（）>›→]+/).map(plain);
  const all = words.join('');
  const ends = new Set([0]);
  for (const w of words) ends.add(Math.max(...ends) + w.length);
  const whole = new Set(unit.map(plain));
  const parts = [...unit, from, post, rank, name].flatMap((p) => (p ? [plain(p)] : [])).filter(Boolean);
  let rest = all;
  for (const p of parts.sort((a, b) => b.length - a.length)) {
    const at = rest.indexOf(p);
    if (at < 0 || (whole.has(p) && !(ends.has(at) && ends.has(at + p.length)))) return false;
    rest = `${rest.slice(0, at)}${'\n'.repeat(p.length)}${rest.slice(at + p.length)}`;
  }
  return parts.length > 0 && parts.join('').length >= all.length * HELD;
}

/** The words a name's cell begins with that nothing was made of: a branch of people, that a reading passes over. */
function before(cell: string, { unit, post, rank, name }: Apart): string | null {
  const words = cell.split(' ');
  const all = words.map(plain).join('');
  const first = Math.min(...[...unit, post, rank, name].flatMap((p) => (p ? all.indexOf(plain(p)) : [])));
  const over: string[] = [];
  for (let at = 0; at < first; at += plain(over.at(-1)!).length) over.push(words[over.length]!);
  return over.join(' ') || null;
}

/** The kinds of thing that stand in a cell with others, by what the columns of a move and of a second place are called too. */
const KINDS: Partial<Record<Holds, keyof Apart>> = {
  unit: 'unit',
  to_unit: 'unit',
  post: 'post',
  to_post: 'post',
  rank: 'rank',
  name: 'name',
};
/**
 * What is asked of a column: nothing where its cells can be parted in one way, or hold one thing. Units in units, a post
 * and its unit, and a name with more beside it than one word can be parted in several. Where no column has the units, the
 * posts may well name them ("영업본부 영업1팀장").
 */
function asked(held: ReadonlySet<Holds>, is: { nested: boolean; placed: boolean }, cells: readonly string[]) {
  const kinds = [...new Set([...held].flatMap((h) => KINDS[h] ?? []))];
  if (!is.placed && kinds.length === 1 && kinds[0] === 'post') return ['unit' as const, ...kinds];
  const only = kinds.length === 1;
  const ways = () => cells.some((c) => !MARK.test(c) && c.split(' ').length > 2);
  const more = kinds.includes('unit')
    ? !only || is.nested
    : kinds.includes('name') && !only && (kinds.length > 2 || ways());
  return more ? kinds : [];
}
const MARK = /[,，/·|()（）]/;

export async function cellsApart(
  source: { title: string },
  t: Table,
  is: Columns,
  over: string,
  taskId?: string,
): Promise<CellsApart> {
  const out = new Map<string, Map<string, Apart>>();
  if (is.rows === 'none') return out;
  const all = heldIn(t, is);
  const placed = all.some((h) => h.has('unit') || h.has('to_unit'));
  for (const [k, held] of all.entries()) {
    const written = [...new Set(t.rows.flatMap((_, r) => cellOf(t, r, k) ?? []))];
    if (held.size === 1 && held.has('name') && NAMING.has(is.rows)) {
      const none = await nobodyIn(doubtful(t, all, k, written), taskId);
      if (none.size) out.set(t.columns[k]!.name, none);
      continue;
    }
    const kinds = asked(held, { nested: is.nested, placed }, written);
    // A post is written with its unit in one word ("총무부장"); else a cell of one word is one thing.
    const cells = written.filter((c) => kinds.includes('post') || /\s/.test(c) || MARK.test(c));
    if (!kinds.length || !cells.length || cells.length > CELLS_MOST) continue;
    const about = {
      title: source.title,
      table: over,
      column: t.columns[k]!.name,
      kinds,
      posts: held.has('post') && !held.has('unit'),
    };
    out.set(t.columns[k]!.name, oneWay(await settledOn(about, cells, taskId)));
  }
  return out;
}

/** Lists of people and units: a rota's names and those of a transfer are said again elsewhere. */
const NAMING: ReadonlySet<Columns['rows']> = new Set(['people', 'units']);
/** So many names are all looked through; of more, those that something speaks against. */
const NAMES_ALL = 100;
/** What tells of somebody and is theirs alone, or nobody's yet. */
const THEIRS = ['phone', 'email', 'id', 'rank'] as const;

/** Names of a long list that may be nobody's: written more than once, with more than letters, or with nothing of their own in the row. */
function doubtful(t: Table, held: ReadonlyArray<ReadonlySet<Holds>>, k: number, names: readonly string[]): string[] {
  if (names.length <= NAMES_ALL) return [...names];
  const theirs = held.flatMap((h, i) => (THEIRS.some((x) => h.has(x)) ? [i] : []));
  const seen = new Map<string, number>();
  const bare = new Set<string>();
  t.rows.forEach((_, r) => {
    const name = cellOf(t, r, k);
    if (!name) return;
    seen.set(name, (seen.get(name) ?? 0) + 1);
    if (theirs.length && theirs.every((i) => !cellOf(t, r, i))) bare.add(name);
  });
  return names.filter((n) => bare.has(n) || seen.get(n)! > 1 || /[^\p{L}\s.'’-]/u.test(n));
}

const NameReply = z.object({
  names: z.array(z.object({ name: z.string(), is: z.string() }).nullable().catch(null)).catch([]),
});
/** Those that two readings take for no person's name: a place nobody holds, or something with a name of its own, which its number is under. */
async function nobodyIn(names: readonly string[], taskId?: string): Promise<Map<string, Apart>> {
  const read = async (all: readonly string[]) => {
    const said = new Map<string, string>();
    const batches: string[][] = [];
    for (let i = 0; i < all.length; i += NAMES_ALL) batches.push(all.slice(i, i + NAMES_ALL));
    await mapLimit(batches, AT_ONCE, async (batch) => {
      const { names: told } = await chatJson(
        {
          purpose: PURPOSE,
          system: prompts.people.cells.names,
          user: batch.map((n) => `- ${n}`).join('\n'),
          maxTokens: REPLY_TOKENS,
          temperature: 0,
          taskId,
        },
        NameReply,
      );
      for (const x of told) if (x && (x.is === 'vacant' || x.is === 'other')) said.set(x.name, x.is);
    });
    return said;
  };
  if (!names.length) return new Map();
  const [one, two] = await Promise.all([read(names), read([...names].reverse())]);
  return new Map(
    names.flatMap((n) =>
      one!.has(n) && one!.get(n) === two!.get(n)
        ? [[n, { unit: [], from: null, post: one!.get(n) === 'other' ? n : null, rank: null, name: null }] as const]
        : [],
    ),
  );
}

/** Each cell as two readings have it; where they differ, as a third has it too, or by itself. */
async function settledOn(about: About, cells: readonly string[], taskId?: string): Promise<Map<string, Apart>> {
  const [one, two] = await Promise.all([ask(about, cells, taskId), ask(about, [...cells].reverse(), taskId)]);
  const same = (a?: Apart, b?: Apart) => !!a && !!b && JSON.stringify(inOrder(a)) === JSON.stringify(inOrder(b));
  const differ = cells.filter((c) => !same(one!.get(c), two!.get(c)));
  const three = differ.length ? await ask(about, differ, taskId) : new Map<string, Apart>();
  return new Map(
    cells.flatMap((c) => {
      const [a, b, last] = [one!.get(c), two!.get(c), three.get(c)];
      const said = same(b, last) ? b : same(a, last) || !last ? (a ?? b) : last;
      return said ? [[c, said] as const] : [];
    }),
  );
}
const inOrder = ({ unit, from, post, rank, name }: Apart) => [
  unit.map(plain),
  ...[from, post, rank, name].map((x) => plain(x ?? '')),
];

interface About {
  title: string;
  table: string;
  column: string;
  kinds: Array<keyof Apart>;
  /** Whether every cell has a post. */
  posts: boolean;
}

async function ask(about: About, cells: readonly string[], taskId?: string): Promise<Map<string, Apart>> {
  const batches: string[][] = [];
  for (let i = 0; i < cells.length; i += BATCH) batches.push(cells.slice(i, i + BATCH));
  const found = new Map<string, Apart>();
  const short = new Map<string, Apart>();
  const u = prompts.people.cells;
  await mapLimit(batches, AT_ONCE, async (batch) => {
    const { cells: told } = await chatJson(
      {
        purpose: PURPOSE,
        system: u.system,
        user: u.user({ ...about, cells: batch }),
        maxTokens: REPLY_TOKENS,
        temperature: 0,
        taskId,
      },
      Reply,
    );
    for (const x of told) {
      const cell = x && batch[x.n - 1];
      if (!cell) continue;
      const { n: _, ...said } = x;
      const parts =
        about.posts && !said.post ? { ...said, unit: said.unit.slice(0, -1), post: said.unit.at(-1) ?? null } : said;
      const whole = parts.name ? { ...parts, from: parts.from ?? before(cell, parts) } : parts;
      if (madeOf(cell, parts)) found.set(cell, whole);
      else if (madeOf(cell, whole)) short.set(cell, whole);
    }
  });
  // "가온물류 부장 정민": of a name of two letters, the company that was passed over is a third of the cell. It may be passed
  // over where it comes round: what stands before the names of other cells is no name.
  const round = new Set([...found.values()].map((x) => x.from));
  for (const [cell, x] of short) if (round.has(x.from)) found.set(cell, x);
  return found;
}

/** Whether what stands before the names of a column is where they work or a branch of people is one thing for all of it: what most cells say. */
function oneWay(found: Map<string, Apart>): Map<string, Apart> {
  const all = [...found.values()];
  const branch = all.filter((a) => a.from && !a.unit.length).length;
  const place = all.filter((a) => a.unit.length && !a.from).length;
  if (!branch || !place) return found;
  return new Map(
    [...found].map(([cell, a]) => [
      cell,
      branch > place
        ? { ...a, unit: [], from: [...a.unit, a.from].filter(Boolean).join(' ') || null }
        : { ...a, unit: [...(a.from ? [a.from] : []), ...a.unit], from: null },
    ]),
  );
}
