/**
 * Where evaluation queries come from.
 *
 * Two sources, because each misses what the other sees:
 *  - the wiki itself: every page carries the questions it answers and the names it goes
 *    by, written when the page was written. A search for one of them should find that
 *    page. Plentiful and free, but written by the same model that wrote the page, so
 *    they flatter the search: the words match.
 *  - a file written by hand (`cli eval --queries <file>`): what people actually type,
 *    including keys hit wrong, initial consonants, the keyboard left in English, and
 *    things that are not in the corpus and must find nothing.
 *
 * The file has one JSON object per line; lines starting with # are comments:
 *
 *   {"q": "what a person types", "expect": ["title", ...], "kind": "known-item|question|typo|chosung|negative"}
 *
 *   q       the query, exactly as typed
 *   expect  titles of the right answers: a page ("source title/section title" for a section page, the bare name
 *           for a concept page) or a source. Any one of them at a rank counts; a source's title counts both the
 *           source and its overview page. Empty for a negative query.
 *   kind    known-item  looking for a thing by its name or number
 *           question    asking something a page answers, in the asker's own words
 *           typo        a name typed wrong: a wrong key, a dropped syllable, or the keyboard left in English
 *           chosung     initial consonants only
 *           negative    not in the sources: the right result is no result
 *
 * A line whose titles name nothing in the wiki is listed as not run.
 */
import { readFile } from 'node:fs/promises';
import { canSee, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';
import { sha256 } from '../util/ids.ts';
import { normName } from '../util/text.ts';
import { QUERY_KINDS, type QueryKind } from './metrics.ts';

export interface EvalQuery {
  q: string;
  kind: QueryKind;
  source: 'auto' | 'file';
  /** Titles of the right answers, for the report. */
  expect: string[];
  /** Ids of results that count: articles (any variant of the page this viewer may read) and source documents. */
  articles: Set<string>;
  documents: Set<string>;
}

interface Page {
  id: string;
  topic_id: string;
  title: string;
  kind: string;
  document_id: string | null;
  required_audiences: string[];
  level: number;
  questions: unknown;
}

/** Every published page this viewer may read. */
async function visiblePages(viewer: Viewer): Promise<Page[]> {
  const rows = await sql<Page[]>`
    select a.id, a.topic_id, a.title, t.kind, t.document_id, a.required_audiences, a.level, r.meta->'questions' as questions
    from articles a join topics t on t.id = a.topic_id join revisions r on r.id = a.current_revision_id
    where a.status = 'published' and t.status = 'active'
    order by a.id`;
  return rows.filter((p) => canSee(viewer, p));
}

/**
 * A question that only means something on the page it was written for ("이 훈령의 목적은?")
 * is not something anyone types into a search box, and twenty regulations answer it.
 */
const DEICTIC =
  /(^|[\s(])(이|본|해당|동|위)\s?(훈령|예규|지침|규정|내규|지시|규칙|법|영|문서|자료|보고서|교육자료|조항|조|장|절|표|글|계획|제도|사업)/;

/**
 * Queries made from the wiki: questions pages say they answer, and names pages go by.
 * The right answer is the page (any variant of it the viewer may read: search shows the
 * fullest). The same text on several pages has all of them as right answers. The sample
 * is the same for the same corpus and seed.
 */
export async function autoQueries(
  viewer: Viewer,
  count: number,
  seed: string,
): Promise<{ queries: EvalQuery[]; pool: { questions: number; names: number; skipped_deictic: number } }> {
  const pages = await visiblePages(viewer);
  const byTopic = new Map<string, Page[]>();
  for (const p of pages) byTopic.set(p.topic_id, [...(byTopic.get(p.topic_id) ?? []), p]);
  const byId = new Map(pages.map((p) => [p.id, p]));

  const merged = new Map<string, EvalQuery>();
  const add = (q: string, kind: QueryKind, page: Page) => {
    const key = `${kind}|${normName(q)}`;
    let e = merged.get(key);
    if (!e) {
      e = { q, kind, source: 'auto', expect: [], articles: new Set(), documents: new Set() };
      merged.set(key, e);
    }
    for (const variant of byTopic.get(page.topic_id) ?? [page]) e.articles.add(variant.id);
    if (!e.expect.includes(page.title)) e.expect.push(page.title);
  };

  let skipped = 0;
  for (const p of pages) {
    if (!Array.isArray(p.questions)) continue;
    for (const raw of p.questions) {
      const q = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
      if (q.length < 6 || q.length > 200) continue;
      if (DEICTIC.test(q)) skipped++;
      else add(q, 'question', p);
    }
  }
  const names = await sql<
    { article_id: string; name: string }[]
  >`select article_id, name from article_names where kind in ('alias', 'concept') order by article_id, name`;
  for (const n of names) {
    const page = byId.get(n.article_id);
    const q = n.name.replace(/\s+/g, ' ').trim();
    if (page && normName(q).length >= 2 && q.length <= 80) add(q, 'known-item', page);
  }
  // A section is found under the concept it covers ("핀테크" in one report), and the page called
  // by that name is a right answer to it too: a name asked for is first the page of that name.
  const titled = new Map<string, Page[]>();
  for (const p of pages) titled.set(normName(p.title), [...(titled.get(normName(p.title)) ?? []), p]);
  for (const e of [...merged.values()]) {
    if (e.kind !== 'known-item') continue;
    for (const p of titled.get(normName(e.q)) ?? []) add(e.q, 'known-item', p);
  }

  const all = [...merged.values()];
  const sample = (kind: QueryKind, n: number) =>
    all
      .filter((e) => e.kind === kind)
      .map((e) => ({ e, h: sha256(`${seed}|${kind}|${normName(e.q)}`) }))
      .sort((a, b) => (a.h < b.h ? -1 : 1))
      .slice(0, n)
      .map((x) => x.e);
  const questions = all.filter((e) => e.kind === 'question').length;
  const known = all.filter((e) => e.kind === 'known-item').length;
  return {
    queries: [...sample('question', Math.ceil(count * 0.6)), ...sample('known-item', Math.floor(count * 0.4))],
    pool: { questions, names: known, skipped_deictic: skipped },
  };
}

/**
 * Queries from a JSON-lines file: one object per line, `#` or `//` lines are comments.
 * `expect` holds titles of pages or of source documents; a document title also counts its
 * overview page. A query whose right answer this viewer cannot read, or that names a
 * title that does not exist, is returned in `unresolved` and not run.
 */
export async function fileQueries(
  path: string,
  viewer: Viewer,
): Promise<{ queries: EvalQuery[]; unresolved: Array<{ q: string; missing: string[] }> }> {
  const lines = (await readFile(path, 'utf8')).split('\n');
  const parsed: Array<{ q: string; kind: QueryKind; expect: string[] }> = [];
  lines.forEach((line, i) => {
    const t = line.trim();
    if (!t || t.startsWith('#') || t.startsWith('//')) return;
    let row: { q?: unknown; expect?: unknown; kind?: unknown };
    try {
      row = JSON.parse(t) as typeof row;
    } catch {
      throw new Error(`${path}:${i + 1}: not JSON`);
    }
    const kind = row.kind as QueryKind;
    const expect = Array.isArray(row.expect) ? row.expect.filter((x): x is string => typeof x === 'string') : [];
    if (typeof row.q !== 'string' || !row.q.trim() || !QUERY_KINDS.includes(kind))
      throw new Error(`${path}:${i + 1}: needs "q" and a "kind" of ${QUERY_KINDS.join('|')}`);
    if ((kind === 'negative') !== (expect.length === 0))
      throw new Error(
        `${path}:${i + 1}: a negative query expects nothing, every other kind expects at least one title`,
      );
    parsed.push({ q: row.q.trim(), kind, expect });
  });

  const pages = await visiblePages(viewer);
  const byTopic = new Map<string, Page[]>();
  for (const p of pages) byTopic.set(p.topic_id, [...(byTopic.get(p.topic_id) ?? []), p]);
  const docs = (
    await sql<
      { id: string; title: string; audience_id: string; level: number }[]
    >`select id, title, audience_id, level from documents`
  ).filter((d) => canSee(viewer, { required_audiences: [d.audience_id], level: d.level }));

  const queries: EvalQuery[] = [];
  const unresolved: Array<{ q: string; missing: string[] }> = [];
  for (const row of parsed) {
    const e: EvalQuery = {
      q: row.q,
      kind: row.kind,
      source: 'file',
      expect: row.expect,
      articles: new Set(),
      documents: new Set(),
    };
    const missing: string[] = [];
    for (const title of row.expect) {
      const norm = normName(title);
      const titled = pages.filter((p) => normName(p.title) === norm);
      const documents = docs.filter((d) => normName(d.title) === norm);
      for (const p of titled) for (const variant of byTopic.get(p.topic_id) ?? [p]) e.articles.add(variant.id);
      for (const d of documents) {
        e.documents.add(d.id);
        for (const p of pages) if (p.kind === 'doc' && p.document_id === d.id) e.articles.add(p.id);
      }
      if (titled.length === 0 && documents.length === 0) missing.push(title);
    }
    // One expected title that exists is enough to run the query; none is a line that has rotted.
    if (row.kind !== 'negative' && e.articles.size + e.documents.size === 0) unresolved.push({ q: row.q, missing });
    else queries.push(e);
  }
  return { queries, unresolved };
}
