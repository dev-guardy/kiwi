/**
 * How the installation is doing, for the administrator console, under /api/admin/ops:
 *
 *   GET /status            what needs a person, the health of the work and its services, cost
 *   GET /tasks             tasks of one state, newest first, with what each is about and why
 *   GET /tasks/:id         one task: reason, inputs, agent, attempts, result, model calls and cost
 *   GET /settings          changes to the settings an administrator controls (settings_changes)
 *
 * Retrying a task and cancelling an order stay where they are (admin.ts, POST /tasks/:id/retry and
 * DELETE /orders/:id); a task here says whether either applies.
 *
 * Being an administrator does not include reading every source (auth/readable.ts). Everything here
 * is counted whoever may read it, and named only for those who may: a task about a source or page
 * this administrator may not read keeps its kind, state, times and cost, and loses its subject, its
 * error text and its result.
 */
import { Hono } from 'hono';
import { runnerName, SEAT_STALE_SECONDS } from '../agents/roster.ts';
import { canSee, type Viewer } from '../auth/acl.ts';
import { readableCollectionIds, readableTasks, taskRef } from '../auth/readable.ts';
import { basisRest, COVER_TRIES, coverageTarget } from '../compile/coverage.ts';
import { config } from '../config.ts';
import { sql } from '../db.ts';
import type { Locale } from '../i18n/index.ts';
import { writerSet } from '../llm/client.ts';
import { currentPause, PAUSED_LANES } from '../pause.ts';
import { loadedSample } from '../sample/loaded.ts';
import { onlySample } from '../sample/place.ts';
import { INDEX } from '../search/schema.ts';
import { LANES, type Lane, laneOf } from '../tasks/lanes.ts';
import { backlog, budgetState, classOf, openUpTo, type WorkClass } from '../tasks/schedule.ts';
import { errorMessage, log } from '../util/log.ts';
import { pageOf } from '../util/paging.ts';
import { type Env, Refuse, refuse, refused } from './context.ts';
import { listDisagreements } from './disagreements.ts';
import { documentVisible, visible } from './views.ts';

export const adminOps = new Hono<Env>();

adminOps.onError((e, c) => {
  if (e instanceof Refuse) return refused(c, e);
  log.error('request failed', { path: c.req.path, error: errorMessage(e) });
  return refuse(c, 500, 'error.failed');
});

adminOps.use('*', async (c, next) => {
  if (!c.get('viewer')?.isAdmin) return refuse(c, 403, 'auth.adminsOnly');
  return next();
});

// ───────────────────────── cost ─────────────────────────

/**
 * Model calls and what they cost. `usd` is the sum of the costs providers reported; a call whose
 * provider reported none is counted in `unpriced` and never as costing 0, so with any unpriced
 * call `usd` is a lower bound, and with all of them unpriced it is unknown (null).
 */
interface Spend {
  calls: number;
  failed: number;
  tokens: number;
  /** Tokens counted by KiWi because the provider returned no usage. */
  estimated: number;
  usd: number | null;
  unpriced: number;
}

const spendOf = (
  r:
    | {
        calls: number;
        failed: number;
        tokens: string | number;
        estimated: number;
        usd: number | null;
        unpriced: number;
      }
    | undefined,
): Spend => {
  const calls = r?.calls ?? 0;
  const unpriced = r?.unpriced ?? 0;
  return {
    calls,
    failed: r?.failed ?? 0,
    tokens: Number(r?.tokens ?? 0),
    estimated: r?.estimated ?? 0,
    usd: calls > 0 && unpriced >= calls ? null : (r?.usd ?? 0),
    unpriced,
  };
};

const spendColumns = (since: Date) => sql`
  count(*) filter (where created_at >= ${since})::int as calls,
  count(*) filter (where created_at >= ${since} and not ok)::int as failed,
  coalesce(sum(prompt_tokens + completion_tokens) filter (where created_at >= ${since}), 0)::text as tokens,
  count(*) filter (where created_at >= ${since} and not usage_reported)::int as estimated,
  coalesce(sum(cost_usd) filter (where created_at >= ${since}), 0)::float8 as usd,
  count(*) filter (where created_at >= ${since} and cost_usd is null)::int as unpriced`;

// ───────────────────────── search index ─────────────────────────

/** How often the search engine is asked how it is: once in this long per process, however many consoles are open. */
const SEARCH_TTL_MS = 10_000;
const SEARCH_TIMEOUT_MS = 3000;
interface SearchHealth {
  /** answering: it answered; unreachable: no answer in time. */
  state: 'answering' | 'unreachable';
  /** The cluster's own word: green, yellow (a single node always is), red. */
  status: string | null;
  /** The indices the wiki uses that exist, of all of them, with how many entries each holds. */
  indices: Array<{ name: 'pages' | 'passages' | 'suggest'; exists: boolean; docs: number | null }>;
  checked_at: string;
}
let searchSeen: { at: number; value: SearchHealth } | undefined;

async function searchHealth(): Promise<SearchHealth> {
  if (searchSeen && Date.now() - searchSeen.at < SEARCH_TTL_MS) return searchSeen.value;
  const get = async <T>(path: string): Promise<T> => {
    const res = await fetch(`${config.opensearchUrl}${path}`, { signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`${path} ${res.status}`);
    return (await res.json()) as T;
  };
  let value: SearchHealth;
  try {
    const health = await get<{ status?: string }>('/_cluster/health');
    const indices = await Promise.all(
      (Object.entries(INDEX) as Array<[SearchHealth['indices'][number]['name'], string]>).map(async ([name, alias]) => {
        const docs = await get<Array<{ count?: string }>>(`/_cat/count/${alias}?format=json`).then(
          (r) => Number(r[0]?.count ?? 0),
          () => null,
        );
        return { name, exists: docs !== null, docs };
      }),
    );
    value = { state: 'answering', status: health.status ?? null, indices, checked_at: new Date().toISOString() };
  } catch {
    // The reason (a refused connection, a timeout) is in the server's own check (cli check); the console says it did not answer.
    value = { state: 'unreachable', status: null, indices: [], checked_at: new Date().toISOString() };
  }
  searchSeen = { at: Date.now(), value };
  return value;
}

// ───────────────────────── status ─────────────────────────

/** A source carried less than the target, as last measured (compile/coverage.ts): what the Usage view of the sources under it lists. */
const underTarget = () => sql`c.lines > 0 and c.carried::float8 / c.lines < ${coverageTarget()}`;
/** A source repaired as often as the patrol does in its present state: it waits for a person, a new edition or new instructions. */
const stuck = () => sql`c.tried_basis = coalesce(c.version_id, '') || ${basisRest()} and c.tries >= ${COVER_TRIES}`;

/**
 * Everything the console's overview shows, counted in one go. `at` is when it was counted; every
 * number in it is of that moment.
 */
adminOps.get('/status', async (c) => {
  const viewer = c.get('viewer');
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const [
    pause,
    work,
    budget,
    [failed],
    [proposals],
    [edited],
    [extraction],
    [relations],
    [runners],
    [workers],
    lanesDone,
    models,
    [spend],
    recent,
    [counts],
    search,
    disagreements,
    [coverage],
    loaded,
  ] = await Promise.all([
    currentPause(),
    backlog(),
    budgetState(),
    sql<{ day: number; total: number }[]>`
      select count(*) filter (where coalesce(finished_at, created_at) > now() - interval '24 hours')::int as day, count(*)::int as total
      from tasks where status = 'failed'`,
    // Waiting for a person: not decided, and not with an agent reviewing it.
    sql<{ readable: number; total: number; held: number }[]>`
      select count(*) filter (where ${visible(viewer, 'p')})::int as readable, count(*)::int as total,
             count(*) filter (where ${visible(viewer, 'p')} and p.stats ? 'hold')::int as held
      from proposals p where p.status = 'pending' and p.review_stage <> 'in_review'`,
    // Pages holding people's lines that need a look: a source changed under a line, or a rewrite was held back.
    sql<{ stale: number; hold: number; restricted: number }[]>`
      select count(*) filter (where ${visible(viewer, 'a')} and coalesce(jsonb_array_length(r.meta->'human_stale'), 0) > 0)::int as stale,
             count(*) filter (where ${visible(viewer, 'a')} and r.meta ? 'human_hold')::int as hold,
             count(*) filter (where not ${visible(viewer, 'a')})::int as restricted
      from revisions r join articles a on a.id = r.article_id and a.current_revision_id = r.id
      where r.meta ? 'human' and a.status <> 'retired' and (r.meta ? 'human_hold' or coalesce(jsonb_array_length(r.meta->'human_stale'), 0) > 0)`,
    // Files whose reading left something out or failed, current versions only.
    sql<{ readable: number; total: number; failed: number }[]>`
      select count(*) filter (where ${documentVisible(viewer)})::int as readable, count(*)::int as total,
             count(*) filter (where ${documentVisible(viewer)} and v.extraction->>'status' in ('failed', 'unsupported'))::int as failed
      from documents d join document_versions v on v.id = d.current_version_id
      where v.extraction is not null and v.extraction->>'status' <> 'ok'`,
    sql<{ readable: number; total: number }[]>`
      select count(*) filter (where f.audience_id = any(${viewer.audiences}::text[]) and f.level <= ${viewer.clearance}
                                and t.audience_id = any(${viewer.audiences}::text[]) and t.level <= ${viewer.clearance})::int as readable,
             count(*)::int as total
      from document_relations r join documents f on f.id = r.from_document_id join documents t on t.id = r.to_document_id
      where r.status = 'uncertain'`,
    sql<{ enabled: number; live: number; last_beat: Date | null }[]>`
      select count(*) filter (where enabled)::int as enabled,
             count(*) filter (where enabled and worker is not null and beat > now() - make_interval(secs => ${SEAT_STALE_SECONDS}))::int as live,
             max(beat) as last_beat
      from agents`,
    sql<{ alive: number; last_beat: Date | null }[]>`
      select count(*) filter (where beat > now() - make_interval(secs => ${SEAT_STALE_SECONDS}))::int as alive, max(beat) as last_beat from worker_beats`,
    // What finished in the last hour, by lane: the measured pace.
    sql<{ lane: Lane; done: number; failed: number }[]>`
      select lane, count(*) filter (where status = 'done')::int as done, count(*) filter (where status = 'failed')::int as failed
      from tasks where finished_at > now() - interval '1 hour' and status in ('done', 'failed') group by lane`,
    // Each model endpoint as its calls of the last day found it: no probe is sent.
    sql<
      {
        model: string;
        calls: number;
        failed: number;
        last_ok: Date | null;
        last_failed: Date | null;
        hour_calls: number;
        hour_failed: number;
      }[]
    >`
      select model, count(*)::int as calls, count(*) filter (where not ok)::int as failed,
             max(created_at) filter (where ok) as last_ok, max(created_at) filter (where not ok) as last_failed,
             count(*) filter (where created_at > now() - interval '1 hour')::int as hour_calls,
             count(*) filter (where created_at > now() - interval '1 hour' and not ok)::int as hour_failed
      from llm_calls where created_at > now() - interval '24 hours' group by model order by count(*) desc limit 12`,
    sql<
      {
        calls: number;
        failed: number;
        tokens: string;
        estimated: number;
        usd: number | null;
        unpriced: number;
        w_calls: number;
        w_failed: number;
        w_tokens: string;
        w_estimated: number;
        w_usd: number | null;
        w_unpriced: number;
      }[]
    >`
      select ${spendColumns(today)},
             count(*)::int as w_calls, count(*) filter (where not ok)::int as w_failed,
             coalesce(sum(prompt_tokens + completion_tokens), 0)::text as w_tokens, count(*) filter (where not usage_reported)::int as w_estimated,
             coalesce(sum(cost_usd), 0)::float8 as w_usd, count(*) filter (where cost_usd is null)::int as w_unpriced
      from llm_calls where created_at > now() - interval '7 days'`,
    // The latest pages the agents published, of those this administrator may read.
    // The agent is named by its profile (revisions.meta.agent); `author_name` is the runner it ran on.
    sql<
      { article_id: string; title: string; seq: number; change_kind: string; agent: string | null; created_at: Date }[]
    >`
      select a.id as article_id, r.title, r.seq, r.change_kind, r.meta->'agent'->>'name' as agent, r.created_at
      from revisions r join articles a on a.id = r.article_id
      where r.author_type = 'agent' and a.status <> 'retired' and ${visible(viewer, 'r')}
      order by r.created_at desc limit 6`,
    sql<
      {
        users: number;
        admins: number;
        groups: number;
        collections: number;
        sources: number;
        sources_readable: number;
        pages: number;
        pages_review: number;
        agents: number;
      }[]
    >`
      select (select count(*)::int from users where not disabled) as users,
             (select count(*)::int from users where is_admin and not disabled) as admins,
             (select count(*)::int from groups) as groups,
             (select count(*)::int from collections where kind = 'shared') as collections,
             (select count(*)::int from documents where space_id is null) as sources,
             (select count(*)::int from documents d where ${documentVisible(viewer)}) as sources_readable,
             (select count(*)::int from articles a join topics t on t.id = a.topic_id where a.status <> 'retired' and t.space_id is null) as pages,
             (select count(*)::int from articles a join topics t on t.id = a.topic_id where a.status = 'needs_review' and t.space_id is null) as pages_review,
             (select count(*)::int from editor_profiles where status <> 'archived') as agents`,
    searchHealth(),
    listDisagreements(viewer).then(
      (r) => r.disagreements.filter((d) => !d.review).length,
      () => null,
    ),
    // What the pages carry of the sources, as last measured (compile/coverage.ts): totals, the sources under the
    // target, and those the patrol has repaired as often as it does in their present state, which wait for a person.
    sql<
      {
        measured: number;
        lines: number;
        carried: number;
        rows: number;
        rows_carried: number;
        figures: number;
        figures_carried: number;
        shown: number;
        under: number;
        stuck: number;
        stuck_readable: number;
      }[]
    >`
      select count(*) filter (where c.measured_at is not null)::int as measured,
             coalesce(sum(c.lines), 0)::int as lines, coalesce(sum(c.carried), 0)::int as carried,
             coalesce(sum(c.table_rows), 0)::int as rows, coalesce(sum(c.table_rows_carried), 0)::int as rows_carried,
             coalesce(sum(c.figures), 0)::int as figures, coalesce(sum(c.figures_carried), 0)::int as figures_carried,
             coalesce(sum(c.shown_lines), 0)::int as shown,
             count(*) filter (where ${underTarget()})::int as under,
             count(*) filter (where not c.stale and ${underTarget()} and ${stuck()})::int as stuck,
             count(*) filter (where not c.stale and ${underTarget()} and ${stuck()} and ${documentVisible(viewer)})::int as stuck_readable
      from document_coverage c join documents d on d.id = c.document_id`,
    loadedSample(),
  ]);
  const [{ n: recentDay } = { n: 0 }] = await sql<{ n: number }[]>`
    select count(*)::int as n from revisions r join articles a on a.id = r.article_id
    where r.author_type = 'agent' and r.created_at > now() - interval '24 hours' and a.status <> 'retired' and ${visible(viewer, 'r')}`;
  const s = spend;
  return c.json({
    at: new Date().toISOString(),
    pause: pause ? { at: pause.at, by_name: pause.by_name, reason: pause.reason } : null,
    // Whether there is a model to write with, and whether what there is to read is a sample (sample/place.ts).
    writer: writerSet(),
    sample: loaded && { ...loaded, alone: await onlySample(loaded) },
    attention: {
      failed: { day: failed?.day ?? 0, total: failed?.total ?? 0 },
      proposals: {
        readable: proposals?.readable ?? 0,
        restricted: (proposals?.total ?? 0) - (proposals?.readable ?? 0),
        held: proposals?.held ?? 0,
      },
      edited: { stale: edited?.stale ?? 0, hold: edited?.hold ?? 0, restricted: edited?.restricted ?? 0 },
      extraction: {
        readable: extraction?.readable ?? 0,
        restricted: (extraction?.total ?? 0) - (extraction?.readable ?? 0),
        failed: extraction?.failed ?? 0,
      },
      relations: {
        readable: relations?.readable ?? 0,
        restricted: (relations?.total ?? 0) - (relations?.readable ?? 0),
      },
      // Null when it could not be worked out; the console then says nothing rather than zero.
      disagreements: disagreements,
    },
    runners: { enabled: runners?.enabled ?? 0, live: runners?.live ?? 0, last_beat: runners?.last_beat ?? null },
    workers: { alive: workers?.alive ?? 0, last_beat: workers?.last_beat ?? null },
    lanes: LANES.map((lane) => {
      const l = work.lanes.find((x) => x.lane === lane);
      const d = lanesDone.find((x) => x.lane === lane);
      return {
        lane,
        running: l?.running ?? 0,
        cap: l?.cap ?? 0,
        ready: l?.ready ?? 0,
        budget: l?.budget ?? 0,
        later: (l?.settling ?? 0) + (l?.backoff ?? 0),
        waits_on: l?.waitsOn ?? null,
        paused: !!pause && PAUSED_LANES.has(lane),
        done_hour: d?.done ?? 0,
        failed_hour: d?.failed ?? 0,
      };
    }),
    // How long what waits will take: given only when it is measured on this installation.
    eta: {
      measured: work.measured,
      hours: work.measured ? work.hoursAtSeats : null,
      days_at_budget: work.measured ? work.daysAtBudget : null,
      waiting: work.lines.reduce((a, l) => a + l.waiting, 0),
    },
    budget: {
      tokens_per_day: budget.tokensPerDay,
      reserve_percent: budget.reservePercent,
      spent: budget.spent,
      open: budget.open,
      resumes_at: budget.resumesAt,
    },
    models: models.map((m) => ({
      ...m,
      state: m.last_failed && (!m.last_ok || m.last_failed > m.last_ok) ? 'failing' : 'answering',
    })),
    search,
    spend: {
      today: spendOf(s),
      week: spendOf(
        s && {
          calls: s.w_calls,
          failed: s.w_failed,
          tokens: s.w_tokens,
          estimated: s.w_estimated,
          usd: s.w_usd,
          unpriced: s.w_unpriced,
        },
      ),
    },
    recent: { day: recentDay, items: recent },
    coverage: {
      target: coverageTarget(),
      measured: coverage?.measured ?? 0,
      lines: coverage?.lines ?? 0,
      carried: coverage?.carried ?? 0,
      rows: coverage?.rows ?? 0,
      rows_carried: coverage?.rows_carried ?? 0,
      figures: coverage?.figures ?? 0,
      figures_carried: coverage?.figures_carried ?? 0,
      shown: coverage?.shown ?? 0,
      under: coverage?.under ?? 0,
      stuck: {
        readable: coverage?.stuck_readable ?? 0,
        restricted: (coverage?.stuck ?? 0) - (coverage?.stuck_readable ?? 0),
      },
    },
    counts: {
      users: counts?.users ?? 0,
      admins: counts?.admins ?? 0,
      groups: counts?.groups ?? 0,
      collections: counts?.collections ?? 0,
      sources: counts?.sources ?? 0,
      sources_restricted: (counts?.sources ?? 0) - (counts?.sources_readable ?? 0),
      pages: counts?.pages ?? 0,
      pages_review: counts?.pages_review ?? 0,
      agents: counts?.agents ?? 0,
    },
  });
});

// ───────────────────────── tasks ─────────────────────────

const TASK_STATES = ['running', 'queued', 'failed', 'done'] as const;
type TaskState = (typeof TASK_STATES)[number];
const TASKS_PER_PAGE = 50;
/** The most of a failed task's error the console is given, for a task this administrator may read. */
const ERROR_CHARS = 600;

interface TaskRow {
  id: string;
  kind: string;
  key: string;
  lane: Lane;
  status: string;
  priority: number;
  attempts: number;
  max_attempts: number;
  run_after: Date;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  ordered_by: string | null;
  ordered_at: Date | null;
  ordered_by_name: string | null;
  profile_id: string | null;
  profile_version: number | null;
  profile_name: string | null;
  for_profile: string | null;
  chosen: { by: string; window?: string } | null;
  runner: {
    name: string;
    seat: number;
    state: string;
    progress_done: number | null;
    progress_total: number | null;
    beat: Date | null;
  } | null;
  error: string | null;
  discard_human: boolean;
  forced: boolean;
  patrol: boolean;
}

/** What a task is about, when this administrator may read it. */
interface Target {
  type: 'page' | 'source' | 'file' | 'proposal' | 'trial' | 'web_page' | 'web_source';
  id: string | null;
  title: string;
  /** A page not written yet: there is a topic, and no page to open. */
  unborn?: boolean;
}

const taskColumns = sql`
  t.id::text as id, t.kind, t.key, t.lane, t.status, t.priority, t.attempts, t.max_attempts, t.run_after, t.created_at, t.started_at, t.finished_at,
  t.ordered_by, t.ordered_at, u.name as ordered_by_name, t.profile_id, t.profile_version, ep.name as profile_name, t.for_profile, t.chosen,
  (select json_build_object('name', g.name, 'seat', g.seat, 'state', g.state, 'progress_done', g.progress_done, 'progress_total', g.progress_total, 'beat', g.beat)
     from agents g where g.task_id = t.id and g.state <> 'idle' limit 1) as runner,
  left(t.last_error, ${ERROR_CHARS}) as error,
  coalesce(t.payload->>'discardHuman', 'false') = 'true' as discard_human,
  coalesce(t.payload->>'force', 'false') = 'true' as forced,
  t.payload ? 'patrol' as patrol`;

const taskFrom = sql`tasks t left join users u on u.id = t.ordered_by left join editor_profiles ep on ep.id = t.profile_id`;

/** The subjects of these tasks, named only where readable (the set from readableTasks). */
async function targetsOf(
  viewer: Viewer,
  rows: Array<Pick<TaskRow, 'kind' | 'key'>>,
  open: Set<string>,
): Promise<Map<string, Target>> {
  const keys = (kinds: string[]) => [
    ...new Set(rows.filter((r) => kinds.includes(r.kind) && open.has(taskRef(r))).map((r) => r.key)),
  ];
  const out = new Map<string, Target>();
  const [versions, documents, topics, proposals, trials, webPages, webSources] = await Promise.all([
    keys(['parse', 'link']).length
      ? sql<{ key: string; document_id: string | null; title: string }[]>`
          select v.id as key, v.document_id, coalesce(d.title, v.title, v.filename) as title
          from document_versions v left join documents d on d.id = v.document_id where v.id = any(${keys(['parse', 'link'])})`
      : [],
    keys(['plan', 'index_document', 'relate', 'profile', 'records']).length
      ? sql<
          { key: string; title: string }[]
        >`select id as key, title from documents where id = any(${keys(['plan', 'index_document', 'relate', 'profile', 'records'])})`
      : [],
    keys(['write']).length
      ? sql<
          {
            key: string;
            name: string;
            article_id: string | null;
            title: string | null;
            required_audiences: string[] | null;
            level: number | null;
          }[]
        >`
          select t.id as key, t.name, a.id as article_id, a.title, a.required_audiences, a.level
          from topics t left join articles a on a.topic_id = t.id and a.status <> 'retired'
          where t.id = any(${keys(['write'])}) order by a.created_at`
      : [],
    keys(['review']).length
      ? sql<
          { key: string; title: string }[]
        >`select id as key, title from proposals where id = any(${keys(['review'])})`
      : [],
    keys(['trial']).length
      ? sql<{ key: string }[]>`select id as key from agent_trials where id = any(${keys(['trial'])})`
      : [],
    keys(['fetch']).length
      ? sql<{ key: string; url: string }[]>`select id as key, url from web_pages where id = any(${keys(['fetch'])})`
      : [],
    keys(['web_run']).length
      ? sql<
          { key: string; name: string }[]
        >`select id as key, name from web_sources where id = any(${keys(['web_run'])})`
      : [],
  ]);
  for (const v of versions)
    for (const k of ['parse', 'link'])
      out.set(`${k}:${v.key}`, { type: v.document_id ? 'source' : 'file', id: v.document_id, title: v.title });
  for (const d of documents)
    for (const k of ['plan', 'index_document', 'relate', 'profile', 'records'])
      out.set(`${k}:${d.key}`, { type: 'source', id: d.key, title: d.title });
  for (const t of topics) {
    if (out.has(`write:${t.key}`)) continue;
    // A topic is written once per set of readers: it is named by the fullest variant this administrator may read.
    const variants = topics.filter(
      (x) =>
        x.key === t.key &&
        x.article_id &&
        x.required_audiences &&
        canSee(viewer, { required_audiences: x.required_audiences, level: x.level ?? 0 }),
    );
    const page = variants.sort((x, y) => (y.required_audiences?.length ?? 0) - (x.required_audiences?.length ?? 0))[0];
    out.set(
      `write:${t.key}`,
      page
        ? { type: 'page', id: page.article_id, title: page.title ?? t.name }
        : { type: 'page', id: null, title: t.name, unborn: true },
    );
  }
  for (const p of proposals) out.set(`review:${p.key}`, { type: 'proposal', id: p.key, title: p.title });
  for (const tr of trials) out.set(`trial:${tr.key}`, { type: 'trial', id: tr.key, title: '' });
  for (const w of webPages) out.set(`fetch:${w.key}`, { type: 'web_page', id: w.key, title: w.url });
  for (const w of webSources) out.set(`web_run:${w.key}`, { type: 'web_source', id: w.key, title: w.name });
  return out;
}

/** Rounds over the whole wiki are about nothing in particular. */
const ROUNDS = new Set(['patrol', 'discover', 'organise', 'file']);

/** Where a queued task stands, in the words the console uses: why it has not started. */
function waitingFor(
  t: TaskRow,
  paused: boolean,
  open: number,
  now: number,
): 'ready' | 'paused' | 'budget' | 'retry' | 'settling' | 'scheduled' {
  if (paused && PAUSED_LANES.has(laneOf(t.kind))) return 'paused';
  // Not before a time: another try after a failure, the next round of a recurring job, or a page waiting for more mentions.
  if (t.run_after.getTime() > now) return t.attempts > 0 ? 'retry' : ROUNDS.has(t.kind) ? 'scheduled' : 'settling';
  if (t.priority > open && !t.ordered_by) return 'budget';
  return 'ready';
}

async function shape(viewer: Viewer, rows: TaskRow[], locale: Locale) {
  const open = await readableTasks(viewer, rows);
  const targets = await targetsOf(viewer, rows, open);
  const [pause, budget] = await Promise.all([currentPause(), budgetState()]);
  const upTo = openUpTo(budget.open);
  const now = Date.now();
  const ids = rows.map((r) => r.id);
  const costs = ids.length
    ? await sql<
        {
          task_id: string;
          calls: number;
          failed: number;
          tokens: string;
          estimated: number;
          usd: number | null;
          unpriced: number;
        }[]
      >`
        select task_id::text, count(*)::int as calls, count(*) filter (where not ok)::int as failed, coalesce(sum(prompt_tokens + completion_tokens), 0)::text as tokens,
               count(*) filter (where not usage_reported)::int as estimated, coalesce(sum(cost_usd), 0)::float8 as usd, count(*) filter (where cost_usd is null)::int as unpriced
        from llm_calls where task_id = any(${ids}::bigint[]) group by task_id`
    : [];
  return rows.map((t) => {
    const readable = open.has(taskRef(t));
    const cls: WorkClass = classOf(t.priority, !!t.ordered_by);
    const cost = costs.find((x) => x.task_id === t.id);
    return {
      id: t.id,
      kind: t.kind,
      lane: t.lane,
      status: t.status,
      waiting: t.status === 'queued' ? waitingFor(t, !!pause, upTo, now) : null,
      class: cls,
      round: ROUNDS.has(t.kind),
      // Who asked for it: a person (named), or the system for the reason its class says.
      ordered: t.ordered_by ? { by: t.ordered_by_name, at: t.ordered_at } : null,
      chosen: t.chosen?.by ?? null,
      forced: t.forced,
      discard_human: t.discard_human,
      patrol: t.patrol,
      attempts: t.attempts,
      max_attempts: t.max_attempts,
      created_at: t.created_at,
      started_at: t.started_at,
      finished_at: t.finished_at,
      run_after: t.run_after,
      agent: t.profile_id
        ? { id: t.profile_id, name: t.profile_name ?? t.profile_id, version: t.profile_version }
        : null,
      runner:
        t.status === 'running' && t.runner
          ? { ...t.runner, name: runnerName(t.runner.seat, t.runner.name, locale) }
          : null,
      restricted: !readable && !ROUNDS.has(t.kind),
      target: readable ? (targets.get(taskRef(t)) ?? null) : null,
      error: readable && t.status === 'failed' ? (t.error ?? '') : null,
      cost: spendOf(cost),
      retryable: readable && t.status === 'failed',
      // An order not started yet can be taken back (DELETE /api/admin/orders/:id); other work is the system's to do.
      cancellable: readable && t.status === 'queued' && !!t.ordered_by && ['patrol', 'write', 'parse'].includes(t.kind),
    };
  });
}

// ?status=running|queued|failed|done, ?lane=, ?page= from 1. Newest first; what runs by when it started.
adminOps.get('/tasks', async (c) => {
  const viewer = c.get('viewer');
  const status = (TASK_STATES as readonly string[]).includes(c.req.query('status') ?? '')
    ? (c.req.query('status') as TaskState)
    : 'running';
  const lane = (LANES as readonly string[]).includes(c.req.query('lane') ?? '') ? (c.req.query('lane') as Lane) : null;
  const { page, size, offset } = pageOf(c.req.query('page'), TASKS_PER_PAGE, TASKS_PER_PAGE, TASKS_PER_PAGE);
  const where = sql`t.status = ${status} ${lane ? sql`and t.lane = ${lane}` : sql``}`;
  // Waiting work in the order it will start; the rest newest first.
  const order =
    status === 'queued'
      ? sql`t.priority, t.turn, t.id`
      : sql`coalesce(t.finished_at, t.started_at, t.created_at) desc, t.id desc`;
  const [rows, counts] = await Promise.all([
    sql<
      TaskRow[]
    >`select ${taskColumns} from ${taskFrom} where ${where} order by ${order} limit ${size} offset ${offset}`,
    sql<
      { status: string; lane: Lane; n: number }[]
    >`select status, lane, count(*)::int as n from tasks where status = any(${[...TASK_STATES]}) group by status, lane`,
  ]);
  const count = (s: string, l: Lane | null) =>
    counts.filter((x) => x.status === s && (!l || x.lane === l)).reduce((a, x) => a + x.n, 0);
  return c.json({
    at: new Date().toISOString(),
    status,
    lane,
    page,
    size,
    total: count(status, lane),
    // For the filters: how many of each state, in the chosen lane; and of the chosen state, in each lane.
    counts: Object.fromEntries(TASK_STATES.map((s) => [s, count(s, lane)])),
    lanes: Object.fromEntries(LANES.map((l) => [l, count(status, l)])),
    tasks: await shape(viewer, rows, c.get('locale')),
  });
});

/** What a finished task did, in numbers that mean something to a person. Strings are left out: they quote what was read. */
function resultOf(
  kind: string,
  raw: unknown,
): Record<string, number | boolean | null> | Array<Record<string, number | boolean | string | null>> | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  if (kind === 'write' && Array.isArray(r.variants)) {
    return (r.variants as Array<Record<string, unknown>>).slice(0, 8).map((v) => {
      const verify = (v.verify ?? {}) as Record<string, unknown>;
      const claims = (v.claims ?? {}) as Record<string, unknown>;
      return {
        seq: n(v.seq),
        article: typeof v.article === 'string' ? v.article : null,
        held: v.held === true,
        sections: n(v.sections),
        checked: n(verify.checked),
        supported: n(verify.ok),
        unsupported: n(verify.unsupported),
        unverified: n(verify.unverified),
        dropped: n(claims.dropped),
        cited: n(v.cited_segments),
      };
    });
  }
  const pick: Record<string, string[]> = {
    parse: ['segments', 'tokens'],
    index_document: ['indexed', 'removed'],
    plan: ['queued', 'placed', 'dropped'],
    discover: ['asked', 'candidates'],
    link: ['created'],
  };
  const keys = pick[kind];
  if (!keys) return null;
  const out: Record<string, number | boolean | null> = {};
  for (const k of keys) out[k] = typeof r[k] === 'boolean' ? (r[k] as boolean) : n(r[k]);
  if (kind === 'parse' && r.figures && typeof r.figures === 'object') {
    const f = r.figures as Record<string, unknown>;
    out.figures_read = n(f.read);
    out.figures_failed = n(f.failed);
  }
  return out;
}

adminOps.get('/tasks/:id', async (c) => {
  const viewer = c.get('viewer');
  const id = c.req.param('id');
  if (!/^\d{1,18}$/.test(id)) throw new Refuse(404, 'admin.task.missing');
  const [row] = await sql<Array<TaskRow & { result: unknown; topic_kind: string | null }>>`
    select ${taskColumns}, t.result, (select k.kind from topics k where t.kind = 'write' and k.id = t.key) as topic_kind from ${taskFrom} where t.id = ${id}`;
  if (!row) throw new Refuse(404, 'admin.task.missing');
  const [task] = await shape(viewer, [row], c.get('locale'));
  const readable = !task!.restricted;
  const [calls, inputs] = await Promise.all([
    sql<
      {
        purpose: string;
        model: string;
        calls: number;
        failed: number;
        tokens: string;
        estimated: number;
        usd: number | null;
        unpriced: number;
        ms: string;
      }[]
    >`
      select purpose, model, count(*)::int as calls, count(*) filter (where not ok)::int as failed, coalesce(sum(prompt_tokens + completion_tokens), 0)::text as tokens,
             count(*) filter (where not usage_reported)::int as estimated, coalesce(sum(cost_usd), 0)::float8 as usd, count(*) filter (where cost_usd is null)::int as unpriced,
             coalesce(sum(latency_ms), 0)::text as ms
      from llm_calls where task_id = ${id} group by purpose, model order by count(*) desc`,
    readable ? inputsOf(viewer, row) : Promise.resolve(null),
  ]);
  return c.json({
    at: new Date().toISOString(),
    task: {
      ...task,
      topic_kind: readable ? row.topic_kind : null,
      inputs,
      result: readable && row.status === 'done' ? resultOf(row.kind, row.result) : null,
      calls: calls.map((x) => ({ purpose: x.purpose, model: x.model, ms: Number(x.ms), ...spendOf(x) })),
    },
  });
});

/**
 * The versions a task works from, for a task this administrator may read: the file read in, the
 * source planned, the page and the sources it is written from. Sources this administrator may not
 * read are counted, not named.
 */
async function inputsOf(viewer: Viewer, t: TaskRow) {
  if (t.kind === 'parse' || t.kind === 'link') {
    const [v] = await sql<
      {
        id: string;
        document_id: string | null;
        filename: string;
        format: string | null;
        created_at: Date;
        seq: number | null;
        extraction: string | null;
      }[]
    >`
      select v.id, v.document_id, v.filename, v.format, v.created_at, v.extraction->>'status' as extraction,
             (select count(*)::int from document_versions w where w.document_id = v.document_id and w.created_at <= v.created_at) as seq
      from document_versions v where v.id = ${t.key}`;
    return v
      ? {
          version: {
            id: v.id,
            document_id: v.document_id,
            filename: v.filename,
            format: v.format,
            received_at: v.created_at,
            seq: v.document_id ? v.seq : null,
            extraction: v.extraction,
          },
        }
      : null;
  }
  if (['plan', 'index_document', 'relate', 'profile', 'records'].includes(t.kind)) {
    const [d] = await sql<{ id: string; current_version_id: string | null; versions: number }[]>`
      select d.id, d.current_version_id, (select count(*)::int from document_versions v where v.document_id = d.id) as versions from documents d where d.id = ${t.key}`;
    return d ? { source: { id: d.id, version_id: d.current_version_id, versions: d.versions } } : null;
  }
  if (t.kind === 'write') {
    const [pages, sources] = await Promise.all([
      sql<{ id: string; title: string; seq: number | null; required_audiences: string[]; level: number }[]>`
        select a.id, a.title, r.seq, a.required_audiences, a.level from articles a left join revisions r on r.id = a.current_revision_id
        where a.topic_id = ${t.key} and a.status <> 'retired' order by a.created_at`,
      sql<{ id: string; title: string; audience_id: string; level: number; versions: number }[]>`
        select d.id, d.title, d.audience_id, d.level, (select count(*)::int from document_versions v where v.document_id = d.id) as versions
        from documents d where d.id in (select te.document_id from topic_evidence te where te.topic_id = ${t.key}
                                         union select k.document_id from topics k where k.id = ${t.key} and k.document_id is not null)
        order by d.title limit 200`,
    ]);
    const readablePages = pages.filter((p) => canSee(viewer, p));
    const readableSources = sources.filter((s) =>
      canSee(viewer, { required_audiences: [s.audience_id], level: s.level }),
    );
    return {
      pages: readablePages.map((p) => ({ id: p.id, title: p.title, seq: p.seq })),
      pages_restricted: pages.length - readablePages.length,
      sources: readableSources.slice(0, 20).map((s) => ({ id: s.id, title: s.title, versions: s.versions })),
      sources_more: Math.max(0, readableSources.length - 20),
      sources_restricted: sources.length - readableSources.length,
    };
  }
  return null;
}

// ───────────────────────── settings history ─────────────────────────

/**
 * Changes to the settings an administrator controls, newest first (?key=, ?page=). Collections a
 * setting names are named only if this administrator may read them, and counted otherwise.
 */
adminOps.get('/settings', async (c) => {
  const viewer = c.get('viewer');
  const { page, size, offset } = pageOf(c.req.query('page'), c.req.query('size'), 30, 100);
  const key = c.req.query('key');
  const where = key ? sql`where key = ${key}` : sql``;
  const [changes, [total], current] = await Promise.all([
    sql<
      {
        id: string;
        at: Date;
        key: string;
        actor_login: string | null;
        actor_name: string | null;
        before: unknown;
        after: unknown;
        redacted: boolean;
      }[]
    >`
      select id::text, at, key, actor_login, actor_name, before, after, redacted from settings_changes ${where} order by at desc, id desc limit ${size} offset ${offset}`,
    sql<{ n: number }[]>`select count(*)::int as n from settings_changes ${where}`,
    sql<{ key: string; updated_at: Date; by_name: string | null }[]>`
      select s.key, s.updated_at, u.name as by_name from settings s left join users u on u.id = s.updated_by order by s.key`,
  ]);
  // Lists of collections (where the agents explore) are shown by name, for those this administrator may read.
  const named = new Set<string>();
  for (const ch of changes)
    for (const v of [ch.before, ch.after])
      if (Array.isArray(v)) for (const x of v) if (typeof x === 'string') named.add(x);
  const readable = await readableCollectionIds(viewer, [...named]);
  const names = readable.size
    ? new Map(
        (
          await sql<{ id: string; name: string }[]>`select id, name from collections where id = any(${[...readable]})`
        ).map((r) => [r.id, r.name]),
      )
    : new Map<string, string>();
  const collections = (v: unknown) =>
    Array.isArray(v)
      ? {
          names: v.filter((x): x is string => typeof x === 'string' && names.has(x)).map((x) => names.get(x)!),
          hidden: v.filter((x) => typeof x !== 'string' || !names.has(x)).length,
        }
      : v;
  return c.json({
    changes: changes.map((ch) => ({ ...ch, before: collections(ch.before), after: collections(ch.after) })),
    total: total?.n ?? 0,
    page,
    size,
    current,
  });
});
