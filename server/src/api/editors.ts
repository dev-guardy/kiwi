/**
 * Agents (editor profiles) for administrators, over HTTP. Mounted at /api/admin/editors.
 *
 *   GET    /                    every agent with what it is doing and why it rests, the examples, the choices and their bounds
 *   POST   /                    add one: { preset } | { clone: id } | { fields }, and { paused: true } to add it paused
 *   POST   /import              add one from an exported file: { file, name?, paused? }
 *   POST   /effects             { id?, fields }: what a profile being edited would change, before it is saved
 *   GET    /:id                 one agent: its profile, history, recent work, reviews, indicators, memory counts
 *   PATCH  /:id                 change it: { version, fields } (refused when someone saved in between)
 *   POST   /:id/status          { status: active | paused | archived, pause_mode: now | after_task }
 *   POST   /:id/defaults        { version }: its example's settings again (name, icon, introduction and scope kept)
 *   POST   /:id/default         the agent work is done as when no agent is named
 *   GET    /:id/export          the file to import elsewhere
 *   GET    /:id/work            the office's view: its task now and why it took it, its steps, results, failures and holds
 *   GET    /:id/memory          its memory, entries this administrator may read;  DELETE: forget all of it
 *   POST   /trials              { sample, profiles }: a trial of agents side by side, published nowhere (agents/trial.ts)
 *   GET    /trials, /trials/:id, /trials/samples (waiting proposals a trial can be run on)
 *   GET    /twins               concepts an organiser found to be the same, waiting for a person
 *   POST   /twins/decide        { a, b, merge }: a person merges the pair or keeps it apart
 *
 * Changing how many runners there are is elsewhere (api/admin.ts, /agents): it never adds or
 * removes an agent. What an agent's work cost is read from its calls; a call whose provider
 * reported no cost is counted as such, never as costing 0.
 */

import { Hono } from 'hono';
import { spendToday } from '../agents/current.ts';
import { restingWhy } from '../agents/dispatch.ts';
import { resetMemory } from '../agents/memory.ts';
import {
  claimPlan,
  discoveryChoice,
  leaningNumbers,
  organiseParams,
  reviewParams,
  writerStyle,
} from '../agents/params.ts';
import {
  cleanFields,
  DEFAULT_LIMITS,
  DEFAULT_MEMORY,
  DISPOSITION_CHOICES,
  exportFile,
  fieldsOf,
  ICONS,
  importFile,
  LIMIT_RANGE,
  MAX,
  MEMORY_RANGE,
  NEUTRAL,
  type Profile,
  presetFields,
  presetOf,
  ROLES,
} from '../agents/profiles.ts';
import {
  AgentRefusal,
  agentById,
  agentHistory,
  allAgents,
  createAgent,
  forgetAgents,
  makeDefault,
  ProfileInvalid,
  presetList,
  presetWords,
  restoreDefaults,
  setAgentStatus,
  updateAgent,
} from '../agents/store.ts';
import { startTrial, TRIAL_MAX_AGENTS, type TrialSample, trialUse } from '../agents/trial.ts';
import { leansTo, officeChanged } from '../agents/view.ts';
import { canSee } from '../auth/acl.ts';
import { readableTasks, taskRef } from '../auth/readable.ts';
import { loadProposal } from '../compile/approve.ts';
import { type DiscoveryParams, discoveryParams } from '../compile/discovery-params.ts';
import { sql } from '../db.ts';
import type { Key } from '../i18n/index.ts';
import { currentPause } from '../pause.ts';
import { decideTwin } from '../review/organise.ts';
import { aiApproval, aiPublish, importantPublish, unsettledPublish } from '../settings.ts';
import { BAND } from '../tasks/schedule.ts';
import { errorMessage, log } from '../util/log.ts';
import { type Ctx, type Env, Refuse, refuse, refused } from './context.ts';

export const editorsAdmin = new Hono<Env>();

editorsAdmin.onError((e, c) => {
  if (e instanceof Refuse) return refused(c, e);
  if (e instanceof AgentRefusal)
    return refuse(c, e.why === 'missing' ? 404 : 409, `agents.refuse.${e.why}` as Key, {}, { why: e.why });
  if (e instanceof ProfileInvalid) {
    const t = c.get('t');
    const exact = `agents.field.${e.field}`;
    const label = t.has(exact) ? exact : `agents.field.${e.field.split('.')[0]}`;
    return refuse(c, 400, `agents.invalid.${e.why}` as Key, { label, max: e.max ?? 0 }, { field: e.field });
  }
  log.error('request failed', { path: c.req.path, error: errorMessage(e) });
  return refuse(c, 500, 'error.failed');
});

editorsAdmin.use('*', async (c, next) => {
  if (!c.get('viewer')?.isAdmin) return refuse(c, 403, 'auth.adminsOnly');
  return next();
});

const by = (c: Ctx) => ({ id: c.get('viewer').userId || null, name: c.get('viewer').name || null });
const body = async (c: Ctx): Promise<Record<string, unknown>> => {
  const b = await c.req.json().catch(() => null);
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Refuse(400, 'error.badRequest');
  return b as Record<string, unknown>;
};
const found = async (id: string): Promise<Profile> => {
  const p = await agentById(id);
  if (!p) throw new AgentRefusal('missing');
  return p;
};

/** The collections this administrator may read, as the collections list decides (api/app.ts): an administrator is a reader like any other. */
async function readableCollections(c: Ctx): Promise<Array<{ id: string; name: string }>> {
  const viewer = c.get('viewer');
  const rows = await sql<
    { id: string; name: string; audience_id: string; level: number }[]
  >`select id, name, audience_id, level from collections order by name`;
  return rows
    .filter((r) => canSee(viewer, { required_audiences: [r.audience_id], level: r.level }))
    .map(({ id, name }) => ({ id, name }));
}

/**
 * A profile's scope as this administrator may save it. They name only collections they may read;
 * one they may not read that the scope already named (set by someone who may) stays, since they
 * can neither see it nor decide about it. "Every collection" names none and is always allowed.
 * Refused the same way for a collection that does not exist, so that the answer tells nothing.
 */
async function scopeAllowed<F extends Pick<Profile, 'scope'>>(c: Ctx, fields: F, had: string[] | null): Promise<F> {
  const named = fields.scope.collections;
  if (!named) return fields;
  const may = new Set((await readableCollections(c)).map((x) => x.id));
  const before = new Set(had ?? []);
  if (named.some((id) => !may.has(id) && !before.has(id))) throw new ProfileInvalid('scope.collections', 'unreadable');
  const kept = (had ?? []).filter((id) => !may.has(id));
  return { ...fields, scope: { ...fields.scope, collections: [...new Set([...named, ...kept])] } };
}

/**
 * What a profile makes the code do, for the editor's "what this changes" lines: the parameters, not
 * a description of them; and the number each leaning sets, for its sheet. `wiki`: the wiki's own
 * discovery setting, which a middle choice keeps.
 */
function effects(
  p: Pick<Profile, 'roles' | 'dispositions' | 'limits' | 'style_note'> & Partial<Pick<Profile, 'preset'>>,
  wiki: DiscoveryParams,
) {
  const plan = claimPlan(p, BAND);
  return {
    kinds: plan.kinds,
    prefers: plan.windows.map((w) => w.name),
    discovery: discoveryChoice(p.dispositions),
    review: reviewParams(p.dispositions),
    style: writerStyle(p),
    organise: organiseParams(p.dispositions),
    numbers: leaningNumbers(p.dispositions, wiki),
  };
}

/** An agent was added or changed: the office shows it now, not at its next look. */
const told = <T>(made: T): T => {
  officeChanged();
  return made;
};

/** What each agent is doing now: tasks running as it, and why it is not taking work if it is not. */
async function states(agents: Profile[]) {
  const running = await sql<
    { profile_id: string; n: number }[]
  >`select profile_id, count(*)::int as n from tasks where status = 'running' and profile_id is not null group by profile_id`;
  // Only reviews are meant for one agent (review/gate.ts): reading the queued reviews alone stays
  // small however many pages are waiting to be written (index tasks_kind_pick).
  const queuedFor = await sql<{ for_profile: string; n: number }[]>`
    select for_profile, count(*)::int as n from tasks where status = 'queued' and kind = 'review' and for_profile is not null group by for_profile`;
  const spend = await spendToday();
  const now = new Date();
  const paused = !!(await currentPause());
  return new Map(
    agents.map((a) => [
      a.id,
      {
        running: running.find((r) => r.profile_id === a.id)?.n ?? 0,
        waiting_for_it: queuedFor.find((r) => r.for_profile === a.id)?.n ?? 0,
        resting: paused ? 'install_paused' : restingWhy(a, now, spend.get(a.id)),
        today: spend.get(a.id) ?? { tokens: 0, calls: 0 },
        // Not a job: any agent does any work. What its temperament reaches for first when several wait.
        leans_to: leansTo(a.dispositions),
      },
    ]),
  );
}

editorsAdmin.get('/', async (c) => {
  forgetAgents();
  const agents = await allAgents();
  const archived = await sql<
    { id: string }[]
  >`select id from editor_profiles where status = 'archived' order by updated_at desc limit 50`;
  const all = [
    ...agents,
    ...(await Promise.all(archived.map((r) => agentById(r.id)))).filter((x): x is Profile => !!x),
  ];
  const st = await states(all);
  // Only what this administrator may read: a collection's name is part of what it holds.
  const collections = await readableCollections(c);
  const languages = await sql<{ lang: string; n: number }[]>`
    select l as lang, count(*)::int as n from document_profiles dp cross join lateral jsonb_array_elements_text(coalesce(dp.profile->'languages'->'value', '[]'::jsonb)) l
    group by l order by n desc limit 20`;
  const wiki = await discoveryParams();
  return c.json({
    agents: all.map((a) => ({ ...a, state: st.get(a.id), effects: effects(a, wiki) })),
    presets: presetList(c.get('locale')),
    choices: {
      roles: ROLES,
      dispositions: DISPOSITION_CHOICES,
      neutral: NEUTRAL,
      icons: ICONS,
      limits: LIMIT_RANGE,
      memory: MEMORY_RANGE,
      max: MAX,
      defaults: { limits: DEFAULT_LIMITS, memory: DEFAULT_MEMORY },
    },
    // The operating policy every agent works under, which no profile changes (settings, AI tab).
    policy: {
      publish: await aiPublish(),
      important: await importantPublish(),
      approval: await aiApproval(),
      unsettled: await unsettledPublish(),
      paused: !!(await currentPause()),
    },
    collections,
    languages: languages.map((l) => l.lang),
    trial_max: TRIAL_MAX_AGENTS,
  });
});

editorsAdmin.post('/', async (c) => {
  const b = await body(c);
  const locale = c.get('locale');
  let created: Profile;
  if (typeof b.clone === 'string') {
    const src = await found(b.clone);
    const name = typeof b.name === 'string' && b.name.trim() ? b.name : `${src.name} 2`;
    // A copy is a new profile: it may name only collections the one copying may read.
    created = await createAgent(await scopeAllowed(c, cleanFields({ name }, { ...fieldsOf(src), name }), null), {
      preset: src.preset,
      by: by(c),
      action: 'cloned',
      paused: b.paused === true,
    });
  } else {
    const preset = presetOf(typeof b.preset === 'string' ? b.preset : 'general');
    if (!preset) throw new Refuse(400, 'error.badRequest');
    const words = presetWords(preset.key, locale);
    const base = presetFields(preset, words.name, words.intro);
    created = await createAgent(await scopeAllowed(c, cleanFields(b.fields ?? {}, base), null), {
      preset: preset.key,
      by: by(c),
      paused: b.paused === true,
    });
  }
  return c.json(told(created), 201);
});

/** What a profile being edited would make the code do, before it is saved: { fields } over the agent's own (or the general example's). Nothing is stored. */
editorsAdmin.post('/effects', async (c) => {
  const b = await body(c);
  const base = typeof b.id === 'string' ? fieldsOf(await found(b.id)) : presetFields(presetOf('general')!, '-', '');
  const fields = cleanFields(b.fields ?? {}, base);
  return c.json(effects(fields, await discoveryParams()));
});

editorsAdmin.post('/import', async (c) => {
  const b = await body(c);
  const general = presetOf('general')!;
  const { fields, preset } = importFile(b.file, presetFields(general, '-', ''));
  const name = typeof b.name === 'string' && b.name.trim() ? b.name : fields.name;
  return c.json(
    told(
      await createAgent(await scopeAllowed(c, cleanFields({ name }, fields), null), {
        preset,
        by: by(c),
        action: 'imported',
        paused: b.paused === true,
      }),
    ),
    201,
  );
});

// ───────────────────────── trials ─────────────────────────
// Before /:id, so that "trials" is not read as an agent's id.

editorsAdmin.get('/trials', async (c) => {
  const rows = await sql<
    {
      id: string;
      sample: TrialSample;
      profile_ids: string[];
      status: string;
      estimate: unknown;
      error: string | null;
      created_at: Date;
      finished_at: Date | null;
      required_audiences: string[];
      level: number;
    }[]
  >`
    select id, sample, profile_ids, status, estimate, error, created_at, finished_at, required_audiences, level from agent_trials order by created_at desc limit 20`;
  const viewer = c.get('viewer');
  const shown = rows.filter((r) => r.sample.kind === 'discovery' || canSee(viewer, r));
  const ids = shown.flatMap((r) => (r.sample.kind === 'proposal' ? [r.sample.proposal_id] : []));
  const titles = new Map(
    (ids.length
      ? await sql<{ id: string; title: string }[]>`select id, title from proposals where id = any(${ids})`
      : []
    ).map((p) => [p.id, p.title]),
  );
  return c.json({
    trials: shown.map(({ required_audiences: _a, level: _l, ...r }) => ({
      ...r,
      title: r.sample.kind === 'proposal' ? (titles.get(r.sample.proposal_id) ?? null) : null,
    })),
  });
});

/** Proposals a trial can be run on: waiting ones this administrator may read, newest first, with why they wait. */
editorsAdmin.get('/trials/samples', async (c) => {
  const viewer = c.get('viewer');
  const rows = await sql<
    {
      id: string;
      title: string;
      created_at: Date;
      importance: Array<{ rule: string }>;
      author: string | null;
      required_audiences: string[];
      level: number;
    }[]
  >`
    select p.id, p.title, p.created_at, p.importance, e.name as author, p.required_audiences, p.level
    from proposals p left join editor_profiles e on e.id = p.author_profile_id
    where p.status = 'pending' order by p.created_at desc limit 200`;
  const shown = rows.filter((r) => canSee(viewer, r)).slice(0, 30);
  return c.json({
    proposals: shown.map((r) => ({
      id: r.id,
      title: r.title,
      created_at: r.created_at,
      important: r.importance.map((i) => i.rule),
      author: r.author,
    })),
  });
});

editorsAdmin.post('/trials', async (c) => {
  const b = await body(c);
  const viewer = c.get('viewer');
  const profiles = Array.isArray(b.profiles) ? b.profiles.filter((x): x is string => typeof x === 'string') : [];
  const s = (b.sample ?? {}) as Record<string, unknown>;
  let sample: TrialSample;
  let perm = { required_audiences: [] as string[], level: 0 };
  if (s.kind === 'proposal' && typeof s.proposal_id === 'string') {
    const p = await loadProposal(s.proposal_id);
    // A trial on what the administrator may not read is refused as if it did not exist.
    if (!p || !canSee(viewer, p)) throw new Refuse(404, 'error.notFound');
    sample = { kind: 'proposal', proposal_id: p.id };
    perm = { required_audiences: p.required_audiences, level: p.level };
  } else if (s.kind === 'discovery') {
    sample = {
      kind: 'discovery',
      seed:
        typeof s.seed === 'string' && /^[a-z0-9]{1,32}$/.test(s.seed)
          ? s.seed
          : Math.random().toString(36).slice(2, 12),
    };
  } else throw new Refuse(400, 'error.badRequest');
  return c.json(await startTrial({ sample, profileIds: profiles, by: by(c), ...perm }), 202);
});

editorsAdmin.get('/trials/:id', async (c) => {
  const [t] = await sql<
    {
      id: string;
      sample: TrialSample;
      profile_ids: string[];
      status: string;
      estimate: unknown;
      results: Array<Record<string, unknown>>;
      error: string | null;
      task_id: string | null;
      created_at: Date;
      finished_at: Date | null;
      required_audiences: string[];
      level: number;
    }[]
  >`
    select id, sample, profile_ids, status, estimate, results, error, task_id::text, created_at, finished_at, required_audiences, level from agent_trials where id = ${c.req.param('id')}`;
  const viewer = c.get('viewer');
  if (!t || (t.sample.kind === 'proposal' && !canSee(viewer, t))) return refuse(c, 404, 'error.notFound');
  // Documents named by a round of looking are shown by title to those who may read them, and counted for the rest.
  const docIds = [
    ...new Set(
      t.results.flatMap((r) =>
        ((r.candidates as Array<{ documents: string[] }> | undefined) ?? []).flatMap((x) => x.documents),
      ),
    ),
  ];
  const docs = docIds.length
    ? await sql<
        { id: string; title: string; audience_id: string; level: number }[]
      >`select id, title, audience_id, level from documents where id = any(${docIds})`
    : [];
  const titles = new Map(
    docs
      .filter((d) => canSee(viewer, { required_audiences: [d.audience_id], level: d.level }))
      .map((d) => [d.id, d.title]),
  );
  const results = t.results.map((r) => ({
    ...r,
    ...(r.candidates
      ? {
          candidates: (r.candidates as Array<{ key: string; starts: string[]; documents: string[] }>).map((x) => ({
            key: x.key,
            starts: x.starts,
            documents: x.documents.map((d) => titles.get(d)).filter(Boolean),
            hidden: x.documents.filter((d) => !titles.has(d)).length,
          })),
        }
      : {}),
  }));
  const { required_audiences: _a, level: _l, task_id, ...rest } = t;
  const [p] =
    t.sample.kind === 'proposal'
      ? await sql<{ title: string }[]>`select title from proposals where id = ${t.sample.proposal_id}`
      : [];
  return c.json({ ...rest, title: p?.title ?? null, results, used: await trialUse(task_id) });
});

// ───────────────────────── concepts found to be the same ─────────────────────────

editorsAdmin.get('/twins', async (c) => {
  const viewer = c.get('viewer');
  const rows = await sql<
    {
      a_id: string;
      b_id: string;
      shared: number;
      name_similarity: number;
      status: string;
      profile_id: string | null;
      created_at: Date;
      a_name: string;
      b_name: string;
      a_req: string[] | null;
      a_level: number | null;
      b_req: string[] | null;
      b_level: number | null;
    }[]
  >`
    select t.a_id, t.b_id, t.shared, t.name_similarity, t.status, t.profile_id, t.created_at, ta.name as a_name, tb.name as b_name,
           aa.required_audiences as a_req, aa.level as a_level, ab.required_audiences as b_req, ab.level as b_level
    from concept_twins t join topics ta on ta.id = t.a_id join topics tb on tb.id = t.b_id
    left join lateral (select required_audiences, level from articles where topic_id = t.a_id and status <> 'retired' order by cardinality(required_audiences) limit 1) aa on true
    left join lateral (select required_audiences, level from articles where topic_id = t.b_id and status <> 'retired' order by cardinality(required_audiences) limit 1) ab on true
    where t.status = 'suggested' order by t.created_at desc limit 100`;
  // A concept is named to those who may read a page of it.
  const shown = rows.filter(
    (r) =>
      r.a_req &&
      r.b_req &&
      canSee(viewer, { required_audiences: r.a_req, level: r.a_level ?? 0 }) &&
      canSee(viewer, { required_audiences: r.b_req, level: r.b_level ?? 0 }),
  );
  return c.json({
    twins: shown.map((r) => ({
      a: { id: r.a_id, name: r.a_name },
      b: { id: r.b_id, name: r.b_name },
      shared: r.shared,
      similarity: r.name_similarity,
      by: r.profile_id,
      at: r.created_at,
    })),
    hidden: rows.length - shown.length,
  });
});

/** A person's answer to a suggested pair: { a, b, merge }. Only for pairs this administrator may read both sides of. */
editorsAdmin.post('/twins/decide', async (c) => {
  const b = await body(c);
  const ids = [b.a, b.b].filter((x): x is string => typeof x === 'string');
  if (ids.length !== 2 || typeof b.merge !== 'boolean') throw new Refuse(400, 'error.badRequest');
  const viewer = c.get('viewer');
  const sides = await sql<{ topic_id: string; required_audiences: string[]; level: number }[]>`
    select distinct on (topic_id) topic_id, required_audiences, level from articles
    where topic_id = any(${ids}) and status <> 'retired' order by topic_id, cardinality(required_audiences)`;
  if (sides.length !== 2 || !sides.every((s) => canSee(viewer, s))) throw new Refuse(404, 'error.notFound');
  if (!(await decideTwin(ids[0]!, ids[1]!, b.merge, viewer.userId || null)))
    throw new Refuse(409, 'agents.refuse.twinGone');
  log.info('concept pair decided', { a: ids[0], b: ids[1], merge: b.merge, by: viewer.userId });
  return c.json({ ok: true });
});

// ───────────────────────── one agent ─────────────────────────

/** Indicators of how an agent's work has gone, each with what it is counted over. Never folded into one score. */
async function indicators(id: string) {
  const [work] = await sql<{ done: number; failed: number; limited: number }[]>`
    select count(*) filter (where status = 'done')::int as done, count(*) filter (where status = 'failed')::int as failed,
           count(*) filter (where status = 'failed' and last_error like '%limit per task%')::int as limited
    from tasks where profile_id = ${id} and created_at > now() - interval '30 days'`;
  const [authored] = await sql<
    { proposed: number; approved: number; rejected: number; waiting: number; by_agent: number }[]
  >`
    select count(*)::int as proposed, count(*) filter (where status = 'approved' and decided_by_profile is null)::int as approved,
           count(*) filter (where status = 'rejected')::int as rejected, count(*) filter (where status = 'pending')::int as waiting,
           count(*) filter (where status = 'approved' and decided_by_profile is not null)::int as by_agent
    from proposals where author_profile_id = ${id} and created_at > now() - interval '30 days'`;
  const [reviews] = await sql<
    {
      reviews: number;
      passed: number;
      changed: number;
      held: number;
      person: number;
      independent: number;
      with_counter: number;
    }[]
  >`
    select count(distinct proposal_id)::int as reviews,
           count(*) filter (where outcome = 'passed')::int as passed, count(*) filter (where outcome = 'changes_applied')::int as changed,
           count(*) filter (where outcome = 'held')::int as held, count(*) filter (where outcome = 'ask_person')::int as person,
           count(*) filter (where not same_model and not same_sources)::int as independent,
           count(*) filter (where jsonb_path_exists(items, '$[*] ? (@.counter.size() > 0)'))::int as with_counter
    from proposal_reviews where reviewer_profile_id = ${id} and created_at > now() - interval '30 days'`;
  const [spend] = await sql<
    { calls: number; tokens: number; usd: number | null; unpriced: number; estimated: number }[]
  >`
    select count(*)::int as calls, coalesce(sum(prompt_tokens + completion_tokens), 0)::int as tokens, sum(cost_usd)::float8 as usd,
           count(*) filter (where cost_usd is null)::int as unpriced, count(*) filter (where not usage_reported)::int as estimated
    from llm_calls where profile_id = ${id} and created_at > now() - interval '7 days'`;
  return {
    days: 30,
    work,
    authored,
    reviews,
    spend: { days: 7, ...spend, usd: spend && spend.calls > spend.unpriced ? spend.usd : null },
  };
}

editorsAdmin.get('/:id', async (c) => {
  const p = await found(c.req.param('id'));
  const st = (await states([p])).get(p.id);
  const memory = await sql<
    { kind: string; n: number }[]
  >`select kind, count(*)::int as n from agent_memory where profile_id = ${p.id} group by kind`;
  return c.json({
    agent: { ...p, state: st, effects: effects(p, await discoveryParams()) },
    history: await agentHistory(p.id, 30),
    indicators: await indicators(p.id),
    memory: Object.fromEntries(memory.map((m) => [m.kind, m.n])),
  });
});

editorsAdmin.patch('/:id', async (c) => {
  const b = await body(c);
  const version = Number(b.version);
  if (!Number.isInteger(version)) throw new Refuse(400, 'error.badRequest');
  const sent = (b.fields && typeof b.fields === 'object' ? b.fields : {}) as Record<string, unknown>;
  if (sent.scope === undefined) return c.json(told(await updateAgent(c.req.param('id'), sent, version, by(c))));
  // The scope sent, checked as a form is (cleanFields), then for what this administrator may name.
  const p = await found(c.req.param('id'));
  const { scope } = await scopeAllowed(c, cleanFields({ scope: sent.scope }, fieldsOf(p)), p.scope.collections);
  return c.json(told(await updateAgent(p.id, { ...sent, scope }, version, by(c))));
});

editorsAdmin.post('/:id/status', async (c) => {
  const b = await body(c);
  const status = b.status === 'active' || b.status === 'paused' || b.status === 'archived' ? b.status : null;
  if (!status) throw new Refuse(400, 'error.badRequest');
  const mode = b.pause_mode === 'now' ? 'now' : 'after_task';
  return c.json(told(await setAgentStatus(c.req.param('id'), status, mode, by(c))));
});

editorsAdmin.post('/:id/defaults', async (c) => {
  const b = await body(c);
  return c.json(told(await restoreDefaults(c.req.param('id'), Number(b.version), by(c))));
});

editorsAdmin.post('/:id/default', async (c) => c.json(told(await makeDefault(c.req.param('id'), by(c)))));

editorsAdmin.get('/:id/export', async (c) => {
  const p = await found(c.req.param('id'));
  c.header('content-disposition', `attachment; filename="agent-${p.id}.json"`);
  return c.json(exportFile(p));
});

/**
 * What an agent is doing and has done, for the office (a later package draws it): its task now,
 * why it took it, the steps said while it ran, what came of its recent tasks, and what failed or
 * waits for a person. Names of pages and documents only for those who may read them.
 */
editorsAdmin.get('/:id/work', async (c) => {
  const p = await found(c.req.param('id'));
  const viewer = c.get('viewer');
  const tasks = await sql<
    {
      id: string;
      kind: string;
      key: string;
      status: string;
      chosen: unknown;
      started_at: Date | null;
      finished_at: Date | null;
      last_error: string | null;
      result: Record<string, unknown> | null;
      title: string | null;
      req: string[] | null;
      lvl: number | null;
    }[]
  >`
    select t.id::text, t.kind, t.key, t.status, t.chosen, t.started_at, t.finished_at, left(t.last_error, 200) as last_error, t.result,
           coalesce(pr.title, a.title) as title, coalesce(pr.required_audiences, a.required_audiences) as req, coalesce(pr.level, a.level) as lvl
    from tasks t
    left join proposals pr on t.kind = 'review' and pr.id = t.key
    left join lateral (select title, required_audiences, level from articles where t.kind = 'write' and topic_id = t.key and status <> 'retired' order by cardinality(required_audiences) limit 1) a on true
    where t.profile_id = ${p.id} order by t.id desc limit 40`;
  const named = (t: (typeof tasks)[number]) =>
    t.title && t.req && canSee(viewer, { required_audiences: t.req, level: t.lvl ?? 0 }) ? t.title : null;
  // A failure's text names what failed (a file, a source, a page): only for those who may read it.
  const open = await readableTasks(
    viewer,
    tasks.filter((t) => t.status === 'failed'),
  );
  // The feed keeps a few hundred events in all (agents/activity.ts, trimLog): read backwards, it is a short walk.
  const events = await sql<
    {
      verb: string;
      at: Date;
      subject_title: string | null;
      facts: unknown[] | null;
      required_audiences: string[];
      level: number;
    }[]
  >`
    select verb, at, subject_title, facts, required_audiences, level from agent_events where profile_id = ${p.id} order by id desc limit 30`;
  // What an event is about, and its facts (counts, a revision number), only to those who may read what it is about.
  const steps = events.map((e) => {
    const seen = canSee(viewer, e);
    return { verb: e.verb, at: e.at, title: seen ? e.subject_title : null, facts: seen ? (e.facts ?? []) : [] };
  });
  const holds = await sql<
    { id: string; title: string; review_stage: string; created_at: Date; required_audiences: string[]; level: number }[]
  >`
    select id, title, review_stage, created_at, required_audiences, level from proposals
    where status = 'pending' and (author_profile_id = ${p.id} and review_stage in ('held', 'none') or review_stage = 'in_review' and id in (select key from tasks where kind = 'review' and for_profile = ${p.id} and status = 'queued'))
    order by created_at desc limit 20`;
  const view = (t: (typeof tasks)[number]) => ({
    id: t.id,
    kind: t.kind,
    status: t.status,
    chosen: t.chosen,
    started_at: t.started_at,
    finished_at: t.finished_at,
    title: named(t),
    error: t.status === 'failed' && open.has(taskRef(t)) ? t.last_error : null,
  });
  return c.json({
    current: tasks.filter((t) => t.status === 'running').map(view),
    recent: tasks
      .filter((t) => t.status !== 'running' && t.status !== 'queued')
      .slice(0, 20)
      .map(view),
    failures: tasks
      .filter((t) => t.status === 'failed')
      .slice(0, 10)
      .map(view),
    steps,
    holds: holds.map((h) => ({
      id: h.id,
      title: canSee(viewer, h) ? h.title : null,
      stage: h.review_stage,
      at: h.created_at,
    })),
  });
});

editorsAdmin.get('/:id/memory', async (c) => {
  const p = await found(c.req.param('id'));
  const viewer = c.get('viewer');
  const rows = await sql<
    {
      id: string;
      kind: string;
      topic_id: string | null;
      claim: string | null;
      note: string;
      source: string;
      created_at: Date;
      resolved_at: Date | null;
      required_audiences: string[];
      level: number;
    }[]
  >`
    select id::text, kind, topic_id, data->>'claim' as claim, note, source, created_at, resolved_at, required_audiences, level
    from agent_memory where profile_id = ${p.id} order by id desc limit 100`;
  const shown = rows.filter((r) => canSee(viewer, r));
  return c.json({
    entries: shown.map(({ required_audiences: _a, level: _l, ...r }) => r),
    hidden: rows.length - shown.length,
    policy: p.memory,
  });
});

editorsAdmin.delete('/:id/memory', async (c) => {
  const p = await found(c.req.param('id'));
  const n = await resetMemory(p.id);
  log.info('agent memory reset', { agent: p.id, entries: n, by: c.get('viewer').userId });
  return c.json({ deleted: n });
});
