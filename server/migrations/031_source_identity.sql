-- What people set about a source, kept apart from what was read from it (ingest/identity.ts),
-- and where a person placed an edition.

-- A person's value for one field of a source: its title, issuer, authors, dates, subject or
-- kinds. Reading the source again (ingest/parse-task.ts, ingest/profile.ts) writes only what it
-- reads; these are applied after it, so a person's correction is never undone by reprocessing.
-- The value read from the source stays where it was (document_versions, document_profiles) and
-- is shown beside the person's.
create table if not exists document_overrides (
  document_id text not null references documents(id) on delete cascade,
  field       text not null check (field in ('title', 'issuer', 'authors', 'issued', 'effective', 'as_of', 'subject', 'kinds')),
  value       jsonb not null,
  set_by      text,
  note        text not null default '',
  set_at      timestamptz not null default now(),
  primary key (document_id, field)
);

-- An edition a person placed (taken out of a source into one of its own, or put into a source
-- as another edition of it) stays where it was placed when it is read and linked again.
alter table document_versions add column if not exists placed_by text;
alter table document_versions add column if not exists placed_at timestamptz;

-- 027 added these for the path of a file in the watched folder. The intake record (029,
-- document_versions.intake) keeps that path as the file was taken in, and nothing wrote these.
alter table document_versions drop column if exists source_path;
alter table document_versions drop column if exists source_modified_at;
