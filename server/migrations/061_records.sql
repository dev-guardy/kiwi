-- Cases: what a source reports one at a time (records/). A question put to an office and its answer, a complaint and what
-- was done, an inspector's finding and its remedy: somebody raised something on a day, and something came of it. Files of
-- such cases pile up, and what is asked of them ("who asks most", "what is still open") stands in none of them. Read by a
-- model from each edition, checked against its text, and counted from here.

create table if not exists record_themes (
  id          text primary key,
  -- A theme is named from the cases of one set of readers and shown to them only.
  audience_id text not null references audiences(id) on delete cascade,
  level       int not null default 0,
  name        text not null,
  name_norm   text not null,
  created_at  timestamptz not null default now(),
  unique (audience_id, level, name_norm)
);

create table if not exists records (
  id          text primary key,
  document_id text not null references documents(id) on delete cascade,
  version_id  text not null references document_versions(id) on delete cascade,
  ordinal     int not null,
  -- What the source calls such a case, in a word.
  kind        text not null,
  title       text not null,
  -- Who raised it, without a post; and the post or the body, as the source has it.
  raised_by   text,
  raised_norm text,
  role        text,
  -- As much of the day as the source says: YYYY, YYYY-MM or YYYY-MM-DD.
  raised_on   text,
  asked       text,
  outcome     text,
  outcome_on  text,
  handled_by  text,
  state       text check (state in ('open', 'done')),
  -- Other fields as printed, [{name, value}]; and what came with the case, [{name, as, at}]: a table, a picture, a file.
  fields      jsonb not null default '[]',
  materials   jsonb not null default '[]',
  -- The passages it stands in, by their place in the edition.
  passages    int[] not null default '{}',
  -- A row of a register kept beside the cases' own papers: told apart when the two are put together.
  listed      boolean not null default false,
  theme_id    text references record_themes(id) on delete set null,
  created_at  timestamptz not null default now(),
  unique (version_id, ordinal)
);
create index if not exists records_document on records (document_id);
create index if not exists records_raised on records (raised_norm);
create index if not exists records_theme on records (theme_id);

-- Which editions were read for cases, by which reading, and what was found.
create table if not exists record_readings (
  version_id  text primary key references document_versions(id) on delete cascade,
  reading     int not null,
  found       int not null default 0,
  -- Passages that hold cases and were not read, for want of room; nothing is left out without saying so.
  unread      int not null default 0,
  read_at     timestamptz not null default now()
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
