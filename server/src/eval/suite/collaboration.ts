/**
 * Collaboration: a disagreement between sources is found and kept for people, a page whose
 * checking failed is retried a limited number of times and then left to a person, and no
 * page goes round in an endless loop of rewriting.
 */
import { sql } from '../../db.ts';
import { type CheckResult, type Evidence, result } from './types.ts';
import { readable, short, type World } from './world.ts';

/** The patrol retries a doubted page at most this often in 30 days (compile/patrol.ts LIMITS.reviewPerPage). */
const REVIEW_LOOPS = 2;

export async function checkCollaboration(w: World): Promise<CheckResult[]> {
  const loops = await sql<{ key: string; n: number }[]>`
    select key, count(*)::int as n from tasks where kind = 'write' and payload->>'patrol' = 'review' group by key having count(*) > ${REVIEW_LOOPS}`;
  const rewrites = await sql<{ article_id: string; n: number }[]>`
    select article_id, count(*)::int as n from revisions where author_type = 'agent' group by article_id order by n desc limit 5`;
  const evidence: Evidence[] = loops.map((l) => ({
    label: l.key,
    detail: `${l.n} review retries (at most ${REVIEW_LOOPS})`,
    ok: false,
  }));
  for (const r of rewrites)
    evidence.push({
      label: short(w.pages.get(r.article_id)?.title ?? r.article_id, 60),
      detail: `${r.n} revisions by the agents`,
    });

  const disagreements = readable(w).flatMap((p) => {
    const r = (w.history.get(p.id) ?? []).find((x) => x.id === p.current_revision_id);
    const c = r?.meta?.conflicts as { items?: unknown[] } | undefined;
    return c?.items?.length ? [{ title: p.title, n: c.items.length }] : [];
  });
  return [
    result({
      area: 'collaboration',
      id: 'collaboration.loops_capped',
      title: 'Retries of a doubted page are capped',
      status: loops.length ? 'fail' : 'pass',
      summary: `${loops.length} page(s) retried more than ${REVIEW_LOOPS} times; most revised pages listed`,
      evidence,
      meaning: 'deterministic',
    }),
    result({
      area: 'collaboration',
      id: 'collaboration.disagreements',
      title: 'Disagreements between sources are resolved or held for people',
      status: 'not_implemented',
      summary: `${disagreements.reduce((n, d) => n + d.n, 0)} disagreement(s) recorded on ${disagreements.length} page(s); resolving or holding them is not checked yet`,
      evidence: [
        {
          label: 'definition',
          detail:
            'for each pair of passages that disagree (the city rule and the district rule, two research firms), the page states both with their sources, or the disagreement waits for a person; it is never settled silently by dropping one side',
        },
        ...disagreements.slice(0, 10).map((d) => ({ label: d.title, detail: `${d.n} recorded` })),
      ],
      meaning: 'model',
    }),
  ];
}
