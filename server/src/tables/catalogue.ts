/**
 * The wiki's own list of its sources, as tables a question can be reckoned from.
 *
 * "가람시 예규 목록", "올해 개정된 훈령은?", "이 훈령은 몇 호야?", "공공기록물법을 근거로 하는 규정은?": no passage answers these. What
 * a search finds for them are passages that use the words, and a model that reads those lists the four it saw, gives a
 * number an edition had twenty years ago, or counts its own passages. The wiki knows the answers: what each source is,
 * who issued it, its number and dates (ingest/identity.ts), what it cites (search/linked.ts), the appendices it has and
 * the amendments it lists. Here the model is shown what those tables are and writes the query, as it does for a
 * spreadsheet (reckon.ts), and only for a question about the sources themselves; for one about what they say it writes none.
 *
 * It is asked beside the search, not after it, and an answer that is not there when the search is done is not waited for
 * long. Only what this reader may read is in the tables.
 */
import { z } from 'zod';
import { asOfDocuments } from '../as-of.ts';
import type { Viewer } from '../auth/acl.ts';
import { config } from '../config.ts';
import { prompts, words } from '../content/index.ts';
import { sql } from '../db.ts';
import { sourceIdentities } from '../ingest/identity.ts';
import { chatJson } from '../llm/client.ts';
import { toldByDate } from '../people/ask-when.ts';
import { type PeopleAsked, peopleAsked } from '../people/asked.ts';
import { directoryFor } from '../people/store.ts';
import { type PeopleTold, saysMore, toldByName } from '../people/told.ts';
import { casesFor, type KnownCase, tallied } from '../records/store.ts';
import { askOf, QUESTION_CHARS } from '../search/asked.ts';
import { mayRead } from '../search/linked.ts';
import { effectOf, issuedIn } from '../segment/effect.ts';
import { RULE_TYPES } from '../segment/grammar.ts';
import { withoutRule } from '../segment/rules.ts';
import type { DocumentHeader } from '../segment/segmenter.ts';
import { Semaphore } from '../util/concurrency.ts';
import { localDay } from '../util/day.ts';
import { errorMessage, log } from '../util/log.ts';
import { sharedByScope } from '../util/scoped.ts';
import { soonest } from '../util/soonest.ts';
import { normName } from '../util/text.ts';
import { TtlCache } from '../util/ttl-cache.ts';
import { withinTime } from '../util/within-time.ts';
import { aboutCells, eitherWord, lookedForAbout } from './about.ts';
import { boxesAsColumns, inBox, type ReadColumn, saidIn } from './boxes.ts';
import { breakdown } from './breakdown.ts';
import { type Crossed, crossable, crossed, type Group, groups } from './crossed.ts';
import { asRows, cameTo, comesToNothing, describeColumn, firstOf, QueriesReply, toldInFull } from './reckon.ts';
import type { Reckoned } from './reckoner.ts';
import { openReckoner } from './run.ts';
import type { Cell, Column, WholeTable } from './whole.ts';

/** A list held for a reader's scope this long: many questions come together, and a source added shows within the minute. */
const HELD_MS = 60_000;
/** Titles the question touches that the model is shown, so that it writes them as they are. */
const TITLES_TOLD = 12;
/** Names of sources cited and not held, shown for the same reason; and how long they are waited for. */
const CITED_TOLD = 5;
const CITED_WAIT_MS = 400;
/** Sources of a result that are given as sources of their own, to be cited and opened. */
const SOURCES_TOLD = 12;
/** Rows of a table of the list, at the most: a wiki of more sources is asked by its search. */
const ROWS_MOST = 60_000;
/** Processes a query is run in, each with the tables in its memory. What the model is asked is not held up by them. */
const atOnce = new Semaphore(4);
/** A query somebody waits for is asked for again after this long: nearly all are there by then. */
const LATE_MS = 2000;

export interface Catalogued {
  /** Whether it is of the sources themselves, of the cases they report or of the people they name. */
  of: 'sources' | 'cases' | 'people';
  /**
   * Counted over cases of several kinds, whatever source they are in: what one register comes to is then no answer. Given
   * beside it as reckoned from every row, the eleven of the register were taken for all there are four times in six.
   */
  overall?: boolean;
  /** What was asked of the list and what came out, for whoever answers. */
  text: string;
  /** The sources the result names, in its order, each with its line of the list. */
  sources: Array<{ id: string; title: string; issuer: string | null; as_of: string | null; record: string }>;
  sql: string[];
  /** Of each count by what is written of cases, all it came to: an answer that tells a few of them says how many it leaves out. */
  groups?: Group[][];
}

interface Entry {
  id: string;
  title: string;
  format: string;
  issuer: string | null;
  as_of: string | null;
  cells: Cell[];
}

/**
 * What the model writes: what is asked, whether that is about the sources or about what they say, and the queries. The
 * first two come first for the sake of the third. Of questions told with their story ("I have just changed departments, the
 * files are in disorder and I am looking through them one by one …"), one in four was taken to ask for a list of files.
 */
const ListReply = QueriesReply.extend({
  asks: z.string().optional(),
  of: z.string().trim().optional(),
  /** Whether one person is looked for, and not a list. */
  one: z.boolean().nullish().catch(null),
});

type TableName = 'sources' | 'cites' | 'annexes' | 'amendments' | 'cases';
/** The names queries call them by. */
const NAMES: Record<TableName, string> = { sources: 't1', cites: 't2', annexes: 't3', amendments: 't4', cases: 't5' };
const PEOPLE = { people: 't6', units: 't7', duties: 't8', desks: 't9' };
/** Rows of the directory a query may pick: how many people they are is counted from them. */
const PEOPLE_MOST = 20_000;

const day = (d: Date | null): string | null => (d ? localDay(d) : null);
/** What a rule is called, the last word of its title: "예규", "훈령". People ask for a rule by that name and not as a "규정". */
const CALLED = new RegExp(`(?:시행령|시행규칙|${RULE_TYPES}|조례|(?<!방)법)$`);
/** A cell of several names as the queries look into it: "=" and "in" find none of them, and a model writes them all the same. */
export const looselyIn = (query: string, columns: Iterable<string>): string => {
  const [name, value, like] = [
    `"(?:${[...columns].join('|')})"`,
    `'(?:[^']|'')*'`,
    (v: string) => `'%${v.slice(1, -1)}%'`,
  ];
  return query
    .replace(new RegExp(`((?:\\w+\\.)?${name})\\s*=\\s*(${value})`, 'g'), (_, c, v) => `${c} like ${like(v)}`)
    .replace(
      new RegExp(`((?:\\w+\\.)?${name})\\s+in\\s*\\((\\s*${value}(?:\\s*,\\s*${value})*)\\s*\\)`, 'gi'),
      (_, c, list) => {
        const each = (list as string).match(new RegExp(value, 'g'))!;
        return `(${each.map((v) => `${c} like ${like(v)}`).join(' or ')})`;
      },
    );
};

/**
 * A query over the cases with its condition on what they are called holding for whatever any of their sources calls them:
 * the column itself has the usual word alone, so that a count by it counts each case once. Pure.
 */
export const byAnyName = (query: string, called: string, also: string): string => {
  const value = `'(?:[^']|'')*'`;
  return query.replace(
    new RegExp(`((?:\\w+\\.)?)"${called}"\\s*(?:={1,2}\\s*(${value})|in\\s*\\(([^)]*)\\)|like\\s+(${value}))`, 'gi'),
    (condition: string, of: string, one?: string, list?: string, like?: string) => {
      const each = one ? [one] : (list?.match(new RegExp(value, 'g')) ?? []);
      const looked = like ? [like] : each.map((v) => `'%${v.slice(1, -1)}%'`);
      return `(${[condition, ...looked.map((v) => `${of}"${also}" like ${v}`)].join(' or ')})`;
    },
  );
};

/**
 * What a bare count of cases is told with: the same counted by kind, and the cases themselves. "How many are still open?"
 * came to fourteen, and beside it a register said eleven of its own: whoever answered took the eleven, and made up which
 * they were. Told as eleven complaints, two findings and one question, with a row for each, the fourteen explain them.
 * Nothing for a query that groups, lists or puts in order; no kinds for one that looks at the kind itself. Pure.
 */
export const behindCount = (
  query: string,
  { kind, on, listed, from: where }: { kind: string; on: string; listed: readonly string[]; from: readonly string[] },
): { byKind: string | undefined; cases: string; overall: boolean } | undefined => {
  const [, counted, from] = /^select\s+(count\s*\(\s*\*\s*\).*?)\s+(from\s.+?)\s*;?\s*$/is.exec(query.trim()) ?? [];
  if (!counted || !from) return undefined;
  if (/\b(?:group|order)\s+by\b|\b(?:limit|union|intersect|except|over)\b/i.test(query)) return undefined;
  return {
    byKind: query.includes(`"${kind}"`)
      ? undefined
      : `select "${kind}", ${counted} ${from} group by "${kind}" order by 2 desc`,
    cases: `select ${listed.map((c) => `"${c}"`).join(', ')} ${from} order by "${on}" desc`,
    overall: ![kind, ...where].some((c) => query.includes(`"${c}"`)),
  };
};

/**
 * The query for the numbers of the cases another one counts or groups, whatever it says of them; undefined for one of
 * several parts, whose cases are not one list. Pure.
 */
export const casesBehind = (query: string, number: string): string | undefined => {
  if (/\b(?:union|intersect|except|join|with)\b/i.test(query) || (query.match(/\bselect\b/gi)?.length ?? 0) !== 1)
    return undefined;
  const from = /\sfrom\s.+$/is.exec(query)?.[0].replace(/\b(?:group\s+by|having|order\s+by|limit)\b.*$|;\s*$/is, '');
  return from ? `select "${number}"${from.trimEnd()}` : undefined;
};
const table = (columns: Column[], rows: Cell[][]): WholeTable => ({
  sheet: '',
  title: '',
  columns,
  rows,
  written: (r, c) => String(rows[r]?.[c] ?? ''),
  totals: [],
  missing: 0,
  passages: new Set(),
});
const columnsOf = (names: Record<string, string>, types: Record<string, Column['type']> = {}): Column[] =>
  Object.entries(names).map(([k, name]) => ({ name, type: types[k] ?? 'text' }));

const scopeOf = (viewer: Viewer) => `${[...viewer.audiences].sort().join(',')}|${viewer.clearance}`;

/** What `read` gives for a reader, kept for whoever has the same scope. */
function perScope<T>(read: (viewer: Viewer) => Promise<T>): (viewer: Viewer) => Promise<T> {
  const held = new TtlCache<Promise<T>>(HELD_MS, 50);
  return (viewer) => {
    const key = scopeOf(viewer);
    const cached = held.get(key);
    if (cached) return cached;
    const reading = read(viewer);
    held.set(key, reading);
    reading.catch(() => held.delete(key));
    return reading;
  };
}

/** Every source this reader may read, with what the wiki says of it, the newest first. */
const sourcesFor = perScope(readSources);
/** Which source cites which: by its title where the wiki holds it and this reader may read it, else as it is written. */
const citesFor = perScope(readCites);

async function readSources(viewer: Viewer): Promise<Entry[]> {
  const rows = await sql<
    {
      id: string;
      title: string;
      issuer: string | null;
      rule_no: string | null;
      doc_type: string;
      revision_kind: string | null;
      page_count: number | null;
      format: string;
      created_at: Date;
      subjects: string[] | null;
    }[]
  >`
    select d.id, d.title, d.issuer, d.rule_no, d.doc_type, v.revision_kind, v.page_count, v.format, d.created_at,
           p.profile -> 'subjects' -> 'value' as subjects
    from documents d join document_versions v on v.id = d.current_version_id
    left join document_profiles p on p.version_id = v.id where ${mayRead(viewer)}
    order by d.created_at desc limit ${ROWS_MOST}`;
  const ids = rows.map((r) => r.id);
  const [identities, asOf] = await Promise.all([sourceIdentities(ids), asOfDocuments(ids)]);
  return rows
    .map((r): Entry => {
      const i = identities.get(r.id);
      const kinds = i?.kinds.value?.length ? i.kinds.value : [r.doc_type];
      const as_of = asOf.get(r.id) ?? null;
      return {
        id: r.id,
        title: r.title,
        format: r.format,
        issuer: r.issuer,
        as_of,
        cells: [
          r.title,
          [
            ...new Set([...kinds.map((k) => words.profile.kinds[k] ?? k), CALLED.exec(r.title)?.[0]].filter(Boolean)),
          ].join(', '),
          r.issuer,
          i?.authors.value?.join(', ') || null,
          i?.subject.value ?? null,
          r.subjects?.join(', ') || null,
          r.rule_no,
          i?.issued.value ?? null,
          i?.effective.value ?? null,
          as_of,
          r.revision_kind,
          r.format,
          r.page_count,
          day(r.created_at),
        ],
      };
    })
    .sort((a, b) => (b.as_of ?? '').localeCompare(a.as_of ?? ''));
}

async function readCites(viewer: Viewer): Promise<Cell[][]> {
  const rows = await sql<
    { title: string; id: string; name: string; printed: string; passages: number; purpose: boolean }[]
  >`
    select d.id, d.title, r.name, mode() within group (order by r.printed) as printed,
           count(distinct r.segment_id)::int as passages, bool_or(vs.key ~ '^제1조($|[^0-9])') as purpose
    from passage_refs r join documents d on d.id = r.document_id
    join version_segments vs on vs.version_id = d.current_version_id and vs.segment_id = r.segment_id
    where r.name is not null and ${mayRead(viewer)} group by d.id, d.title, r.name limit ${ROWS_MOST}`;
  const known = await sql<{ name: string; id: string; title: string }[]>`
    select dn.name, d.id, d.title from document_names dn join documents d on d.id = dn.document_id where ${mayRead(viewer)}`;
  const by = new Map<string, { id: string; title: string }>();
  for (const k of known) if (!by.has(k.name)) by.set(k.name, k);
  const t = prompts.catalogue;
  const out = new Map<string, { cells: Cell[]; passages: number; purpose: boolean }>();
  for (const r of rows) {
    const to = by.get(r.name);
    if (to?.id === r.id) continue;
    const cited = to?.title ?? r.printed;
    // One source may be named two ways: counted together.
    const key = `${r.id}|${cited}`;
    const was = out.get(key);
    const passages = (was?.passages ?? 0) + r.passages;
    const purpose = !!was?.purpose || r.purpose;
    out.set(key, {
      passages,
      purpose,
      cells: [r.title, cited, to ? t.yes : t.no, passages, purpose ? t.yes : t.no],
    });
  }
  return [...out.values()].sort((a, b) => b.passages - a.passages).map((x) => x.cells);
}

async function annexesFor(viewer: Viewer): Promise<Cell[][]> {
  const rows = await sql<{ id: string; title: string; key: string; label: string }[]>`
    select d.id, d.title, vs.key, vs.label from documents d join version_segments vs on vs.version_id = d.current_version_id
    join segments s on s.id = vs.segment_id
    where s.kind = 'appendix' and vs.key !~ '목차' and ${mayRead(viewer)} order by d.title, vs.ordinal limit ${ROWS_MOST}`;
  const out = new Map<string, Cell[]>();
  for (const r of rows) {
    const key = withoutRule(r.key.replace(/#\d+$/, ''));
    const at = `${r.id}|${r.key.replace(/#\d+$/, '')}`;
    if (!out.has(at)) out.set(at, [r.title, key, r.label.replace(/\s*\(\d+\/\d+\)$/, '')]);
  }
  return [...out.values()];
}

/** "부칙 <제3042호, 2025. 4. 30.>": the number of an amendment; "부칙(형사소송법) <…>": the act it was made with. */
const NUMBER = /제\s*([\d-]+)\s*호/;
const WITH_ACT = /^부칙\s*[(（]([^<〈]{2,}?)[)）]\s*[<〈]/;
/**
 * When each rule was made and amended: from the list at the top of its file, and from the addenda, which say besides
 * when each took effect. A file may have only the one, or the last few of the other.
 */
async function amendmentsFor(viewer: Viewer): Promise<Cell[][]> {
  const [listed, addenda] = await Promise.all([
    sql<{ id: string; title: string; history: DocumentHeader['history'] }[]>`
      select d.id, d.title, v.meta -> 'header' -> 'history' as history
      from documents d join document_versions v on v.id = d.current_version_id
      where jsonb_typeof(v.meta -> 'header' -> 'history') = 'array' and ${mayRead(viewer)} order by d.title`,
    sql<{ id: string; title: string; label: string; text: string }[]>`
      select d.id, d.title, vs.label, left(s.text, 600) as text
      from documents d join version_segments vs on vs.version_id = d.current_version_id join segments s on s.id = vs.segment_id
      where s.kind = 'addendum' and ${mayRead(viewer)} order by d.title, vs.ordinal limit ${ROWS_MOST}`,
  ]);
  type Amendment = { title: string; number: string | null; kind: string | null; date: string; effect: string | null };
  const out = new Map<string, Amendment>();
  const at = (id: string, number: string | undefined, date: string) => `${id}|${number ?? ''}|${date}`;
  for (const r of listed)
    for (const h of r.history ?? []) {
      if (!h.date) continue;
      const number = NUMBER.exec(h.rule_no)?.[1];
      out.set(at(r.id, number, h.date), {
        title: r.title,
        number: number ? `제${number}호` : null,
        kind: h.kind ?? null,
        date: h.date,
        effect: null,
      });
    }
  for (const r of addenda) {
    const date = issuedIn(r.label);
    if (!date || /\(계속\)$/.test(r.text.split('\n')[0]!)) continue;
    const number = NUMBER.exec(r.label)?.[1];
    const effect = effectOf(r.text, date) ?? null;
    const was = out.get(at(r.id, number, date));
    if (was) was.effect ??= effect;
    else
      out.set(at(r.id, number, date), {
        title: r.title,
        number: number ? `제${number}호` : null,
        kind: WITH_ACT.exec(r.label)?.[1] ?? null,
        date,
        effect,
      });
  }
  return [...out.values()]
    .sort((a, b) => a.title.localeCompare(b.title) || a.date.localeCompare(b.date))
    .map((x) => [x.title, x.number, x.kind, x.date, x.effect]);
}

/** The titles that share the most with the question, by pairs of letters few titles have: how the wiki writes what it means. */
export function titlesTouched(question: string, titles: readonly string[], most = TITLES_TOLD): string[] {
  const pairs = (t: string) => {
    const n = normName(t);
    return new Set(Array.from({ length: Math.max(0, n.length - 1) }, (_, i) => n.slice(i, i + 2)));
  };
  const own = titles.map((t) => ({ t, p: pairs(t) }));
  const often = new Map<string, number>();
  for (const { p } of own) for (const x of p) often.set(x, (often.get(x) ?? 0) + 1);
  const asked = pairs(question);
  return own
    .map(({ t, p }) => ({
      t,
      n: [...p].reduce((n, x) => (asked.has(x) ? n + Math.log(1 + titles.length / often.get(x)!) : n), 0),
    }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n)
    .slice(0, most)
    .map((x) => x.t);
}

/**
 * What the list of sources says to a question about them; nothing where the question is about what they say. `coming` is
 * called as soon as it is known to be one about them, so that whoever waits knows there is something to wait for.
 */
export async function catalogued(
  viewer: Viewer,
  question: string,
  coming?: () => void,
): Promise<Catalogued | undefined> {
  if (!question.trim()) return undefined;
  try {
    // Somebody or a unit by name, or when something is, and nothing else: it is known at once what there is to say.
    const known = await directoryFor(viewer);
    const asked = askOf(question, QUESTION_CHARS);
    const named = (async () => (await toldByName(known, asked)) ?? (await toldByDate(known, asked)))();
    const whole = named.then((told) => (told && !saysMore(known, asked) ? told : null));
    const early = await withinTime(whole, NAMED_FIRST_MS);
    if (early) return ofPeople(viewer, early, []);
    const isAsked = config.tables.on && !!config.llm.baseUrl && !!config.llm.model;
    // Names and days that take longer to tell are told beside the look at the lists, which is not kept waiting for them.
    const list = isAsked ? looked(viewer, asked, coming) : undefined;
    list?.catch(() => {});
    const own = await whole;
    if (own) return ofPeople(viewer, own, []);
    const told = await named;
    if (!told) return await list;
    // It names somebody and says more: the lists have the first word, and whoever is named stands where they have nothing.
    coming?.();
    const found = await withinTime(list?.catch(() => undefined) ?? Promise.resolve(undefined), LISTS_FIRST_MS);
    return found ?? (told.loose ? undefined : ofPeople(viewer, told, []));
  } catch (e) {
    log.warn('reckoning from the list of sources failed', { error: errorMessage(e) });
    return undefined;
  }
}

/** Most questions that only name somebody, or ask when something is, are told in this time, and no model is asked for them. */
const NAMED_FIRST_MS = 150;
/** How long the lists are waited for where somebody's name is there to be told. */
const LISTS_FIRST_MS = 6000;

/** A look at the lists for one question: whether there is something to come is known seconds before what it is. */
interface Look {
  coming: Promise<void>;
  found: Promise<Catalogued | undefined>;
}
/** One look for all who ask the same at once, or shortly after, and may read the same. */
const looks = sharedByScope<Look>(HELD_MS);

async function looked(viewer: Viewer, asked: string, coming?: () => void): Promise<Catalogued | undefined> {
  const key = `${scopeOf(viewer)}|${asked}`;
  const look = looks.get(key, async () => {
    let isComing!: () => void;
    const known = new Promise<void>((ok) => {
      isComing = ok;
    });
    return { coming: known, found: fromList(viewer, asked, isComing) };
  });
  const { coming: known, found } = await look;
  if (coming) void known.then(coming);
  try {
    return await found;
  } catch (e) {
    looks.drop(key, look);
    throw e;
  }
}

async function fromList(viewer: Viewer, question: string, coming?: () => void): Promise<Catalogued | undefined> {
  const citing = citesFor(viewer);
  const asked = askOf(question, QUESTION_CHARS);
  const [list, cases, people, cites] = await Promise.all([
    sourcesFor(viewer),
    casesFor(viewer),
    directoryFor(viewer).then((known) => peopleAsked(known, asked, PEOPLE)),
    withinTime(
      citing.catch(() => []),
      CITED_WAIT_MS,
    ),
  ]);
  if (!list.length) return undefined;
  let announced = false;
  const isComing = () => {
    if (!announced) coming?.();
    announced = true;
  };
  // Worth waiting for before the model has said so: no passage tells it better than the directory.
  if (people?.names) isComing();
  const t = prompts.catalogue;
  const titles = [...new Set(list.map((x) => x.title))];
  const notHeld = [...new Set((cites ?? []).flatMap((c) => (c[2] === t.no ? [String(c[1])] : [])))];
  const SEVERAL = new Set([
    t.columns.sources.kinds,
    t.columns.sources.authors,
    t.columns.sources.subject,
    t.columns.sources.topics,
  ]);
  const sources = table(
    columnsOf(t.columns.sources, { issued: 'date', effective: 'date', as_of: 'date', added: 'date', pages: 'number' }),
    list.map((x) => x.cells),
  );
  const shown = t.tables({
    names: NAMES,
    rows: list.length,
    columns: sources.columns
      .slice(1)
      .map((c, k) =>
        describeColumn(
          c,
          // A cell of several names is as many values: the one the question says is then shown as it is written.
          sources.rows
            .flatMap((r) => (SEVERAL.has(c.name) ? String(r[k + 1] ?? '').split(', ') : [r[k + 1]]))
            .map((v) => v || null),
          asked,
        ),
      )
      .join('\n'),
    titles: titlesTouched(asked, titles),
    cited: titlesTouched(asked, notHeld, CITED_TOLD),
  });
  const told5 = cases.length ? casesTable(cases, list) : undefined;
  const system = [
    t.system,
    ...(told5 ? [t.cases.system(NAMES.cases)] : []),
    ...(people ? [prompts.people.told.system(PEOPLE)] : []),
  ].join('\n');
  const shownAll = [shown, ...(told5 ? [toldOf(told5, cases, asked)] : []), ...(people ? [people.told] : [])].join(
    '\n\n',
  );
  const today = localDay();
  // Which of the lists it asks for stands at the head of the reply, seconds before the queries under it are written out.
  const onText = (text: string) => {
    const of = /"of"\s*:\s*"([^"]+)"/.exec(text)?.[1];
    if (of && of.trim() !== t.content) isComing();
    if (of?.trim() === prompts.people.told.of) people?.begin();
  };
  const ask = (before?: string) =>
    chatJson(
      {
        ...(before === undefined ? { onText } : {}),
        purpose: 'search.table',
        system,
        user: t.user({ tables: shownAll, question: asked, today, before }),
        maxTokens: 700,
        temperature: 0,
      },
      ListReply,
    );
  const aboutIt = <T extends { sql: string }>(queries: T[]): T[] =>
    queries.map((x) =>
      new RegExp(`\\b${NAMES.cases}\\b`).test(x.sql)
        ? { ...x, sql: eitherWord(lookedForAbout(x.sql, question, t.cases.columns)) }
        : x,
    );
  const reply = await soonest(ask, LATE_MS);
  const first = { ...reply, queries: aboutIt(reply.queries) };
  if (first.of === t.content || !first.queries.length) return undefined;
  // A server that does not stream tells it only now.
  isComing();
  const used = (name: TableName) => first.queries.some((x) => new RegExp(`\\b${NAMES[name]}\\b`).test(x.sql));
  // The other tables are read only where a query is over them.
  const more = await Promise.all(
    (
      [
        ['cites', citesFor, { passages: 'number' }],
        ['annexes', annexesFor, {}],
        ['amendments', amendmentsFor, { date: 'date', effective: 'date' }],
      ] as const
    ).map(async ([name, rowsFor, types]) => ({
      name: NAMES[name],
      table: table(columnsOf(t.columns[name], types), used(name) ? await rowsFor(viewer) : []),
    })),
  );
  if (told5) {
    const cell = told5.columns.findIndex((c) => c.name === t.cases.columns.about);
    const about = await aboutCells(
      cases,
      first.queries.map((x) => x.sql).filter((q) => q.includes(NAMES.cases)),
    );
    told5.rows.forEach((row, k) => {
      row[cell] = about[k]!;
    });
  }
  const over = [
    { name: NAMES.sources, table: sources },
    ...more,
    ...(told5 ? [{ name: NAMES.cases, table: told5 }] : []),
    ...(people ? peopleTables(people, first.queries) : []),
  ];
  return atOnce.run(async () => {
    const reckoner = openReckoner(over);
    const { kind, also } = t.cases.columns;
    const ofCases = (sql: string) => new RegExp(`\\b${NAMES.cases}\\b`).test(sql);
    const loosely = (sql: string) =>
      ofCases(sql) ? byAnyName(looselyIn(sql, SEVERAL), kind, also) : looselyIn(sql, SEVERAL);
    const run = (x: { sql: string; says: string }) =>
      reckoner.run(loosely(x.sql), overPeople(x.sql) ? PEOPLE_MOST : undefined).then(
        (result) => ({ ...x, result }),
        (e) => ({ ...x, error: errorMessage(e) }),
      );
    try {
      let done = await Promise.all(first.queries.map(run));
      // Of the people, nobody is asked for twice: whoever answers is given those closest to what was asked instead.
      const wrong = done.filter((x) => 'error' in x || (!overPeople(x.sql) && comesToNothing(x.result)));
      if (wrong.length) {
        // Of the sources, the cells of several names are looked into (looselyIn), and are not told by one value each.
        const known = [
          ...(told5 ? toldInFull(told5) : []),
          ...toldInFull(sources).filter((c) => !SEVERAL.has(c.name) && !told5?.columns.some((x) => x.name === c.name)),
        ];
        const came = await Promise.all(wrong.map((x) => cameTo(t.came, x, known, (q) => reckoner.run(loosely(q)))));
        const second = await ask(came.join('\n\n')).catch(() => ({ queries: [] }));
        const again = await Promise.all(aboutIt(second.queries).map(run));
        if (again.some((x) => 'result' in x && !comesToNothing(x.result)))
          done = [...done.filter((x) => !wrong.includes(x)), ...again];
      }
      const ran = done.flatMap((x) => ('result' in x ? [x] : []));
      const good = ran.filter((x) => !comesToNothing(x.result));
      if (people && ran.some((x) => overPeople(x.sql)))
        return ofPeople(
          viewer,
          await people.answer(ran, PEOPLE, !!first.one),
          ran.map((x) => x.sql),
        );
      if (good.length && good.some((x) => ofCases(x.sql))) {
        const { number, who, on, title, by, state, source, about } = t.cases.columns;
        const listed = [number, kind, on, who, title, by, state];
        const also = (query: string | undefined) => (query ? reckoner.run(query).catch(() => undefined) : undefined);
        // Where another query lists cases, they are told already.
        const told = good.some((x) => x.result.columns.includes(number));
        // Every case it is about, shown one by one or not: they are counted by what is written of them. Given the four
        // desks and how many each had, a model asked for the days they took added up what dates it saw in the passages.
        const numbersOf = async (query: string): Promise<number[] | undefined> => {
          const behind = ofCases(query) ? casesBehind(loosely(query), number) : undefined;
          const all = behind && (await reckoner.run(behind, cases.length).catch(() => undefined));
          return all ? all.rows.map((row) => Number(row[0])) : undefined;
        };
        const gatheredOf = async (x: (typeof good)[number]) => {
          const every = ofCases(x.sql) ? crossable(loosely(x.sql)) : undefined;
          const all = every && (await reckoner.run(every, cases.length).catch(() => undefined));
          if (!all || all.total > all.rows.length) return undefined;
          const two = crossed(x.sql, all, t.cases.unsaid);
          return { crossed: two, groups: two?.every ?? groups(x.sql, all) };
        };
        const withCases = async (one: (typeof good)[number]) => {
          const x = { ...one, ...(await gatheredOf(one)) };
          const behind = ofCases(x.sql) ? behindCount(x.sql, { kind, on, listed, from: [source, about] }) : undefined;
          const whole = x.result.columns.includes(number) && x.result.total <= x.result.rows.length;
          // The first few of a list, asked for as such, are not all it is about: of nine cases answered, the five that took
          // longest were counted, and "nine cases, 7.4 days on average" became "five, 10.4".
          const all = whole && !/\blimit\s+\d+/i.test(x.sql) ? undefined : await numbersOf(x.sql);
          const numbers = whole && (all?.length ?? 0) <= x.result.total ? undefined : all;
          const outOf = whole ? numbers?.length : undefined;
          if (!behind) return { ...x, numbers, outOf };
          const [byKind, each] = await Promise.all([also(behind.byKind), also(told ? undefined : behind.cases)]);
          return {
            ...x,
            numbers,
            byKind: byKind && byKind.total > 1 ? byKind : undefined,
            overall: behind.overall,
            each: each && each.total > 0 && each.total <= COUNTED_LISTED ? each : undefined,
          };
        };
        return toldCases(await Promise.all(good.map(withCases)), cases, list);
      }
      if (good.length) return told(good, list, sources.columns);
      const tried = [...new Set(ran.map((x) => x.says.trim()).filter(Boolean))];
      // Said without a table: shown an empty one under a count of all the sources, a model made up the rows.
      return ran.length
        ? {
            of: ran.some((x) => ofCases(x.sql)) ? 'cases' : 'sources',
            text: ran.some((x) => ofCases(x.sql)) ? t.cases.none(tried, kindsTold(cases)) : t.none(tried),
            sources: [],
            sql: ran.map((x) => x.sql),
          }
        : undefined;
    } finally {
      reckoner.close();
    }
  });
}

const toldResult = (says: string, result: Reckoned): string =>
  [
    // How many there are is the count of the rows shown, and is said: left to count them, a model gave the wiki's own.
    result.total > 1 ? prompts.catalogue.rows(says.trim(), result.total) : says.trim(),
    asRows(result),
    ...(result.total > result.rows.length ? [prompts.table.result.more(result.total, result.rows.length)] : []),
    ...firstOf(result),
  ]
    .filter(Boolean)
    .join('\n');

/** What came out, and the sources it names, each with its own line of the list. */
function told(
  done: Array<{ sql: string; says: string; result: Reckoned }>,
  list: Entry[],
  columns: Column[],
): Catalogued {
  const t = prompts.catalogue;
  const by = new Map<string, Entry[]>();
  for (const x of list) by.set(x.title, [...(by.get(x.title) ?? []), x]);
  const named = new Map<string, Entry>();
  for (const x of done)
    for (const row of x.result.rows)
      for (const v of row) if (typeof v === 'string') for (const e of by.get(v) ?? []) named.set(e.id, e);
  return {
    of: 'sources',
    sql: done.map((x) => x.sql),
    text: [t.of(list.length), ...done.map(({ says, result }) => toldResult(says, result))].join('\n\n'),
    // A result that names most of a long list is told by itself: a dozen of forty would say which they are and leave out the rest.
    sources: [...named.values()].slice(0, SOURCES_TOLD).map((e) => ({
      id: e.id,
      title: e.title,
      issuer: e.issuer,
      as_of: e.as_of,
      record: columns
        .map((c, k) => (k && e.cells[k] !== null && e.cells[k] !== '' ? `${c.name}: ${e.cells[k]}` : ''))
        .filter(Boolean)
        .join('\n'),
    })),
  };
}

// ───────────────────────── the cases sources report ─────────────────────────

/** Columns whose values are told of by what they are called alone: whole sentences, and titles there are as many of as cases. */
const UNTOLD = new Set(['number', 'asked', 'outcome', 'materials', 'source', 'about', 'also']);

/** Everything the sources of a case call it. */
const calledOf = (c: Pick<KnownCase, 'kind' | 'also'>): string[] => [c.kind, ...c.also].filter(Boolean);

/** How many cases there are of each kind, and how many of those wait: what a search among them that found none is told with. */
const kindsTold = (cases: readonly KnownCase[]): string =>
  tallied(cases.flatMap(calledOf))
    .map(({ name, count }) =>
      prompts.catalogue.cases.kind(
        name,
        count,
        cases.filter((c) => calledOf(c).includes(name) && c.state === 'open').length,
      ),
    )
    .join(', ');

/** Cases counted are listed under their count as well, up to so many. */
const COUNTED_LISTED = 20;
/** Rows of a count by two things that are shown beside what they come to. */
const CROSSED_LISTED = 12;

/** What a case's state is called: one with an answer is done, whether or not its source says so. */
const stateOf = (c: Pick<KnownCase, 'state' | 'outcome' | 'outcome_on'>): string =>
  prompts.catalogue.cases.states[c.state ?? (c.outcome || c.outcome_on ? 'done' : 'unsaid')];

/** The other boxes of a case, in one cell. */
const boxesOf = (c: Pick<KnownCase, 'fields'>): string | null =>
  c.fields.map((f) => `${f.name}: ${f.value}`).join('; ') || null;

const casesTable = (cases: readonly KnownCase[], list: readonly Entry[]): WholeTable => {
  const t = prompts.catalogue.cases;
  const boxes = boxesAsColumns(cases, Object.values(t.columns));
  const formats = new Map(list.map((e) => [e.id, e.format]));
  const unique = (values: Array<string | null | undefined>) => [...new Set(values.filter(Boolean))].join(', ') || null;
  const keys = Object.keys(t.columns);
  const columns = columnsOf(t.columns, { number: 'number' }).map((c, k): Column => {
    const called = boxes.called[keys[k] as ReadColumn];
    return called ? { ...c, called } : c;
  });
  return table(
    [...columns, ...boxes.own.map((name): Column => ({ name, type: 'text' }))],
    cases.map((c, k) => [
      k + 1,
      saidIn(c, 'kind', boxes),
      saidIn(c, 'who', boxes),
      saidIn(c, 'role', boxes),
      saidIn(c, 'on', boxes),
      saidIn(c, 'title', boxes),
      c.theme,
      c.area,
      c.asked,
      c.outcome,
      saidIn(c, 'outcome_on', boxes),
      saidIn(c, 'by', boxes),
      stateOf(c),
      c.materials.map((m) => `${t.came[m.as]}: ${m.name}${m.at === null ? ` (${t.named_only})` : ''}`).join(', ') ||
        null,
      boxesOf(c),
      unique(c.sources.map((s) => s.title)),
      unique(c.sources.map((s) => formats.get(s.document_id))),
      // Filled once it is known what the queries look for in it (about.ts).
      null,
      c.also.join(', ') || null,
      ...boxes.own.map((name) => inBox(c, name)),
    ]),
  );
};

/** Kinds told with the sources they come from, and how many sources of each. */
const KINDS_TOLD = 12;
const KIND_SOURCES = 3;

/**
 * The kinds of cases, how many there are of each and the sources that tell most of them. By its name alone a kind says
 * little: asked how many complaints a register holds, a model counted the findings of the safety inspections among them.
 */
export const kindsBySource = (
  cases: ReadonlyArray<{ kind: string; also: string[]; sources: ReadonlyArray<{ title: string }> }>,
): Array<[string, number, Array<[string, number]>]> =>
  tallied(cases.flatMap(calledOf))
    .slice(0, KINDS_TOLD)
    .map(({ name, count }) => [
      name,
      count,
      tallied(cases.flatMap((c) => (calledOf(c).includes(name) ? [...new Set(c.sources.map((s) => s.title))] : [])))
        .slice(0, KIND_SOURCES)
        .map((s): [string, number] => [s.name, s.count]),
    ]);

const toldOf = (table: WholeTable, cases: readonly KnownCase[], asked: string): string => {
  const keys = Object.keys(prompts.catalogue.cases.columns);
  return prompts.catalogue.cases.table({
    name: NAMES.cases,
    rows: table.rows.length,
    kinds: kindsBySource(cases),
    columns: table.columns
      .flatMap((c, k) =>
        UNTOLD.has(keys[k]!)
          ? []
          : [
              describeColumn(
                c,
                table.rows.map((r) => r[k] ?? null),
                asked,
              ),
            ],
      )
      .join('\n'),
  });
};

/** What came out of the cases, and the sources of those it is about: the ones it lists, or some of those each of its rows counts. */
function toldCases(
  done: Array<{
    sql: string;
    says: string;
    result: Reckoned;
    byKind?: Reckoned | undefined;
    each?: Reckoned | undefined;
    overall?: boolean;
    /** Counted by two things at once: gathered by the first (crossed.ts). */
    crossed?: Crossed | undefined;
    groups?: Group[] | undefined;
    /** The numbers of all the cases it is about, where they are not among the rows shown. */
    numbers?: number[] | undefined;
    /** How many cases the rows shown are the first of, where a query took only so many. */
    outOf?: number | undefined;
  }>,
  cases: readonly KnownCase[],
  list: Entry[],
): Catalogued {
  const t = prompts.catalogue.cases;
  const by = new Map(list.map((e) => [e.id, e]));
  const perRow = done.flatMap(({ result: counted, each, numbers }) => {
    const result = each ?? counted;
    const number = result.columns.indexOf(t.columns.number);
    const rows = result.rows.map((row): KnownCase[] => {
      const one = number >= 0 ? cases[Number(row[number]) - 1] : undefined;
      if (one) return [one];
      const said = row.filter((v): v is string => typeof v === 'string' && v.length > 1);
      return said.length
        ? cases.filter((c) =>
            said.every((v) => [c.raised_by, c.theme, c.title, c.raised_on, c.handled_by].some((x) => x?.startsWith(v))),
          )
        : [];
    });
    if (rows.some((r) => r.length)) return rows;
    // A bare figure names no case: it is borne out by those it was reckoned from, one of each source in turn.
    const of = new Map<string, KnownCase[]>();
    for (const c of (numbers ?? []).flatMap((n) => cases[n - 1] ?? [])) {
      // One told only by sources that are not shown is borne out by none.
      const id = c.sources[0]?.document_id;
      if (id) of.set(id, [...(of.get(id) ?? []), c]);
    }
    return [...of.values()];
  });
  // One of each row in turn, so that a count by person is borne out by a paper of each and not by a dozen of the first.
  const named = new Set<KnownCase>();
  for (let k = 0; named.size < SOURCES_TOLD && perRow.some((r) => r.length > k); k++)
    for (const r of perRow) if (r[k] && named.size < SOURCES_TOLD) named.add(r[k]!);
  const records = new Map<string, string[]>();
  for (const c of named) {
    const id = c.sources[0]?.document_id;
    if (id) records.set(id, [...(records.get(id) ?? []), lineOf(c)]);
  }
  // The number a row goes by here is no reader's. In its place each case listed has its other boxes, asked for or not: its
  // own number is one of them, and a model that had it only from a passage gave it to the case of another row.
  const numbered = (r: Reckoned): Reckoned => {
    const k = r.columns.indexOf(t.columns.number);
    if (k < 0) return r;
    const boxes = r.rows.map((row) => boxesOf(cases[Number(row[k]) - 1] ?? { fields: [] }));
    const lacking = !r.columns.includes(t.columns.more) && boxes.some(Boolean);
    const rest = <T>(row: readonly T[]) => row.filter((_, i) => i !== k);
    return {
      ...r,
      columns: [...rest(r.columns), ...(lacking ? [t.columns.more] : [])],
      rows: r.rows.map((row, i) => [...rest(row), ...(lacking ? [boxes[i]!] : [])]),
    };
  };
  // Listed one by one, they are counted by what is written of them as well (breakdown.ts).
  const counted = new Set<string>();
  const { own } = boxesAsColumns(cases, Object.values(t.columns));
  // What rows are counted by is counted in them to the last. Told as well that fifty-nine more had eighty-seven, an answer
  // that had named sixteen of the rows went on with "fifty-nine others, eighty-seven".
  const inRows = new Set(done.flatMap((x) => (x.crossed ? [x.crossed.each] : x.groups ? x.result.columns : [])));
  const counts = ({ result, each, numbers }: (typeof done)[number]): string[] => {
    const rows = each ?? result;
    const k = rows.columns.indexOf(t.columns.number);
    if (!numbers && (k < 0 || rows.total > rows.rows.length)) return [];
    const which = [...new Set(numbers ?? rows.rows.map((row) => Number(row[k])))].sort((a, b) => a - b);
    // The same cases, listed by one query and counted by the next, come to the same.
    if (counted.has(which.join())) return [];
    counted.add(which.join());
    const of = which.flatMap((n) => cases[n - 1] ?? []);
    const x = breakdown(of, stateOf, own);
    if (!x) return [];
    const names = { ...t.columns, source: t.told_in, year: t.year, month: t.month };
    return [
      t.broken_down({
        ...x,
        cases: of.length,
        facets: x.facets.map(({ of: facet, name: box, rest, ...f }) => {
          const name = facet === 'box' ? box! : names[facet];
          return { ...f, name, ...(rest ? { rest: inRows.has(name) ? { values: rest.values } : rest } : {}) };
        }),
      }),
    ];
  };
  return {
    of: 'cases',
    overall: done.some((x) => !!x.overall && !!x.byKind),
    groups: done.flatMap((x) => (x.groups ? [x.groups] : [])),
    sql: done.map((x) => x.sql),
    text: [
      t.of_all(cases.length),
      ...done.map((x) => {
        const counted = counts(x);
        const { columns, rows, total } = x.result;
        const isList = columns.includes(t.columns.number) && total > 1 && total === rows.length;
        return [
          // Of a long count by two things the first rows alone would be shown, and what they come to is not among them.
          ...(x.crossed && total > CROSSED_LISTED ? [x.says.trim()] : [toldResult(x.says, numbered(x.result))]),
          ...(x.crossed ? [t.crossed(x.crossed)] : []),
          ...(isList ? [t.listed(total, counted.length > 0)] : []),
          ...(x.outOf ? [t.first_of(total, x.outOf)] : []),
          // How many have one each is said: naming forty of them on one line, a model wrote that they were thirty-two.
          ...(x.groups && !x.crossed && total > 2
            ? [t.grouped(rows.length, x.groups.filter((g) => g.count === 1).length)]
            : []),
          ...(x.byKind ? [t.by_kind, asRows(x.byKind)] : []),
          ...(x.each ? [t.counted, asRows(numbered(x.each))] : []),
          ...counted,
        ].join('\n');
      }),
    ].join('\n\n'),
    sources: [...records].flatMap(([id, lines]) => {
      const e = by.get(id);
      return e ? [{ id: e.id, title: e.title, issuer: e.issuer, as_of: e.as_of, record: lines.join('\n\n') }] : [];
    }),
  };
}

// ───────────────────────── the people sources name ─────────────────────────

const overPeople = (query: string) => Object.values(PEOPLE).some((name) => new RegExp(`\\b${name}\\b`).test(query));
/** Its tables as they are filled: the whole directory is copied only for a question about it. */
const peopleTables = (people: PeopleAsked, queries: ReadonlyArray<{ sql: string }>) => {
  const used = queries.some((x) => overPeople(x.sql));
  return (['people', 'units', 'duties', 'desks'] as const).map((k) => ({
    name: PEOPLE[k],
    table: used ? people.tables[k] : { ...people.tables[k], rows: [] },
  }));
};

async function ofPeople(viewer: Viewer, { text, sources }: PeopleTold, ran: string[]): Promise<Catalogued> {
  const by = new Map((await sourcesFor(viewer)).map((e) => [e.id, e]));
  return {
    of: 'people',
    text,
    sql: ran,
    sources: sources
      .flatMap(({ id, record }) => {
        const e = by.get(id);
        return e ? [{ id: e.id, title: e.title, issuer: e.issuer, as_of: e.as_of, record }] : [];
      })
      .slice(0, SOURCES_TOLD),
  };
}

const lineOf = (c: KnownCase): string => {
  const n = prompts.catalogue.cases.columns;
  return [
    [n.on, c.raised_on],
    [n.who, [c.raised_by, c.role].filter(Boolean).join(', ')],
    [n.title, c.title],
    [n.asked, c.asked],
    [n.outcome, c.outcome],
    [n.outcome_on, c.outcome_on],
    [n.by, c.handled_by],
    [n.state, c.state && prompts.catalogue.cases.states[c.state]],
    [n.more, boxesOf(c)],
  ]
    .flatMap(([name, value]) => (value ? [`${name}: ${value}`] : []))
    .join('\n');
};
