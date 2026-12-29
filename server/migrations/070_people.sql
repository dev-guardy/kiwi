-- Who works where and who does what (people/). A phone list, a chart of teams, a division of duties, an order of transfers:
-- each says a part of it, in its own words and as of its own day. What a source says is kept as it says it, passage by
-- passage; people, units and posts are put together from all that a reader may read, when it is asked for.

create table if not exists people_said (
  document_id text not null references documents(id) on delete cascade,
  -- Made from what is said, so that a reading that says the same again gives the same.
  id          text not null,
  version_id  text not null references document_versions(id) on delete cascade,
  ordinal     int not null,
  kind        text not null check (kind in ('seat', 'unit', 'role', 'duty')),
  segment_id  text not null,
  said        jsonb not null,
  primary key (document_id, id)
);
create index if not exists people_said_version on people_said (version_id);

-- Which editions were read, by which reading, and what was found.
create table if not exists people_readings (
  version_id  text primary key references document_versions(id) on delete cascade,
  reading     int not null,
  found       int not null default 0,
  -- Passages that were not read, for want of room; nothing is left out without saying so.
  unread      int not null default 0,
  -- The day, month or year it says its people are as of, where nothing else gives the source a date.
  as_of       text,
  read_at     timestamptz not null default now()
);

-- What a person settled where the sources leave it open: whether two mentions are one person, and which unit a name is
-- short for. It holds only for a reader whose own sources have both sides of it, and so tells nobody of a source they may
-- not read.
create table if not exists people_settled (
  id          text primary key,
  kind        text not null check (kind in ('person', 'unit')),
  -- person: two of people_said, "document id", the smaller first. unit: the name as written, and the unit's whole path.
  a           text not null,
  b           text not null,
  same        boolean not null,
  user_id     text references users(id) on delete set null,
  created_at  timestamptz not null default now(),
  unique (kind, a, b)
);

-- What else somebody with a given name may go by ("william": bill, will, liam), asked of a model once for each name
-- (people/forms.ts). Of names, and of nobody who bears one.
create table if not exists people_name_forms (
  name        text primary key,
  forms       text[] not null default '{}',
  asked_at    timestamptz not null default now()
);

alter table tasks alter column lane set expression as (
  case kind
    when 'parse' then 'intake'
    when 'plan' then 'model'
    when 'write' then 'model'
    when 'profile' then 'model'
    when 'relate' then 'model'
    when 'records' then 'model'
    when 'themes' then 'model'
    when 'people' then 'model'
    when 'discover' then 'model'
    when 'review' then 'model'
    when 'organise' then 'model'
    when 'trial' then 'model'
    when 'file' then 'model'
    when 'post' then 'model'
    when 'visit' then 'model'
    when 'reply' then 'model'
    when 'claims' then 'model'
    when 'reconsider' then 'model'
    when 'challenge' then 'model'
    when 'revisit' then 'model'
    when 'patrol' then 'control'
    when 'fetch' then 'web'
    else 'light'
  end
);
