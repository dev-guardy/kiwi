/**
 * What the figures of a register's columns are: how much, how high, or which one.
 *
 * A list of five hundred companies has each one's number at the registry, and its tally gave the sum of those numbers, their
 * average, and the sector with the highest. A column named "number" or "code" is told by its name, and numbers given out in
 * runs by their run (tally.ts), but no list of names knows "CIK", "latitude" or what a shop calls its lots. So once, when the
 * file is read, a model is shown the head of the register and a few of its rows, and says of each column of figures whether
 * its rows may be added up. Where no answer comes, the names and the figures decide, as they did.
 */
import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { chatJson } from '../llm/client.ts';
import { errorMessage, log } from '../util/log.ts';
import { cellOf, readColumns } from './tally.ts';
import type { Means, WholeTable } from './whole.ts';

/** Columns asked about at once, and registers of a file: a workbook with a sheet to each month has the same columns in all. */
const COLUMNS_MOST = 40;
const REGISTERS_MOST = 8;
/** Rows shown of each, from its beginning to its end, and how much of a cell. */
const ROWS_SHOWN = 4;
const CELL_CHARS = 40;

const Reply = z.object({
  columns: z.array(z.object({ n: z.coerce.number(), is: z.enum(['total', 'level', 'which']) })),
});

/** A few rows spread over the whole: the first ones of a register are often alike. */
const spread = (total: number): number[] => [
  ...new Set(
    Array.from({ length: Math.min(ROWS_SHOWN, total) }, (_, i) =>
      Math.round((i * (total - 1)) / Math.max(1, Math.min(ROWS_SHOWN, total) - 1)),
    ),
  ),
];

const shownCell = (written: string): string => {
  const cell = cellOf(written);
  return [...cell].length > CELL_CHARS ? `${[...cell].slice(0, CELL_CHARS).join('')}…` : cell;
};

/** What the columns of figures of these registers are, by their names. Empty where there are none, or no model says. */
export async function columnsMean(
  registers: readonly WholeTable[],
  taskId?: string | number,
): Promise<ReadonlyMap<string, Means>> {
  const asked: string[] = [];
  const shown: string[] = [];
  for (const t of registers) {
    if (shown.length >= REGISTERS_MOST) break;
    const fresh = readColumns(t)
      .filter((c) => c.is === 'amount' && !asked.includes(c.name))
      .slice(0, COLUMNS_MOST - asked.length);
    if (!fresh.length) continue;
    const from = asked.length;
    asked.push(...fresh.map((c) => c.name));
    const row = (cells: string[]) => `| ${cells.join(' | ')} |`;
    shown.push(
      [
        `[${cellOf(t.title || t.sheet) || '-'}]`,
        row(t.columns.map((c) => cellOf(c.name))),
        ...spread(t.rows.length).map((r) => row(t.columns.map((_, at) => shownCell(t.written(r, at))))),
        ...fresh.map((c, i) => `${from + i + 1}. ${cellOf(c.name)}`),
      ].join('\n'),
    );
  }
  if (!asked.length) return new Map();
  try {
    const reply = await chatJson(
      {
        purpose: 'ingest.columns',
        system: prompts.columns.system,
        user: prompts.columns.user(shown),
        maxTokens: 1200,
        temperature: 0,
        ...(taskId === undefined ? {} : { taskId }),
      },
      Reply,
    );
    return new Map(reply.columns.flatMap(({ n, is }) => (asked[n - 1] ? [[asked[n - 1]!, is] as const] : [])));
  } catch (e) {
    log.warn('columns of figures not told apart', { columns: asked.length, error: errorMessage(e).slice(0, 200) });
    return new Map();
  }
}
