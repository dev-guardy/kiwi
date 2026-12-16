-- Agents: the seats work is done at, what each is doing now, and a short public log.
--
-- A seat is one unit of work in flight. Worker processes sit down at enabled seats and a task
-- runs only at a seat, so the number of enabled seats is the number of things the whole
-- installation does at once, whatever the number of worker processes.

create table if not exists settings (
  key         text primary key,
  value       jsonb not null,
  updated_by  text,
  updated_at  timestamptz not null default now()
);

create table if not exists agents (
  id                 text primary key,
  seat               int not null unique,
  name               text not null,
  look               jsonb not null,
  enabled            boolean not null default false,
  -- The worker process sitting here, and when it last said so.
  worker             text,
  beat               timestamptz,
  -- What it is doing. The subject carries the permission of what is being worked on: nobody
  -- who may not read the subject is told its name.
  state              text not null default 'idle',
  task_id            bigint,
  subject_type       text,
  subject_id         text,
  subject_title      text,
  required_audiences text[] not null default '{}',
  level              int not null default 0,
  progress_done      int,
  progress_total     int,
  since              timestamptz not null default now(),
  -- How much it has finished today (the log below is trimmed, so the count is kept here).
  done_day           date,
  done_count         int not null default 0
);

create table if not exists agent_events (
  id                 bigserial primary key,
  at                 timestamptz not null default now(),
  agent_id           text not null references agents(id) on delete cascade,
  verb               text not null,
  subject_type       text,
  subject_id         text,
  subject_title      text,
  -- Numbers only ("조각 37개, 그림 5장"): never a name, so it can be shown to anyone.
  detail             text,
  required_audiences text[] not null default '{}',
  level              int not null default 0
);
create index if not exists agent_events_agent on agent_events (agent_id, at desc);
