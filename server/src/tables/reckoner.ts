/**
 * The process a question's query over a table runs in (reckon.ts starts one for each question that takes one).
 *
 * The query is written by a model, after a question anybody may ask, so it is run where it can reach nothing and hold
 * up nobody: the tables stand in a database in this process's memory and nowhere else; only a statement that reads is
 * run; the process has none of the server's settings, a limit on the memory SQLite may take, and is stopped from
 * outside when its time is up. SQLite is Node's own.
 */
import { DatabaseSync } from 'node:sqlite';
import { yearIn } from '../util/year.ts';
import { type Leveled, levelRows, withLevel } from './level.ts';
import type { Cell, Column } from './whole.ts';

export type ReckonerJob =
  | { op: 'load'; tables: Array<{ name: string; columns: Array<Pick<Column, 'name' | 'type'>>; rows: Cell[][] }> }
  | { op: 'run'; id: number; sql: string; most?: number | undefined };
export interface Reckoned {
  columns: string[];
  /** The first rows, as many as may be given (ROWS_GIVEN). */
  rows: Cell[][];
  /** How many there are. */
  total: number;
  /** For the first rows of an order: how many were added as level with the last asked for, and whether others follow. */
  first?: { level: number; more: boolean };
}
export type ReckonerReply = { id: number; result: Reckoned } | { id: number; error: string };

/** Rows of a result that are given: a list longer than this is read in its source. */
const ROWS_GIVEN = 60;
/** Rows of a result that are counted: a join gone wrong makes millions. */
const ROWS_COUNTED = 200_000;
const MEMORY_MB = 256;

/** A name as SQL quotes it. */
const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

// A name in double quotes that no column has is an error, and not the text it reads as (SQLite's own default).
const db = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: false, allowExtension: false });
db.exec(`pragma hard_heap_limit = ${MEMORY_MB * 1024 * 1024}`);

// SQLite reads a year out of a date alone; "2023년 상반기 채용" is none.
db.function('year', { deterministic: true }, (v) => yearIn(v));

function load(tables: Extract<ReckonerJob, { op: 'load' }>['tables']): void {
  for (const t of tables) {
    const columns = t.columns.map((c) => `${quoted(c.name)} ${c.type === 'number' ? 'numeric' : 'text'}`);
    db.exec(`create table ${quoted(t.name)} (${columns.join(', ')})`);
    const insert = db.prepare(`insert into ${quoted(t.name)} values (${t.columns.map(() => '?').join(', ')})`);
    db.exec('begin');
    for (const row of t.rows) insert.run(...row);
    db.exec('commit');
  }
  db.exec('pragma query_only = on');
}

function run(sql: string, most = ROWS_GIVEN): Reckoned {
  const one = sql.trim().replace(/;\s*$/, '');
  if (!/^(?:select|with)\b/i.test(one)) throw new Error('only one SELECT statement is run');
  for (const way of withLevel(one)) {
    const given = levelOf(way);
    if (given) return given;
  }
  const statement = db.prepare(one);
  const columns = statement.columns().map((c) => c.name);
  const rows: Cell[][] = [];
  let total = 0;
  for (const row of statement.iterate()) {
    if (++total <= most) rows.push(columns.map((c) => cellOf(row[c])));
    if (total >= ROWS_COUNTED) break;
  }
  return { columns, rows, total };
}

/** The first rows of an order with those level with the last; undefined where the statement cannot be run that way. */
function levelOf({ sql, limit, by }: Leveled): Reckoned | undefined {
  try {
    const statement = db.prepare(sql);
    const columns = statement.columns().map((c) => c.name);
    const at =
      by === 'last'
        ? columns.length - 1
        : 'place' in by
          ? by.place
          : columns.findIndex((c) => c.toLowerCase() === by.name.toLowerCase());
    const key = columns[at];
    if (key === undefined) return undefined;
    const all = statement.all();
    const rows = levelRows(all, limit, (row) => row[key]);
    const shown = by === 'last' ? columns.slice(0, -1) : columns;
    return {
      columns: shown,
      rows: rows.slice(0, ROWS_GIVEN).map((row) => shown.map((c) => cellOf(row[c]))),
      total: rows.length,
      first: { level: Math.max(0, rows.length - limit), more: all.length > rows.length },
    };
  } catch {
    return undefined;
  }
}

/** A number to so many digits as anybody reads: one with more was divided for, and "6.7805 days" is no answer. */
const readable = (v: number): number =>
  Number(v.toFixed(Math.abs(v) >= 1 && Math.abs(v - Number(v.toFixed(4))) > 1e-9 ? 2 : 4));
const cellOf = (v: unknown): Cell =>
  v === null || v === undefined ? null : typeof v === 'number' ? readable(v) : String(v);

let loaded: string | undefined;
process.on('message', (job: ReckonerJob) => {
  if (job.op === 'load') {
    try {
      load(job.tables);
    } catch (e) {
      loaded = e instanceof Error ? e.message : String(e);
    }
    return;
  }
  const reply = (r: ReckonerReply) => process.send?.(r);
  try {
    if (loaded) throw new Error(loaded);
    reply({ id: job.id, result: run(job.sql, job.most) });
  } catch (e) {
    reply({ id: job.id, error: e instanceof Error ? e.message : String(e) });
  }
});
