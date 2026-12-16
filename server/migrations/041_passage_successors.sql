-- A file read again (a reader that reads more, a converter installed) is cut into passages anew. A passage
-- whose text came out different is a new passage, and the old one is then in no edition, while pages written
-- before still cite it. Its successor is the passage of the new reading that holds most of its text
-- (ingest/successors.ts). Whoever shows a citation shows it there, through passage_now(): under the current
-- name, on the current pages, at the current place in the file. Revisions keep the ids they were written with.
create table if not exists passage_successors (
  segment_id text primary key references segments(id) on delete cascade,
  successor_id text not null references segments(id) on delete cascade,
  version_id text not null references document_versions(id) on delete cascade,
  -- How much of the old passage's text the successor holds, from 0 to 1.
  share real not null,
  created_at timestamptz not null default now()
);
create index if not exists passage_successors_successor on passage_successors (successor_id);

-- The passage to show for one cited: itself while an edition holds it, else its successor.
create or replace function passage_now(id text) returns text language sql stable as $$
  select coalesce(
    (select p.successor_id from passage_successors p
     where p.segment_id = id and not exists (select 1 from version_segments v where v.segment_id = id)),
    id)
$$;
