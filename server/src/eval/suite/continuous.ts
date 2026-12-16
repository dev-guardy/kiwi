/**
 * Continuous running: the wiki is kept, not rebuilt. A second patrol round over inputs that
 * have not changed calls no model; no subject gets two pages under one name; and no page is
 * written again from the same inputs (the writer's input hash) it was written from before.
 */
import { sql } from '../../db.ts';
import { type CheckResult, type Evidence, result } from './types.ts';
import { readable, short, type World } from './world.ts';

const AREA = 'continuous';

async function secondRound(w: World): Promise<CheckResult> {
  const base = {
    area: AREA,
    id: 'continuous.second_round_quiet',
    title: 'A second patrol round over unchanged inputs calls no model',
    meaning: 'model' as const,
  };
  const round = w.run?.phases.find((p) => p.name === 'patrol-2');
  if (!round?.finished_at)
    return result({
      ...base,
      status: 'skipped',
      summary: w.run ? 'the demo run did not reach the second patrol round' : 'no demo-run.json: run `pnpm demo` first',
    });
  const calls = await sql<
    { purpose: string | null; model: string; kind: string | null; why: string | null; n: number; tokens: number }[]
  >`
    select c.purpose, c.model, t.kind, coalesce(t.payload->>'patrol', case when t.ordered_by is not null then 'ordered' end) as why,
           count(*)::int as n, sum(c.prompt_tokens + c.completion_tokens)::int as tokens
    from llm_calls c left join tasks t on t.id = c.task_id
    where c.created_at >= ${round.started_at} and c.created_at <= ${round.finished_at}
    group by 1, 2, 3, 4 order by n desc`;
  const total = calls.reduce((n, c) => n + c.n, 0);
  const evidence: Evidence[] = calls.map((c) => ({
    label: `${c.purpose ?? 'unnamed'} (${c.model})`,
    detail: `${c.n} call(s), ${c.tokens} tokens, from ${c.kind ?? 'no task'}${c.why ? ` (${c.why})` : ''}`,
    ok: false,
  }));
  return result({
    ...base,
    status: total ? 'fail' : 'pass',
    summary: `${total} model call(s) in the second round`,
    evidence,
  });
}

function duplicates(w: World): CheckResult {
  // Two pages for the same readers under one normalised title are one subject written twice.
  const groups = new Map<string, string[]>();
  for (const p of readable(w)) {
    const key = `${p.title_norm}\u0000${[...p.required_audiences].sort().join('+')}`;
    groups.set(key, [...(groups.get(key) ?? []), p.id]);
  }
  const evidence: Evidence[] = [...groups.values()]
    .filter((ids) => ids.length > 1)
    .map((ids) => ({
      label: w.pages.get(ids[0]!)!.title,
      detail: `${ids.length} pages: ${ids.map((id) => `${id} (${w.pages.get(id)!.kind})`).join(', ')}`,
      ok: false,
    }));
  return result({
    area: AREA,
    id: 'continuous.no_duplicate_pages',
    title: 'No subject has two pages under one name',
    status: evidence.length ? 'fail' : 'pass',
    summary: `${evidence.length} duplicated title(s) among ${readable(w).length} pages`,
    evidence,
    meaning: 'model',
  });
}

function idleRewrites(w: World): CheckResult {
  const evidence: Evidence[] = [];
  let agentRevisions = 0;
  for (const [articleId, revs] of w.history) {
    for (let i = 1; i < revs.length; i++) {
      const r = revs[i]!;
      const prev = revs[i - 1]!;
      if (r.author_type !== 'agent') continue;
      agentRevisions++;
      const title = w.pages.get(articleId)?.title ?? articleId;
      if (r.input_hash && r.input_hash === prev.input_hash)
        evidence.push({
          label: title,
          detail: `r${r.seq} written from the same inputs as r${prev.seq} (${short(r.input_hash, 16)})`,
          ok: false,
        });
      else if (r.body === prev.body && r.summary === prev.summary)
        evidence.push({ label: title, detail: `r${r.seq} has the same text as r${prev.seq}`, ok: false });
    }
  }
  return result({
    area: AREA,
    id: 'continuous.no_idle_rewrites',
    title: 'No page is written again from unchanged inputs',
    status: evidence.length ? 'fail' : 'pass',
    summary: `${evidence.length} of ${agentRevisions} later revisions by the agents repeat their inputs or text`,
    evidence,
    meaning: 'model',
  });
}

export async function checkContinuous(w: World): Promise<CheckResult[]> {
  return [await secondRound(w), duplicates(w), idleRewrites(w)];
}
