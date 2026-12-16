/**
 * Whether the wiki understood a document as a whole (compile/memo.ts, compile/context.ts,
 * compile/plan.ts), checked on two made-up documents (test/fixtures/understanding):
 *
 *   - a long guideline whose late rule rests on a definition at the front and on an annex table
 *     at the end: the memo must find that, the page holding the rule must be given those passages
 *     (as its own or from elsewhere in the document), and should cite them;
 *   - a short analyst report whose headline forecast rests on a table near its end: its overview
 *     must cite the table, its disclaimer and contact block must not become pages, and it must
 *     not be cut into more pages than it has subjects.
 *
 * The checks read the database and nothing else. Which passage is which comes from expect.json,
 * by a piece of each passage's text. They run wherever the fixtures were read in: in a database
 * of their own (`cli eval understanding`), in the end-to-end test with the stub model, or in the
 * evaluation suite, which reports them skipped when the fixtures are not there.
 */
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { sql } from '../db.ts';
import { type CheckResult, type Evidence, fromEvidence, type JudgeItem, result } from './suite/types.ts';

export const UNDERSTANDING_DIR = resolve(import.meta.dirname, '../../test/fixtures/understanding');

interface FileExpect {
  what: string;
  dependent?: string;
  relies_on?: Array<{ passage: string; what: string }>;
  claim?: string;
  support?: string;
  boilerplate?: string[];
  max_sections?: number;
}

export interface UnderstandingExpect {
  files: Record<string, FileExpect>;
}

export async function loadUnderstandingExpect(dir = UNDERSTANDING_DIR): Promise<UnderstandingExpect> {
  return JSON.parse(await readFile(join(dir, 'expect.json'), 'utf8')) as UnderstandingExpect;
}

interface Doc {
  id: string;
  versionId: string;
}

async function documentOf(filename: string): Promise<Doc | undefined> {
  const [d] = await sql<{ id: string; version_id: string }[]>`
    select d.id, d.current_version_id as version_id from document_versions v join documents d on d.id = v.document_id
    where v.filename = ${filename} and d.current_version_id is not null order by v.created_at desc limit 1`;
  return d ? { id: d.id, versionId: d.version_id } : undefined;
}

interface Passage {
  id: string;
  label: string;
}

/** The first passage of the version whose text holds this piece. */
async function passage(versionId: string, piece: string): Promise<Passage | undefined> {
  const [p] = await sql<Passage[]>`
    select vs.segment_id as id, vs.label from version_segments vs join segments s on s.id = vs.segment_id
    where vs.version_id = ${versionId} and strpos(s.text, ${piece}) > 0 order by vs.ordinal limit 1`;
  return p;
}

/** The section topics whose own passages (not those given from elsewhere) include this one. */
/** The pages of a document that hold a passage: its section pages, or its overview when no section is made of it (compile/page-rule.ts). */
async function pagesHolding(documentId: string, segmentId: string): Promise<Array<{ id: string; name: string }>> {
  return sql<{ id: string; name: string }[]>`
    select distinct t.id, t.name from topics t join topic_evidence te on te.topic_id = t.id
    where t.kind in ('section', 'doc') and t.status = 'active' and t.document_id = ${documentId} and te.segment_id = ${segmentId} and te.origin <> 'context'`;
}

/** The current text of a topic's pages, and the passages each cites. */
async function pagesOf(
  topicId: string,
): Promise<Array<{ title: string; body: string; summary: string; cites: string[] }>> {
  return sql<{ title: string; body: string; summary: string; cites: string[] }[]>`
    select a.title, r.body, r.summary, coalesce((select array_agg(c.segment_id) from citations c where c.revision_id = r.id), '{}') as cites
    from articles a join revisions r on r.id = a.current_revision_id
    where a.topic_id = ${topicId} and a.status <> 'retired'`;
}

const linesCiting = (
  page: { title: string; body: string; summary: string },
  segmentId: string,
  source: Passage,
): JudgeItem[] =>
  [page.summary, ...page.body.split('\n')]
    .filter((l) => l.includes(`[@${segmentId}]`))
    .map((line) => ({
      page: page.title,
      line,
      source: segmentId,
      sourceLabel: source.label,
      note: 'a line citing a passage the page relies on elsewhere in its document',
    }));

async function checkDependent(file: string, e: FileExpect, doc: Doc): Promise<CheckResult[]> {
  const dependent = e.dependent ? await passage(doc.versionId, e.dependent) : undefined;
  const relied = await Promise.all(
    (e.relies_on ?? []).map(async (r) => ({ ...r, found: await passage(doc.versionId, r.passage) })),
  );
  const missing = [...(dependent ? [] : [e.dependent ?? '']), ...relied.filter((r) => !r.found).map((r) => r.passage)];
  if (!dependent || missing.length) {
    return [
      result({
        area: 'understanding',
        id: 'understanding.fixture',
        title: `${file}: passages of the fixture found`,
        status: 'fail',
        summary: `not found: ${missing.join(', ')}`,
        meaning: 'deterministic',
      }),
    ];
  }

  // 1. The memo of the version says the late passage relies on the others.
  const [memo] = await sql<
    { status: string; memo: { depends?: Array<{ segment: string; on: string; kind: string }> } | null }[]
  >`
    select status, memo from document_memos where version_id = ${doc.versionId}`;
  const depends = memo?.memo?.depends ?? [];
  const found: Evidence[] = relied.map((r) => {
    const d = depends.find((x) => x.segment === dependent.id && x.on === r.found!.id);
    return {
      label: `${dependent.label} → ${r.found!.label}`,
      detail: d ? `${d.kind}` : `not in the memo (${depends.length} reliances found in all)`,
      ok: !!d,
    };
  });
  const memoCheck = memo
    ? fromEvidence(
        {
          area: 'understanding',
          id: 'understanding.memo_finds_reliance',
          title: `${file}: the memo finds what the late rule relies on`,
          meaning: 'model',
        },
        [{ label: 'memo', detail: memo.status }, ...found],
      )
    : result({
        area: 'understanding',
        id: 'understanding.memo_finds_reliance',
        title: `${file}: the memo finds what the late rule relies on`,
        status: 'fail',
        summary: 'the version has no memo',
        meaning: 'model',
      });

  // 2. The pages holding the late passage are given what it relies on.
  const holders = await pagesHolding(doc.id, dependent.id);
  const given: Evidence[] = [];
  const judge: JudgeItem[] = [];
  let cited = 0;
  let owed = 0;
  for (const t of holders) {
    const ev = new Map(
      (
        await sql<
          { segment_id: string; origin: string }[]
        >`select segment_id, origin from topic_evidence where topic_id = ${t.id}`
      ).map((x) => [x.segment_id, x.origin]),
    );
    for (const r of relied) {
      const origin = ev.get(r.found!.id);
      given.push({
        label: `${t.name} ← ${r.found!.label}`,
        detail: origin
          ? origin === 'context'
            ? 'given from elsewhere in the document'
            : 'one of its own passages'
          : 'not given',
        ok: !!origin,
      });
    }
    for (const page of await pagesOf(t.id)) {
      for (const r of relied) {
        owed++;
        if (page.cites.includes(r.found!.id)) cited++;
        judge.push(...linesCiting(page, r.found!.id, r.found!));
      }
    }
  }
  const givenCheck = holders.length
    ? fromEvidence(
        {
          area: 'understanding',
          id: 'understanding.context_given',
          title: `${file}: the page of the late rule is given what it relies on`,
          meaning: 'deterministic',
        },
        given,
      )
    : result({
        area: 'understanding',
        id: 'understanding.context_given',
        title: `${file}: the page of the late rule is given what it relies on`,
        status: 'fail',
        summary: `no page holds ${dependent.label}`,
        meaning: 'deterministic',
      });

  // 3. And cites it.
  const citedCheck = result({
    area: 'understanding',
    id: 'understanding.context_cited',
    title: `${file}: the page of the late rule cites what it relies on`,
    status: owed === 0 ? 'skipped' : cited > 0 ? 'pass' : 'fail',
    summary: owed === 0 ? 'no page written' : `${cited} of ${owed} cited`,
    evidence: [{ label: 'cited', detail: `${cited}/${owed}` }],
    judge,
    meaning: 'model',
  });
  return [memoCheck, givenCheck, citedCheck];
}

async function checkReport(file: string, e: FileExpect, doc: Doc): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  const support = e.support ? await passage(doc.versionId, e.support) : undefined;
  const [overview] = await sql<
    { id: string }[]
  >`select id from topics where kind = 'doc' and document_id = ${doc.id} and status = 'active'`;
  const pages = overview ? await pagesOf(overview.id) : [];
  if (e.support) {
    const title = `${file}: the overview cites the table its headline rests on`;
    if (!support)
      out.push(
        result({
          area: 'understanding',
          id: 'understanding.overview_support',
          title,
          status: 'fail',
          summary: `no passage holds "${e.support}"`,
          meaning: 'model',
        }),
      );
    else if (pages.length === 0)
      out.push(
        result({
          area: 'understanding',
          id: 'understanding.overview_support',
          title,
          status: 'skipped',
          summary: 'no overview written',
          meaning: 'model',
        }),
      );
    else {
      out.push({
        ...fromEvidence(
          { area: 'understanding', id: 'understanding.overview_support', title, meaning: 'model' },
          pages.map((p) => ({
            label: p.title,
            detail: p.cites.includes(support.id) ? `cites ${support.label}` : `does not cite ${support.label}`,
            ok: p.cites.includes(support.id),
          })),
        ),
        judge: pages.flatMap((p) => linesCiting(p, support.id, support)),
      });
    }
  }

  const sections = await sql<{ id: string; name: string; own: string[]; written: boolean }[]>`
    select t.id, t.name, array_agg(te.segment_id) filter (where te.origin <> 'context') as own,
           exists (select 1 from articles a where a.topic_id = t.id and a.status <> 'retired' and a.current_revision_id is not null) as written
    from topics t join topic_evidence te on te.topic_id = t.id
    where t.kind = 'section' and t.status = 'active' and t.document_id = ${doc.id} group by t.id, t.name`;
  if (e.boilerplate?.length) {
    const marks = (await Promise.all(e.boilerplate.map((b) => passage(doc.versionId, b)))).filter(
      (p): p is Passage => !!p,
    );
    const plate = new Set(marks.map((p) => p.id));
    out.push(
      fromEvidence(
        {
          area: 'understanding',
          id: 'understanding.no_boilerplate_pages',
          title: `${file}: no page of its own for a disclaimer or a contact block`,
          meaning: 'model',
        },
        [
          { label: 'boilerplate passages', detail: marks.map((p) => p.label).join(', ') || 'none found' },
          ...sections.map((s) => ({
            label: s.name,
            detail: (s.own ?? []).every((id) => plate.has(id))
              ? 'rests on boilerplate alone'
              : 'has content of its own',
            ok: !(s.own ?? []).every((id) => plate.has(id)),
          })),
          ...(sections.length ? [] : [{ label: 'section pages', detail: 'none', ok: true }]),
        ],
      ),
    );
  }
  if (e.max_sections !== undefined) {
    out.push(
      result({
        area: 'understanding',
        id: 'understanding.page_count',
        title: `${file}: not cut into more pages than it has subjects (at most ${e.max_sections})`,
        status: sections.length <= e.max_sections ? 'pass' : 'fail',
        summary: `${sections.length} section page(s)`,
        evidence: sections.map((s) => ({
          label: s.name,
          detail: `${(s.own ?? []).length} passage(s)${s.written ? '' : ', not written'}`,
        })),
        meaning: 'model',
      }),
    );
  }
  return out;
}

/** Every check, for the fixtures found in the database; skipped for those not read in. */
export async function checkUnderstanding(expect?: UnderstandingExpect): Promise<CheckResult[]> {
  const e = expect ?? (await loadUnderstandingExpect());
  const out: CheckResult[] = [];
  for (const [file, f] of Object.entries(e.files)) {
    const doc = await documentOf(file);
    if (!doc) {
      out.push(
        result({
          area: 'understanding',
          id: `understanding.${file}`,
          title: `${file}: ${f.what}`,
          status: 'skipped',
          summary: 'not read into this database (cli eval understanding reads it)',
          meaning: 'deterministic',
        }),
      );
      continue;
    }
    if (f.dependent) out.push(...(await checkDependent(file, f, doc)));
    if (f.support || f.boilerplate || f.max_sections !== undefined) out.push(...(await checkReport(file, f, doc)));
  }
  return out;
}
