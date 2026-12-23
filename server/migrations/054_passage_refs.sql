-- What each passage says it rests on: another source by its name, a place in it by its number ("「도서관법」 제28조"), or
-- a place in its own source (segment/refs.ts). Read from the passages of a source's edition in force when the source is
-- indexed (search/linked.ts). A name is kept as the passage has it, in its normal form, and is joined to the source it
-- names when it is asked for: a source that comes in later is connected to every passage that named it before.
create table if not exists passage_refs (
  segment_id text not null references segments(id) on delete cascade,
  n int not null,
  document_id text not null references documents(id) on delete cascade,
  -- The source named, in its normal form; null for the passage's own source.
  name text,
  printed text,
  -- The key of the passage it names ("제28조", "별표 1"); null where a source is named as a whole.
  place text,
  said text not null,
  primary key (segment_id, n)
);
create index if not exists passage_refs_named on passage_refs (name, place) where name is not null;
create index if not exists passage_refs_own on passage_refs (document_id, place) where name is null;
create index if not exists passage_refs_document on passage_refs (document_id);

-- The names a source goes by, in normal form: its title, the short name it is printed with.
create table if not exists document_names (
  document_id text not null references documents(id) on delete cascade,
  name text not null,
  primary key (document_id, name)
);
create index if not exists document_names_name on document_names (name);

-- The short names a source gives others ("「공공감사에 관한 법률」(이하 “공공감사법”이라 한다)").
create table if not exists names_given (
  document_id text not null references documents(id) on delete cascade,
  short text not null,
  name text not null,
  printed text not null,
  primary key (document_id, short, name)
);
create index if not exists names_given_short on names_given (short);

-- Which edition of a source, under which title and by which grammar, its references were read from.
create table if not exists document_refs_read (
  document_id text primary key references documents(id) on delete cascade,
  version_id text not null,
  title text not null,
  rule int not null,
  read_at timestamptz not null default now()
);

-- A place in a source's edition by its key.
create index if not exists version_segments_key on version_segments (version_id, key);
