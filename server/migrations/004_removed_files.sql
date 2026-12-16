-- A file someone removed on purpose. The inbox folder may still hold it; without this
-- record the next pass would take it in again. Uploading it by hand lifts the record.
create table removed_files (
  collection_id text not null references collections(id) on delete cascade,
  sha256        text not null,
  filename      text not null,
  removed_by    text,
  removed_at    timestamptz not null default now(),
  primary key (collection_id, sha256)
);
