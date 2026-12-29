/**
 * A source read for the cases it reports (records/).
 *
 * What a case is called differs from office to office, and so do the boxes of the forms: a model says whether something
 * is a case by what it tells, never a list of words. A short source is read whole. A long one is looked over first, and
 * the parts that hold cases are read a few passages at a time, with some of what stands before and after: who asked is
 * often told in the last line of a case, and one cut before it had nobody. A register is a table: the model says which
 * column is what, and the rows are taken from the table as they stand, however many there are. What a model wrote is held
 * against the passages (check.ts) before any of it is kept.
 */
import { z } from 'zod';
import { prompts, words } from '../content/index.ts';
import { sql } from '../db.ts';
import { type ProfileSegment, readingOf } from '../ingest/profile-reading.ts';
import { chatJson, TruncatedError } from '../llm/client.ts';
import type { DocumentHeader } from '../segment/segmenter.ts';
import { describeColumn } from '../tables/reckon.ts';
import { SHEETS, type TablePassage, type WholeTable, wholeTables } from '../tables/whole.ts';
import { mapLimit } from '../util/concurrency.ts';
import { rowCells } from '../util/table.ts';
import { normForHash, normName } from '../util/text.ts';
import { type Case, type CasePassage, CaseReply, checkCases, daySaid } from './check.ts';
import { alike } from './same.ts';

/** Raise when the instructions or the reading change in a way that should read editions again. */
export const CASES_READING = 5;

const PURPOSE = 'ingest.records';
/** Read in one call: passages of this many tokens; a source of no more is not looked over first. */
const WINDOW_TOKENS = 4500;
/** Shown with them: what comes before, by which a case begun there is known, and what follows, to read the last to its end. */
const BEFORE_TOKENS = 700;
const AFTER_TOKENS = 1800;
/** A run is cut where a heading of the highest level begins, once it is this full. */
const CUT_FROM = 0.6;
const WHOLE_TOKENS = 7000;
const REPLY_TOKENS = 7000;
/** Calls for one source at once, and at the most. */
const AT_ONCE = 4;
const WINDOWS_MOST = 120;
/** A table of this many rows is a register or a list, and is read by its columns. */
const REGISTER_ROWS = 8;
const ROWS_SHOWN = 6;
/** Passages that lay rules down: a source mostly of these reports no cases. */
const RULE_KINDS = new Set(['article', 'addendum', 'appendix']);

interface Passage extends ProfileSegment {
  segment_id: string;
}
export interface CasesRead {
  cases: Case[];
  /** Passages with cases that were not read, past the most there is room for. */
  unread: number;
  /** Whether its own title could stand over any such source ("Reply"), and says nothing of what this one is about. */
  anyTitle: boolean;
}
interface WindowRead {
  cases: Case[];
  /** The place of the last passage shown: a case that reaches it may go on in the next run. */
  upTo: number;
  anyTitle: boolean;
}
/** Passages read in one call, with those shown beside them. */
export interface Window<T> {
  before: T[];
  own: T[];
  after: T[];
}

const Look = z.object({ cases: z.boolean(), ranges: z.array(z.array(z.coerce.number().int())).nullish().catch([]) });
const Read = z.object({
  heading: z.string().nullish().catch(null),
  shared: CaseReply.shape.fields,
  cases: z.array(CaseReply).catch([]),
});
const One = z.object({ asker: z.string().nullish().catch(null), one: z.boolean() });
const column = z.string().nullish().catch(null);
const Register = z.object({
  cases: z.boolean(),
  kind: column,
  ref: column,
  who: column,
  role: column,
  on: column,
  title: column,
  asked: column,
  outcome: column,
  outcome_on: column,
  by: column,
  state: column,
  open: z.array(z.string()).nullish().catch([]),
  fields: z.array(z.string()).nullish().catch([]),
});
type Register = z.infer<typeof Register>;

/** The cases an edition reports. */
export async function readCases(versionId: string, taskId?: string): Promise<CasesRead | undefined> {
  // Under its own heading: one that an earlier reading named by its case would be read for that case again.
  const [v] = await sql<
    { title: string | null; filename: string; format: string; meta: { header?: DocumentHeader } | null }[]
  >`
    select coalesce(meta -> 'titles' ->> 'was', title) as title, filename, format, meta from document_versions where id = ${versionId}`;
  if (!v) return undefined;
  const all = await sql<Passage[]>`
    select vs.segment_id, vs.ordinal, s.kind, vs.label, vs.path, s.text, s.tokens, vs.page_start, vs.page_end
    from version_segments vs join segments s on s.id = vs.segment_id
    where vs.version_id = ${versionId} and s.kind <> 'tally' order by vs.ordinal`;
  const rules = all.filter((p) => RULE_KINDS.has(p.kind)).length;
  if (!all.length || (v.meta?.header?.rule_no && rules * 2 > all.length))
    return { cases: [], unread: 0, anyTitle: false };
  const title = v.title ?? v.filename;

  const { cases: rows, held } = await fromRegisters({ title, sheets: SHEETS.includes(v.format) }, all, taskId);
  const rest = all.filter((p) => p.kind !== 'rows' && !held.has(p.segment_id) && p.text.trim());
  const { shown, unread } = await toRead(title, rest, taskId);
  const windows = windowsOf(shown);
  const source = { title, filename: v.filename };
  const read =
    windows.length === 1
      ? [await readShort(source, windows[0]!, taskId)]
      : await mapLimit(windows, AT_ONCE, (w) => readWindow(source, w, taskId));
  return { cases: [...raised(joined(read)), ...rows], unread, anyTitle: read.some((r) => r.anyTitle) };
}

// ───────────────────────── text ─────────────────────────

const tokensOf = (passages: ReadonlyArray<{ tokens: number }>) => passages.reduce((n, p) => n + p.tokens, 0);

/** The passages worth reading for cases: all of a short source, and of a long one those it is found to have them in. */
async function toRead(title: string, rest: Passage[], taskId?: string): Promise<{ shown: Passage[]; unread: number }> {
  if (tokensOf(rest) <= WHOLE_TOKENS) return { shown: rest, unread: 0 };
  const { outline, excerpts } = readingOf(rest, []);
  const look = await chatJson(
    {
      purpose: PURPOSE,
      system: prompts.records.look.system,
      user: prompts.records.look.user({ title, outline, excerpts }),
      maxTokens: 800,
      temperature: 0,
      taskId,
    },
    Look,
  );
  if (!look.cases) return { shown: [], unread: 0 };
  const ranges = (look.ranges ?? []).flatMap(([from, to]) => (from ? [[from - 1, (to ?? from) - 1] as const] : []));
  const inRange = ranges.length ? inRanges(rest, ranges) : rest;
  let used = 0;
  const shown = inRange.filter((p) => {
    used += p.tokens;
    return used <= WINDOWS_MOST * WINDOW_TOKENS;
  });
  return { shown, unread: inRange.length - shown.length };
}

/**
 * The passages of some ranges, and those between and just after them where they are few. Ranges are given from headings,
 * one a case, and each ended before the passage that says who asked. Pure.
 */
export function inRanges<T extends { ordinal: number; tokens: number }>(
  passages: readonly T[],
  ranges: ReadonlyArray<readonly [number, number]>,
): T[] {
  const out: T[] = [];
  let [gap, room] = [[] as T[], 0];
  for (const p of passages) {
    if (ranges.some(([from, to]) => p.ordinal >= from && p.ordinal <= to)) {
      out.push(...(tokensOf(gap) <= WINDOW_TOKENS ? gap : []), p);
      [gap, room] = [[], AFTER_TOKENS];
    } else if (out.length && !gap.length && p.tokens <= room) {
      out.push(p);
      room -= p.tokens;
    } else if (out.length) gap.push(p);
  }
  return out;
}

type Sized = Pick<Passage, 'label' | 'path' | 'tokens'>;

/** Passages in runs short enough to be read at once, each cut between passages, where a heading begins if one does. */
export function windowsOf<T extends Sized>(passages: readonly T[], most = WINDOW_TOKENS): Array<Window<T>> {
  const runs: T[][] = [];
  let run: T[] = [];
  let used = 0;
  for (const p of passages) {
    if (run.length && used + p.tokens > most) {
      const at = cutOf(run, p, most);
      runs.push(run.slice(0, at));
      run = run.slice(at);
      used = run.reduce((n, x) => n + x.tokens, 0);
    }
    run.push(p);
    used += p.tokens;
  }
  if (run.length) runs.push(run);
  return runs.map((own, i) => ({
    before: within((runs[i - 1] ?? []).toReversed(), BEFORE_TOKENS).toReversed(),
    own,
    after: within(runs.slice(i + 1).flat(), AFTER_TOKENS),
  }));
}

/** Where a run that `next` no longer fits is cut: before the passage under the highest heading that begins late in it, or at its end. */
function cutOf<T extends Sized>(run: readonly T[], next: T, most: number): number {
  let [best, depth, used] = [run.length, begins(run.at(-1)!, next) ? next.path.length : Number.POSITIVE_INFINITY, 0];
  for (let i = 1; i < run.length; i++) {
    used += run[i - 1]!.tokens;
    if (used < most * CUT_FROM || !begins(run[i - 1]!, run[i]!) || run[i]!.path.length > depth) continue;
    // Of two that are alike the later one, but none is better than the end of the run itself.
    if (run[i]!.path.length < depth || best < run.length) [best, depth] = [i, run[i]!.path.length];
  }
  return best;
}
const begins = (before: Sized, p: Sized): boolean => p.label !== before.label && p.path.length <= before.path.length;

/** The first of some passages, as many as fit. */
function within<T extends Sized>(passages: readonly T[], most: number): T[] {
  const out: T[] = [];
  let used = 0;
  for (const p of passages) {
    used += p.tokens;
    if (used > most) break;
    out.push(p);
  }
  return out;
}

/** Passages as the model is shown them: the number of each, the heading it stands under and its own. */
const shownAs = (passages: readonly Passage[]): string =>
  passages
    .map((p) => {
      const above = p.path.at(-1);
      const heading = [above === p.label ? null : above, p.label].filter(Boolean).join(' > ');
      return `[${p.ordinal + 1}] ${p.kind === 'figure' ? `(${prompts.records.read.picture}) ` : ''}${heading}\n${p.text}`;
    })
    .join('\n\n');

/** One call for a run of passages; where the answer would not fit, two for its halves. */
async function readWindow(
  source: { title: string; filename: string },
  w: Window<Passage>,
  taskId?: string,
  one = false,
): Promise<WindowRead> {
  const t = prompts.records.read;
  const shown = [...w.before, ...w.own, ...w.after];
  try {
    const reply = await chatJson(
      {
        purpose: PURPOSE,
        system: t.system,
        user: t.user({
          ...source,
          passages: shownAs(w.own),
          before: shownAs(w.before),
          after: shownAs(w.after),
          one,
        }),
        maxTokens: REPLY_TOKENS,
        temperature: 0,
        taskId,
      },
      Read,
    );
    const cases = checkCases(reply.cases, shown, source.title, reply.shared ?? []);
    return {
      cases: cases.filter((c) => begunIn(c, w)),
      upTo: shown.at(-1)!.ordinal,
      anyTitle: reply.heading === 'any',
    };
  } catch (e) {
    if (!(e instanceof TruncatedError) || w.own.length < 2) throw e;
    const half = Math.ceil(w.own.length / 2);
    const [a, b] = [w.own.slice(0, half), w.own.slice(half)];
    const read = await Promise.all([
      readWindow(source, { before: w.before, own: a, after: within([...b, ...w.after], AFTER_TOKENS) }, taskId),
      readWindow(source, { before: a.slice(-1), own: b, after: w.after }, taskId),
    ]);
    return { cases: joined(read), upTo: read[1].upTo, anyTitle: read[0].anyTitle };
  }
}

/** Whether a case is this run's to tell: the one that shows its beginning, so that no two runs tell it. */
const begunIn = (c: Case, w: Window<Passage>): boolean =>
  !c.passages.length || (c.passages[0]! >= w.own[0]!.ordinal && c.passages[0]! <= w.own.at(-1)!.ordinal);

/**
 * A short source, read whole. A letter whose answer numbers seven findings was taken, every other time, for seven cases;
 * asked by itself whether a source is the answer to one question, the model is sure. So one that several cases were found
 * in is asked that first, and where it is one, read again for it.
 */
async function readShort(
  source: { title: string; filename: string },
  w: Window<Passage>,
  taskId?: string,
): Promise<WindowRead> {
  const read = await readWindow(source, w, taskId);
  if (raised(read.cases).length < 2) return read;
  const t = prompts.records;
  const { asker, one } = await chatJson(
    {
      purpose: PURPOSE,
      system: t.one.system,
      user: t.read.user({ ...source, passages: shownAs(w.own), before: '', after: '', one: false }),
      maxTokens: 400,
      temperature: 0,
      taskId,
    },
    One,
  );
  if (!one || !asker) return read;
  const again = await readWindow(source, w, taskId, true);
  return again.cases.length === 1 ? again : read;
}

/** The cases of runs that follow one another: one longer than what was shown of it is one again. Pure. */
export function joined(runs: ReadonlyArray<{ cases: readonly Case[]; upTo: number }>): Case[] {
  const out: Case[] = [];
  let upTo = -1;
  for (const run of runs) {
    const [head, ...rest] = run.cases;
    const last = out.at(-1);
    if (head && last && (goesOn(last, head, upTo) || toldAgain(last, head))) out[out.length - 1] = both(last, head);
    else if (head) out.push(head);
    out.push(...rest);
    upTo = run.upTo;
  }
  return out;
}

/** The cases somebody raised, or that have a day. Among many that say so, one that is asked and answered and does not is a case all the same; questions nobody asked are none. Pure. */
export function raised(cases: readonly Case[]): Case[] {
  const told = (c: Case) => !!(c.raised_by || c.raised_on);
  const most = cases.filter(told).length * 2 > cases.length;
  return cases.filter((c) => told(c) || (most && c.asked && c.outcome));
}

const agree = (a: string | null, b: string | null) => !a || !b || normForHash(a) === normForHash(b);
/** Whether the first case of a run is the end of the last one before it, which was not seen to its end: nothing the two say tells them apart, and one of them lacks what the other has. */
const goesOn = (a: Case, b: Case, upTo: number): boolean =>
  (!a.passages.length || a.passages.at(-1)! >= upTo) &&
  agree(a.raised_by, b.raised_by) &&
  agree(a.raised_on, b.raised_on) &&
  (normForHash(a.title) === normForHash(b.title) || !a.outcome || !b.raised_by);
/** How alike the end of a case is to the whole of it: by the same person on the same day, or with neither said. */
const TOLD_AGAIN = 0.4;
const TOLD_AGAIN_UNDATED = 0.8;
/** Whether it is the end of that case told once more: a run may open in the middle of one the run before was shown to its end. */
const toldAgain = (a: Case, b: Case): boolean =>
  b.passages.length > 0 &&
  b.passages.every((p) => a.passages.includes(p)) &&
  agree(a.raised_by, b.raised_by) &&
  agree(a.raised_on, b.raised_on) &&
  alike(a, b) >= (a.raised_by && b.raised_by && a.raised_on && b.raised_on ? TOLD_AGAIN : TOLD_AGAIN_UNDATED);
const both = (a: Case, b: Case): Case => ({
  ...a,
  raised_by: a.raised_by ?? b.raised_by,
  role: a.role ?? b.role,
  raised_on: a.raised_on ?? b.raised_on,
  asked: a.asked ?? b.asked,
  outcome: a.outcome ?? b.outcome,
  outcome_on: a.outcome_on ?? b.outcome_on,
  handled_by: a.handled_by ?? b.handled_by,
  state: a.state === 'done' || b.state === 'done' ? 'done' : (a.state ?? b.state),
  fields: [...a.fields, ...b.fields.filter((f) => !a.fields.some((x) => x.name === f.name))],
  materials: [...a.materials, ...b.materials.filter((m) => !a.materials.some((x) => x.name === m.name))],
  passages: [...new Set([...a.passages, ...b.passages])].sort((x, y) => x - y),
});

// ───────────────────────── registers ─────────────────────────

/** The rows of the long tables that are registers of cases; and the passages of every long table, which hold no other case. */
async function fromRegisters(
  source: { title: string; sheets: boolean },
  passages: Passage[],
  taskId?: string,
): Promise<{ cases: Case[]; held: Set<string> }> {
  const told: TablePassage[] = passages
    .filter((p) => p.kind !== 'figure')
    .map((p) => ({
      segment_id: p.segment_id,
      label: p.label,
      // A page of a document is cut where the paper ends, and a register goes on over it.
      page: source.sheets ? (p.page_start ?? null) : null,
      text: p.text,
    }));
  const tables = wholeTables(told, words.parse.rowsLeftOut).filter((t) => t.rows.length >= REGISTER_ROWS);
  const held = new Set<string>();
  const cases = await mapLimit(tables, AT_ONCE, async (t) => {
    const mine = passages.filter((p) => t.passages.has(p.segment_id));
    // A passage that says something beside the table's rows is read for that too.
    for (const p of mine) if (onlyRows(p.text)) held.add(p.segment_id);
    const names = t.columns.map((c) => c.name);
    const u = prompts.records.register;
    const reply = await chatJson(
      {
        purpose: PURPOSE,
        system: u.system,
        user: u.user({
          title: source.title,
          table: [t.sheet, t.title].filter(Boolean).join(' · '),
          total: t.rows.length,
          columns: t.columns
            .map((c, k) =>
              describeColumn(
                c,
                t.rows.map((r) => r[k] ?? null),
                '',
              ),
            )
            .join('\n'),
          rows: sample(t.rows.length, ROWS_SHOWN)
            .map((r) => `| ${names.map((_, k) => t.written(r, k)).join(' | ')} |`)
            .join('\n'),
        }),
        maxTokens: 700,
        temperature: 0,
        taskId,
      },
      Register,
    );
    return reply.cases ? rowsAsCases(t, reply, mine) : [];
  });
  return { cases: cases.flat(), held };
}

const onlyRows = (text: string): boolean => {
  const lines = text.split('\n').filter((l) => l.trim());
  return lines.length > 0 && lines.filter((l) => l.trim().startsWith('|')).length >= lines.length - 2;
};

/** Some of a table's rows, from its start to its end. */
const sample = (total: number, most: number): number[] =>
  total <= most
    ? Array.from({ length: total }, (_, i) => i)
    : Array.from({ length: most }, (_, i) => Math.round((i * (total - 1)) / (most - 1)));

/** A register's rows as cases, by which column is what. Pure. */
export function rowsAsCases(
  t: Pick<WholeTable, 'columns' | 'rows' | 'written'>,
  is: Register,
  passages: ReadonlyArray<CasePassage>,
): Case[] {
  const at = (name: string | null | undefined): number =>
    name ? t.columns.findIndex((c) => normForHash(c.name) === normForHash(name)) : -1;
  const [who, role, on, title, asked, outcome, outcomeOn, by, state] = [
    is.who,
    is.role,
    is.on,
    is.title,
    is.asked,
    is.outcome,
    is.outcome_on,
    is.by,
    is.state,
  ].map(at) as [number, number, number, number, number, number, number, number, number];
  // Its own number first, by which it is asked after. One that only counts the rows is none, whatever the model says.
  const counts = (k: number) => t.rows.every((row, r) => String(row[k] ?? '').trim() === String(r + 1));
  // Kept as "open" or "done", a case that is put off is one just taken up: a column that tells more is kept in its own words.
  const tells = state >= 0 && new Set(t.rows.map((row) => row[state]).filter((v) => v !== null)).size > 2;
  const fields = [...new Set([at(is.ref), ...(tells ? [state] : []), ...(is.fields ?? []).map(at)])].filter(
    (k) => k >= 0 && !counts(k),
  );
  const open = new Set((is.open ?? []).map(normForHash));
  const stands = new Map(
    passages.flatMap((p) =>
      p.text
        .split('\n')
        .filter((l) => l.trim().startsWith('|'))
        .map((l) => [normForHash(rowCells(l).join('')), p.ordinal] as const),
    ),
  );
  return t.rows.flatMap((_, r): Case[] => {
    const cell = (k: number): string | null => (k < 0 ? null : t.written(r, k).replace(/\s+/g, ' ').trim() || null);
    const day = (k: number): string | null => {
      const value = k < 0 ? null : t.rows[r]?.[k];
      return typeof value === 'string' ? dayOf(value) : null;
    };
    const about = cell(title) ?? cell(asked);
    const raised_by = cell(who);
    const raised_on = day(on);
    if (!about || (!raised_by && !raised_on)) return [];
    const said = cell(state);
    const settled = cell(outcome) ?? day(outcomeOn);
    const place = stands.get(normForHash(t.columns.map((_, k) => t.written(r, k)).join('')));
    return [
      {
        kind: is.kind?.trim() ?? '',
        title: about.slice(0, 80),
        raised_by,
        role: cell(role),
        raised_on,
        asked: cell(asked),
        outcome: cell(outcome),
        outcome_on: day(outcomeOn),
        handled_by: cell(by),
        // What its column says; without one, a case with a day or an answer of its own is dealt with, one beside others that have them is not.
        state: said
          ? open.has(normForHash(said))
            ? 'open'
            : 'done'
          : settled
            ? 'done'
            : outcome >= 0 || outcomeOn >= 0
              ? 'open'
              : null,
        fields: fields.flatMap((k) => (cell(k) ? [{ name: t.columns[k]!.name, value: cell(k)! }] : [])),
        materials: [],
        passages: place === undefined ? [] : [place],
        listed: true,
      },
    ];
  });
}

/** A day as a cell has it: YYYY-MM-DD where the column was read as days, or its figures in the order most write them. */
function dayOf(cell: string): string | null {
  const m = /(?<!\d)((?:19|20)\d{2}|\d{2})\s*[-./년]\s*(\d{1,2})(?:\s*[-./월]\s*(\d{1,2}))?(?!\d)/.exec(cell);
  if (!m) return /^(?:19|20)\d{2}$/.exec(cell.trim())?.[0] ?? null;
  const year = m[1]!.length === 2 ? `20${m[1]}` : m[1]!;
  return daySaid([year, m[2], m[3]].filter(Boolean).join('-'), cell);
}

export const personOf = (name: string | null): string | null => (name ? normName(name) || null : null);
