-- Agents: lasting editing identities with a profile (agents/profiles.ts, docs/GLOSSARY.md).
--
-- The `agents` table of migration 006 holds runners (실행기): slots a worker process runs tasks
-- at. How many there are is how much runs at once and nothing else; adding runners never makes
-- an agent. An agent (에이전트) is a row here: a name, an icon and a short introduction, what it
-- may do (roles and tool permissions, set by an administrator), how it leans when it chooses
-- and edits (dispositions), and its limits and memory. A free runner does a task as one of the
-- agents (tasks/queue.ts), and the task records which agent and which version of its profile.
--
-- Three layers are kept apart, and only the last two are here: the operating policy that no
-- agent can change (evidence, permissions, publishing, the install's budget: settings and code),
-- roles and permissions, and dispositions.

create table if not exists editor_profiles (
  id           text primary key,
  -- Every saved change makes a new version; work records the version it was done under.
  version      int not null default 1,
  name         text not null,
  icon         text not null default 'pen',
  intro        text not null default '',
  -- active: works. paused: takes no new editorial work (`pause_mode` says whether work in hand
  -- stops at its next model call or is finished). archived: kept for its history, does nothing.
  status       text not null default 'active' check (status in ('active', 'paused', 'archived')),
  pause_mode   text not null default 'after_task' check (pause_mode in ('now', 'after_task')),
  -- The example profile it was made from (agents/profiles.ts PRESETS): what "restore defaults" restores.
  preset       text,
  -- Work done when no agent is named (the command line, tests) is done as this one.
  is_default   boolean not null default false,
  roles        text[] not null default '{write}',
  dispositions jsonb not null default '{}',
  scope        jsonb not null default '{}',
  -- A model of its own for its writing and reviewing calls; null: the install's model per stage.
  model        text,
  tools        jsonb not null default '{}',
  limits       jsonb not null default '{}',
  memory       jsonb not null default '{}',
  -- When it works (local time of the server), null: always.
  hours        jsonb,
  -- Free wording guidance. It reaches the writer as guidance on arrangement and wording only and
  -- can change no rule of evidence, permission or publishing.
  style_note   text not null default '',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  updated_by   text
);
-- Names tell agents apart; an archived agent's name may be used again.
create unique index if not exists editor_profiles_name on editor_profiles (lower(name)) where status <> 'archived';
create unique index if not exists editor_profiles_default on editor_profiles (is_default) where is_default;

-- Every version of every agent's profile, as it was saved, and who saved it.
create table if not exists editor_profile_history (
  id          bigint generated always as identity primary key,
  profile_id  text not null references editor_profiles(id) on delete cascade,
  version     int not null,
  action      text not null,
  -- The fields that differ from the version before.
  changed     text[] not null default '{}',
  snapshot    jsonb not null,
  by_user     text,
  by_name     text,
  at          timestamptz not null default now()
);
create index if not exists editor_profile_history_profile on editor_profile_history (profile_id, id desc);

-- Which agent did a task, under which version of its profile, and why it took it. Set when it is
-- claimed, in the same statement. Null for the install's own work (reading files in, linking,
-- indexing, planning, the patrol), which any runner does without being an agent.
alter table tasks add column if not exists profile_id text;
alter table tasks add column if not exists profile_version int;
alter table tasks add column if not exists chosen jsonb;
-- The agent a task is meant for (a review must be done by another perspective than the author's).
-- Others leave it alone; the review sweeper hands it on when that agent stops working.
alter table tasks add column if not exists for_profile text;
create index if not exists tasks_profile_running on tasks (profile_id) where status = 'running';
-- An agent that prefers one kind of work (reviews, upkeep) reads the head of that kind's line, not
-- the head of the lane: past a hundred thousand pages waiting, a review is found in one step.
create index if not exists tasks_kind_pick on tasks (kind, priority, turn, id) where status = 'queued';
create index if not exists tasks_profile_recent on tasks (profile_id, id desc) where profile_id is not null;

-- What an agent's calls cost, by the hour: its daily limits are read from here, not from the calls.
alter table llm_calls add column if not exists profile_id text;
create index if not exists llm_calls_profile on llm_calls (profile_id, created_at) where profile_id is not null;
create table if not exists profile_spend_hourly (
  profile_id text not null,
  hour       timestamptz not null,
  tokens     bigint not null default 0,
  calls      int not null default 0,
  primary key (profile_id, hour)
);

-- What a call cost is known only when the provider says. A call it said nothing about is
-- recorded with no cost, never with a cost of 0; `usage_reported` says whether its token counts
-- came from the provider or were estimated from the text.
alter table llm_calls alter column cost_usd drop not null;
alter table llm_calls alter column cost_usd drop default;
alter table llm_calls add column if not exists usage_reported boolean not null default true;

-- The feed says which agent finished what (the runner is where it ran).
alter table agent_events add column if not exists profile_id text;

-- A proposal under review by another agent before it goes to people or is published
-- (review/*). 'none': not reviewed by an agent. 'in_review': a review task is queued or running.
-- 'reviewed': the review ended and the proposal follows the publishing policy. 'held': the review
-- found what only a person can settle.
alter table proposals add column if not exists review_stage text not null default 'none' check (review_stage in ('none', 'in_review', 'reviewed', 'held'));
alter table proposals add column if not exists review_rounds int not null default 0;
alter table proposals add column if not exists author_profile_id text;
alter table proposals add column if not exists author_profile_version int;
-- The rules that made the change important enough to be reviewed (review/importance.ts).
alter table proposals add column if not exists importance jsonb not null default '[]';
-- An agent of another perspective approved it (settings.ts, agentMayApprove): which one, and the
-- version of its profile. `decided_by` holds people only, so it is null then.
alter table proposals add column if not exists decided_by_profile text;
alter table proposals add column if not exists decided_by_profile_version int;
create index if not exists proposals_in_review on proposals (created_at) where review_stage = 'in_review';

-- One review of one proposal by one agent: structured, never the reviewer's reasoning.
create table if not exists proposal_reviews (
  id                  text primary key,
  proposal_id         text not null references proposals(id) on delete cascade,
  topic_id            text not null,
  round               int not null default 1,
  reviewer_profile_id text,
  reviewer_version    int,
  reviewer_model      text,
  author_profile_id   text,
  -- Same model as the author, or resting only on the passages the author was shown: not an
  -- independent confirmation, and shown as such.
  same_model          boolean not null default false,
  same_sources        boolean not null default true,
  -- passed | changes_applied | held | ask_person | unreviewed
  outcome             text not null,
  stopped             text,
  -- [{ id, claim, claim_key, line, issue, severity, evidence: [segment ids], counter: [segment ids],
  --    quote, missing_condition, fix: { action, text }, outcome, resolved, why }]
  items               jsonb not null default '[]',
  -- Counter-evidence searches made and passages they found, checks made by code, tokens used.
  stats               jsonb not null default '{}',
  -- The permission of what the review speaks of: that of the proposal.
  required_audiences  text[] not null default '{}',
  level               int not null default 0,
  task_id             bigint,
  created_at          timestamptz not null default now()
);
create index if not exists proposal_reviews_proposal on proposal_reviews (proposal_id, round);
create index if not exists proposal_reviews_topic on proposal_reviews (topic_id, created_at desc);
create index if not exists proposal_reviews_reviewer on proposal_reviews (reviewer_profile_id, created_at desc);

-- An agent's working memory (agents/memory.ts). Typed, with where each entry came from. It is
-- never evidence: nothing here is shown to a model as a source or cited, and it never decides
-- what a page says. It saves repeated work, and tells a writer what people and reviews turned down.
create table if not exists agent_memory (
  id                 bigint generated always as identity primary key,
  profile_id         text not null references editor_profiles(id) on delete cascade,
  -- checked: passages it actually read for a claim, and what it found.
  -- hypothesis: something it could not confirm.
  -- unfinished: work it stopped (a limit, the time).
  -- rejected: a proposal people or a review turned down or changed, and why.
  -- recheck: a condition under which to look again (a source getting a new version).
  kind               text not null check (kind in ('checked', 'hypothesis', 'unfinished', 'rejected', 'recheck')),
  topic_id           text,
  proposal_id        text,
  claim_key          text,
  segment_ids        text[] not null default '{}',
  document_ids       text[] not null default '{}',
  note               text not null default '',
  data               jsonb not null default '{}',
  -- What made the entry: review, person, write, discover, organise.
  source             text not null,
  task_id            bigint,
  -- The permission of what the entry speaks of.
  required_audiences text[] not null default '{}',
  level              int not null default 0,
  created_at         timestamptz not null default now(),
  resolved_at        timestamptz
);
create index if not exists agent_memory_profile on agent_memory (profile_id, kind, id desc);
create index if not exists agent_memory_topic on agent_memory (topic_id, kind) where topic_id is not null;
create index if not exists agent_memory_recheck on agent_memory using gin (document_ids) where kind = 'recheck' and resolved_at is null;

-- Concepts an organising agent found to be one thing under two names (review/organise.ts). With
-- merging set to 'suggest' they wait here for a person; with 'apply' they were merged, and the row
-- says by which agent. Ids only: names are read from the topics, for those who may read them.
create table if not exists concept_twins (
  a_id            text not null,
  b_id            text not null,
  shared          int not null default 0,
  name_similarity real not null default 0,
  status          text not null default 'suggested' check (status in ('suggested', 'merged', 'dismissed')),
  profile_id      text,
  profile_version int,
  task_id         bigint,
  created_at      timestamptz not null default now(),
  decided_at      timestamptz,
  decided_by      text,
  primary key (a_id, b_id)
);
create index if not exists concept_twins_waiting on concept_twins (created_at desc) where status = 'suggested';

-- A trial: what agents would do with the same sample, side by side, published nowhere
-- (agents/trial.ts). It runs as a task in the writing model's lane, so its calls are recorded
-- with the task and its real cost is read from them. Results speak of the sample's sources and
-- carry their permission.
create table if not exists agent_trials (
  id                 text primary key,
  sample             jsonb not null,
  profile_ids        text[] not null,
  status             text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  results            jsonb not null default '[]',
  -- Tokens and cost expected before it ran: an estimate, and labelled so wherever it is shown.
  estimate           jsonb not null default '{}',
  error              text,
  required_audiences text[] not null default '{}',
  level              int not null default 0,
  task_id            bigint,
  by_user            text,
  created_at         timestamptz not null default now(),
  finished_at        timestamptz
);
create index if not exists agent_trials_recent on agent_trials (created_at desc);

-- Reviews, organising and trials call the writing model: they are in its lane (tasks/lanes.ts). Every
-- kind of the earlier statements (022, 027, 028) is kept; tasks/lanes.ts holds the same table and
-- a test compares the two.
alter table tasks alter column lane set expression as (
  case kind
    when 'parse' then 'intake'
    when 'plan' then 'model'
    when 'write' then 'model'
    when 'profile' then 'model'
    when 'relate' then 'model'
    when 'discover' then 'model'
    when 'review' then 'model'
    when 'organise' then 'model'
    when 'trial' then 'model'
    when 'patrol' then 'control'
    else 'light'
  end
);
