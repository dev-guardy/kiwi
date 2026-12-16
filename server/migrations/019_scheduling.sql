-- Order inside a class of work. `priority` says which class a task is in; `turn` is its place
-- in line inside that class, handed out per `scope` (a collection for work on whole documents,
-- a document for its pages) so that one large upload or one long document takes turns with the
-- rest (tasks/schedule.ts).
alter table tasks add column if not exists turn int not null default 0;
alter table tasks add column if not exists scope text;
create index if not exists tasks_pick_turn on tasks (priority, turn, id) where status = 'queued';
create index if not exists tasks_scope_turn on tasks (scope, priority, turn) where status = 'queued' and scope is not null;

-- What a task cost is read per task (the backlog estimate), and how much of a prompt the
-- provider had already seen is kept beside what it was charged for.
create index if not exists llm_calls_task on llm_calls (task_id) where task_id is not null;
alter table llm_calls add column if not exists cached_tokens int not null default 0;

-- Worker processes that are alive, whether or not they hold a seat: seats are shared out among them.
create table if not exists worker_beats (
  worker text primary key,
  beat   timestamptz not null default now()
);
