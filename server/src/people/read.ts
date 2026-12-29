/**
 * A source read for who works where and who does what (people/).
 *
 * Text goes to the model a few passages at a time, and what it writes is held against them (said.ts). A list of people is
 * a table: the model says which column is what, once, and the rows are taken from the table as they stand, however many
 * there are; so nobody of a list of three thousand is left out and no number is copied by a model.
 */
import { words as pack, prompts } from '../content/index.ts';
import { chatJson, TruncatedError } from '../llm/client.ts';
import { describeColumn } from '../tables/reckon.ts';
import { GAP, PART, type TablePassage, type WholeTable, wholeTables } from '../tables/whole.ts';
import { mapLimit } from '../util/concurrency.ts';
import { rowCells } from '../util/table.ts';
import { normForHash } from '../util/text.ts';
import { withBodies, withoutOutsiders } from './bodies.ts';
import { cellsApart } from './cells.ts';
import { asOf, saysYear } from './date.ts';
import { formerIn, withFormer } from './former.ts';
import { underHeadings } from './headings.ts';
import { linesRead } from './labels.ts';
import { agree, agreed, Columns, rowsSaid, settled } from './rows.ts';
import { type Checked, checkSaid, ReadReply, type Said, type SaidPassage } from './said.ts';
import { joins, plain, wordsOf } from './short.ts';
import { withTitles } from './title.ts';
import { withTimes } from './when.ts';

/** Raise when the instructions or the reading change in a way that should read sources again. */
export const PEOPLE_READING = 1;

const PURPOSE = 'ingest.people';
const WINDOW_TOKENS = 3200;
const REPLY_TOKENS = 8000;
const COLUMNS_TOKENS = 2500;
/** A passage shorter than this has not more to say than a reply has room for. */
const SPLIT_TOKENS = 300;
const AT_ONCE = 4;
/** A table of this many rows is read by its columns. */
const LIST_ROWS = 2;
const ROWS_SHOWN = 8;
/** A table of so many rows that are no people is goods, amounts or marks: not read as text either. */
const ROWS_TO_SKIP = 12;

export interface ReadPassage {
  segment_id: string;
  ordinal: number;
  kind: string;
  label: string;
  path: string[];
  text: string;
  tokens: number;
  page_start?: number | null;
}
export interface SourceRead {
  title: string;
  /** Its file's name. */
  file?: string;
  /** Who issued it, as far as was made out when it was read in (ingest/profile.ts). */
  issuer?: string | null;
  /** The day, month or year it is of, where it says so: what "다음 주" and a date without a year are reckoned from. */
  date?: string | null;
  /** Whether its pages are the sheets of a workbook. */
  sheets?: boolean;
}

/**
 * What is known of a source beside its title. Who issued it is a guess, and helps where the passages do not say it; where
 * they do, it is read where it stands: told besides, the one company of an announcement for a whole group came to lie over
 * everybody named in it.
 */
const aboutOf = ({ file, issuer, date }: SourceRead, passages = ''): string =>
  prompts.people.about({ file, issuer: issuer && plain(passages).includes(plain(issuer)) ? null : issuer, date });

/** What was read of some passages before: the answers, and the words in them that the passages do not have. */
export interface Tried {
  before: string[];
  unsaid: string[];
}

/** Windows of one source read at the most: a book of six hundred thousand tokens. */
const WINDOWS_MOST = 200;

export async function readPeople(
  source: SourceRead,
  passages: ReadPassage[],
  taskId?: string,
): Promise<{ said: Said; unread: number }> {
  const { said, listed } = await fromTables(source, passages, taskId);
  const rest = passages
    .filter((p) => p.kind !== 'rows' && p.kind !== 'tally')
    .map((p) => (listed.has(p.segment_id) ? besideRows(p, source.title) : p))
    .filter((p) => p.text.trim());
  const windows = windowsOf(rest);
  const read = await mapLimit(windows.slice(0, WINDOWS_MOST), AT_ONCE, (w) => readWindow(source, w, taskId));
  const named = await withBodies(source.title, joined([underHeadings(said, joined(read), passages), ...read]), taskId);
  const all = await withoutOutsiders(source.title, named, taskId);
  await linesRead(all.seats);
  const over = new Map(passages.map((p) => [p.segment_id, [...p.path, p.label].filter(Boolean).join(' > ')]));
  const overOf = (segment: string) => over.get(segment) ?? '';
  const timed = await withTimes(
    { title: source.title, date: source.date ?? asOf(all.as_of) },
    all.duties,
    overOf,
    taskId,
  );
  const duties = await withTitles(source.title, timed, overOf, taskId);
  return { said: { ...all, duties }, unread: windows.slice(WINDOWS_MOST).flat().length };
}

export const joined = (parts: readonly Said[]): Said => ({
  seats: parts.flatMap((p) => p.seats),
  units: parts.flatMap((p) => p.units),
  roles: parts.flatMap((p) => p.roles),
  duties: parts.flatMap((p) => p.duties),
  as_of: parts.flatMap((p) => p.as_of),
});

// ───────────────────────── text ─────────────────────────

/** Passages in runs short enough to be read at once, each cut between passages. */
function windowsOf(passages: readonly ReadPassage[]): ReadPassage[][] {
  const out: ReadPassage[][] = [];
  let used = 0;
  for (const p of passages) {
    if (!out.length || used + p.tokens > WINDOW_TOKENS) {
      out.push([]);
      used = 0;
    }
    out.at(-1)!.push(p);
    used += p.tokens;
  }
  return out;
}

/**
 * Some passages read, twice: a model that reads a page once leaves out one thing in some, and another the next time. Where
 * the two differ in what they found, or give words as the source's that are not in it ("2027-01-08" for "2027. 1. 8.(금)까지"),
 * the page is read once more with both answers beside it, and that is believed; the way "Universal Self-Consistency"
 * (arXiv 2311.17311) settles answers that cannot be counted.
 */
async function readWindow(source: SourceRead, passages: ReadPassage[], taskId?: string): Promise<Said> {
  try {
    const [one, two] = await Promise.all([
      readOnce(source, passages, undefined, taskId),
      readOnce(source, passages, undefined, taskId),
    ]);
    const unsaid = [...new Set([...one.unsaid, ...two.unsaid])];
    if (!unsaid.length && found(one.said) === found(two.said)) return one.said;
    const before = [one, two].map((x) => inShort(x.said));
    const { said } = await readOnce(source, passages, { before, unsaid }, taskId);
    return withLost(said, [one.said, two.said]);
  } catch (e) {
    if (!(e instanceof TruncatedError)) throw e;
    return joined(await Promise.all(halved(passages).map((half) => readWindow(source, half, taskId))));
  }
}

/**
 * Passages of which there was too much to say, in two parts; one that is alone, between its lines, each part with the
 * first line over it, which is what the rest is a list of. Nothing where it is short already: it was no lack of room.
 */
function halved(passages: ReadPassage[]): ReadPassage[][] {
  const [p] = passages;
  if (passages.length > 1) {
    const half = Math.ceil(passages.length / 2);
    return [passages.slice(0, half), passages.slice(half)];
  }
  const [first = '', ...lines] = p?.text.split('\n').filter((x) => x.trim()) ?? [];
  if (!p || p.tokens < SPLIT_TOKENS || lines.length < 2) return [];
  const half = Math.ceil(lines.length / 2);
  const part = (own: string[], over: Partial<ReadPassage>): ReadPassage[] => {
    const text = own.join('\n');
    return [{ ...p, ...over, text, tokens: Math.ceil((p.tokens * text.length) / p.text.length) }];
  };
  return [
    part([first, ...lines.slice(0, half)], {}),
    part(lines.slice(half), { path: [...p.path, p.label], label: first }),
  ];
}

/**
 * The last reading with what it lost of the ones before: somebody's name, a number or a day that stands in the passage and
 * was read once is not there by chance, and nothing in the last answer has it.
 */
function withLost(last: Said, before: readonly Said[]): Said {
  const out = { ...last, seats: [...last.seats], duties: [...last.duties] };
  const [people, numbers] = [new Set<string>(), new Set<string>()];
  const whens: string[] = [];
  const digits = (s: Said['seats'][number]) => s.contact.phones.map((p) => p.number.replace(/\D/g, ''));
  const seat = (s: Said['seats'][number]) => {
    if (s.person) people.add(plain(s.person));
    for (const n of digits(s)) numbers.add(n);
  };
  const duty = (d: Said['duties'][number]) => d.when && whens.push(plain(d.when));
  last.seats.forEach(seat);
  last.duties.forEach(duty);
  for (const b of before) {
    const seats = b.seats.filter((s) =>
      s.person ? !people.has(plain(s.person)) : digits(s).length > 0 && !digits(s).some((n) => numbers.has(n)),
    );
    // "on the third Thursday" and "third Thursday" are one time told twice.
    const duties = b.duties.filter((d) => {
      const when = plain(d.when ?? '');
      return when && !whens.some((w) => w.includes(when) || when.includes(w)) && !out.duties.some((x) => saysSo(x, d));
    });
    out.seats.push(...seats);
    out.duties.push(...duties);
    seats.forEach(seat);
    duties.forEach(duty);
  }
  return out;
}

/** Whether two readings of a passage tell of one thing: at a time with the same figures in it, and in words of which the one has all of the other's. */
function saysSo(a: Said['duties'][number], b: Said['duties'][number]): boolean {
  const figures = (when: string | null) => [...new Set(when?.match(/\d+/g))].sort().join(' ');
  const [short, long] = [a.what, b.what]
    .map((x) =>
      wordsOf(x)
        .filter((w) => !joins(w))
        .map(plain),
    )
    .sort((x, y) => x.length - y.length) as [string[], string[]];
  const within = short.every((w) => long.some((x) => x.startsWith(w) || w.startsWith(x)));
  return a.segment_id === b.segment_id && !!figures(a.when) && figures(a.when) === figures(b.when) && within;
}

/** What a reading found, to hold two of them against each other: of what somebody does, the words are the reader's own. */
const found = (said: Said): string =>
  JSON.stringify(
    [
      said.seats.map((s) => [s.person, s.units, s.post, s.rank, s.contact, s.state, s.from, s.until]),
      said.units.map((u) => [u.name, u.under, u.short, u.was]),
      said.roles.map((r) => [r.name, r.is]),
      said.duties.map((d) => [d.who, d.when, d.time, d.to]),
    ].map((all) => all.map((x) => normForHash(JSON.stringify(x))).sort()),
  );
/** A reading as it is shown to the next: what it found, and none of what it did not. */
const inShort = ({ seats, units, roles, duties }: Said): string =>
  JSON.stringify({ people: seats, units, roles, duties } satisfies Record<string, object[]>, (key, v) =>
    v === null ||
    v === false ||
    key === 'segment_id' ||
    (key === 'state' && v === 'now') ||
    (Array.isArray(v) && !v.length)
      ? undefined
      : v,
  );

async function readOnce(
  source: SourceRead,
  passages: ReadPassage[],
  tried: Tried | undefined,
  taskId?: string,
): Promise<Checked> {
  const shown: SaidPassage[] = passages.map((p, i) => ({
    segment_id: p.segment_id,
    n: i + 1,
    text: p.text,
    over: [...p.path, p.label].join('\n'),
  }));
  const t = prompts.people.read;
  const text = passages.map((p, i) => `[${i + 1}] ${[...p.path, p.label].join(' > ')}\n${p.text}`).join('\n\n');
  const about = aboutOf(source, text);
  const reply = await chatJson(
    {
      purpose: PURPOSE,
      system: t.system,
      user: t.user({ title: source.title, about, passages: text, tried }),
      maxTokens: REPLY_TOKENS,
      temperature: 0,
      taskId,
    },
    ReadReply,
  );
  return checkSaid(reply, shown, `${source.title}\n${about}`);
}

// ───────────────────────── tables ─────────────────────────

/** What the lists among a source's tables say; and the passages whose tables have all been read so. */
async function fromTables(
  source: SourceRead,
  passages: ReadPassage[],
  taskId?: string,
): Promise<{ said: Said; listed: Set<string> }> {
  const told: TablePassage[] = passages
    .filter((p) => p.kind !== 'figure' && p.kind !== 'tally')
    .map((p) => ({
      segment_id: p.segment_id,
      label: p.label,
      // Where a page is a sheet, its name names its table; a page of a document is cut where the paper ends.
      page: source.sheets ? (p.page_start ?? null) : null,
      text: p.text,
    }));
  const tables = wholeTables(told, pack.parse.rowsLeftOut).filter((t) => t.rows.length >= LIST_ROWS);
  const listed = new Set(tables.flatMap((t) => [...t.passages]));
  const read = await mapLimit(tables, AT_ONCE, async (t) => {
    const mine = passages.filter((p) => t.passages.has(p.segment_id));
    const over = overOf(t, mine[0]);
    return { t, mine, over, is: await columnsOf(source, t, over, taskId) };
  });
  const people = read.filter((x) => x.is.rows === 'people');
  const left = await formerIn([source.title, aboutOf(source)].filter(Boolean).join('\n'), people, taskId);
  const formerOf = new Map(people.map((x, i) => [x.t, left[i]!]));
  const said = await mapLimit(read, AT_ONCE, async ({ t, mine, over, is: columns }) => {
    const former = formerOf.get(t);
    const is = withFormer(columns, t, former);
    const apart = await cellsApart(source, t, is, over, taskId);
    // A list read row by row is not read again as text. A small table of something else is: its words may still say who does what.
    if (is.rows === 'none' && t.rows.length < ROWS_TO_SKIP) for (const p of mine) listed.delete(p.segment_id);
    const title = [source.title, aboutOf(source), t.sheet, t.title].filter(Boolean).join('\n');
    return rowsSaid(t, is, mine, title, apart, former);
  });
  return { said: joined(said), listed };
}

/** What a table stands under: its sheet, the headings of its passage, and the line right over it. */
const overOf = (t: WholeTable, p: ReadPassage | undefined): string =>
  [...new Set([t.sheet, ...(p?.path ?? []), p?.label.replace(PART, '') ?? '', t.title])].filter(Boolean).join(' > ');

/**
 * What each column holds. A column taken for another loses a whole list its telephones, or its people the team they are
 * in, so the table is shown three times, its columns in another order and with other rows each time, and where the
 * answers differ twice more: each column is what most say.
 */
export async function columnsOf(source: SourceRead, t: WholeTable, heading: string, taskId?: string): Promise<Columns> {
  const u = prompts.people.columns;
  const at = t.columns.map((_, k) => k);
  const told = t.columns.map((c, k) =>
    describeColumn(
      c,
      t.rows.map((r) => r[k] ?? null),
      '',
    ),
  );
  const over = [source.title, aboutOf(source), heading].filter(Boolean).join('\n');
  const ask = (order: readonly number[], turn: number) =>
    chatJson(
      {
        purpose: PURPOSE,
        system: u.system,
        user: u.user({
          title: [source.title, aboutOf(source)].filter(Boolean).join('\n'),
          table: heading,
          total: t.rows.length,
          columns: order.map((k) => told[k]).join('\n'),
          rows: sample(t.rows.length, ROWS_SHOWN, turn)
            .map((r) => `| ${order.map((k) => t.written(r, k)).join(' | ')} |`)
            .join('\n'),
        }),
        maxTokens: COLUMNS_TOKENS,
        temperature: 0,
        taskId,
      },
      Columns,
    ).then((said) => settled({ ...said, year: said.year && saysYear(over, said.year) ? said.year : null }, t));
  const half = Math.ceil(at.length / 2);
  const turned = [...at.slice(half), ...at.slice(0, half)];
  const first = await Promise.all([at, [...at].reverse(), turned].map(ask));
  if (first.every((x) => agree(x, first[0]!, t))) return agreed(first, t);
  const more = [[...turned].reverse(), [...at.filter((k) => k % 2), ...at.filter((k) => k % 2 === 0)]];
  return agreed([...first, ...(await Promise.all(more.map((order, i) => ask(order, first.length + i))))], t);
}

/**
 * What a passage says beside the rows of its lists: "Chief Information Officer: …" right over the table of their staff.
 * Nothing where that is only what it is called, or how many rows were left out.
 */
export function besideRows(p: ReadPassage, title = ''): ReadPassage {
  const lines = p.text.split('\n');
  const row = (i: number) => !!lines[i]?.trim().startsWith('|') && rowCells(lines[i].trim()).length > 1;
  const called = new Set([p.label, p.label.replace(PART, ''), ...p.path, title].map(plain));
  const kept: string[] = [];
  for (let i = 0; i < lines.length; ) {
    let end = i;
    while (row(end)) end++;
    // Two rows by themselves are a form or a note in a box, not a list with a head.
    if (end - i <= LIST_ROWS) kept.push(...lines.slice(i, Math.max(end, i + 1)));
    i = Math.max(end, i + 1);
  }
  const says = kept.some((l) => l.trim() && !called.has(plain(l)) && !GAP.test(l.trim()));
  const text = says ? kept.join('\n').trim() : '';
  return { ...p, text, tokens: Math.ceil((p.tokens * text.length) / Math.max(p.text.length, 1)) };
}
/** Rows from all over a table, others each time round. */
const sample = (total: number, most: number, turn: number): number[] =>
  total <= most
    ? Array.from({ length: total }, (_, i) => i)
    : Array.from({ length: most }, (_, i) => (Math.round((i * (total - 1)) / (most - 1)) + turn) % total).sort(
        (a, b) => a - b,
      );
