/**
 * `cli coverage`: how much of what the sources say the published pages carry.
 *
 * The measure itself, when it is taken and what the patrol does about it are in compile/coverage.ts. This
 * is the operator's view of it: whatever is out of date is measured first, then the figures are printed for
 * each collection and for the whole wiki, with the documents carried least, how the total moved over the
 * last days, and how many documents wait for a repair. The page audit (audit.ts) reads the pages and finds
 * what is wrong with them; this reads the sources and asks whether a page says what they say.
 *
 *   coverage                     measure what is stale, and report
 *   coverage --fresh             measure every document again first
 *   coverage --repair [n]        repair the n documents carried least and under the target now (default 10),
 *                                without waiting for the patrol's quiet time; run the worker afterwards
 *   coverage --replan [--all | doc_…]
 *                                plan again the documents whose overview or section pages were planned from more
 *                                than one page carries (or those named, or all): an order, done before the queue's
 *                                own work
 *   --out file, --documents file the report and every document's measure, as JSON
 *
 * Reading only unless told to repair, and without a model. It looks at every document whoever may read it,
 * which is why it is a command for the operator of the server and not a page of the console.
 */
import { writeFile } from 'node:fs/promises';
import {
  basisOf,
  COVER_TRIES,
  coverageTarget,
  coverageTotals,
  measureDocuments,
  measureStale,
  type Repair,
  repair,
  type Totals,
} from '../compile/coverage.ts';
import { overviewHold } from '../compile/plan.ts';
import { replan, toReplan } from '../compile/replan.ts';
import { sql } from '../db.ts';

export interface CoverageReport {
  at: string;
  /** The share of a document's lines its pages are to carry, and what one page carries, in tokens. */
  target: number;
  carry: number;
  all: Totals;
  collections: Array<Totals & { name: string }>;
  /** Documents under the target, and those whose plan cannot carry them (an overview or a section page planned from more than one page carries). */
  under: number;
  replan: number;
  /** The documents carried least. */
  least: Array<{
    document_id: string;
    title: string;
    collection: string;
    lines: number;
    carried: number;
    shown_lines: number;
    section_pages: number;
    oversized_pages: number;
    held_tokens: number;
    tries: number;
    tried_action: string | null;
  }>;
  /** The whole wiki, day by day. */
  history: Array<{ day: string; documents: number; lines: number; carried: number }>;
}

const share = (n: number, of: number): string => (of ? `${((100 * n) / of).toFixed(1)}%` : '—');

export async function coverageReport(): Promise<CoverageReport> {
  const t = await coverageTotals();
  const least = await sql<CoverageReport['least']>`
    select c.document_id, d.title, coalesce(k.name, '') as collection, c.lines, c.carried, c.shown_lines, c.section_pages, c.oversized_pages, c.held_tokens, c.tries, c.tried_action
    from document_coverage c join documents d on d.id = c.document_id left join collections k on k.id = d.collection_id
    where c.lines > 0 and c.carried < c.lines
    order by c.carried::float8 / c.lines, c.lines desc, c.document_id limit 10`;
  const history = await sql<CoverageReport['history']>`
    select to_char(day, 'YYYY-MM-DD') as day, documents, lines, carried from coverage_history order by day desc limit 14`;
  return {
    at: new Date().toISOString(),
    target: coverageTarget(),
    carry: overviewHold(),
    all: t.all,
    collections: t.collections,
    under: t.under,
    replan: t.replan,
    least: [...least],
    history: [...history].reverse(),
  };
}

export function formatCoverage(r: CoverageReport): string {
  const head = ['', 'documents', 'passages', 'cited', 'lines carried', 'by quoting', 'table rows', 'figures'];
  const rowOf = (name: string, c: Totals) => [
    name,
    String(c.documents),
    String(c.passages),
    share(c.cited, c.passages),
    share(c.carried, c.lines),
    share(c.shown, c.lines),
    share(c.rowsCarried, c.rows),
    share(c.figuresCarried, c.figures),
  ];
  const rows = [
    head,
    ...r.collections.map((c) => rowOf(c.name || '(no collection)', c)),
    ...(r.collections.length > 1 ? [rowOf('all', r.all)] : []),
  ];
  const width = head.map((_, i) => Math.max(...rows.map((x) => x[i]!.length)));
  const table = rows
    .map((x) => x.map((cell, i) => (i === 0 ? cell.padEnd(width[i]!) : cell.padStart(width[i]!))).join('  '))
    .join('\n');
  const out = [
    `${r.all.documents} documents, ${r.all.passages} passages with something to say (${r.all.aside} more are about the document itself and are not counted)`,
    `the published pages carry ${r.all.carried} of their ${r.all.lines} lines (${share(r.all.carried, r.all.lines)}; ${r.all.shown} of them only by quoting their passage whole), ${r.all.rowsCarried} of ${r.all.rows} table rows (${share(r.all.rowsCarried, r.all.rows)}) and ${r.all.figuresCarried} of ${r.all.figures} figures (${share(r.all.figuresCarried, r.all.figures)})`,
    '',
    table,
  ];
  if (r.least.length) {
    out.push('', 'carried least');
    for (const d of r.least) {
      const tried = d.tries ? `; repaired ${d.tries} time(s), last: ${d.tried_action}` : '';
      const big = d.oversized_pages ? `, ${d.oversized_pages} planned from more than one page carries` : '';
      out.push(
        `  ${share(d.carried, d.lines).padStart(6)}  ${d.title.slice(0, 64)}  (${d.lines} lines, ${d.section_pages} section page(s)${big}, overview holds ${d.held_tokens} tokens${tried})`,
      );
    }
  }
  if (r.history.length > 1)
    out.push(
      '',
      'by day',
      ...r.history.map(
        (h) => `  ${h.day}  ${share(h.carried, h.lines).padStart(6)}  of ${h.lines} lines in ${h.documents} documents`,
      ),
    );
  out.push(
    '',
    `${r.under} document(s) are under the target of ${(r.target * 100).toFixed(0)}% of their lines: the patrol repairs them in quiet time, or \`coverage --repair\` now`,
    r.replan
      ? `${r.replan} document(s) have an overview or a section page planned from more than one page carries (${r.carry} tokens): they are planned again as they are repaired, or all at once with \`coverage --replan\``
      : `no overview or section page was planned from more than one page carries (${r.carry} tokens)`,
  );
  return out.join('\n');
}

/** Every document measured: until none is stale, or all of them again. */
async function measureAll(fresh: boolean): Promise<number> {
  if (fresh) {
    const ids = (
      await sql<{ id: string }[]>`select id from documents where current_version_id is not null order by id`
    ).map((r) => r.id);
    await measureDocuments(ids);
    return ids.length;
  }
  let n = 0;
  for (;;) {
    const got = await measureStale();
    n += got;
    if (got === 0) return n;
  }
}

export async function coverageCommand(args: string[]): Promise<number> {
  const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  if (args.includes('--replan')) {
    const named = args.filter((a) => a.startsWith('doc_'));
    const ids = named.length
      ? named
      : args.includes('--all')
        ? (await sql<{ id: string }[]>`select id from documents where current_version_id is not null order by id`).map(
            (r) => r.id,
          )
        : (await toReplan()).map((d) => d.document_id);
    for (const id of ids) await replan(id);
    console.log(`${ids.length} document(s) queued to be planned again; run the worker`);
    return 0;
  }
  const measured = await measureAll(args.includes('--fresh'));
  if (args.includes('--repair')) {
    const n = Math.max(1, Number(flag('--repair')) || 10);
    const rows = await sql<
      { document_id: string; version_id: string | null; tried_basis: string | null; tries: number }[]
    >`
      select document_id, version_id, tried_basis, tries from document_coverage
      where lines > 0 and carried::float8 / lines < ${coverageTarget()} order by carried::float8 / lines, lines desc, document_id`;
    const done: Partial<Record<Repair, number>> = {};
    let acted = 0;
    for (const r of rows) {
      if (acted >= n) break;
      if (r.tried_basis === basisOf(r.version_id) && r.tries >= COVER_TRIES) continue;
      const action = await repair(r.document_id);
      done[action] = (done[action] ?? 0) + 1;
      if (action !== 'none') acted++;
    }
    console.log(
      `${acted} document(s) repaired: ${
        Object.entries(done)
          .map(([k, v]) => `${k} ${v}`)
          .join(', ') || 'none under the target'
      }; run the worker`,
    );
    return 0;
  }
  const report = await coverageReport();
  if (measured) console.log(`measured ${measured} document(s)\n`);
  console.log(formatCoverage(report));
  const out = flag('--out');
  if (out) await writeFile(out, JSON.stringify(report, null, 2));
  const list = flag('--documents');
  if (list) {
    const rows = await sql`
      select c.*, d.title, coalesce(k.name, '') as collection from document_coverage c join documents d on d.id = c.document_id left join collections k on k.id = d.collection_id order by c.document_id`;
    await writeFile(list, JSON.stringify(rows, null, 2));
  }
  return 0;
}
