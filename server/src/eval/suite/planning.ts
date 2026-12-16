/**
 * Planning: is a source cut into pages only where a page explains something on its own
 * (compile/page-rule.ts)? Three checks over the demo corpus:
 *
 *   - pages per source: a source short enough for its overview to read whole is not cut into
 *     more than SHORT_SOURCE_PAGES section pages: what one page can introduce is not split up;
 *   - boilerplate pages: no section page rests on boilerplate alone, by the passages
 *     expect.json marks (`boilerplate`) or those the source's memo found to be about the document
 *     itself (memo.aside). Each section page's title is given to people to judge as well;
 *   - decisions recorded: every section page has the planner's recorded decision naming it.
 */

import { overviewHold } from '../../compile/plan.ts';
import { sql } from '../../db.ts';
import { matches } from './expect.ts';
import { type CheckResult, type Evidence, fromEvidence, type JudgeItem, result } from './types.ts';
import type { World } from './world.ts';

const AREA = 'planning';

/** At most this many section pages for a source its overview reads whole. */
export const SHORT_SOURCE_PAGES = 2;

interface SectionRow {
  topic_id: string;
  document_id: string;
  name: string;
  title: string | null;
  own: string[];
  decided: boolean;
}

export async function checkPlanning(w: World): Promise<CheckResult[]> {
  const byDocument = new Map<string, string>();
  for (const f of w.files.values()) if (f.version?.document_id) byDocument.set(f.version.document_id, f.name);
  const documents = [...byDocument.keys()];
  if (documents.length === 0)
    return [
      result({
        area: AREA,
        id: 'planning.pages_per_source',
        title: 'Section pages per source',
        status: 'skipped',
        summary: 'no source was read',
        meaning: 'model',
      }),
    ];

  const sections = await sql<SectionRow[]>`
    select t.id as topic_id, t.document_id, t.name,
           (select a.title from articles a where a.topic_id = t.id and a.status <> 'retired' order by a.created_at limit 1) as title,
           coalesce(array_agg(te.segment_id) filter (where te.origin <> 'context'), '{}') as own,
           exists (select 1 from plan_decisions p where p.topic_id = t.id and p.page) as decided
    from topics t left join topic_evidence te on te.topic_id = t.id
    where t.kind = 'section' and t.status = 'active' and t.document_id = any(${documents})
    group by t.id`;
  const material = new Map(
    (
      await sql<{ document_id: string; tokens: number }[]>`
        select d.id as document_id, coalesce(sum(s.tokens) filter (where s.material), 0)::int as tokens
        from documents d join version_segments vs on vs.version_id = d.current_version_id join segments s on s.id = vs.segment_id
        where d.id = any(${documents}) group by d.id`
    ).map((r) => [r.document_id, r.tokens]),
  );
  const aside = new Set(
    (
      await sql<{ id: string }[]>`
        select distinct jsonb_array_elements_text(i->'segments') as id
        from documents d join document_memos m on m.version_id = d.current_version_id, jsonb_array_elements(coalesce(m.memo->'aside', '[]')) i
        where d.id = any(${documents})`
    ).map((r) => r.id),
  );
  // The passages expect.json marks as boilerplate, by a piece of their text.
  const marked = new Set<string>();
  for (const [documentId, file] of byDocument) {
    const pieces = w.files.get(file)?.expect.boilerplate ?? [];
    const version = w.documents.get(documentId)?.current_version_id;
    if (!pieces.length || !version) continue;
    for (const p of w.placed.get(version) ?? []) {
      const s = w.segments.get(p.segment_id);
      if (s && pieces.some((text) => matches({ text }, s.text))) marked.add(s.id);
    }
  }

  const hold = overviewHold();
  const of = (documentId: string) => sections.filter((s) => s.document_id === documentId);
  const perSource: Evidence[] = documents.map((d) => {
    const n = of(d).length;
    const tokens = material.get(d) ?? 0;
    const short = tokens <= hold;
    return {
      label: byDocument.get(d)!,
      detail: `${n} section page(s), ${tokens} tokens${short ? ', read whole by its overview' : ''}`,
      ok: !short || n <= SHORT_SOURCE_PAGES,
    };
  });
  const pages = fromEvidence(
    {
      area: AREA,
      id: 'planning.pages_per_source',
      title: `Section pages per source (a source its overview reads whole has at most ${SHORT_SOURCE_PAGES})`,
      meaning: 'model',
    },
    [
      {
        label: 'all sources',
        detail: `${sections.length} section page(s) for ${documents.length} source(s), ${(sections.length / documents.length).toFixed(2)} per source`,
      },
      ...perSource,
    ],
  );

  const plate = (id: string) => marked.has(id) || aside.has(id);
  const boiler = sections.filter((s) => s.own.length > 0 && s.own.every(plate));
  const judge: JudgeItem[] = sections.map((s) => ({
    page: s.title ?? s.name,
    line: s.name,
    source: s.own[0] ?? '',
    sourceLabel: byDocument.get(s.document_id) ?? '',
    note: 'a section page: is it about the subject, or a notice, a disclaimer, contacts or the document’s own history?',
  }));
  const boilerplate = {
    ...fromEvidence(
      {
        area: AREA,
        id: 'planning.boilerplate_pages',
        title: 'No section page rests on boilerplate alone',
        meaning: 'model',
      },
      [
        {
          label: 'boilerplate passages',
          detail: `${marked.size} marked in expect.json, ${aside.size} found by the memos`,
        },
        ...(boiler.length
          ? boiler.map((s) => ({
              label: s.title ?? s.name,
              detail: `${byDocument.get(s.document_id)}: rests on boilerplate alone`,
              ok: false,
            }))
          : [{ label: 'section pages on boilerplate alone', detail: 'none', ok: true }]),
      ],
    ),
    judge,
  };

  const undecided = sections.filter((s) => !s.decided);
  const decisions = fromEvidence(
    {
      area: AREA,
      id: 'planning.decisions_recorded',
      title: 'Every section page has the planner’s recorded decision',
      meaning: 'deterministic',
    },
    undecided.length
      ? undecided.map((s) => ({
          label: s.title ?? s.name,
          detail: `${byDocument.get(s.document_id)}: no decision names it`,
          ok: false,
        }))
      : [{ label: 'section pages', detail: `${sections.length}, each with its decision`, ok: true }],
  );
  return [pages, boilerplate, decisions];
}
