-- What the recurring jobs need so that a round costs what changed since the last one, not
-- what the wiki holds. Each was found on a wiki of ten thousand documents (server/bench):
-- the patrol re-read every link, every page and every finished task every ten minutes.

-- Pages published, withdrawn or renamed since the patrol last looked: the links that point at
-- their names are the only ones whose target can have changed.
create index if not exists articles_updated on articles (updated_at);

-- When a name was given to a topic. A worker keeps the names of all concepts in memory to
-- find them in the documents it reads, and asks only for the names added since it loaded
-- them. Rows that exist get the moment of this migration.
alter table topic_names add column if not exists added_at timestamptz not null default now();
create index if not exists topic_names_added on topic_names (added_at);

-- Finished tasks are deleted after a while (tasks/retention.ts). How many of each kind were
-- ever finished stays known here, for the administrator's count of work done.
create table if not exists task_totals (
  kind text primary key,
  done bigint not null default 0
);

-- Tokens used, by hour: the day's budget is read from at most a day of these rows instead of
-- from every model call of the day. Written with each call (llm/client.ts).
create table if not exists spend_hourly (
  hour   timestamptz primary key,
  tokens bigint not null default 0
);

-- The hours already under way, so that the day this is applied on is counted whole.
insert into spend_hourly (hour, tokens)
select date_trunc('hour', created_at), sum(prompt_tokens + completion_tokens)
from llm_calls where created_at >= now() - interval '2 days'
group by 1
on conflict (hour) do nothing;

-- Where a recurring job left off: the moment the patrol last brought links up to date, the
-- page its walk through an older recipe has reached, the age up to which finished tasks have
-- been cleared. Not something an administrator sets; `settings` is for that.
create table if not exists job_state (
  name       text primary key,
  state      jsonb not null,
  updated_at timestamptz not null default now()
);
