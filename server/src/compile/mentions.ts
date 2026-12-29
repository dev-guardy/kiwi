import { SHOWN } from '../auth/acl.ts';
import { sql } from '../db.ts';
import { OF_ANY_SPACE, ofSpace } from '../search/acl-filter.ts';
import { os } from '../search/os.ts';
import { INDEX } from '../search/schema.ts';
import { MORE_REASONS_KEPT } from '../tasks/schedule.ts';
import { normName } from '../util/text.ts';
import { admitMentions, type Mention } from './mention-gate.ts';

/**
 * Finding where a concept is talked about outside the documents that define it.
 *
 * The planner proposes a concept only from the document it is reading. A wiki
 * article about "특별휴가" should also know that the allowance regulation mentions
 * it. Two scans keep that knowledge current, one in each direction:
 *   - a new document is scanned for the names of every existing concept;
 *   - a new concept is searched for in every existing document.
 * A hit is added as evidence with origin 'retrieval' and marks the concept dirty,
 * which is what makes an article change when an unrelated-looking file arrives.
 *
 * Matching is literal and anchored at a word start; the writer decides what a
 * passing mention is worth. Both scans see everything regardless of permissions:
 * what a reader gets is decided later, per variant, from the evidence they may read.
 */

const MIN_NAME = 3;
/** An alias is often a short form that is only unambiguous inside its own document. */
const MIN_ALIAS = 5;
const PER_DOCUMENT = 2;

/** A name to look for: its normal form, and whether it must be written in capitals where it occurs. */
export interface Needle {
  norm: string;
  /** "DOCK" the programme is not "dock" the noun; an acronym only counts when the text writes it as one. */
  acronym: boolean;
}

const ACRONYM = /^(?=(?:.*[A-Z]){2})[A-Z0-9][A-Z0-9&.-]*$/;
const LATIN_ONLY = /^[a-z0-9]+$/;
const isLatin = (ch: string | undefined) => !!ch && ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9'));

export const needle = (name: string, norm = normName(name)): Needle => ({
  norm,
  acronym: norm.length <= 8 && ACRONYM.test(name.trim()),
});

interface Reduced {
  norm: string;
  /** 1 where a word begins. */
  starts: Uint8Array;
  /** 1 where the source character was a capital letter. */
  caps: Uint8Array;
}

/** Text reduced the way names are, remembering which characters began a word and which were capitals. */
function reduce(text: string): Reduced {
  const chars: string[] = [];
  const starts: number[] = [];
  const caps: number[] = [];
  let boundary = true;
  for (const ch of text) {
    const n = normName(ch);
    if (!n) {
      boundary = true;
      continue;
    }
    const cap = ch !== ch.toLowerCase() ? 1 : 0;
    for (let i = 0; i < n.length; i++) {
      chars.push(n[i]!);
      starts.push(boundary && i === 0 ? 1 : 0);
      caps.push(cap);
    }
    boundary = false;
  }
  return { norm: chars.join(''), starts: Uint8Array.from(starts), caps: Uint8Array.from(caps) };
}

/**
 * Whether the name stands at position `at` as a word of its own.
 *
 * Every name must begin a word. A Korean name may run on into a particle
 * ("특별휴가를"), so its end is free; a name in Latin letters or digits must
 * also end there, or "DOCK" would be found in "docker" and "4840" in "48400".
 */
function standsAt(text: Reduced, at: number, name: Needle): boolean {
  if (!text.starts[at] || !text.norm.startsWith(name.norm, at)) return false;
  const end = at + name.norm.length;
  if (LATIN_ONLY.test(name.norm) && end < text.norm.length && !text.starts[end] && isLatin(text.norm[end]))
    return false;
  if (name.acronym)
    for (let i = at; i < end; i++) if (!text.caps[i] && !(text.norm[i]! >= '0' && text.norm[i]! <= '9')) return false;
  return true;
}

/** Number of times a name occurs in the text as a word of its own. */
export function countMentions(text: string, name: Needle | string): number {
  const want = typeof name === 'string' ? { norm: name, acronym: false } : name;
  const reduced = reduce(text);
  let n = 0;
  for (let at = reduced.norm.indexOf(want.norm); at !== -1; at = reduced.norm.indexOf(want.norm, at + 1)) {
    if (!standsAt(reduced, at, want)) continue;
    n++;
    at += want.norm.length - 1;
  }
  return n;
}

const strong = (nameNorm: string, hits: number) => hits >= 2 || nameNorm.length >= 6;

async function attach(topicId: string, documentId: string, segmentIds: string[]): Promise<number> {
  if (segmentIds.length === 0) return 0;
  // Asked of the database at the moment of writing: the caller may be going by names it read a while ago.
  const ins = await sql`
    insert into topic_evidence (topic_id, segment_id, document_id, origin)
    select ${topicId}, s.id, ${documentId}, 'retrieval' from unnest(${segmentIds}::text[]) as s(id)
    where exists (select 1 from topics t where t.id = ${topicId} and t.kind = 'concept' and t.status = 'active')
    on conflict do nothing returning segment_id`;
  if (ins.length) {
    await sql`
      update topics set dirty = true, updated_at = now(),
        dirty_reasons = case when jsonb_array_length(dirty_reasons) < ${MORE_REASONS_KEPT} then dirty_reasons || ${sql.json([{ type: 'mention', document_id: documentId, count: ins.length }] as never)} else dirty_reasons end
      where id = ${topicId}`;
  }
  return ins.length;
}

/** A concept's name as the scan looks for it. */
type ConceptName = Needle & { topic_id: string; space_id: string | null };

/**
 * The names of every concept, as one worker keeps them between documents.
 *
 * A document is scanned for all of them, and reading a hundred thousand names from the
 * database for each of ten thousand documents is most of what an import would ask of it.
 * They are read whole once, and after that only the names added since (topic_names.added_at):
 * a concept created a second ago is found in the next document scanned, as before.
 *
 * `byNorm` answers "is the text from here on a name", one lookup per length a name starting
 * with these two characters can have, instead of comparing the text with each such name.
 */
interface NameIndex {
  byNorm: Map<string, ConceptName[]>;
  /** First two characters → the lengths of the names that begin with them, longest first. */
  lengths: Map<string, number[]>;
  seen: Set<string>;
  /** Database time of the newest read, and local time of the whole one. */
  readAt: Date;
  wholeAt: number;
}

/**
 * A name read after the moment of the last look may have been written by a transaction that
 * began before it; names are asked for again from this far back. Writing a page's names takes
 * well under a second.
 */
const NAMES_OVERLAP_MS = 60_000;
/**
 * The whole list is read again this often. Names that were taken away (a concept retired or
 * merged, an alias dropped) leave the memory only then; until then `attach` refuses evidence
 * for a concept that is no longer one, so the cost of a stale name is a wasted comparison.
 */
const NAMES_WHOLE_MS = 10 * 60_000;

interface NameRow {
  topic_id: string;
  space_id: string | null;
  name: string;
  norm: string;
}

let names: NameIndex | undefined;
let loading: Promise<NameIndex> | undefined;

function addNames(index: NameIndex, rows: NameRow[]): void {
  const grown = new Set<string>();
  for (const r of rows) {
    const key = `${r.topic_id}\n${r.norm}`;
    if (index.seen.has(key)) continue;
    index.seen.add(key);
    const list = index.byNorm.get(r.norm);
    const entry = { topic_id: r.topic_id, space_id: r.space_id, ...needle(r.name, r.norm) };
    if (list) list.push(entry);
    else index.byNorm.set(r.norm, [entry]);
    const head = r.norm.slice(0, 2);
    const lengths = index.lengths.get(head);
    if (!lengths) index.lengths.set(head, [r.norm.length]);
    else if (!lengths.includes(r.norm.length)) {
      lengths.push(r.norm.length);
      grown.add(head);
    }
  }
  for (const head of grown) index.lengths.get(head)!.sort((a, b) => b - a);
}

async function readNames(since: Date | null): Promise<{ rows: NameRow[]; at: Date }> {
  const [clock] = await sql<{ at: Date }[]>`select now() as at`;
  const rows = await sql<NameRow[]>`
    select distinct tn.topic_id, t.space_id, tn.name, tn.norm from topic_names tn join topics t on t.id = tn.topic_id
    where t.kind = 'concept' and t.status = 'active'
      and ((tn.norm = t.name_norm and length(tn.norm) >= ${MIN_NAME}) or length(tn.norm) >= ${MIN_ALIAS})
      ${since ? sql`and tn.added_at > ${since}` : sql``}`;
  return { rows, at: clock!.at };
}

/** The names of all concepts, current to this moment. */
async function conceptNames(): Promise<NameIndex> {
  if (loading) return loading;
  loading = (async () => {
    if (!names || Date.now() - names.wholeAt > NAMES_WHOLE_MS) {
      const { rows, at } = await readNames(null);
      const fresh: NameIndex = {
        byNorm: new Map(),
        lengths: new Map(),
        seen: new Set(),
        readAt: at,
        wholeAt: Date.now(),
      };
      addNames(fresh, rows);
      names = fresh;
    } else {
      const { rows, at } = await readNames(new Date(names.readAt.getTime() - NAMES_OVERLAP_MS));
      addNames(names, rows);
      names.readAt = at;
    }
    return names;
  })().finally(() => {
    loading = undefined;
  });
  return loading;
}

/** Forget the names kept in memory. For tests, and for a process that knows it changed them wholesale. */
export function forgetConceptNames(): void {
  names = undefined;
}

/** Scan one document's current segments for the names of concepts defined elsewhere. */
export async function scanDocumentForConcepts(documentId: string): Promise<string[]> {
  const index = await conceptNames();
  if (index.byNorm.size === 0) return [];
  // A concept that already draws on this document is not looked for in it again.
  const has = new Set(
    (
      await sql<{ topic_id: string }[]>`select distinct topic_id from topic_evidence where document_id = ${documentId}`
    ).map((r) => r.topic_id),
  );
  const segs = await sql<{ id: string; text: string }[]>`
    select s.id, s.text from documents d join version_segments vs on vs.version_id = d.current_version_id
    join segments s on s.id = vs.segment_id where d.id = ${documentId} and s.material`;
  // Concepts of the same wiki, or the same space, as the document.
  const [home] = await sql<{ space_id: string | null }[]>`select space_id from documents where id = ${documentId}`;
  const space = home?.space_id ?? null;
  // topic → segment → hits, counted with the longest name that matched.
  const hits = new Map<string, { norm: string; perSegment: Map<string, number> }>();
  for (const s of segs) {
    const text = reduce(s.text);
    for (let i = 0; i + 1 < text.norm.length; i++) {
      if (!text.starts[i]) continue;
      const lengths = index.lengths.get(text.norm.slice(i, i + 2));
      if (!lengths) continue;
      for (const length of lengths) {
        const found = index.byNorm.get(text.norm.slice(i, i + length));
        if (!found) continue;
        for (const n of found) {
          if (n.space_id !== space || has.has(n.topic_id) || !standsAt(text, i, n)) continue;
          const h = hits.get(n.topic_id) ?? { norm: n.norm, perSegment: new Map<string, number>() };
          if (n.norm.length > h.norm.length) h.norm = n.norm;
          h.perSegment.set(s.id, (h.perSegment.get(s.id) ?? 0) + 1);
          hits.set(n.topic_id, h);
        }
      }
    }
  }
  const found: Mention[] = [];
  for (const [topicId, h] of hits) {
    const total = [...h.perSegment.values()].reduce((a, b) => a + b, 0);
    if (!strong(h.norm, total)) continue;
    found.push({
      topicId,
      documentId,
      segmentIds: [...h.perSegment]
        .sort((a, b) => b[1] - a[1])
        .slice(0, PER_DOCUMENT)
        .map(([id]) => id),
    });
  }
  // A name found is not a subject shared: a mention becomes evidence only when it is about the concept (compile/mention-gate.ts).
  const admitted = await admitMentions(found);
  const touched: string[] = [];
  for (const m of found) {
    const ids = admitted.get(`${m.topicId}\n${documentId}`);
    if (ids && (await attach(m.topicId, documentId, ids))) touched.push(m.topicId);
  }
  return touched;
}

/** Search every indexed document for mentions of one concept. Returns how many segments were added. */
export async function findMentionsOfConcept(topicId: string, maxDocuments = 8): Promise<number> {
  const names = (
    await sql<{ name: string; norm: string; canonical: boolean }[]>`
      select distinct tn.name, tn.norm, tn.norm = t.name_norm as canonical from topic_names tn join topics t on t.id = tn.topic_id where tn.topic_id = ${topicId}`
  )
    .filter((n) => n.norm.length >= (n.canonical ? MIN_NAME : MIN_ALIAS))
    .map((n) => ({ name: n.name, ...needle(n.name, n.norm) }));
  if (names.length === 0) return 0;
  const have = (
    await sql<{ document_id: string }[]>`select distinct document_id from topic_evidence where topic_id = ${topicId}`
  ).map((r) => r.document_id);
  const [home] = await sql<{ space_id: string | null }[]>`select space_id from topics where id = ${topicId}`;
  const space = home?.space_id ?? null;
  let res: { hits: { hits: Array<{ _source: { segment_id: string; document_id: string; text: string } }> } };
  try {
    res = await os('POST', `/${INDEX.passages}/_search`, {
      size: 60,
      _source: ['segment_id', 'document_id', 'text'],
      query: {
        bool: {
          filter: [{ term: { type: 'segment' } }, ...(space ? [ofSpace(space)] : [])],
          must_not: [...(have.length ? [{ terms: { document_id: have } }] : []), ...(space ? [] : [OF_ANY_SPACE])],
          should: names.slice(0, 8).map((n) => ({ match_phrase: { text: n.name } })),
          minimum_should_match: 1,
        },
      },
    });
  } catch {
    return 0; // the index may not exist yet; the next rebuild of this concept tries again
  }
  const perDoc = new Map<string, Array<{ id: string; hits: number; norm: string }>>();
  for (const h of res.hits.hits) {
    const src = h._source;
    let best = { hits: 0, norm: '' };
    for (const n of names) {
      const c = countMentions(src.text, n);
      if (c > best.hits || (c === best.hits && c > 0 && n.norm.length > best.norm.length))
        best = { hits: c, norm: n.norm };
    }
    if (best.hits === 0) continue;
    const list = perDoc.get(src.document_id) ?? [];
    // A long passage is indexed by its parts (search/parts.ts): the mentions of its parts are its own.
    const same = list.find((x) => x.id === src.segment_id);
    if (same)
      Object.assign(same, {
        hits: same.hits + best.hits,
        norm: best.norm.length > same.norm.length ? best.norm : same.norm,
      });
    else list.push({ id: src.segment_id, ...best });
    perDoc.set(src.document_id, list);
  }
  // Twice as many documents as are taken are looked at: some of them will not be about the concept.
  const found: Mention[] = [];
  for (const [documentId, list] of perDoc) {
    if (found.length >= maxDocuments * 2) break;
    const total = list.reduce((a, b) => a + b.hits, 0);
    const longest = list.reduce((a, b) => (b.norm.length > a.length ? b.norm : a), '');
    if (!strong(longest, total)) continue;
    // Only segments of the document's current version are evidence.
    const ids = list
      .sort((a, b) => b.hits - a.hits)
      .slice(0, PER_DOCUMENT)
      .map((x) => x.id);
    const current = await sql<{ id: string }[]>`
      select s.id from segments s join documents d on d.id = s.document_id
      join version_segments vs on vs.version_id = d.current_version_id and vs.segment_id = s.id
      where s.id = any(${ids}) and d.id = ${documentId} and d.space_id is not distinct from ${space}`;
    if (current.length) found.push({ topicId, documentId, segmentIds: [...new Set(current.map((c) => c.id))] });
  }
  // A name found is not a subject shared: a mention becomes evidence only when it is about the concept (compile/mention-gate.ts).
  const admitted = await admitMentions(found);
  let added = 0;
  let docs = 0;
  for (const m of found) {
    if (docs >= maxDocuments) break;
    const ids = admitted.get(`${topicId}\n${m.documentId}`);
    const n = ids ? await attach(topicId, m.documentId, ids) : 0;
    if (n) docs++;
    added += n;
  }
  return added;
}

/** Documents listed under a concept's page beyond those it was written from. */
export const OTHER_MENTIONS_SHOWN = 50;

/**
 * The documents that speak of a concept and are not among those its page was written from:
 * the ones that arrived since, and on a concept many documents mention, the ones beyond the
 * number a page is written from. Read when the page is shown, so a new mention is on the page
 * the moment it is found, without a model having been called. Only documents this reader may
 * read, the ones with most to say first; `total` counts them all.
 */
export async function otherMentions(
  topicId: string,
  writtenFrom: string[],
  viewer: { audiences: string[]; clearance: number },
  limit = OTHER_MENTIONS_SHOWN,
): Promise<{ documents: Array<{ id: string; title: string; passages: number }>; total: number }> {
  const rows = await sql<{ id: string; title: string; passages: number; total: number }[]>`
    select d.id, d.title, m.passages, count(*) over ()::int as total
    from (
      select te.document_id, count(*)::int as passages from topic_evidence te
      where te.topic_id = ${topicId} and te.document_id <> all(${writtenFrom})
      group by te.document_id
    ) m join documents d on d.id = m.document_id
    where d.audience_id = any(${viewer.audiences}) and d.level <= ${viewer.clearance} and ${SHOWN}
    order by m.passages desc, d.title, d.id limit ${limit}`;
  return { documents: rows.map(({ id, title, passages }) => ({ id, title, passages })), total: rows[0]?.total ?? 0 };
}
