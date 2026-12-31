import { asOfArticle } from '../as-of.ts';
import { citedIds, stripMarks } from '../compile/markup.ts';
import { withoutUnshown } from '../compile/unshown.ts';
import { isDetailLine } from '../content/index.ts';
import { sql } from '../db.ts';
import { PICTURE, withoutPictures } from '../parse/cell-pictures.ts';
import { type Defined, definitionsIn, termKeys } from '../segment/defined.ts';
import { figureForReader } from '../segment/segmenter.ts';
import { aside, codeOf, outsideCode } from '../util/code.ts';
import { chosungKey, jamoKey, syllableKey } from '../util/hangul.ts';
import { normName } from '../util/text.ts';
import { heardIn, ordinaryWords } from './heard.ts';
import { connectDocument } from './linked.ts';
import { type BulkOp, bulk, os } from './os.ts';
import { itemRuns, linesOf, type Part, partLimit, partsOf, runsOf, runText } from './parts.ts';
import { ensureIndices, INDEX } from './schema.ts';
import { valuesIn } from './values.ts';
import { vectorsFor } from './vectors.ts';

/**
 * Keeps the search index in step with PostgreSQL. Every function rebuilds the
 * index entries of one unit (a document's segments, an article) from the database
 * and removes entries that no longer belong, so running it twice is harmless and a
 * lost update is repaired by running it again.
 *
 * The new entries are written first and the ones that no longer belong are removed after,
 * so a page being indexed again is never missing from search in between.
 */

export interface IndexOptions {
  /**
   * Make the change searchable before returning (the default): whoever saved a page finds
   * it at once. A run over many units passes false and calls `refreshIndices` once at the
   * end; a refresh per unit writes a new index segment each time, and that, not the
   * indexing, is most of what such a run would wait for.
   */
  refresh?: boolean;
}

/** Make everything indexed so far searchable. */
export async function refreshIndices(): Promise<void> {
  await os('POST', `/${INDEX.pages},${INDEX.passages},${INDEX.suggest}/_refresh`);
}

/** Remove entries matching the query from the given indices. Entries changed meanwhile are left for their own writer. */
async function removeWhere(indices: string[], query: unknown): Promise<number> {
  const res = await os<{ deleted: number }>('POST', `/${indices.join(',')}/_delete_by_query?conflicts=proceed`, {
    query,
  });
  return res.deleted ?? 0;
}

let ready: Promise<void> | undefined;
const indices = () =>
  (ready ??= ensureIndices().catch((e) => {
    // Forgotten, so that the next call tries again.
    ready = undefined;
    return Promise.reject(e);
  }));

/**
 * Who issued what a passage is from, and as of when: "Ninefold Research, 2026-05-11". Ten firms report on one
 * company under much the same title; what tells their passages apart is not in the passages. Empty where
 * neither is known, and for a page written from the sources of several issuers, which is nobody's in particular.
 */
export function sourceLine(issuers: string[], asOf: string | null | undefined): string {
  const who = [...new Set(issuers.map((i) => i.trim()).filter(Boolean))];
  return [who.length === 1 ? who[0] : '', asOf ?? ''].filter(Boolean).join(', ');
}

/**
 * Text given to the embedding model: the passage with whose it is, its place in the document, and what the
 * wiki's pages say it is about (`about`), where any was written from it.
 */
function contextual(
  source: string,
  title: string,
  path: string[],
  heading: string,
  text: string,
  about: string[] = [],
): string {
  const where = [source, title, ...path, heading].filter(Boolean).join(' > ');
  return `${where}${about.length ? `\n${about.join(' · ')}` : ''}\n${text}`;
}

/** The terms a passage says the meaning of (segment/defined.ts), as they are looked for (search/meaning.ts). */
const definesOf = (defined: Defined[]): { defines?: string[] } =>
  defined.length ? { defines: [...new Set(defined.flatMap((d) => termKeys(d.term)))] } : {};

/** The values a passage states, as a query's are read (search/values.ts). */
const valuesOf = (heading: string, text: string): { values?: string[] } => {
  const values = valuesIn(`${heading}\n${text}`);
  return values.length ? { values } : {};
};

/** The names a passage writes, by how they sound (search/heard.ts). */
const heardOf = (heading: string, text: string, ordinary: Set<string>): { heard?: string[] } => {
  const heard = heardIn(`${heading}\n${text}`, ordinary);
  return heard.length ? { heard } : {};
};

/** Names of sections a passage is given as being about: a passage a whole chapter rests on is about no one of them. */
export const ABOUT_MOST = 3;

/**
 * What each passage of a document is about, as the wiki's own sections of that document say: the names of the
 * pages written from it.
 *
 * A statement of accounts on page 76 of a ninety-page report on a dozen companies names no company: the name
 * stands at the top of the chapter, three passages up. Its vector is every company's statement, its words are
 * "operating profit" and five years, and a search for one company's depreciation did not find it among sixty
 * (docs/COMPARISON.md). The page written from it is called "Hankook Tire: first-quarter review". That name is
 * what a contextual-retrieval pipeline has a model write for every chunk; here it was written, checked and
 * cited when the page was, and costs nothing more. Only sections of the same document: their names were
 * written from this document alone, so whoever may read the passage may read them.
 */
async function aboutOf(documentId: string): Promise<Map<string, string[]>> {
  const rows = await sql<{ segment_id: string; name: string }[]>`
    select te.segment_id, t.name from topic_evidence te join topics t on t.id = te.topic_id
    where te.document_id = ${documentId} and t.document_id = ${documentId} and t.kind = 'section' and t.status = 'active'
    order by t.created_at, t.id`;
  const out = new Map<string, string[]>();
  for (const r of rows) {
    const names = out.get(r.segment_id) ?? [];
    if (!names.includes(r.name)) names.push(r.name);
    out.set(r.segment_id, names);
  }
  for (const [id, names] of out) if (names.length > ABOUT_MOST) out.delete(id);
  return out;
}

/** Where a part belongs: the entry its passage would be whole, and which of how many parts it is. */
export interface PartOf {
  of: string;
  k: number;
  n: number;
}

/** The index entries of one passage: itself, or one for each of its parts, each named after the passage. */
export function entriesOf<P extends Part>(id: string, parts: P[]): Array<{ id: string; part?: PartOf; piece: P }> {
  if (parts.length <= 1) return parts.map((piece) => ({ id, piece }));
  return parts.map((piece) => ({ id: `${id}~${piece.k}`, part: { of: id, k: piece.k, n: piece.n }, piece }));
}

/** Index the segments of a document's current version; drop the ones it no longer has. */
export async function indexDocument(
  documentId: string,
  { refresh = true }: IndexOptions = {},
): Promise<{ indexed: number; removed: number }> {
  await indices();
  // What its passages refer to is read with it: both change with its edition and its title.
  await connectDocument(documentId);
  const [doc] = await sql<
    {
      id: string;
      title: string;
      audience_id: string;
      level: number;
      authority: number;
      current_version_id: string | null;
      issued: string | null;
      collection_id: string;
      doc_type: string;
      issuer: string | null;
    }[]
  >`
    select d.id, d.title, d.audience_id, d.level, d.authority, d.current_version_id, d.collection_id, d.doc_type, d.issuer,
           (select coalesce(v.issued_date, v.effective_date)::text from document_versions v where v.id = d.current_version_id) as issued
    from documents d where d.id = ${documentId}`;
  let indexed = 0;
  let kept: string[] = [];
  if (doc?.current_version_id) {
    const segs = await sql<
      { id: string; kind: string; label: string; path: string[]; text: string; material: boolean }[]
    >`
      select s.id, s.kind, vs.label, vs.path, s.text, s.material
      from version_segments vs join segments s on s.id = vs.segment_id
      where vs.version_id = ${doc.current_version_id} order by vs.ordinal`;
    // A long passage is an entry for each of its parts (search/parts.ts). A picture with nothing to learn from (a
    // cover, a logo, a stamp: what the planner skips, compile/plan.ts) stays in its document and is not found.
    const found = segs.filter((s) => s.kind !== 'figure' || s.material);
    // A picture in a table cell is shown, not searched: its token is no word of the passage.
    const entries = found.flatMap((s) =>
      entriesOf(`seg:${s.id}`, partsOf(withoutPictures(s.text))).map((e) => ({ s, ...e })),
    );
    kept = entries.map((e) => e.id);
    const about = await aboutOf(doc.id);
    const vectors = await vectorsFor(
      entries.map((e) =>
        contextual(
          sourceLine(doc.issuer ? [doc.issuer] : [], doc.issued),
          doc.title,
          e.s.path,
          e.s.label,
          e.piece.text,
          about.get(e.s.id),
        ),
      ),
      { partly: true },
    );
    const narrowing = facetsOf({
      collection_ids: [doc.collection_id],
      doc_types: [doc.doc_type],
      issuers: doc.issuer ? [doc.issuer] : [],
      as_of: doc.issued,
    });
    const ordinary = ordinaryWords(found.map((s) => s.text));
    const ops: BulkOp[] = entries.map(({ s, id, part, piece: { text } }, i) => ({
      index: INDEX.passages,
      id,
      doc: {
        type: 'segment',
        parent: doc.id,
        document_id: doc.id,
        segment_id: s.id,
        anchor: s.id,
        title: doc.title,
        heading: s.label,
        path: s.path,
        ...(s.path.length ? { within: s.path } : {}),
        text,
        ...(about.has(s.id) ? { about: about.get(s.id) } : {}),
        ...definesOf(s.kind === 'figure' ? [] : definitionsIn(s.label, text)),
        ...valuesOf(s.label, text),
        ...heardOf(s.label, text, ordinary),
        ...(part ? { part } : {}),
        kind: s.kind,
        authority: doc.authority,
        updated_at: doc.issued ?? new Date().toISOString().slice(0, 10),
        ...narrowing,
        required_audiences: [doc.audience_id],
        required_count: 1,
        level: doc.level,
        ...(vectors[i] ? { embedding: vectors[i] } : {}),
      },
    }));
    await bulk(ops);
    indexed = ops.length;
  }
  // Passages of this document that are not in its current version; all of them when it is gone.
  const removed = await removeWhere([INDEX.passages], {
    bool: {
      filter: [{ term: { type: 'segment' } }, { term: { document_id: documentId } }],
      must_not: [{ ids: { values: kept } }],
    },
  });
  if (refresh) await refreshIndices();
  return { indexed, removed };
}

/** The fields a result is narrowed by (search/schema.ts, facets), without the empty ones. */
function facetsOf(f: {
  collection_ids: string[];
  doc_types: string[];
  issuers: string[];
  as_of: string | null;
}): Record<string, unknown> {
  return {
    ...(f.collection_ids.length ? { collection_ids: f.collection_ids } : {}),
    ...(f.doc_types.length ? { doc_types: f.doc_types } : {}),
    // Whole and trimmed, as the search's choices offer it (search/choices.ts), so a choice always matches.
    ...(f.issuers.length
      ? { issuers: f.issuers, issuer_keys: [...new Set(f.issuers.map((i) => i.trim()).filter(Boolean))] }
      : {}),
    ...(f.as_of ? { as_of: f.as_of } : {}),
  };
}

/** Split an article body into its sections for passage-level retrieval. */
/** The id a heading gets in the rendered article. The web client computes the same. */
export function headingAnchor(heading: string): string {
  const text = plainText(heading).replace(/[*_`]/g, '').trim().toLowerCase();
  return `h-${text.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '')}`;
}

export function splitSections(body: string): Array<{ heading: string; anchor: string; text: string }> {
  const out: Array<{ heading: string; anchor: string; text: string }> = [];
  let heading = '';
  let buf: string[] = [];
  const flush = () => {
    const text = buf.join('\n').trim();
    if (text) out.push({ heading, anchor: heading ? headingAnchor(heading) : '', text });
    buf = [];
  };
  for (const line of body.split('\n')) {
    const m = /^(#{2,4})\s+(.*)$/.exec(line);
    if (m) {
      flush();
      heading = plainText(m[2]!).replace(/[*_`]/g, '').trim();
    } else buf.push(line);
  }
  flush();
  return out;
}

/** The headings of an article's main sections, in order, as plain words: its table of contents one level deep. */
export function topHeadings(body: string): string[] {
  const out: string[] = [];
  for (const line of body.split('\n')) {
    const m = /^##\s+(.*)$/.exec(line);
    const heading = m ? plainText(m[1]!).replace(/[*_`]/g, '').trim() : '';
    if (heading) out.push(heading);
  }
  return out;
}

/** Article text as plain prose for indexing: citation and link markup removed. */
/** A table row as running text: its cells, without the empty ones and the ditto marks ("〃"). */
const cellsOf = (row: string): string =>
  row
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim())
    .filter((c) => c && !/^[〃"\-–—·.]+$/.test(c))
    .join(' · ');

/**
 * Text without the syntax of a table: rows become their cells joined by " · ", rules under a
 * heading row go, and what is left of a row cut anywhere (a highlight fragment, the opening of a
 * passage: "책임관 · | · | · 보조관") becomes one separator. Safe on HTML with <mark> in it.
 * A middle dot inside a word ("인계·인수") is not a separator and is left alone.
 */
export function withoutTableSyntax(text: string): string {
  return text
    .split('\n')
    .map((line) => (/^\s*\|?\s*:?-{2,}[\s|:-]*$/.test(line) ? '' : /^\s*\|.*\|\s*$/.test(line) ? cellsOf(line) : line))
    .join('\n')
    .replace(/〃/g, '')
    .replace(/[ \t]*(?:[|·][ \t]*)*\|(?:[ \t]*[|·])*[ \t]*/g, ' · ')
    .replace(/(?:[ \t]+·)+[ \t]+(?=·)/g, ' ')
    .replace(/(?:[ \t]*·[ \t]*){2,}/g, ' · ')
    .replace(/^[ \t]*·[ \t]*|[ \t]*·[ \t]*$/gm, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/** How a page's text cites: a passage by its id, and a passage shown whole in the page's place. */
const CITATION = /\[@[^\]]+\]|\{\{원문:[^}]+\}\}/g;

/**
 * A page's text without what only its own rendering reads: where links lead, heading marks, amendment marks, the lines
 * that lead to the detail. Tables keep their rows. Citations go too, unless they are still to be read off the lines.
 */
const withoutMarkup = (md: string, keepCitations = false): string =>
  outsideCode(md, (words) => withoutSyntax(words, keepCitations));

function withoutSyntax(md: string, keepCitations: boolean): string {
  // Struck lines say what is no longer true; they are shown to readers but not searched. Nor are
  // the lines that lead to the detail (compile/detail.ts): a list of other pages' titles.
  const text = stripMarks(
    md.includes('[[')
      ? md
          .split('\n')
          .filter((l) => !isDetailLine(l))
          .join('\n')
      : md,
  )
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    // A picture in a table cell is shown, not searched (parse/cell-pictures.ts).
    .replace(PICTURE, '');
  return keepCitations ? text : text.replace(CITATION, '');
}

/** Markdown as running text. Code is left as it was written: what stands between bars there is no table. */
function asProse(text: string, marked = false): string {
  const code = aside(text);
  const prose = withoutTableSyntax(code.text)
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/[ \t]+/g, ' ')
    .trim();
  return marked ? code.back(prose) : code.back(prose, (c) => codeOf(c).code);
}

export function plainText(md: string): string {
  return asProse(withoutMarkup(md));
}

/**
 * A part of a section of a page as it is indexed: its plain text, and the passages that part of the section cites.
 * `marked`, where it cites any: the same text with each citation where it stands, as `[@seg_…]` (a passage shown
 * whole there too). The plain text is what is searched; the marked text is what an assistant is given of a section
 * drawn from several sources, each citation numbered by its source (api/agent.ts, numberedText), so that it can tell
 * which source, of which date, says each line.
 */
export interface SectionPart extends Part {
  cites: string[];
  marked?: string;
}

/** A page's citations as an assistant reads them: a passage shown whole is cited where it stands, like any other. */
const asCitations = (text: string): string => text.replace(/\{\{원문:([^}]+)\}\}/g, '[@$1]');

/**
 * A section of a page as it is indexed: its plain text with the passages it cites, in parts when it is long
 * (search/parts.ts). It is cut while its tables still have their rows, so that a part beginning inside one opens
 * with its head row, and while its lines still carry their citations, so that each part is given with the
 * passages that part rests on and not with those of the whole section. `byItem`: a section that is a list is
 * cut item by item whatever its length (a page of amendments is a list of changes, and a question is about one).
 */
export function plainParts(md: string, o: { byItem?: boolean } = {}): SectionPart[] {
  const marked = withoutMarkup(md, true).trim();
  const bare = (line: string) => line.replace(CITATION, '');
  const withMarks = (run: string, cites: string[]) => (cites.length ? { marked: asProse(asCitations(run), true) } : {});
  const whole = (): SectionPart[] => {
    const text = asProse(bare(marked));
    const cites = citedIds(marked);
    return text ? [{ k: 1, n: 1, text, cites, ...withMarks(marked, cites) }] : [];
  };
  // As long a part as a passage of a source in the same script takes (search/parts.ts, partLimit).
  const limit = partLimit(bare(marked));
  if (!o.byItem && bare(marked).length <= limit) return whole();
  const lines = linesOf(marked, limit);
  const runs =
    (o.byItem ? itemRuns(lines) : undefined) ??
    (bare(marked).length <= limit ? undefined : runsOf(lines, limit, (l) => bare(l).length));
  if (!runs) return whole();
  const parts = runs
    .map((run) => {
      const cites = citedIds(lines.slice(run.from, run.to).join('\n'));
      return { text: asProse(bare(runText(lines, run))), cites, ...withMarks(runText(lines, run), cites) };
    })
    .filter((p) => p.text);
  return parts.map((p, i) => ({ k: i + 1, n: parts.length, ...p }));
}

/** Where a page shows a passage word for word (compile/markup.ts). */
const QUOTE_MARK = /\{\{원문:([a-z0-9_]+)\}\}/g;

/**
 * A page's text with what it shows word for word written in where it stands, each passage followed by its citation:
 * what a reader of the page sees there, and what the page says there. A passage with no text in `texts` keeps its mark.
 *
 * A page shows a passage whole where its words are the point (the wording of a rule, a table best read as the source
 * sets it) and where its writer left most of it out. Indexed without it, a page's section about a market's shares held
 * five of the nine rows its writer had typed and none of the chart it showed whole above them, and whoever read the
 * section from the search answered from the five. Of the Korean set's 650 pages, 391 show 1,411 passages so. Pure.
 */
export function withQuotesShown(body: string, texts: ReadonlyMap<string, string>): string {
  const lines = body.split('\n');
  // A passage named on a line of its own above it (compile/write/build.ts) begins with that name itself: said once.
  const named = (line: string, i: number) => {
    const label = /^\*\*([^*\n]+)\*\*\s*$/.exec(line)?.[1];
    if (!label) return false;
    const id = /^\{\{원문:([a-z0-9_]+)\}\}\s*$/.exec(lines.slice(i + 1).find((l) => l.trim()) ?? '')?.[1];
    const first = (id && texts.get(id)?.trim().split('\n')[0]) || '';
    return !!first && normName(first) === normName(label);
  };
  const kept = lines.filter((line, i) => !named(line, i));
  return (kept.length === lines.length ? body : kept.join('\n').replace(/\n{3,}/g, '\n\n')).replace(
    QUOTE_MARK,
    (mark, id: string) => {
      const text = texts.get(id)?.trim();
      return text ? `${figureForReader(text)}\n[@${id}]` : mark;
    },
  );
}

export async function indexArticle(articleId: string, { refresh = true }: IndexOptions = {}): Promise<void> {
  await indices();
  const [a] = await sql<
    {
      id: string;
      topic_id: string;
      kind: string;
      title: string;
      title_norm: string;
      summary: string;
      status: string;
      required_audiences: string[];
      level: number;
      inlinks: number;
      updated_at: Date;
      body: string | null;
      meta: { aliases?: string[]; questions?: string[]; categories?: string[] } | null;
      document_ids: string[] | null;
      authority: number | null;
      topic_name: string;
      doc_title: string | null;
      page_kind: string | null;
    }[]
  >`
    select a.id, a.topic_id, t.kind, t.page_kind, a.title, a.title_norm, a.summary, a.status, a.required_audiences, a.level, a.inlinks, a.updated_at,
           r.body, r.meta, r.evidence_document_ids as document_ids, t.name as topic_name,
           (select d.title from documents d where d.id = t.document_id) as doc_title,
           (select max(d.authority) from documents d where d.id = any(r.evidence_document_ids)) as authority
    from articles a join topics t on t.id = a.topic_id left join revisions r on r.id = a.current_revision_id
    where a.id = ${articleId}`;
  // The page's sections and the names it completes to, except the entries named.
  const removeOthers = (kept: string[]) =>
    removeWhere([INDEX.passages, INDEX.suggest], {
      bool: {
        should: [{ term: { article_id: articleId } }, { term: { target: articleId } }],
        minimum_should_match: 1,
        must_not: [{ ids: { values: kept } }],
      },
    });
  if (!a?.body || a.status === 'retired') {
    await bulk([{ index: INDEX.pages, id: articleId }]);
    await removeOthers([]);
    if (refresh) await refreshIndices();
    return;
  }
  // Every name the article answers to: the writer's aliases and former titles. The concepts a part
  // of a source covers (compile/write/publish.ts, syncConceptNames) are not its names: the part a
  // concept's passages fall in most may only mention it, and as many parts point at the concept as
  // there are sources that speak of it. They are searched as what the page covers, with no match on
  // the whole name (search/queries.ts), and leave the page named so to the concept's own page.
  const named = await sql<
    { name: string; kind: string }[]
  >`select name, kind from article_names where article_id = ${articleId} and kind <> 'title' order by kind, name`;
  const distinct = (list: string[], taken: Set<string>) =>
    [...new Map(list.map((x) => [normName(x), x])).entries()].filter(([n]) => n && !taken.has(n)).map(([, x]) => x);
  const aliases = distinct(
    [...(a.meta?.aliases ?? []), ...named.filter((n) => n.kind !== 'concept').map((n) => n.name)],
    new Set([a.title_norm]),
  );
  const covers = distinct(
    named.filter((n) => n.kind === 'concept').map((n) => n.name),
    new Set([a.title_norm, ...aliases.map(normName)]),
  );
  // What the page shows word for word is indexed with it, as each passage stands now (withQuotesShown).
  // One entry serves every reader, so it holds nothing of a source that is worked from and not shown (api/kept.ts): the
  // page is found by its own words, and leads to such a source for nobody.
  const kept = new Set(
    (
      await sql<{ id: string }[]>`
        select s.id from segments s join documents d on d.id = s.document_id
        where s.id = any(${citedIds(`${a.summary}\n${a.body}`)}) and d.audience_id <> readers_of(d.audience_id)`
    ).map((r) => r.id),
  );
  a.body = withoutUnshown(a.body, { passages: kept });
  a.summary = withoutUnshown(a.summary, { passages: kept });
  const quoted = [...new Set([...a.body.matchAll(QUOTE_MARK)].map((m) => m[1]!))];
  const shown = new Map(
    (quoted.length
      ? await sql<
          { id: string; text: string }[]
        >`select c.id, s.text from unnest(${quoted}::text[]) as c(id) join segments s on s.id = passage_now(c.id)`
      : []
    ).map((r) => [r.id, r.text]),
  );
  const body = withQuotesShown(a.body, shown);
  const sections = splitSections(body);
  const guard = {
    required_audiences: a.required_audiences,
    required_count: a.required_audiences.length,
    level: a.level,
  };
  // What the page can be narrowed by: those of every document it was written from.
  const [from] = await sql<{ collection_ids: string[] | null; doc_types: string[] | null; issuers: string[] | null }[]>`
    select array_agg(distinct d.collection_id) as collection_ids, array_agg(distinct d.doc_type) as doc_types,
           array_agg(distinct d.issuer) filter (where d.issuer is not null and d.issuer <> '') as issuers
    from documents d where d.id = any(${a.document_ids ?? []}) and d.audience_id = readers_of(d.audience_id)`;
  const asOf = await asOfArticle(a.id);
  const narrowing = facetsOf({
    collection_ids: from?.collection_ids ?? [],
    doc_types: from?.doc_types ?? [],
    issuers: from?.issuers ?? [],
    as_of: asOf,
  });
  const updated = a.updated_at.toISOString();
  const ops: BulkOp[] = [
    {
      index: INDEX.pages,
      id: a.id,
      doc: {
        article_id: a.id,
        topic_id: a.topic_id,
        kind: a.kind,
        ...(a.page_kind ? { page_kind: a.page_kind } : {}),
        title: a.title,
        title_exact: a.title_norm,
        aliases,
        aliases_exact: aliases.map(normName),
        ...(covers.length ? { covers } : {}),
        questions: a.meta?.questions ?? [],
        headings: sections.map((s) => s.heading).filter(Boolean),
        lead: a.summary,
        body: plainText(body),
        categories: a.meta?.categories ?? [],
        document_ids: a.document_ids ?? [],
        authority: a.authority ?? 50,
        inlinks: a.inlinks,
        updated_at: updated,
        ...narrowing,
        ...guard,
      },
    },
  ];
  // A long section is an entry for each of its parts, like a long passage of a source (search/parts.ts).
  // A page of amendments is a list of changes: each is found and given on its own.
  const entries = sections.flatMap((s, i) =>
    entriesOf(`sec:${a.id}:${i}`, plainParts(s.text, { byItem: a.kind === 'changes' })).map((e) => ({ s, ...e })),
  );
  // Who issued what each section cites. A section of a page across sources is narrowed by, embedded and judged under
  // the issuers of the passages it rests on, not those of every source of its page: a section that says what one paper
  // reported is that paper's, and a search narrowed to another paper (search/queries.ts, namedFilters) leaves it out.
  const cited = [...new Set(entries.flatMap((e) => e.piece.cites))];
  const issuerOf = new Map(
    (cited.length
      ? await sql<
          { id: string; issuer: string | null }[]
        >`select s.id, d.issuer from segments s join documents d on d.id = s.document_id where s.id = any(${cited})`
      : []
    ).map((r) => [r.id, r.issuer?.trim() ?? '']),
  );
  const issuersOf = (cites: string[]): string[] => {
    const own = [...new Set(cites.map((c) => issuerOf.get(c) ?? '').filter(Boolean))];
    return own.length ? own : (from?.issuers ?? []);
  };
  const {
    issuers: _pageIssuers,
    issuer_keys: _pageIssuerKeys,
    ...pageFacets
  } = narrowing as { issuers?: unknown; issuer_keys?: unknown };
  const vectors = await vectorsFor(
    entries.map((e) => contextual(sourceLine(issuersOf(e.piece.cites), asOf), a.title, [], e.s.heading, e.piece.text)),
    { partly: true },
  );
  entries.forEach(({ s, id, part, piece: { text, cites, marked } }, i) => {
    ops.push({
      index: INDEX.passages,
      id,
      doc: {
        type: 'section',
        parent: a.id,
        article_id: a.id,
        anchor: s.anchor,
        title: a.title,
        heading: s.heading,
        text,
        ...valuesOf(s.heading, text),
        ...(part ? { part } : {}),
        ...(cites.length ? { cites } : {}),
        ...(marked ? { marked } : {}),
        kind: a.kind,
        ...(a.page_kind ? { page_kind: a.page_kind } : {}),
        authority: a.authority ?? 50,
        updated_at: updated,
        ...pageFacets,
        ...facetsOf({ collection_ids: [], doc_types: [], issuers: issuersOf(cites), as_of: null }),
        ...guard,
        ...(vectors[i] ? { embedding: vectors[i] } : {}),
      },
    });
  });
  // A section of a source (or its amendments) is offered by its own name, with the source it is
  // in beside it. Its full title joins the two with "/", but source titles contain "/" too
  // ("IT/반도체", "2026/03/11"), so the two parts are read from where they are kept, never cut
  // out of the title. The full title stays a name it is found by.
  const part = a.kind === 'section' || a.kind === 'changes';
  const names = [
    { name: a.title, display: part ? a.topic_name : a.title, kind: 'title' },
    ...aliases.map((name) => ({ name, display: name, kind: 'alias' })),
  ];
  const context = part ? (a.doc_title ?? undefined) : undefined;
  const seen = new Set<string>();
  for (const n of names) {
    const norm = normName(n.name);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    ops.push({
      index: INDEX.suggest,
      id: `sug:${a.id}:${norm}`,
      doc: {
        text: n.name,
        display: n.display,
        target: a.id,
        kind: n.kind,
        article_kind: a.kind,
        ...(context ? { context } : {}),
        key_syll: syllableKey(n.name),
        key_jamo: jamoKey(n.name),
        key_chosung: chosungKey(n.name),
        weight: (n.kind === 'title' ? 1 : 0.8) * (1 + Math.log2(a.inlinks + 2) / 4),
        ...guard,
      },
    });
  }
  await bulk(ops);
  await removeOthers(ops.filter((op) => op.index !== INDEX.pages).map((op) => op.id));
  if (refresh) await refreshIndices();
}
