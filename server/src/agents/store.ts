/**
 * Agents as they are kept: every profile with its version, and every version that came before.
 *
 * A change is never written over: the profile row takes the new version and the history gets
 * a copy of it with who made it and which fields changed, so any piece of work can be traced to
 * the profile it was done under (tasks.profile_version, proposals.author_profile_version,
 * proposal_reviews.reviewer_version, revisions' meta.agent).
 *
 * Profiles are read by every claim of a task, so each process keeps them for a few seconds; a
 * change made here is seen at once by this process and within seconds by the others.
 */
import { sql, type Tx } from '../db.ts';
import { defaultLocale, type Locale, translator } from '../i18n/index.ts';
import { randomId } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import {
  changedFields,
  cleanFields,
  DEFAULT_LIMITS,
  DEFAULT_MEMORY,
  DEFAULT_SCOPE,
  DEFAULT_TOOLS,
  fieldsOf,
  KIND_ROLES,
  KINDS,
  type Kind,
  NEUTRAL,
  PRESETS,
  type Profile,
  type ProfileFields,
  ProfileInvalid,
  presetFields,
  presetOf,
  type Status,
} from './profiles.ts';

export interface By {
  id: string | null;
  name: string | null;
}

interface Row {
  id: string;
  version: number;
  name: string;
  icon: string;
  intro: string;
  status: Status;
  pause_mode: 'now' | 'after_task';
  preset: string | null;
  is_default: boolean;
  kind: string;
  roles: string[];
  dispositions: unknown;
  scope: unknown;
  model: string | null;
  tools: unknown;
  limits: unknown;
  memory: unknown;
  hours: unknown;
  style_note: string;
  updated_at: Date;
}

const BLANK: ProfileFields = {
  name: '-',
  icon: 'pen',
  intro: '',
  kind: 'wiki',
  roles: ['write'],
  dispositions: NEUTRAL,
  scope: DEFAULT_SCOPE,
  model: null,
  tools: DEFAULT_TOOLS,
  limits: DEFAULT_LIMITS,
  memory: DEFAULT_MEMORY,
  hours: null,
  style_note: '',
};

/** The settings read field by field from a stored row: one value this version does not understand does not take the others with it. */
const STORED: ReadonlyArray<keyof ProfileFields> = [
  'icon',
  'roles',
  'dispositions',
  'scope',
  'tools',
  'limits',
  'memory',
  'hours',
];

/**
 * A row as a profile. The texts (name, introduction, guidance, model) are taken as stored: they
 * were checked when saved, and a limit changed since must not hide an agent. Every setting is read
 * through the same checks as what is sent, one field at a time; a value this version does not
 * know (stored by a newer one, or a choice since renamed) falls back to the default of that field
 * alone, and is logged, so that what the code does is never something it does not understand.
 */
function fromRow(r: Row): Profile {
  // The kind first: which roles and dispositions mean anything follows from it.
  const kind = (KINDS as readonly string[]).includes(r.kind) ? (r.kind as Kind) : 'wiki';
  const texts = {
    name: r.name || '-',
    intro: r.intro ?? '',
    style_note: r.style_note ?? '',
    model: r.model ?? null,
    kind,
    roles: [...KIND_ROLES[kind]],
  };
  const fields: ProfileFields = { ...BLANK, ...texts };
  for (const key of STORED) {
    try {
      (fields as unknown as Record<string, unknown>)[key] = cleanFields(
        { [key]: r[key as keyof Row] },
        { ...BLANK, ...texts },
      )[key];
    } catch (e) {
      log.error('a stored agent setting was not understood: its default is used', {
        agent: r.id,
        field: key,
        error: errorMessage(e),
      });
    }
  }
  return {
    id: r.id,
    version: r.version,
    status: r.status,
    pause_mode: r.pause_mode,
    preset: r.preset,
    is_default: r.is_default,
    ...fields,
  };
}

const TTL_MS = 3000;
let cache: { at: number; list: Profile[] } | null = null;
export const forgetAgents = () => {
  cache = null;
};

/** Every agent that is not archived, the default first. Kept for a few seconds per process. */
export async function allAgents(): Promise<Profile[]> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.list;
  const rows = await sql<
    Row[]
  >`select * from editor_profiles where status <> 'archived' order by is_default desc, created_at, id`;
  cache = { at: Date.now(), list: rows.map(fromRow) };
  return cache.list;
}

/** One agent, archived or not, as stored now. */
export async function agentById(id: string, tx: Tx | typeof sql = sql): Promise<Profile | undefined> {
  const [r] = await tx<Row[]>`select * from editor_profiles where id = ${id}`;
  return r ? fromRow(r) : undefined;
}

/** A preset's name and introduction in one language. */
export function presetWords(key: string, locale: Locale = defaultLocale()): { name: string; intro: string } {
  const t = translator(locale);
  const name = `agents.preset.${key}.name`;
  const intro = `agents.preset.${key}.intro`;
  return { name: t.has(name) ? t(name) : key, intro: t.has(intro) ? t(intro) : '' };
}

/**
 * The agent work is done as when no runner names one (the command line, tests): made the first
 * time it is asked for, as one agent that does everything with every disposition in the middle,
 * which is how the install worked before agents had profiles.
 */
export async function defaultAgent(): Promise<Profile> {
  const listed = (await allAgents()).find((p) => p.is_default);
  if (listed) return listed;
  const [row] = await sql<Row[]>`select * from editor_profiles where is_default`;
  if (row) return fromRow(row);
  const general = presetOf('general')!;
  const words = presetWords('general');
  const fields = presetFields(general, words.name, words.intro);
  await sql.begin(async (tx) => {
    const made = await tx<{ id: string }[]>`
      insert into editor_profiles (id, name, icon, intro, preset, is_default, kind, roles, dispositions, scope, tools, limits, memory)
      values ('edp_general', ${fields.name}, ${fields.icon}, ${fields.intro}, 'general', true, ${fields.kind}, ${fields.roles}, ${tx.json(fields.dispositions as never)},
              ${tx.json(fields.scope as never)}, ${tx.json(fields.tools as never)}, ${tx.json(fields.limits as never)}, ${tx.json(fields.memory as never)})
      on conflict do nothing returning id`;
    if (made.length) await record(tx, 'edp_general', 1, 'created', [], fields, { id: null, name: null });
  });
  forgetAgents();
  const [again] = await sql<Row[]>`select * from editor_profiles where is_default`;
  return fromRow(again!);
}

/**
 * The general example's names before it was renamed. "편집자" / "Editor" is what a guest reads in
 * place of a person's name (a page's history), so an agent under that name read as a person.
 */
const FORMER_GENERAL: Array<[Locale, string]> = [
  ['ko', '편집자'],
  ['en', 'Editor'],
  ['ko', '일반 편집'],
  ['en', 'General editing'],
  // Named for a job until the editor-in-chief gave out the work (agents/orchestrator.ts).
  ['ko', '위키 편집자'],
  ['en', 'Wiki editor'],
];

/**
 * An agent of the general example still under a former name of it takes the example's name now,
 * in the same language, recorded in its history. A name an administrator chose is left alone, and
 * so is one another agent already has.
 */
export async function renameFormerGeneral(): Promise<number> {
  const rows = await sql<{ id: string; name: string; version: number }[]>`
    select id, name, version from editor_profiles where preset = 'general' and status <> 'archived' and name = any(${FORMER_GENERAL.map(([, n]) => n)})`;
  let renamed = 0;
  for (const r of rows) {
    const locale = FORMER_GENERAL.find(([, n]) => n === r.name)![0];
    try {
      await updateAgent(
        r.id,
        { name: presetWords('general', locale).name },
        r.version,
        { id: null, name: null },
        'renamed',
      );
      renamed++;
    } catch (e) {
      if (!(e instanceof AgentRefusal)) throw e;
      log.warn('agent keeps its former example name', { agent: r.id, why: e.why });
    }
  }
  return renamed;
}

/** The install's own rewording of an introduction (refreshPresetIntros), in the history: not a person's change. */
const REWORDED = 'reworded';
const HANGUL = /[가-힣]/;

/**
 * An agent made from an example takes the example's introduction as it is worded now, in the
 * language its introduction is in, while nobody has changed that introduction since the agent was
 * made: its history records no change of `intro` but the install's own. Recorded in its history,
 * as a rename is. An agent made as a copy or from a file, or whose introduction an administrator
 * changed, keeps its own.
 */
export async function refreshPresetIntros(): Promise<number> {
  const rows = await sql<{ id: string; preset: string; intro: string; version: number }[]>`
    select p.id, p.preset, p.intro, p.version from editor_profiles p
    where p.status <> 'archived' and p.preset is not null and p.intro <> ''
      and exists (select 1 from editor_profile_history h where h.profile_id = p.id and h.version = 1 and h.action = 'created')
      and not exists (select 1 from editor_profile_history h where h.profile_id = p.id and 'intro' = any(h.changed) and h.action <> ${REWORDED})`;
  let reworded = 0;
  for (const r of rows) {
    if (!presetOf(r.preset)) continue;
    const { intro } = presetWords(r.preset, HANGUL.test(r.intro) ? 'ko' : 'en');
    if (!intro || intro === r.intro) continue;
    try {
      await updateAgent(r.id, { intro }, r.version, { id: null, name: null }, REWORDED);
      reworded++;
    } catch (e) {
      if (!(e instanceof AgentRefusal)) throw e;
      log.warn('agent keeps its former example introduction', { agent: r.id, why: e.why });
    }
  }
  return reworded;
}

/** The agents an install starts with: the default one. Others are added by an administrator. */
export const ensureAgents = async (): Promise<void> => {
  await defaultAgent();
  await renameFormerGeneral();
  await refreshPresetIntros();
};

async function record(
  tx: Tx,
  id: string,
  version: number,
  action: string,
  changed: string[],
  fields: ProfileFields,
  by: By,
  extra: Record<string, unknown> = {},
): Promise<void> {
  await tx`
    insert into editor_profile_history (profile_id, version, action, changed, snapshot, by_user, by_name)
    values (${id}, ${version}, ${action}, ${changed}, ${tx.json({ ...fields, ...extra } as never)}, ${by.id}, ${by.name})`;
}

/** Why a change to the agents was refused. */
export class AgentRefusal extends Error {
  constructor(
    readonly why:
      | 'missing'
      | 'stale'
      | 'taken'
      | 'lastWriter'
      | 'default'
      | 'archived'
      | 'trialRunning'
      | 'trialBudget',
  ) {
    super(why);
  }
}

/**
 * Pages must go on being written: a change that would leave no active agent able to write is
 * refused. (Reading files in goes on without any agent; writing pages does not.)
 */
async function keepsAWriter(tx: Tx, change: { id: string; status?: Status; roles?: string[] }): Promise<void> {
  const rows = await tx<
    { id: string; status: Status; roles: string[] }[]
  >`select id, status, roles from editor_profiles where status = 'active' or id = ${change.id}`;
  const after = rows.map((r) =>
    r.id === change.id ? { ...r, status: change.status ?? r.status, roles: change.roles ?? r.roles } : r,
  );
  if (!after.some((r) => r.status === 'active' && r.roles.includes('write'))) throw new AgentRefusal('lastWriter');
}

const nameTaken = (e: unknown) => (e as { code?: string; constraint_name?: string }).code === '23505';

/** A new agent: from a preset, a copy of another agent, or fields of the administrator's own (checked against `base`). */
export async function createAgent(
  fields: ProfileFields,
  opts: { preset: string | null; by: By; action?: string; paused?: boolean },
): Promise<Profile> {
  const id = randomId('edp');
  // Made paused, it takes nothing before an administrator has looked at its profile: there is no moment in which it is active.
  const status: Status = opts.paused ? 'paused' : 'active';
  try {
    await sql.begin(async (tx) => {
      await tx`
        insert into editor_profiles (id, name, icon, intro, preset, kind, roles, dispositions, scope, model, tools, limits, memory, hours, style_note, status, updated_by)
        values (${id}, ${fields.name}, ${fields.icon}, ${fields.intro}, ${opts.preset}, ${fields.kind}, ${fields.roles}, ${tx.json(fields.dispositions as never)}, ${tx.json(fields.scope as never)},
                ${fields.model}, ${tx.json(fields.tools as never)}, ${tx.json(fields.limits as never)}, ${tx.json(fields.memory as never)},
                ${fields.hours ? tx.json(fields.hours as never) : null}, ${fields.style_note}, ${status}, ${opts.by.id})`;
      await record(tx, id, 1, opts.action ?? 'created', [], fields, opts.by, opts.paused ? { status } : {});
    });
  } catch (e) {
    if (nameTaken(e)) throw new AgentRefusal('taken');
    throw e;
  }
  forgetAgents();
  return (await agentById(id))!;
}

/**
 * Save new fields as the next version. `expected` is the version the administrator edited: a
 * profile changed meanwhile by someone else is not written over (the edit is refused, and the
 * form shows what is there now).
 */
export async function updateAgent(
  id: string,
  raw: unknown,
  expected: number,
  by: By,
  action = 'edited',
): Promise<Profile> {
  try {
    await sql.begin(async (tx) => {
      const [cur] = await tx<Row[]>`select * from editor_profiles where id = ${id} for update`;
      if (!cur) throw new AgentRefusal('missing');
      if (cur.status === 'archived') throw new AgentRefusal('archived');
      if (cur.version !== expected) throw new AgentRefusal('stale');
      const before = fieldsOf(fromRow(cur));
      const next = cleanFields(raw, before);
      const changed = changedFields(before, next);
      if (changed.length === 0) return;
      if (changed.includes('roles')) await keepsAWriter(tx, { id, roles: next.roles });
      const version = cur.version + 1;
      await tx`
        update editor_profiles set version = ${version}, name = ${next.name}, icon = ${next.icon}, intro = ${next.intro}, kind = ${next.kind}, roles = ${next.roles},
          dispositions = ${tx.json(next.dispositions as never)}, scope = ${tx.json(next.scope as never)}, model = ${next.model},
          tools = ${tx.json(next.tools as never)}, limits = ${tx.json(next.limits as never)}, memory = ${tx.json(next.memory as never)},
          hours = ${next.hours ? tx.json(next.hours as never) : null}, style_note = ${next.style_note}, updated_at = now(), updated_by = ${by.id}
        where id = ${id}`;
      await record(tx, id, version, action, changed, next, by);
    });
  } catch (e) {
    if (nameTaken(e)) throw new AgentRefusal('taken');
    throw e;
  }
  forgetAgents();
  return (await agentById(id))!;
}

/** The dispositions, roles and permissions of the preset it was made from, keeping its name, introduction, scope and memory. */
export async function restoreDefaults(id: string, expected: number, by: By): Promise<Profile> {
  const p = await agentById(id);
  if (!p) throw new AgentRefusal('missing');
  const preset = presetOf(p.preset) ?? presetOf('general')!;
  const d = presetFields(preset, p.name, p.intro);
  return updateAgent(
    id,
    {
      kind: d.kind,
      roles: d.roles,
      dispositions: d.dispositions,
      tools: d.tools,
      limits: d.limits,
      model: null,
      hours: null,
      style_note: '',
    },
    expected,
    by,
    'defaults',
  );
}

/**
 * Pause, resume or archive. Pausing `now` has the agent's tasks in hand go back to the queue at
 * their next model call; `after_task` lets them finish. Archiving keeps the agent and its history
 * and work, and frees its name. The default agent is not archived: work with no agent named is
 * done as it.
 */
export async function setAgentStatus(
  id: string,
  status: Status,
  pauseMode: 'now' | 'after_task',
  by: By,
): Promise<Profile> {
  await sql.begin(async (tx) => {
    const [cur] = await tx<Row[]>`select * from editor_profiles where id = ${id} for update`;
    if (!cur) throw new AgentRefusal('missing');
    if (status === 'archived' && cur.is_default) throw new AgentRefusal('default');
    if (cur.status === status && (status !== 'paused' || cur.pause_mode === pauseMode)) return;
    if (status !== 'active') await keepsAWriter(tx, { id, status });
    const version = cur.version + 1;
    await tx`update editor_profiles set version = ${version}, status = ${status}, pause_mode = ${pauseMode}, updated_at = now(), updated_by = ${by.id} where id = ${id}`;
    const action =
      status === 'active'
        ? 'resumed'
        : status === 'paused'
          ? pauseMode === 'now'
            ? 'paused_now'
            : 'paused'
          : 'archived';
    await record(tx, id, version, action, ['status'], fieldsOf(fromRow(cur)), by, { status, pause_mode: pauseMode });
  });
  forgetAgents();
  return (await agentById(id))!;
}

/** Work with no agent named is done as this one from now on. */
export async function makeDefault(id: string, by: By): Promise<Profile> {
  await sql.begin(async (tx) => {
    const [cur] = await tx<Row[]>`select * from editor_profiles where id = ${id} for update`;
    if (!cur) throw new AgentRefusal('missing');
    if (cur.status === 'archived') throw new AgentRefusal('archived');
    if (cur.is_default) return;
    await tx`update editor_profiles set is_default = false where is_default`;
    const version = cur.version + 1;
    await tx`update editor_profiles set is_default = true, version = ${version}, updated_at = now(), updated_by = ${by.id} where id = ${id}`;
    await record(tx, id, version, 'made_default', ['is_default'], fieldsOf(fromRow(cur)), by);
  });
  forgetAgents();
  return (await agentById(id))!;
}

export interface HistoryEntry {
  version: number;
  action: string;
  changed: string[];
  snapshot: Record<string, unknown>;
  by_name: string | null;
  at: Date;
}

export async function agentHistory(id: string, limit = 50): Promise<HistoryEntry[]> {
  return sql<HistoryEntry[]>`
    select version, action, changed, snapshot, by_name, at from editor_profile_history where profile_id = ${id} order by id desc limit ${limit}`;
}

/** The presets, worded in one language, for the "add an agent" choices. */
export function presetList(locale: Locale) {
  return PRESETS.map((p) => ({
    key: p.key,
    kind: p.kind,
    icon: p.icon,
    roles: p.roles,
    dispositions: { ...NEUTRAL, ...p.dispositions },
    ...presetWords(p.key, locale),
  }));
}

export { ProfileInvalid };
