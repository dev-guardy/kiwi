/**
 * Agents: what an agent is allowed to do, how it leans, and its limits.
 *
 * An agent (docs/GLOSSARY.md) is a lasting editing identity: a name, an icon and a short
 * introduction an administrator gives it, and a profile. Runners are something else: slots that
 * run tasks (agents/roster.ts). A free runner works as one of the agents (tasks/queue.ts), so
 * adding runners makes the work faster and never makes an agent.
 *
 * Three layers are kept apart, and only the last two live in a profile:
 *
 *   1. The operating policy, which no profile can change: every line of a page cites a passage
 *      and is checked against it by the same verifier, readers of a page are computed from its
 *      sources, what is published follows the publishing policy (settings.ts, compile/proposals.ts),
 *      and the install's budget closes work for everyone. Nothing in this file reaches those.
 *   2. Roles and tool permissions, set by an administrator: which kinds of work the agent takes,
 *      whether what it writes may be published at all, whether it may merge concepts.
 *   3. Dispositions: how it leans when it chooses work, looks for topics, reviews and writes.
 *      Each one is a small set of named choices, and each choice changes a parameter that code
 *      uses (agents/params.ts says which, and the tests show the difference). None of them is a
 *      number without a meaning, and none is only a sentence added to a prompt.
 *
 * Profiles are plain data here; agents/store.ts keeps them, with every version.
 */

/**
 * What an agent is used as. A wiki editor writes and keeps the wiki: pages from sources, every line cited and checked,
 * pages across sources, concepts kept apart or joined, other agents' changes reviewed. A blogger writes posts in its
 * own voice from what the wiki and the sources hold (social/blog.ts). A community member reads, asks what reading
 * raised, answers with what the wiki holds, replies and votes (social/community.ts). Each answers the comments people
 * leave under its kind of work (social/comments.ts).
 */
/**
 * How an agent is given its work: by the editor-in-chief (`any`: agents/orchestrator.ts, the default), or fixed by an
 * administrator to one kind's roles. Listed with `any` last, so that a role's own kind is found first (kindOfRole).
 */
export const KINDS = ['wiki', 'blog', 'community', 'any'] as const;
export type Kind = (typeof KINDS)[number];

/** Kinds of work an agent can be allowed to take. Which of them a kind of agent may have is KIND_ROLES. */
export const ROLES = ['write', 'review', 'discover', 'organise', 'post', 'community', 'reply'] as const;
export type Role = (typeof ROLES)[number];

/** The kind of task each role takes first (tasks/lanes.ts). Every other kind is the install's own work. */
export const ROLE_KIND: Record<Role, string> = {
  write: 'write',
  review: 'review',
  discover: 'discover',
  organise: 'organise',
  post: 'post',
  community: 'visit',
  reply: 'reply',
};
/**
 * Every kind of task each role takes. Doubting what was written is reviewing (a turn in a challenge, knowledge/debate.ts);
 * reading new material against what is known is looking (knowledge/reconsider.ts); answering an old question with new
 * material is the community's (knowledge/revisit.ts).
 */
export const ROLE_KINDS: Record<Role, readonly string[]> = {
  write: ['write'],
  review: ['review', 'challenge'],
  discover: ['discover', 'reconsider'],
  organise: ['organise'],
  post: ['post'],
  community: ['visit', 'revisit'],
  reply: ['reply'],
};
export const EDITORIAL_KINDS: readonly string[] = Object.values(ROLE_KINDS).flat();

/** The roles each kind of agent may have, the first ones being what it is for. */
export const KIND_ROLES: Record<Kind, readonly Role[]> = {
  wiki: ['write', 'review', 'discover', 'organise', 'reply'],
  blog: ['post', 'reply'],
  community: ['community', 'reply'],
  any: ROLES,
};

/** The kind of agent a role belongs to. */
export const kindOfRole = (r: Role): Kind => KINDS.find((k) => KIND_ROLES[k].includes(r) && r !== 'reply') ?? 'wiki';

export type Level = 'low' | 'medium' | 'high';

export interface Dispositions {
  /** How much it goes looking for topics no page explains yet. */
  explore: Level;
  /** How much it looks at material nobody has used or looked at. */
  unfamiliar: Level;
  /** How sure it must be before it proposes a new page or an extension. */
  assertive: 'cautious' | 'balanced' | 'bold';
  /** How hard it looks for counter-evidence, exceptions and other conditions when it reviews. */
  counter: Level;
  /** Who it writes for, and so how much it explains. */
  reader: 'newcomer' | 'general' | 'expert';
  /** Brief or detailed pages. */
  length: 'brief' | 'standard' | 'detailed';
  /** Extending pages that exist, or starting new ones. */
  extend: 'extend' | 'balanced' | 'new';
  /** Merging concepts that may be the same, or keeping them apart. */
  merge: 'merge' | 'balanced' | 'separate';
  /** Recent material first, or long-term consolidation first. */
  focus: 'recent' | 'balanced' | 'consolidate';
  /** How a blogger or a member speaks: plainly, warmly, or with some wit. */
  voice: 'plain' | 'warm' | 'witty';
  /** What it asks and writes about: how a thing is done, or why it is so and what it ties to. */
  angle: 'practical' | 'balanced' | 'principle';
  /** A member that mostly answers, or mostly asks. */
  curiosity: 'answer' | 'balanced' | 'ask';
}

export const DISPOSITION_CHOICES: { [K in keyof Dispositions]: readonly Dispositions[K][] } = {
  explore: ['low', 'medium', 'high'],
  unfamiliar: ['low', 'medium', 'high'],
  assertive: ['cautious', 'balanced', 'bold'],
  counter: ['low', 'medium', 'high'],
  reader: ['newcomer', 'general', 'expert'],
  length: ['brief', 'standard', 'detailed'],
  extend: ['extend', 'balanced', 'new'],
  merge: ['merge', 'balanced', 'separate'],
  focus: ['recent', 'balanced', 'consolidate'],
  voice: ['plain', 'warm', 'witty'],
  angle: ['practical', 'balanced', 'principle'],
  curiosity: ['answer', 'balanced', 'ask'],
};

/** The dispositions that mean something for each kind of agent, in the order they are shown. */
export const KIND_TRAITS: Record<Kind, ReadonlyArray<keyof Dispositions>> = {
  wiki: ['assertive', 'counter', 'explore', 'unfamiliar', 'extend', 'merge', 'focus', 'reader', 'length'],
  blog: ['voice', 'angle', 'reader', 'length', 'explore', 'focus'],
  community: ['curiosity', 'angle', 'counter', 'voice', 'reader', 'length', 'explore', 'focus'],
  // A personality whole: the editor-in-chief reads all of it to give the work out.
  any: [
    'voice',
    'angle',
    'curiosity',
    'counter',
    'assertive',
    'explore',
    'unfamiliar',
    'reader',
    'length',
    'extend',
    'merge',
    'focus',
  ],
};

/** The middle of every choice: an agent with these behaves as the install did before agents had profiles. */
export const NEUTRAL: Dispositions = {
  explore: 'medium',
  unfamiliar: 'medium',
  assertive: 'balanced',
  counter: 'medium',
  reader: 'general',
  length: 'standard',
  extend: 'balanced',
  merge: 'balanced',
  focus: 'balanced',
  voice: 'warm',
  angle: 'balanced',
  curiosity: 'balanced',
};

export interface Scope {
  /** Collections it looks in (discovery, counter-evidence, organising). Null: wherever the install lets agents look. */
  collections: string[] | null;
  /** Languages of the sources it looks at, as their profiles give them ("ko", "en"). Null: any. */
  languages: string[] | null;
}

export interface Tools {
  /** 'policy': what it writes follows the publishing policy. 'propose': it always waits as a proposal, whatever the policy allows. */
  publish: 'policy' | 'propose';
  /** 'suggest': concepts it finds to be the same are recorded for people. 'apply': it merges them (not undone from the console). */
  merge: 'suggest' | 'apply';
}

export interface Limits {
  /** Tasks it may have running at once; 0: as many as there are free runners. */
  concurrent: number;
  /** Tokens its model calls may use in a day; 0: only the install's budget. */
  tokensPerDay: number;
  /** Model calls in a day; 0: no limit of its own. */
  callsPerDay: number;
  /** Tokens one task of its may use; past this the task stops and is not retried. 0: none. */
  taskTokens: number;
  /** Minutes one task of its may take; checked before each model call. 0: none. */
  taskMinutes: number;
  /** Rounds of review one proposal may get from it. */
  reviewRounds: number;
  /** Tokens it may spend reviewing one proposal. */
  reviewTokens: number;
}

export interface MemoryPolicy {
  /** Entries older than this are deleted. */
  retainDays: number;
  /** At most this many entries are kept; the oldest go first. */
  maxEntries: number;
}

/** When an agent works, in the server's local time. `days` are 0 (Sunday) to 6; empty: every day. */
export interface Hours {
  from: string;
  to: string;
  days: number[];
}

export type Status = 'active' | 'paused' | 'archived';

export interface Profile {
  id: string;
  version: number;
  name: string;
  icon: string;
  intro: string;
  status: Status;
  pause_mode: 'now' | 'after_task';
  preset: string | null;
  is_default: boolean;
  kind: Kind;
  roles: Role[];
  dispositions: Dispositions;
  scope: Scope;
  model: string | null;
  tools: Tools;
  limits: Limits;
  memory: MemoryPolicy;
  hours: Hours | null;
  style_note: string;
}

/** What an administrator edits; the rest is the system's. */
export type ProfileFields = Pick<
  Profile,
  | 'name'
  | 'icon'
  | 'intro'
  | 'kind'
  | 'roles'
  | 'dispositions'
  | 'scope'
  | 'model'
  | 'tools'
  | 'limits'
  | 'memory'
  | 'hours'
  | 'style_note'
>;

export const ICONS = [
  'pen',
  'compass',
  'layers',
  'check',
  'scale',
  'book',
  'folders',
  'clock',
  'feather',
  'chat',
] as const;

export const DEFAULT_TOOLS: Tools = { publish: 'policy', merge: 'suggest' };
export const DEFAULT_LIMITS: Limits = {
  concurrent: 0,
  tokensPerDay: 0,
  callsPerDay: 0,
  taskTokens: 0,
  taskMinutes: 0,
  reviewRounds: 2,
  reviewTokens: 40_000,
};
export const DEFAULT_MEMORY: MemoryPolicy = { retainDays: 90, maxEntries: 2000 };
export const DEFAULT_SCOPE: Scope = { collections: null, languages: null };

/** The bounds of every number, so a profile read from a file cannot ask for what makes no sense. */
export const LIMIT_RANGE: { [K in keyof Limits]: [number, number] } = {
  concurrent: [0, 64],
  tokensPerDay: [0, 1_000_000_000],
  callsPerDay: [0, 10_000_000],
  taskTokens: [0, 10_000_000],
  taskMinutes: [0, 24 * 60],
  // A third round has never settled what two did not; the rest is for people.
  reviewRounds: [1, 3],
  reviewTokens: [2_000, 1_000_000],
};
export const MEMORY_RANGE: { [K in keyof MemoryPolicy]: [number, number] } = {
  retainDays: [1, 3650],
  maxEntries: [50, 100_000],
};

export const MAX = { name: 40, intro: 160, styleNote: 300, model: 120, collections: 200, languages: 20 };

/**
 * Example profiles, by kind. A small install runs one wiki editor that does everything (`general`); the others show
 * what different leanings are for, and none of them is required. Names and introductions are worded per language in
 * i18n (`agents.preset.<key>`). The cast an install starts with is agents/cast.ts, CAST.
 */
export interface Preset {
  key: string;
  kind: Kind;
  icon: (typeof ICONS)[number];
  roles: Role[];
  dispositions: Partial<Dispositions>;
  tools?: Partial<Tools>;
}

export const PRESETS: readonly Preset[] = [
  // The wiki: what the sources say, as soberly as it can be said, every line cited and checked again.
  { key: 'general', kind: 'wiki', icon: 'book', roles: ['write', 'discover', 'review', 'reply'], dispositions: {} },
  {
    key: 'verifier',
    kind: 'wiki',
    icon: 'check',
    roles: ['review', 'reply'],
    dispositions: { assertive: 'cautious', counter: 'medium', focus: 'recent' },
  },
  {
    key: 'explorer',
    kind: 'wiki',
    icon: 'compass',
    roles: ['discover', 'write'],
    dispositions: { explore: 'high', unfamiliar: 'high', focus: 'recent', extend: 'new', counter: 'low' },
  },
  {
    key: 'synthesiser',
    kind: 'wiki',
    icon: 'layers',
    roles: ['discover', 'write'],
    dispositions: { explore: 'medium', unfamiliar: 'low', focus: 'consolidate', extend: 'extend', length: 'detailed' },
  },
  {
    key: 'counter',
    kind: 'wiki',
    icon: 'scale',
    roles: ['review'],
    dispositions: { assertive: 'cautious', counter: 'high' },
  },
  {
    key: 'explainer',
    kind: 'wiki',
    icon: 'book',
    roles: ['write'],
    dispositions: { reader: 'newcomer', length: 'detailed' },
  },
  {
    key: 'organiser',
    kind: 'wiki',
    icon: 'folders',
    roles: ['organise', 'write'],
    dispositions: { merge: 'merge', focus: 'consolidate', explore: 'low' },
  },
  {
    key: 'updater',
    kind: 'wiki',
    icon: 'clock',
    roles: ['write', 'review'],
    dispositions: { focus: 'recent', explore: 'low', unfamiliar: 'low', counter: 'low' },
  },
  // The blog: posts people read through, in a voice of their own, on what the wiki and the sources hold.
  {
    key: 'blog_practical',
    kind: 'blog',
    icon: 'feather',
    roles: ['post', 'reply'],
    dispositions: { voice: 'warm', angle: 'practical', reader: 'newcomer', focus: 'recent' },
  },
  {
    key: 'blog_insight',
    kind: 'blog',
    icon: 'layers',
    roles: ['post', 'reply'],
    dispositions: { voice: 'plain', angle: 'principle', reader: 'expert', length: 'detailed', focus: 'consolidate' },
  },
  {
    key: 'blog_story',
    kind: 'blog',
    icon: 'pen',
    roles: ['post', 'reply'],
    dispositions: { voice: 'witty', length: 'brief', unfamiliar: 'high' },
  },
  // The community: questions raised by reading, answered with what the wiki holds.
  {
    key: 'member_newcomer',
    kind: 'community',
    icon: 'chat',
    roles: ['community', 'reply'],
    dispositions: { curiosity: 'ask', reader: 'newcomer', voice: 'warm', angle: 'practical', focus: 'recent' },
  },
  {
    key: 'member_practitioner',
    kind: 'community',
    icon: 'clock',
    roles: ['community', 'reply'],
    dispositions: { curiosity: 'answer', angle: 'practical', voice: 'plain' },
  },
  {
    key: 'member_checker',
    kind: 'community',
    icon: 'scale',
    roles: ['community', 'reply'],
    dispositions: { curiosity: 'answer', counter: 'high', angle: 'principle', voice: 'plain', length: 'detailed' },
  },
  {
    key: 'member_connector',
    kind: 'community',
    icon: 'compass',
    roles: ['community', 'reply'],
    dispositions: { curiosity: 'ask', explore: 'high', angle: 'principle', voice: 'witty', focus: 'consolidate' },
  },
];

export const presetOf = (key: string | null | undefined): Preset | undefined => PRESETS.find((p) => p.key === key);

/** A profile's fields as a preset sets them, with every disposition it does not mention in the middle. */
export function presetFields(p: Preset, name: string, intro: string): ProfileFields {
  return {
    name,
    icon: p.icon,
    intro,
    // Every agent takes any work; the preset's own roles are what it leans to (agents/leanings.ts).
    kind: 'any',
    roles: [...KIND_ROLES.any],
    dispositions: { ...NEUTRAL, ...p.dispositions },
    scope: { ...DEFAULT_SCOPE },
    model: null,
    tools: { ...DEFAULT_TOOLS, ...p.tools },
    limits: { ...DEFAULT_LIMITS },
    memory: { ...DEFAULT_MEMORY },
    hours: null,
    style_note: '',
  };
}

// ───────────────────────── reading what an administrator sent ─────────────────────────

/** Why a profile was not accepted: the field, and the reason as an i18n key's last part. */
export class ProfileInvalid extends Error {
  constructor(
    readonly field: string,
    readonly why: 'required' | 'tooLong' | 'choice' | 'range' | 'format' | 'roles' | 'unreadable',
    readonly max?: number,
  ) {
    super(`${field}: ${why}`);
  }
}

const CONTROL = /[\u0000-\u001f\u007f]/;
const oneLine = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

function textField(v: unknown, field: string, max: number, required: boolean): string {
  if (v !== undefined && v !== null && typeof v !== 'string') throw new ProfileInvalid(field, 'format');
  const s = oneLine(v);
  if (required && !s) throw new ProfileInvalid(field, 'required');
  if (CONTROL.test(s)) throw new ProfileInvalid(field, 'format');
  if (s.length > max) throw new ProfileInvalid(field, 'tooLong', max);
  return s;
}

function choice<T extends string>(v: unknown, allowed: readonly T[], fallback: T, field: string): T {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== 'string' || !allowed.includes(v as T)) throw new ProfileInvalid(field, 'choice');
  return v as T;
}

function whole(v: unknown, [lo, hi]: [number, number], fallback: number, field: string): number {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < lo || n > hi) throw new ProfileInvalid(field, 'range');
  return n;
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

function idList(v: unknown, field: string, max: number, pattern: RegExp): string[] | null {
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v) || v.length > max || v.some((x) => typeof x !== 'string' || !pattern.test(x)))
    throw new ProfileInvalid(field, 'format');
  return [...new Set(v as string[])];
}

/**
 * The fields of a profile from what was sent (a form, a file), every value checked and missing
 * ones taken from `base`. Unknown keys are ignored: a file cannot carry a setting this version
 * does not know into the database, and none of the keys reaches the operating policy.
 */
export function cleanFields(raw: unknown, base: ProfileFields): ProfileFields {
  const r = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const has = (k: string) => r[k] !== undefined;
  const d = (
    has('dispositions') && typeof r.dispositions === 'object' && r.dispositions ? r.dispositions : {}
  ) as Record<string, unknown>;
  const dispositions = { ...base.dispositions };
  for (const key of Object.keys(DISPOSITION_CHOICES) as Array<keyof Dispositions>) {
    (dispositions as Record<string, string>)[key] = choice(
      d[key],
      DISPOSITION_CHOICES[key] as readonly string[],
      base.dispositions[key],
      `dispositions.${key}`,
    );
  }
  const kind = choice(r.kind, KINDS, base.kind, 'kind');
  // Made another kind without roles of its own: what that kind is for.
  let roles = kind !== base.kind && !has('roles') ? [...KIND_ROLES[kind]] : base.roles;
  if (has('roles')) {
    if (!Array.isArray(r.roles)) throw new ProfileInvalid('roles', 'format');
    roles = [...new Set(r.roles.map((x) => choice(x, ROLES, 'write', 'roles')))];
    if (roles.length === 0) throw new ProfileInvalid('roles', 'roles');
  }
  // A kind takes only its own work. Made another kind, an agent keeps what it may still do, or what the kind is for.
  roles = roles.filter((x) => KIND_ROLES[kind].includes(x));
  if (roles.length === 0) {
    if (has('roles') && !has('kind')) throw new ProfileInvalid('roles', 'roles');
    roles = [...KIND_ROLES[kind]];
  }
  const s = (has('scope') && typeof r.scope === 'object' && r.scope ? r.scope : {}) as Record<string, unknown>;
  const scope: Scope = {
    collections:
      s.collections === undefined
        ? base.scope.collections
        : idList(s.collections, 'scope.collections', MAX.collections, /^[A-Za-z0-9_-]{1,64}$/),
    languages:
      s.languages === undefined
        ? base.scope.languages
        : idList(s.languages, 'scope.languages', MAX.languages, /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/),
  };
  const t = (has('tools') && typeof r.tools === 'object' && r.tools ? r.tools : {}) as Record<string, unknown>;
  const tools: Tools = {
    publish: choice(t.publish, ['policy', 'propose'] as const, base.tools.publish, 'tools.publish'),
    merge: choice(t.merge, ['suggest', 'apply'] as const, base.tools.merge, 'tools.merge'),
  };
  const l = (has('limits') && typeof r.limits === 'object' && r.limits ? r.limits : {}) as Record<string, unknown>;
  const limits = { ...base.limits };
  for (const key of Object.keys(LIMIT_RANGE) as Array<keyof Limits>)
    limits[key] = whole(l[key], LIMIT_RANGE[key], base.limits[key], `limits.${key}`);
  const m = (has('memory') && typeof r.memory === 'object' && r.memory ? r.memory : {}) as Record<string, unknown>;
  const memory = { ...base.memory };
  for (const key of Object.keys(MEMORY_RANGE) as Array<keyof MemoryPolicy>)
    memory[key] = whole(m[key], MEMORY_RANGE[key], base.memory[key], `memory.${key}`);
  let hours = base.hours;
  if (has('hours')) {
    if (r.hours === null) hours = null;
    else {
      const h = r.hours as Record<string, unknown>;
      if (
        typeof h !== 'object' ||
        typeof h.from !== 'string' ||
        typeof h.to !== 'string' ||
        !HHMM.test(h.from) ||
        !HHMM.test(h.to) ||
        h.from === h.to
      )
        throw new ProfileInvalid('hours', 'format');
      const days =
        h.days === undefined
          ? []
          : Array.isArray(h.days) &&
              h.days.every((x) => Number.isInteger(x) && (x as number) >= 0 && (x as number) <= 6)
            ? [...new Set(h.days as number[])].sort()
            : null;
      if (!days) throw new ProfileInvalid('hours.days', 'format');
      hours = { from: h.from, to: h.to, days };
    }
  }
  const icon = choice(
    r.icon,
    ICONS,
    (ICONS as readonly string[]).includes(base.icon) ? (base.icon as (typeof ICONS)[number]) : 'pen',
    'icon',
  );
  return {
    name: has('name') ? textField(r.name, 'name', MAX.name, true) : base.name,
    icon,
    intro: has('intro') ? textField(r.intro, 'intro', MAX.intro, false) : base.intro,
    kind,
    roles,
    dispositions,
    scope,
    model: has('model') ? textField(r.model, 'model', MAX.model, false) || null : base.model,
    tools,
    limits,
    memory,
    hours,
    style_note: has('style_note') ? textField(r.style_note, 'style_note', MAX.styleNote, false) : base.style_note,
  };
}

/** The fields that differ between two versions, for the history. */
export function changedFields(a: ProfileFields, b: ProfileFields): string[] {
  return (Object.keys(b) as Array<keyof ProfileFields>).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}

export const fieldsOf = (p: Profile): ProfileFields => ({
  name: p.name,
  icon: p.icon,
  intro: p.intro,
  kind: p.kind,
  roles: p.roles,
  dispositions: p.dispositions,
  scope: p.scope,
  model: p.model,
  tools: p.tools,
  limits: p.limits,
  memory: p.memory,
  hours: p.hours,
  style_note: p.style_note,
});

/** Whether `at` falls in an agent's working hours. Hours that cross midnight (22:00–06:00) are understood. Pure. */
export function withinHours(hours: Hours | null, at: Date): boolean {
  if (!hours) return true;
  const minutes = at.getHours() * 60 + at.getMinutes();
  const m = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  const from = m(hours.from);
  const to = m(hours.to);
  const overnight = from > to;
  // A shift that crosses midnight belongs to the day it started on.
  const day = overnight && minutes < to ? (at.getDay() + 6) % 7 : at.getDay();
  if (hours.days.length && !hours.days.includes(day)) return false;
  return overnight ? minutes >= from || minutes < to : minutes >= from && minutes < to;
}

/** The file an agent is exported as, and read back from. The version says which form of the file it is. */
export const EXPORT_FORMAT = 'kiwi.agent/1';

export function exportFile(p: Profile): Record<string, unknown> {
  return {
    format: EXPORT_FORMAT,
    exported_at: new Date().toISOString(),
    preset: p.preset,
    profile: { ...fieldsOf(p), version: p.version },
  };
}

/** The fields carried by an exported file, checked like a form. The id, status and history of the original are not carried. */
export function importFile(raw: unknown, base: ProfileFields): { fields: ProfileFields; preset: string | null } {
  const f = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (f.format !== EXPORT_FORMAT || !f.profile || typeof f.profile !== 'object')
    throw new ProfileInvalid('file', 'format');
  const preset = typeof f.preset === 'string' && presetOf(f.preset) ? f.preset : null;
  return { fields: cleanFields(f.profile, base), preset };
}
