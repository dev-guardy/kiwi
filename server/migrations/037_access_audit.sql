-- Who changed who may read what, and when (auth/audit.ts, GET /api/admin/audit): accounts made
-- or changed (name, administrator, clearance, disabled, groups), passwords reset, groups made,
-- renamed or removed and their members, collections made and their readers or level changed.
-- An administrator may change their own rights; the row says so (`own`), so that it can be
-- looked for. Rows are only ever added. A password is never in them, nor its hash.
create table if not exists access_changes (
  id           bigint generated always as identity primary key,
  at           timestamptz not null default now(),
  -- Who made the change, with the login they had then: a person's login can change later.
  actor_id     text,
  actor_login  text not null,
  action       text not null,
  subject_type text not null check (subject_type in ('user', 'group', 'collection')),
  subject_id   text not null,
  -- The name of the account, group or collection when it was changed.
  subject_name text not null default '',
  -- The change was to the actor's own rights: their account, a group they are or were in, or a
  -- collection they could read before and not after, or after and not before.
  own          boolean not null default false,
  before       jsonb,
  after        jsonb
);
create index if not exists access_changes_at on access_changes (at desc, id desc);
create index if not exists access_changes_subject on access_changes (subject_type, subject_id, at desc);
create index if not exists access_changes_own on access_changes (at desc) where own;

-- A note or instruction pinned to a page is for the readers of the variant it was written on
-- (api/views.ts, compile/write.ts). It keeps that variant's readers and level: when topics are
-- joined (compile/resolve.ts, fold.ts) the pin moves with its topic and keeps them.
alter table pins add column if not exists required_audiences text[] not null default '{}';
alter table pins add column if not exists level int not null default 0;
-- Pins made before this were not told which variant they were written on. They take the readers
-- of every variant of their topic together and the highest level, which only someone who may read
-- every variant satisfies: at least as strict as the variant they were written on, whichever it was.
update pins p set required_audiences = v.audiences, level = v.level
from (
  select a.topic_id, array_agg(distinct au order by au) as audiences, max(a.level) as level
  from articles a cross join lateral unnest(a.required_audiences) au
  group by a.topic_id
) v
where v.topic_id = p.topic_id and cardinality(p.required_audiences) = 0;
