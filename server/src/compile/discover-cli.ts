/**
 * `cli discover`: one bounded round of discovery run by an operator, to measure it or to look
 * before the worker does.
 *
 *   cli discover --dry       candidates only: no model is asked, and nothing is recorded (not even
 *                            which seeds were looked at), so the next round looks at the same ones
 *   cli discover             a round: decisions recorded and carried out, pages queued for the worker
 *   cli discover --write     a round whose pages are written here, at once, in this process, and not
 *                            queued (for a worker that does not run this code yet)
 *
 *   --candidates n  --batch n  --breadth x  --closeness x  --assertiveness x  --unfamiliar n
 *   --seed s (the chance picks of an earlier round)  --starts new_material,near_page,…
 *
 * Its model calls are counted under tasks of their own (a 'discover' task for the decisions, a
 * 'write' task per page), recorded as finished so that no worker takes them up; what the run
 * cost is read back from llm_calls and printed.
 */
import { sql } from '../db.ts';
import type { TaskRow } from '../tasks/queue.ts';
import { BAND } from '../tasks/schedule.ts';
import { findCandidates, START_ORDER, type StartPoint } from './discover.ts';
import { cleanParams, type DiscoveryParams, discoveryParams } from './discovery-params.ts';
import { factsOf } from './document-facts.ts';
import { discoveryRound, raisedWords } from './editorial.ts';
import { writeTask } from './write/task.ts';

const NUMERIC: Array<keyof DiscoveryParams> = [
  'candidates',
  'batch',
  'breadth',
  'closeness',
  'assertiveness',
  'unfamiliar',
  'extendOverlap',
  'minSources',
];

function option(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

/** A task row for work done here: finished from the start, so the queue never runs it. */
async function ownTask(kind: string, key: string, payload: Record<string, unknown>): Promise<TaskRow> {
  const [t] = await sql<{ id: string }[]>`
    insert into tasks (kind, key, payload, priority, status, attempts, max_attempts, started_at, finished_at, result)
    values (${kind}, ${key}, ${sql.json(payload as never)}, ${BAND.upkeep}, 'done', 1, 1, now(), now(), ${sql.json({ by: 'cli discover' } as never)})
    returning id`;
  return {
    id: t!.id,
    kind,
    key,
    payload,
    priority: BAND.upkeep,
    attempts: 1,
    max_attempts: 1,
    agent_id: null,
    ordered_by: null,
  };
}

async function finishTask(id: string, result: unknown): Promise<void> {
  await sql`update tasks set finished_at = now(), result = ${sql.json(result as never)} where id = ${id}`;
}

const costOf = async (taskIds: string[]) => {
  const [r] = await sql<{ calls: number; tokens_in: number; tokens_out: number; usd: number }[]>`
    select count(*)::int as calls, coalesce(sum(prompt_tokens), 0)::int as tokens_in, coalesce(sum(completion_tokens), 0)::int as tokens_out, coalesce(sum(cost_usd), 0)::float8 as usd
    from llm_calls where task_id = any(${taskIds.map(Number)}::bigint[])`;
  return r!;
};

export async function discoverCommand(args: string[]): Promise<number> {
  const given: Record<string, number> = {};
  for (const key of NUMERIC) {
    const v = option(args, key);
    if (v !== undefined) given[key] = Number(v);
  }
  const params = cleanParams(given, await discoveryParams());
  const starts = option(args, 'starts')
    ?.split(',')
    .filter((s): s is StartPoint => (START_ORDER as readonly string[]).includes(s));
  const seed = option(args, 'seed');
  console.log(`parameters: ${JSON.stringify(params)}`);

  if (args.includes('--dry')) {
    const round = await findCandidates({ params, starts, seed, record: false });
    console.log(
      `seed ${round.seed}; looked at ${JSON.stringify(round.looked)}; ${round.candidates.length} candidate(s)`,
    );
    const facts = await factsOf([...new Set(round.candidates.flatMap((c) => c.documents))]);
    for (const [i, c] of round.candidates.entries()) {
      console.log(`\n[${i + 1}] ${raisedWords(c)} (${c.passages.length} passages)`);
      for (const d of c.documents) console.log(`    ${facts.get(d)?.title ?? d} — ${facts.get(d)?.line ?? ''}`);
      for (const p of c.pages)
        console.log(`    near page: ${p.kind} · ${p.title} (${p.documents} documents, ${p.shared} shared)`);
    }
    return 0;
  }

  const write = args.includes('--write');
  const task = await ownTask('discover', 'cli', { params });
  const taskIds = [task.id];
  const r = await discoveryRound({ taskId: task.id, params, seed, starts, queue: !write });
  await finishTask(task.id, { round: r.round, candidates: r.candidates, asked: r.asked, stopped: r.stopped });
  console.log(
    `round ${r.round}: looked at ${JSON.stringify(r.looked)}; ${r.candidates} candidate(s), ${r.asked} asked${r.stopped ? `; stopped: ${r.stopped}` : ''}`,
  );
  for (const d of r.decisions) {
    const what =
      d.status === 'applied' || d.status === 'proposed' ? d.action : `${d.status}${d.refusal ? ` (${d.refusal})` : ''}`;
    console.log(
      `\n- ${what}${d.title ? `: ${d.title}` : ''} [${d.documents} documents, ${d.independent} independent, confidence ${d.confidence}]`,
    );
    console.log(`  raised: ${d.raised}`);
    console.log(`  reason: ${d.reason}`);
    if (d.topicId) console.log(`  page: ${d.topicId}`);
    if (d.targets.length) console.log(`  targets: ${d.targets.join(', ')}`);
  }

  if (write) {
    for (const topicId of r.toWrite) {
      const t = await ownTask('write', topicId, { topicId });
      taskIds.push(t.id);
      try {
        const result = await writeTask({ topicId }, t);
        await finishTask(t.id, result);
        const pages = await sql<
          { id: string; title: string; variant_key: string }[]
        >`select id, title, variant_key from articles where topic_id = ${topicId} and status <> 'retired'`;
        console.log(`\nwritten ${topicId}: ${pages.map((p) => `${p.title} (${p.id})`).join(', ') || 'no page'}`);
      } catch (e) {
        // Left marked for the queue: a worker on this code writes it.
        await sql`update topics set dirty = true where id = ${topicId}`;
        await sql`update tasks set status = 'failed', finished_at = now(), last_error = ${String(e)} where id = ${t.id}`;
        console.log(`\nnot written ${topicId}: ${String(e)}`);
      }
    }
  }
  const cost = await costOf(taskIds);
  console.log(
    `\nmodel calls: ${cost.calls}; tokens in ${cost.tokens_in}, out ${cost.tokens_out}; cost US$${cost.usd.toFixed(4)}`,
  );
  return 0;
}
