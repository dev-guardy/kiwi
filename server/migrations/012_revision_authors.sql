-- Who wrote each revision. Pages are written by agents and, since this migration, also
-- edited by people; the history names both. `author_name` is the name at the time of
-- writing, so a later rename (of an agent or a person) does not rewrite the record.
alter table revisions add column if not exists author_type text not null default 'agent' check (author_type in ('agent', 'user', 'system'));
alter table revisions add column if not exists author_id text;
alter table revisions add column if not exists author_name text;

-- Pages that hold lines written by people are looked up by the patrol and by administrators.
create index if not exists revisions_human on revisions (article_id) where jsonb_exists(meta, 'human');
