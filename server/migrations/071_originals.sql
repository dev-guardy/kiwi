-- A source may be worked from without being shown. What is written from it is read by whoever may read its collection
-- (or by its security groups), and the source itself, with its passages, pictures and name, by whoever brought it in
-- and by administrators who read everything. Such a source has an audience of its own (auth/acl.ts, keptAudience)
-- whose id says who brought it and whose readers read what is made of it: "kept:<user>:<audience>".
create or replace function readers_of(audience text) returns text
  language sql immutable parallel safe
  return case when starts_with(audience, 'kept:') then split_part(audience, ':', 3) else audience end;

-- Said when the file is handed in, before it is a source: it goes to the source it starts (ingest/link-task.ts).
alter table document_versions add column if not exists original_open boolean not null default true;

-- Since when a source that used to be shown is not: pages, posts and talk written before may name it, and are put in
-- other words (compile/unnamed.ts); older versions of a page from before are not opened while it lasts.
alter table documents add column if not exists kept_since timestamptz;

alter table drive_events drop constraint drive_events_kind_check;
alter table drive_events add constraint drive_events_kind_check check (kind in (
  'folder_made', 'folder_renamed', 'folder_described', 'folder_moved', 'folder_removed',
  'filed', 'moved', 'kept', 'released', 'trashed', 'restored', 'purged',
  'moved_out', 'moved_in', 'secured', 'shown', 'kept_back'));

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
    when 'unname' then 'model'
    when 'patrol' then 'control'
    when 'fetch' then 'web'
    else 'light'
  end
);
