-- Work an administrator ordered, and the agent it was given to.
--
-- A task with an agent waits for that agent's seat (and is next in line there, ahead of
-- ordinary work). If that agent is not at work (seat switched off, no worker holding it),
-- anyone may take the task, so an order is never stuck behind an empty chair.
alter table tasks add column if not exists agent_id text;
alter table tasks add column if not exists ordered_by text;
create index if not exists tasks_agent on tasks (agent_id) where status = 'queued' and agent_id is not null;
