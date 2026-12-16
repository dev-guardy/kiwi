-- Work is divided by what it waits on, not only by how urgent it is (tasks/lanes.ts).
--
-- One line for everything meant that during a large import every agent read files while the
-- writing model sat idle, then every agent wrote while the model was full, and the patrol, at
-- the very end of the line, did not run for days. A task now belongs to a lane by its kind:
-- reading files in (the vision model and the processor), writing (the writing model), light
-- work (the database and the search index), and control (the patrol). Each lane has its own
-- limit of tasks at once and its own line; the classes order the work inside a lane.

-- The lane follows from the kind and from nothing else, so the database derives it: every row
-- has one whoever inserted it, and the two cannot disagree. tasks/lanes.ts holds the same
-- table for the limits and the console; a test compares them.
alter table tasks add column if not exists lane text
  generated always as (
    case kind
      when 'parse' then 'intake'
      when 'plan' then 'model'
      when 'write' then 'model'
      when 'patrol' then 'control'
      else 'light'
    end
  ) stored;

-- The next task of a lane: the claim reads the head of this index and nothing else, however
-- many tasks wait in the other lanes.
create index if not exists tasks_lane_pick on tasks (lane, priority, turn, id) where status = 'queued';

-- How many tasks of a lane are running, asked before each claim.
create index if not exists tasks_lane_running on tasks (lane) where status = 'running';

-- A page across documents is not rewritten for every document that comes to mention it
-- (tasks/schedule.ts, conceptCall). `written_documents` is how many documents spoke of the
-- concept when its page was last written or looked at; `held_at` marks one whose newer
-- mentions wait for the import to go quiet, with no task in the queue meanwhile.
alter table topics add column if not exists written_documents integer not null default 0;
alter table topics add column if not exists held_at timestamptz;
create index if not exists topics_held on topics (held_at) where held_at is not null;

-- Pages that exist were written from the documents they have now.
update topics t set written_documents = d.n
from (
  select te.topic_id, count(distinct te.document_id)::int as n
  from topic_evidence te join topics c on c.id = te.topic_id and c.kind = 'concept'
  group by te.topic_id
) d
where d.topic_id = t.id and t.written_documents = 0
  and exists (select 1 from articles a where a.topic_id = t.id and a.status <> 'retired' and a.current_revision_id is not null);
