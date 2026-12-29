/**
 * A row of a table that tells of a unit how many people it has, against the list it is told from (people/listed.ts).
 *
 * The number stands nowhere in the list: code counted it, and told it beside the passage. A verifier asked for the words
 * of the source that bear such a row out finds none, and some of the time takes that for a reason to strike it: a
 * directory lost the table of its eleven departments, each of them right. Whether the row agrees with the count is for
 * code to say, which made it.
 *
 * And where a row gives a unit the number of another, code has the right one. A writer who set four teams under their
 * division gave the first of them the division's 26 and the rest a ditto mark: struck, the rows would leave the division
 * without its teams, and let stand they are wrong.
 */
import { withoutPictures } from '../../parse/cell-pictures.ts';
import type { Listing } from '../../people/listed.ts';
import { isTallyText } from '../../tables/tally.ts';
import { normName } from '../../util/text.ts';

/** A passage that lists people, as rows are looked up in it. */
export interface UnitsOf {
  id: string;
  text: string;
  units?: Listing['units'];
}

/** What a row stands on: the passage, its lines on the people the row names, and whether it names any. */
export interface UnitRow {
  id: string;
  lines: string[];
  somebody: boolean;
}

/** A number and next to nothing else: "26", "26명", "26 people". */
const COUNT = /^\D{0,2}(\d{1,3}(?:,\d{3})+|\d+)\D{0,12}$/;

/** Each unit's name and those of the units it lies in, from the largest down. */
function pathsOf(units: Listing['units']): Array<{ path: string[]; people: number }> {
  const above: string[] = [];
  return units.map((u) => {
    above.length = u.depth;
    above.push(normName(u.name));
    return { path: [...above], people: u.people };
  });
}

/** The units a row may mean by the names in it: the last named, in those named before it. */
const meant = (units: ReturnType<typeof pathsOf>, named: string[]) =>
  units.filter((u) => u.path.at(-1) === named.at(-1) && named.slice(0, -1).every((n) => u.path.includes(n)));

/** What a cell says, without its citations and the marks of its type. */
const plain = (cell: string): string =>
  withoutPictures(cell)
    .replace(/\[@[a-z0-9_]+\]/g, '')
    .replace(/[*_`]/g, '')
    .trim();

/** The line under a table's head. */
const RULE = /^\s*\|?\s*:?-{2,}[\s|:-]*$/;

/** A mark that a cell says what the one above it says. */
const DITTO = /^[〃″"]$/;

const numberIn = (cell: string): number | undefined => {
  const m = COUNT.exec(cell);
  return m ? Number(m[1]!.replaceAll(',', '')) : undefined;
};

/**
 * The tables of a page with the numbers of people in them as code counted them. A column gives numbers of people where
 * at least two of its rows, and more than do not, give a unit the number counted there: what the column is called is not
 * asked. In such a column a unit with another number is given its own, unless the source itself says that number of it,
 * or units of that name differ in theirs; and ditto marks in the table are written out, since a row is read, cited and
 * found on its own. The number is cited to the list it was counted in: a writer who takes the head of each team from an
 * organisation chart cites the row to the chart, and a reviewer who finds no "5 people" there has it struck. A row that
 * cites nothing yet is left to inheritCites (lines.ts), and looked at again. Pure.
 */
export function settleCounts(lines: readonly string[], passages: readonly UnitsOf[]): string[] {
  const lists = passages.flatMap((p) => (p.units?.length ? [{ ...p, paths: pathsOf(p.units) }] : []));
  if (!lists.length) return [...lines];
  const out = [...lines];
  for (let rule = 1; rule < lines.length; rule++) {
    if (!RULE.test(lines[rule]!)) continue;
    let end = rule + 1;
    while (end < lines.length && /^\s*\|/.test(lines[end]!)) end++;
    const raw = lines.slice(rule + 1, end).map((l) =>
      l
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|'),
    );
    const said: string[][] = [];
    for (const row of raw)
      said.push(row.map((c, i) => (DITTO.test(plain(c)) ? (said.at(-1)?.[i] ?? plain(c)) : plain(c))));
    /** The list each row's unit is counted in. */
    const from: Array<string | undefined> = [];
    /** Whether a row's cell is the number of its unit, and that number where it is not. */
    const judged = said.map((row, r) => {
      const cited = lists.filter((l) => raw[r]!.some((c) => c.includes(`[@${l.id}]`)));
      const units = (cited.length ? cited : lists).flatMap((l) => {
        const names = new Set(l.paths.flatMap((u) => u.path));
        const named = row.map(normName).filter((c) => names.has(c));
        return named.length
          ? meant(l.paths, named).map((u) => ({ ...u, id: l.id, text: isTallyText(l.text) ? '' : l.text }))
          : [];
      });
      const own = [...new Set(units.map((u) => u.people))];
      const elsewhere = !cited.length && raw[r]!.some((c) => /\[@/.test(c));
      from.push(own.length === 1 && elsewhere ? units[0]!.id : undefined);
      return row.map((cell) => {
        const n = numberIn(cell);
        if (n === undefined || !own.length) return undefined;
        if (own.includes(n)) return true;
        const stated = units.some((u) =>
          u.text.split('\n').some((l) => normName(l).includes(u.path.at(-1)!) && l.split(/\D+/).includes(String(n))),
        );
        return own.length === 1 && !stated ? own[0]! : undefined;
      });
    });
    const columns = said[0]?.map((_, c) => {
      const right = judged.filter((row) => row[c] === true).length;
      return right > 1 && right > judged.filter((row) => typeof row[c] === 'number').length;
    });
    if (!columns?.some(Boolean)) continue;
    raw.forEach((row, r) => {
      const cells = row.map((cell, c) => {
        const own = judged[r]![c];
        const ditto = DITTO.test(plain(cell));
        const wrong = columns[c] && typeof own === 'number';
        const uncited = columns[c] && own !== undefined ? from[r] : undefined;
        if (!ditto && !wrong && !uncited) return cell;
        const now = wrong ? said[r]![c]!.replace(/\d[\d,]*/, String(own)) : said[r]![c]!;
        const cites = [...(cell.match(/\[@[a-z0-9_]+\]/g) ?? []), ...(uncited ? [`[@${uncited}]`] : [])];
        return ` ${now}${cites.join('')} `;
      });
      if (cells.some((c, i) => c !== row[i])) out[rule + 1 + r] = `|${cells.join('|')}|`;
    });
  }
  return out;
}

/**
 * The list a row tells a unit of: it names the unit, and the one it lies in where it names two; gives the number of people
 * counted there and no other; and what else it says of somebody, a head and their post, stands on one line of the list.
 * Undefined where any of it does not. Pure.
 */
export function unitRow(row: string, passages: readonly UnitsOf[]): UnitRow | undefined {
  const cells = plain(row)
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim())
    .filter((c) => /[\p{L}\p{N}]/u.test(c));
  for (const p of passages) {
    if (!p.units?.length) continue;
    const units = pathsOf(p.units);
    const names = new Set(units.flatMap((u) => u.path));
    const named = cells.map(normName).filter((c) => names.has(c));
    const rest = cells.filter((c) => !names.has(normName(c)));
    const counts = rest.flatMap((c) => numberIn(c) ?? []);
    if (!named.length || counts.length !== 1) continue;
    if (!meant(units, named).some((u) => u.people === counts[0])) continue;
    const said = rest.filter((c) => !COUNT.test(c));
    const lines = said.map((c) => {
      const words = (c.match(/[\p{L}\p{N}]+/gu) ?? []).map(normName).filter(Boolean);
      return p.text.split('\n').find((l) => {
        const line = normName(l);
        return words.every((w) => line.includes(w));
      });
    });
    if (lines.some((l) => l === undefined)) continue;
    return { id: p.id, lines: [...new Set(lines as string[])], somebody: said.length > 0 };
  }
  return undefined;
}
