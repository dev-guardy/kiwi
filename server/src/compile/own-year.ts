/**
 * The year a line gives for what a case says is the case's own, and not that of the book it is bound in.
 *
 * "According to a reply of 2020, …": the book came out in 2020 and the reply is of 2018. The date of the book stands over
 * every passage of it, so a page took it for the reply's, and one written before the cases of its sources were read had
 * nothing else to go by. Which year a passage is from is known by code (records/around.ts), and so is where a line has
 * the other one: the year stands in none of its passages. It is put right without a model.
 *
 * A year that speaks of the book ("the 2020 volume of replies") is right as it is, and so is a full date.
 */
import { sql } from '../db.ts';
import { contentDate, profilesOf } from '../ingest/profile.ts';
import { passagesNow } from '../ingest/successors.ts';
import { casesAround } from '../records/around.ts';
import { lineKey } from './human.ts';
import { citedIds } from './markup.ts';

/** What tells the year of a cited passage. */
export interface PassageYears {
  /** That of the case it tells, where its source tells several. */
  own?: string;
  /** Those its source is dated with. */
  source: readonly string[];
  /** The years its own words have, and the case's own days. */
  said: ReadonlySet<string>;
  title: string;
}

const YEAR = /(?<![\d.,:/-])(?:19|20)\d{2}(?![\d:/-]|[.,]\d)/g;
/** What makes a year part of a date or of a name: a digit or a capitalised word before it, a digit after it. */
const IN_A_DATE = /(?:\d|(?<!\p{L})\p{Lu}\p{Ll}+)[.,]?\s*$/u;
const DATE_GOES_ON = /^(?:년|年|\.)?\s*\d/;
/** How far from the year the book's name is looked for, within the sentence. */
const NAME_REACH = 40;
/** A shorter word of a title is any text's ("답변", "2020"). */
const NAME_MIN_LETTERS = 4;
const HEADING = /^#{1,6}\s/;

/** The citations that come first after a place in a line, or in the lines after it as far as the next heading. */
function citedNext(rest: string, following: readonly string[]): string[] {
  for (const text of [rest, ...following]) {
    if (HEADING.test(text)) return [];
    const run = /\[@[a-z0-9_]+\](?:\s*\[@[a-z0-9_]+\])*/.exec(text)?.[0];
    if (run) return citedIds(run);
  }
  return [];
}

/** Whether the words around a year name the source itself. */
function namesSource(before: string, after: string, title: string): boolean {
  const near = `${before.slice(-NAME_REACH).replace(/^.*[.[\]]/s, '')} ${after.slice(0, NAME_REACH).replace(/[,.[\]].*$/s, '')}`;
  return title
    .split(/[^\p{L}\p{N}]+/u)
    .some((w) => w.length >= NAME_MIN_LETTERS && /\p{L}/u.test(w) && near.includes(w));
}

/** The text with the year of the case where a line gives that of its source. A line in `theirs` (keys of the lines a person wrote) stays. Pure. */
export function withOwnYears(
  text: string,
  yearsOf: (id: string) => PassageYears | undefined,
  theirs: ReadonlySet<string> = new Set(),
): string {
  const lines = text.split('\n');
  return lines
    .map((line, i) => {
      if (HEADING.test(line) || theirs.has(lineKey(line))) return line;
      return line.replace(YEAR, (year, at: number) => {
        const [before, after] = [line.slice(0, at), line.slice(at + year.length)];
        // Inside a link the year is part of a name; and in brackets after a citation it belongs to what stands before.
        if (before.lastIndexOf('[[') > before.lastIndexOf(']]') || /\]\s*\([^)]*$/.test(before)) return year;
        if (IN_A_DATE.test(before) || DATE_GOES_ON.test(after)) return year;
        const passages = citedNext(after, lines.slice(i + 1)).map(yearsOf);
        if (!passages.length || passages.some((p) => !p || p.said.has(year))) return year;
        // Of a line on two sources, the year is of those that are dated with it.
        const dated = passages.flatMap((p) => (p?.source.includes(year) ? [p] : []));
        const own = new Set(dated.map((p) => p.own));
        const [told] = own;
        return own.size === 1 && told && !dated.some((p) => namesSource(before, after, p.title)) ? told : year;
      });
    })
    .join('\n');
}

const yearsIn = (text: string): string[] => text.match(/(?<!\d)(?:19|20)\d{2}(?!\d)/g) ?? [];

/** The years of the passages a text cites; none where no passage of it tells a case of its own. */
export async function passageYears(ids: readonly string[]): Promise<(id: string) => PassageYears | undefined> {
  // A passage read again since is cited as the one that holds its text now.
  const moved = await passagesNow(ids);
  const now = [...new Set(ids.map((id) => moved.get(id) ?? id))];
  const cases = await casesAround(now);
  if (!cases.size) return () => undefined;
  const rows = await sql<{ id: string; document_id: string; text: string; title: string; days: string[] }[]>`
    select s.id, s.document_id, s.text, d.title,
           array_remove(array[v.issued_date::text, v.effective_date::text], null) as days
    from segments s join documents d on d.id = s.document_id left join document_versions v on v.id = d.current_version_id
    where s.id = any(${now})`;
  const profiles = await profilesOf([...new Set(rows.map((r) => r.document_id))]);
  const out = new Map(
    rows.map((r): [string, PassageYears] => {
      const c = cases.get(r.id);
      const own = (c?.outcome_on ?? c?.raised_on)?.slice(0, 4);
      const profile = profiles.get(r.document_id);
      const dated = [...r.days, (profile && contentDate(profile)?.date) ?? ''];
      return [
        r.id,
        {
          ...(own ? { own } : {}),
          source: dated.flatMap(yearsIn),
          said: new Set([...yearsIn(r.text), ...yearsIn(`${c?.raised_on ?? ''} ${c?.outcome_on ?? ''}`)]),
          title: r.title,
        },
      ];
    }),
  );
  return (id) => out.get(moved.get(id) ?? id);
}
