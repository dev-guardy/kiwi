-- Coverage: how much of each document the published pages carry (compile/coverage.ts).
--
-- For each document: of its passages with something to say, how many a page cites; of their lines, table rows
-- and figures, how many the citing lines hold; how many of those a page holds only by showing the passage whole.
-- Measured again whenever what is carried may have changed: a page that cites the document published, replaced
-- or withdrawn, a new edition (both by the triggers below, so that no way of publishing is missed), a plan made
-- or taken back (compile/stale.ts). Each such change adds one to `marks`; a measure clears `stale` only if no
-- mark came after it began, so that a page published while a document is being measured is not lost.
-- The patrol measures what is stale and repairs the documents carried least, and records what it tried, so that
-- it does not try the same thing on the same state twice.
create table if not exists document_coverage (
  document_id text primary key references documents(id) on delete cascade,
  -- The edition measured.
  version_id text,
  passages int not null default 0,
  cited int not null default 0,
  lines int not null default 0,
  carried int not null default 0,
  table_rows int not null default 0,
  table_rows_carried int not null default 0,
  figures int not null default 0,
  figures_carried int not null default 0,
  -- Of the lines carried, those carried only by a page showing the passage whole.
  shown_lines int not null default 0,
  -- Passages about the document itself (a cover, notices, contacts): owed a mention at most, counted apart.
  aside int not null default 0,
  -- Tokens the overview holds of passages with no page of their own, the section pages there are, and those of
  -- them planned from more than one page carries (compile/replan.ts).
  held_tokens int not null default 0,
  section_pages int not null default 0,
  oversized_pages int not null default 0,
  -- The passages carried least: [{id, label, lines, carried}].
  least jsonb not null default '[]',
  stale boolean not null default true,
  marks bigint not null default 0,
  measured_at timestamptz,
  -- The last repair the patrol queued, and the state of the document it was queued for: the same state is not repaired twice.
  tried_basis text,
  tried_action text,
  tried_at timestamptz,
  tries int not null default 0
);
create index if not exists document_coverage_stale on document_coverage (document_id) where stale;
create index if not exists document_coverage_share on document_coverage ((carried::float8 / nullif(lines, 0))) where not stale;

-- The whole wiki's coverage, day by day: how it moves as documents come in and pages are written again.
create table if not exists coverage_history (
  day date primary key,
  documents int not null,
  passages int not null,
  cited int not null,
  lines int not null,
  carried int not null,
  table_rows int not null,
  table_rows_carried int not null,
  figures int not null,
  figures_carried int not null,
  shown_lines int not null default 0
);

-- A page published, replaced or withdrawn changes what is carried of every document it was written from. The rows
-- are taken in the order of their ids, so that two pages published at once over the same documents wait for each
-- other instead of each holding a row the other needs.
create or replace function coverage_stale_for_page() returns trigger language plpgsql as $$
begin
  insert into document_coverage (document_id)
  select x.d from (
    select distinct unnest(r.evidence_document_ids) as d from revisions r
    where r.id = new.current_revision_id or (tg_op = 'UPDATE' and r.id = old.current_revision_id)
  ) x join documents d on d.id = x.d
  order by x.d
  on conflict (document_id) do update set stale = true, marks = document_coverage.marks + 1;
  return null;
end $$;
drop trigger if exists articles_coverage_stale on articles;
create trigger articles_coverage_stale after insert or update of current_revision_id, status on articles
  for each row execute function coverage_stale_for_page();

-- A new edition has other passages.
create or replace function coverage_stale_for_edition() returns trigger language plpgsql as $$
begin
  insert into document_coverage (document_id) values (new.id)
  on conflict (document_id) do update set stale = true, marks = document_coverage.marks + 1;
  return null;
end $$;
drop trigger if exists documents_coverage_stale on documents;
create trigger documents_coverage_stale after update of current_version_id on documents
  for each row when (new.current_version_id is distinct from old.current_version_id) execute function coverage_stale_for_edition();

-- A document that fits one page is carried whole by its overview, whatever its planner wanted (compile/page-rule.ts).
alter table plan_decisions drop constraint if exists plan_decisions_why_check;
alter table plan_decisions add constraint plan_decisions_why_check check (why in ('page', 'needed', 'aside', 'untrusted', 'overview', 'short', 'whole'));
