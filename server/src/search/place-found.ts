/**
 * The places a query asks for by number, with what they say: the article itself, whole, where it stands in its source,
 * the ones before and after it, and what it and other sources say of one another (search/clause.ts finds them,
 * search/linked.ts connects them). A results page opens with it, and an assistant reads it before anything a search
 * for the words found: whoever types "도서관법 28조" is asking for that text.
 */
import { asOfDocuments } from '../as-of.ts';
import { canSee, type Viewer } from '../auth/acl.ts';
import { withoutPlace } from '../content/index.ts';
import { sql } from '../db.ts';
import { withoutPictures } from '../parse/cell-pictures.ts';
import { isAnnexKey, onlyNamed } from '../segment/annex.ts';
import { nameNorm } from '../segment/refs.ts';
import { withoutRule } from '../segment/rules.ts';
import { figureForReader } from '../segment/segmenter.ts';
import { type PartRead, partName, partOf } from '../segment/within.ts';
import { joinedPieces } from '../util/items.ts';
import { brokenOff, holeIn, type Picture, picturesIn, picturesOf } from './beside.ts';
import {
  annexesAt,
  annexFiles,
  type Division,
  divisionsAt,
  isAnnexKind,
  type PlaceAsked,
  placesAsked,
} from './clause.ts';
import { editionsAmong, newestFirst } from './editions.ts';
import { type Linked, type Links, linksOf } from './linked.ts';
import { isDivision, pagesBeside, pagesOf } from './numbered.ts';

/** Places answered for one query, at the most: a range of articles, or one from each of several sources. */
const PLACES_MOST = 6;
/** Passages with the same sentence named beside the first of them. */
const COPIES_MOST = 6;

export interface PlacePassage {
  segment_id: string;
  label: string;
  path: string[];
  text: string;
  page: number | null;
  page_label: string | null;
  /** The pictures that stand in it: a table the source prints as an image (search/beside.ts). */
  pictures?: Picture[];
  /** Where in the text they stand: after the line that promises them; not said where no line does. */
  pictures_at?: number;
  /** Where in the text a table or a drawing stands that was not read, when one does (search/beside.ts, holeIn). */
  breaks_off?: number;
}

export interface PlaceFound {
  /** Its key: "제28조". */
  place: string;
  /** The title of its source, or, where the wiki does not hold it, the name as typed. */
  source: string;
  document_id?: string;
  issuer?: string | null;
  as_of?: string | null;
  /**
   * Why there is no text: the wiki does not hold the source, the source's edition in force has no such place, or its
   * file has only the title of it (an appendix that comes in a file of its own: segment/annex.ts).
   */
  missing?: 'source' | 'place' | 'text';
  /**
   * The part of it that was asked for ("제2항"), with what it says, or, where the text shows that the place has none
   * such, what it lacks and how many paragraphs it has.
   */
  part?: { said: string; text?: string; lacks?: string; of?: number };
  /** The passages that are the place, in order; of a chapter, the first of them. */
  passages: PlacePassage[];
  /**
   * For a chapter or a section: its heading and everything it holds. Several where each chapter has a section of that
   * number. For a kind of appendix asked for without a number, all of them.
   */
  divisions?: Array<Pick<Division, 'title' | 'holds'>>;
  /** Set where pages or slides were asked for: the passages are all that is on them, each under its own heading. */
  pages?: true;
  before?: { segment_id: string; label: string };
  after?: { segment_id: string; label: string };
  /** What it refers to and what refers to it. */
  links?: Links;
  /** Where there is no text: the passages that cite the place. */
  citing: Linked[];
  /** Set where the place was found by a sentence of it, pasted (search/quoted.ts): that sentence, and the other passages that have it. */
  quote?: string;
  also?: Linked[];
}

/** What the wiki holds of each place `query` asks for by number, as this reader may read it; none when it asks for none. */
export async function placesFound(viewer: Viewer, query: string): Promise<PlaceFound[]> {
  const asked = await placesAsked(query, viewer);
  // Of the editions of one rule held as sources of their own, the newest first (search/editions.ts).
  const editions = await editionsAmong(
    asked.flatMap((a) => a.document_id ?? []),
    query,
  );
  const inTurn = newestFirst(asked, (a) =>
    a.document_id ? { edition: editions.get(a.document_id), heading: a.place } : undefined,
  );
  const found = await told(viewer, inTurn.slice(0, PLACES_MOST));
  return (await Promise.all(found.map((p) => (p.missing ? inItsOwnFile(viewer, p) : [p]))))
    .flat()
    .slice(0, PLACES_MOST);
}

/** An appendix whose rule comes without it, from the file that holds it alone; the place as it was found where there is none. */
async function inItsOwnFile(viewer: Viewer, p: PlaceFound): Promise<PlaceFound[]> {
  if (!isAnnexKey(p.place)) return [p];
  const names = p.document_id
    ? (await sql<{ name: string }[]>`select name from document_names where document_id = ${p.document_id}`).map(
        (r) => r.name,
      )
    : [];
  const files = await annexFiles(viewer, p.place, [...new Set([nameNorm(p.source), ...names])], p.document_id);
  if (files.length === 0) return [p];
  const own = await told(
    viewer,
    files.map(({ document_id, title, segments }) => ({
      place: p.place,
      source: title,
      document_id,
      segments,
      citing: [],
    })),
  );
  const held = own.filter((o) => o.passages.length);
  // What cites it cites the rule's appendix, wherever its text is.
  return held.length ? held.map((o) => ({ ...o, links: o.links ?? p.links, citing: p.citing })) : [p];
}

/** The passage that says `quote` word for word, set out as a place asked for by number is, with the others that say it (`segments`, best first). */
export async function quoteFound(viewer: Viewer, quote: string, segments: readonly string[]): Promise<PlaceFound[]> {
  if (segments.length === 0) return [];
  const rows = await sql<(Linked & { key: string; audience_id: string; level: number })[]>`
    select vs.segment_id, vs.key, vs.label, d.id as document_id, d.title, '' as said, d.audience_id, d.level
    from documents d join version_segments vs on vs.version_id = d.current_version_id
    where vs.segment_id = any(${segments as string[]})`;
  const by = new Map(
    rows
      .filter((r) => canSee(viewer, { required_audiences: [r.audience_id], level: r.level }))
      .map((r) => [r.segment_id, r]),
  );
  const [first, ...rest] = segments.flatMap((id) => (by.has(id) ? [by.get(id)!] : []));
  if (!first) return [];
  const [place] = await told(viewer, [
    {
      place: withoutRule(first.key.replace(/#\d+$/, '')),
      source: first.title,
      document_id: first.document_id,
      segments: [first.segment_id],
      citing: [],
    },
  ]);
  if (!place?.passages.length) return [];
  const also = rest
    .slice(0, COPIES_MOST)
    .map(({ segment_id, document_id, title, label, said }) => ({ segment_id, document_id, title, label, said }));
  return [{ ...place, quote, ...(also.length ? { also } : {}) }];
}

/** The part asked for, read off the passages that are the place: an article cut in several is read as one. */
function partRead(asked: PlaceAsked, here: ReadonlyArray<{ key: string; text: string }>): PlaceFound['part'] {
  if (!asked.part || here.length === 0) return undefined;
  const whole = new Map<string, string>();
  for (const { key, text } of here) {
    const k = key.replace(/#\d+$/, '');
    whole.set(k, whole.has(k) ? joinedPieces(whole.get(k)!, text) : text);
  }
  const read = [...whole.values()].map((text) => partOf(text, asked.part!));
  const said = partName(asked.part);
  const found = read.find((r): r is Extract<PartRead, { text: string }> => !!r && 'text' in r);
  if (found) return { said, text: found.text };
  const lacking = read[0] && 'lacks' in read[0] ? read[0] : undefined;
  return lacking && read.every((r) => r) ? { said, lacks: lacking.lacks, of: lacking.of } : undefined;
}

const samePlace = (a: { key: string } | undefined, b: { key: string } | undefined): boolean =>
  !!a && !!b && a.key.replace(/#\d+$/, '') === b.key.replace(/#\d+$/, '');

async function told(viewer: Viewer, asked: PlaceAsked[]): Promise<PlaceFound[]> {
  if (asked.length === 0) return [];
  const ids = [...new Set(asked.flatMap((a) => [...a.segments, ...a.citing.map((c) => c.segment_id)]))];
  const documents = [...new Set(asked.flatMap((a) => (a.document_id ? [a.document_id] : [])))];
  const [rows, links, pictures, asOf, issuers] = await Promise.all([
    ids.length
      ? sql<
          (PlacePassage & {
            document_id: string;
            title: string;
            audience_id: string;
            level: number;
            key: string;
            kind: string;
            ordinal: number;
            version_id: string;
          })[]
        >`
          select vs.segment_id, vs.key, s.kind, vs.label, vs.path, s.text, vs.page_start as page, vs.page_label, vs.ordinal, vs.version_id,
                 d.id as document_id, d.title, d.audience_id, d.level
          from documents d join version_segments vs on vs.version_id = d.current_version_id
          join segments s on s.id = vs.segment_id where vs.segment_id = any(${ids})`
      : [],
    linksOf(viewer, [...new Set(asked.flatMap((a) => a.segments))]),
    picturesIn([...new Set(asked.flatMap((a) => a.segments))]),
    asOfDocuments(documents),
    documents.length
      ? sql<{ id: string; issuer: string | null }[]>`select id, issuer from documents where id = any(${documents})`
      : [],
  ]);
  const by = new Map(
    rows
      .filter((r) => canSee(viewer, { required_audiences: [r.audience_id], level: r.level }))
      .map((r) => [r.segment_id, r]),
  );
  const issuerOf = new Map(issuers.map((d) => [d.id, d.issuer]));
  return Promise.all(
    asked.map(async (a): Promise<PlaceFound> => {
      const here = a.segments.flatMap((id) => (by.has(id) ? [by.get(id)!] : []));
      const [first, last] = [here[0], here.at(-1)];
      const beside = first
        ? await sql<
            { segment_id: string; label: string; ordinal: number; page_start: number | null; page_end: number | null }[]
          >`
            select vs.segment_id, vs.label, vs.ordinal, vs.page_start, vs.page_end
            from version_segments vs join segments s on s.id = vs.segment_id
            where vs.version_id = ${first.version_id} and s.kind <> 'figure'
              and (vs.ordinal = (select max(x.ordinal) from version_segments x join segments y on y.id = x.segment_id
                                 where x.version_id = ${first.version_id} and x.ordinal < ${first.ordinal} and y.kind <> 'figure')
                or vs.ordinal = (select min(x.ordinal) from version_segments x join segments y on y.id = x.segment_id
                                 where x.version_id = ${first.version_id} and x.ordinal > ${last!.ordinal} and y.kind <> 'figure'))`
        : [];
      const at = (r: (typeof beside)[number] | undefined) =>
        r ? { segment_id: r.segment_id, label: withoutPlace(r.label, r.page_start, r.page_end) } : undefined;
      // Beside a page, the pages before and after it.
      const named = pagesBeside(a.place);
      const [before, after] = [
        { r: at(beside.find((r) => r.ordinal < first!.ordinal)), label: named.before },
        { r: at(beside.find((r) => r.ordinal > last!.ordinal)), label: named.after },
      ].map(({ r, label }) => (r && label ? { ...r, label } : r));
      // An article cut in parts is one place: what each part refers to, together.
      const own = here.flatMap((r) => (links.has(r.segment_id) ? [links.get(r.segment_id)!] : []));
      const part = partRead(a, here);
      const divisions = !first
        ? []
        : isDivision(a.place)
          ? // One that is a passage of its own ("3.2.1") is read, not listed.
            await divisionsAt(first.version_id, a.place, a.rule).then((list) =>
              list.length > 1 || list.some((d) => d.holds.length > 1)
                ? list.map(({ title, holds }) => ({ title, holds }))
                : [],
            )
          : isAnnexKind(a.place)
            ? await annexesAt(first.version_id, a.place, a.rule).then(({ holds }) =>
                holds.length > 1 ? [{ title: a.place, holds }] : [],
              )
            : [];
      const onPages = pagesOf(a.place) ? { pages: true as const } : {};
      const drawnOn = a.figures?.length ? await picturesOf(a.figures) : [];
      const once = (list: Linked[]) => [...new Map(list.map((l) => [l.segment_id, l])).values()];
      return {
        place: a.place,
        source: a.source,
        ...(a.document_id
          ? {
              document_id: a.document_id,
              issuer: issuerOf.get(a.document_id) ?? null,
              as_of: asOf.get(a.document_id) ?? null,
            }
          : {}),
        ...(here.length
          ? here.every((r) => onlyNamed(r.text))
            ? { missing: 'text' as const }
            : {}
          : { missing: a.document_id ? ('place' as const) : ('source' as const) }),
        ...(part ? { part } : {}),
        passages: here.map(({ segment_id, kind, label, path, text: marked, page, page_label }, i) => {
          const text = kind === 'figure' ? figureForReader(marked) : withoutPictures(marked);
          // Each part of an article is said to have the pictures of all of it: shown once, with the last.
          const drawn = onPages.pages
            ? i === here.length - 1 && drawnOn.length
              ? drawnOn
              : undefined
            : samePlace(here[i], here[i + 1])
              ? undefined
              : pictures.get(segment_id);
          const stand = onPages.pages ? undefined : drawn && brokenOff(text);
          const hole = onPages.pages ? undefined : holeIn(label, text, pictures.has(segment_id));
          return {
            segment_id,
            label,
            path,
            text,
            page,
            page_label,
            ...(drawn ? { pictures: drawn } : {}),
            ...(stand === undefined ? {} : { pictures_at: stand }),
            ...(hole === undefined ? {} : { breaks_off: hole }),
          };
        }),
        ...(divisions.length ? { divisions } : {}),
        ...onPages,
        ...(before ? { before } : {}),
        ...(after ? { after } : {}),
        ...(own.length
          ? {
              links: {
                to: once(own.flatMap((l) => l.to)),
                from: once(own.flatMap((l) => l.from)),
                from_total: Math.max(...own.map((l) => l.from_total)),
                elsewhere: [...new Set(own.flatMap((l) => l.elsewhere))],
                ...(own.some((l) => l.misfits) ? { misfits: own.flatMap((l) => l.misfits ?? []) } : {}),
              },
            }
          : {}),
        citing: a.citing.flatMap((c) => {
          const r = by.get(c.segment_id);
          return r
            ? [
                {
                  segment_id: r.segment_id,
                  document_id: r.document_id,
                  title: r.title,
                  label: r.label,
                  said: `${a.source} ${a.place}`,
                },
              ]
            : [];
        }),
      };
    }),
  );
}
