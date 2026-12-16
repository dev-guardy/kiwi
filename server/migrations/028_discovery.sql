-- Pages the editors find for themselves across documents (compile/discover.ts, compile/editorial.ts,
-- compile/synthesis.ts).

-- One round of looking for candidates: the parameters in force (compile/discovery-params.ts),
-- the seed of its chance picks, how many seeds it looked at from each start point and what came
-- of it. With the same database and the same seed a round picks the same documents again.
create table if not exists discovery_rounds (
  id         text primary key,
  seed       text not null,
  params     jsonb not null,
  looked     jsonb not null default '{}',
  candidates int not null default 0,
  asked      int not null default 0,
  outcome    jsonb not null default '{}',
  task_id    bigint,
  started_at timestamptz not null default now(),
  ended_at   timestamptz
);
create index if not exists discovery_rounds_recent on discovery_rounds (started_at desc);

-- What the editors decided about a candidate: write a new page across documents, add sources to
-- an existing page (as more of the same, or as a section for a later date), link pages, propose
-- that two pages are one, or hold. One row per question asked.
--
-- `fingerprint` is the inputs the question was asked with: the candidate's documents and
-- passages, the existing pages shown beside it, the instructions and the model. Passages are
-- identified by their content, so a document that changes gives new passages and a new
-- fingerprint. A candidate is asked about again only under a fingerprint never asked: held
-- and refused candidates come back when their evidence changes, and not before.
create table if not exists editorial_decisions (
  id                  text primary key,
  round_id            text references discovery_rounds(id) on delete set null,
  candidate_key       text not null,
  fingerprint         text not null unique,
  -- Why the candidate was raised: [{ start, document_id?, topic_id?, query?, searches?, bridges?, rank? }].
  raised              jsonb not null default '[]',
  -- The parameters the decision was checked against (assertiveness, extendOverlap, minSources).
  params              jsonb not null default '{}',
  -- Everything the model was shown. A document removed takes its decisions with it (ingest/remove.ts).
  documents           text[] not null default '{}',
  segments            text[] not null default '{}',
  pages               text[] not null default '{}',
  -- The editions of those documents and the revisions of those pages at the time.
  versions            text[] not null default '{}',
  revisions           text[] not null default '{}',
  action              text not null check (action in ('new_page', 'extend', 'dated_section', 'link', 'merge', 'hold')),
  -- The kind of page across documents (outlook_over_time, comparison, …, or one the model named).
  page_kind           text,
  title               text,
  subject             text not null default '',
  reason              text not null default '',
  -- The five questions and how sure the model was: { reader, enough, covered, confidence }.
  answers             jsonb not null default '{}',
  chosen_segments     text[] not null default '{}',
  chosen_documents    text[] not null default '{}',
  -- Pages extended or linked (topic ids).
  targets             text[] not null default '{}',
  independent_sources int not null default 0,
  -- applied: done. held: the model chose to hold. refused: the model's choice failed a check
  -- the code applies whatever the model says (`refusal` says which). A merge is never done by
  -- the editors: it is proposed, and a person accepts or dismisses it.
  status              text not null check (status in ('applied', 'held', 'refused', 'proposed', 'accepted', 'dismissed')),
  refusal             text,
  decided_by          text,
  decided_at          timestamptz,
  -- The page written or extended.
  topic_id            text references topics(id) on delete set null,
  model               text,
  task_id             bigint,
  created_at          timestamptz not null default now()
);
create index if not exists editorial_decisions_recent on editorial_decisions (created_at desc);
create index if not exists editorial_decisions_candidate on editorial_decisions (candidate_key, created_at desc);
create index if not exists editorial_decisions_documents on editorial_decisions using gin (documents);
create index if not exists editorial_decisions_topic on editorial_decisions (topic_id) where topic_id is not null;
create index if not exists editorial_decisions_targets on editorial_decisions using gin (targets);

-- Seeds already looked at from a start point (a document, a page, a search, a disagreement), so
-- a round does not look at the same ones again for a while. A search is kept as a hash of its
-- words, never as the words.
create table if not exists discovery_seeds (
  seed      text not null,
  start     text not null,
  seeded_at timestamptz not null default now(),
  primary key (seed, start)
);

-- The kind of a page across documents (topics.kind = 'synthesis'): which structure it is written in.
alter table topics add column if not exists page_kind text;

-- Deciding about candidates calls the writing model: it is in that model's lane (tasks/lanes.ts),
-- under the day's budget and the pause like every other model call. The kinds of migration 027
-- are kept. Changing the expression rewrites the tasks table under an exclusive lock for as long
-- as that takes; finished tasks are cleared after a while (tasks/retention.ts), so the table
-- holds the work of days, not of the wiki's life.
alter table tasks alter column lane set expression as (
  case kind
    when 'parse' then 'intake'
    when 'plan' then 'model'
    when 'write' then 'model'
    when 'profile' then 'model'
    when 'relate' then 'model'
    when 'discover' then 'model'
    when 'patrol' then 'control'
    else 'light'
  end
);
