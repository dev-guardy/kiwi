-- What a document is, how documents stand to each other, and the dates that tell them apart
-- (ingest/profile.ts, ingest/relations.ts, ingest/timeline.ts).

-- A profile per edition: what a model read the edition to be (its kinds, title, issuer, who or
-- what it applies to, whose statements it holds, its dates and identifiers, the relations it
-- states), every value with the segments it was read from. A value without such segments, or
-- one the model was unsure of, is not kept. Recomputed only when what the model is shown, the
-- prompt or the model changes (`input_hash`).
create table if not exists document_profiles (
  version_id        text primary key references document_versions(id) on delete cascade,
  -- Segment numbers inside are the edition's ordinals (version_segments.ordinal).
  profile           jsonb not null,
  kinds             text[] not null default '{}',
  -- Normalised issuer, series, entities and subjects: how documents that may be related are
  -- found without comparing every pair.
  terms             text[] not null default '{}',
  input_hash        text not null,
  prompt_version    text not null,
  model             text,
  cost_usd          numeric(12,6) not null default 0,
  prompt_tokens     int not null default 0,
  completion_tokens int not null default 0,
  -- What the checks took out of the model's reply, and why: for judging the prompt, not shown to readers.
  dropped           jsonb not null default '[]',
  created_at        timestamptz not null default now()
);
create index if not exists document_profiles_terms on document_profiles using gin (terms);

-- How two documents stand to each other. A document that is another edition of the same
-- document is not a row here: it is a version of it (document_versions). A row is kept for
-- what could not be settled that way, and for every relation between different documents.
--
--   duplicate       the same text (both ways)
--   revision_of     from is a later edition of to, kept apart until someone confirms it
--   series_next     from is the next installment of the series to belongs to
--   same_subject    independent documents on the same subject (both ways)
--   corrects        from corrects to
--   retracts        from withdraws to
--   supersedes      from replaces to
--   translation_of  from is a translation of to
create table if not exists document_relations (
  id               text primary key,
  from_document_id text not null references documents(id) on delete cascade,
  to_document_id   text not null references documents(id) on delete cascade,
  from_version_id  text references document_versions(id) on delete set null,
  to_version_id    text references document_versions(id) on delete set null,
  kind             text not null check (kind in ('duplicate', 'revision_of', 'series_next', 'same_subject', 'corrects', 'retracts', 'supersedes', 'translation_of')),
  -- confirmed: settled by strong evidence, a confident model whose reading the signals agree
  -- with, or a person. uncertain: kept with its evidence for a person to look at. rejected: a
  -- person said no, and the pair is not asked about again with the same inputs.
  status           text not null check (status in ('confirmed', 'uncertain', 'rejected')),
  confidence       real,
  -- The signals (hashes, shared text, titles, issuers, dates, statements), the model's verdict
  -- and reasons: everything the decision was made from.
  evidence         jsonb not null default '{}',
  decided_by       text not null check (decided_by in ('rule', 'model', 'person')),
  decided_by_user  text,
  note             text not null default '',
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  check (from_document_id <> to_document_id)
);
-- One relation per pair of documents, whichever way it points: the most specific one.
create unique index if not exists document_relations_pair
  on document_relations (least(from_document_id, to_document_id), greatest(from_document_id, to_document_id));
create index if not exists document_relations_from on document_relations (from_document_id);
create index if not exists document_relations_to on document_relations (to_document_id);
create index if not exists document_relations_uncertain on document_relations (updated_at desc) where status = 'uncertain';

-- What a model said about a pair, by what it was shown: the same pair with the same inputs is
-- never asked twice.
create table if not exists relation_judgements (
  pair_key    text not null,
  input_hash  text not null,
  verdict     jsonb not null,
  model       text,
  created_at  timestamptz not null default now(),
  primary key (pair_key, input_hash)
);

-- Where a file of the watched folder was, and when the file system says it last changed. A new
-- edition found at the path of an earlier one is the original changing in its owner's folder.
alter table document_versions add column if not exists source_path text;
alter table document_versions add column if not exists source_modified_at timestamptz;
create index if not exists document_versions_source_path on document_versions (collection_id, source_path) where source_path is not null;

-- Profiling and relating editions call the writing model: they are in its lane (tasks/lanes.ts).
alter table tasks alter column lane set expression as (
  case kind
    when 'parse' then 'intake'
    when 'plan' then 'model'
    when 'write' then 'model'
    when 'profile' then 'model'
    when 'relate' then 'model'
    when 'patrol' then 'control'
    else 'light'
  end
);
