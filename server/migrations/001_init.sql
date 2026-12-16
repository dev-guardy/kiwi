-- KiWi schema. PostgreSQL is the system of record; the search index is derived from it.

create extension if not exists pg_trgm;

-- ───────────────────────── identity and permissions ─────────────────────────

create table users (
  id            text primary key,
  login         text not null unique,
  name          text not null,
  password_hash text not null,
  clearance     int  not null default 0,      -- highest classification level the user may read
  is_admin      boolean not null default false,
  disabled      boolean not null default false,
  created_at    timestamptz not null default now()
);

create table groups (
  id   text primary key,
  key  text not null unique,
  name text not null
);

create table group_members (
  group_id text not null references groups(id) on delete cascade,
  user_id  text not null references users(id) on delete cascade,
  primary key (group_id, user_id)
);
create index group_members_user on group_members(user_id);

create table sessions (
  id         text primary key,                -- sha256 of the cookie token
  user_id    text not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

-- An audience is one normalized access rule: "any of these principals may read".
-- Principals: 'all' (every signed-in user), 'group:<id>', 'user:<id>'.
-- A source document has exactly one audience. A derived article requires ALL the
-- audiences of every source that was shown to the model that wrote it.
create table audiences (
  id         text primary key,
  key        text not null unique,            -- hash of the sorted principal list
  name       text not null,
  principals text[] not null,
  created_at timestamptz not null default now()
);

-- ───────────────────────── sources ─────────────────────────

-- A pool that files are dropped into. New files inherit its audience and level.
create table collections (
  id          text primary key,
  name        text not null unique,
  description text not null default '',
  audience_id text not null references audiences(id),
  level       int  not null default 0,
  authority   int  not null default 50,       -- 0..100 prior used by ranking and conflict notes
  created_at  timestamptz not null default now()
);

-- A logical document (e.g. one regulation) that exists in one or more versions.
create table documents (
  id                 text primary key,
  collection_id      text not null references collections(id),
  title              text not null,
  title_norm         text not null,
  doc_type           text not null default 'document',   -- regulation | manual | report | ...
  issuer             text,
  rule_no            text,
  authority          int  not null default 50,
  audience_id        text not null references audiences(id),
  level              int  not null default 0,
  current_version_id text,
  meta               jsonb not null default '{}',
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index documents_title_norm on documents(collection_id, title_norm);

-- One uploaded file. It is linked to a logical document after parsing.
create table document_versions (
  id              text primary key,
  document_id     text references documents(id) on delete cascade,
  collection_id   text not null references collections(id),
  filename        text not null,
  format          text not null,              -- pdf | hwp | hwpx | docx | md | txt
  bytes           bigint not null,
  sha256          text not null,
  storage_key     text not null,
  status          text not null default 'uploaded',  -- uploaded | parsed | linked | planned | failed
  error           text,
  title           text,
  meta            jsonb not null default '{}',
  effective_date  date,
  issued_date     date,
  revision_kind   text,
  version_seq     int,
  page_count      int,
  segment_count   int,
  token_count     int,
  uploaded_by     text references users(id),
  created_at      timestamptz not null default now(),
  parsed_at       timestamptz,
  linked_at       timestamptz,
  unique (collection_id, sha256)
);
create index document_versions_doc on document_versions(document_id, version_seq);

-- Parse output kept until the version is linked to a document.
create table version_drafts (
  version_id text primary key references document_versions(id) on delete cascade,
  segments   jsonb not null,
  outline    jsonb
);

-- A segment is one structural unit of source text (an article of a regulation, a
-- section, an appendix). Segments are content-addressed inside a document: text
-- that survives a revision unchanged keeps its id, so citations to it stay valid.
create table segments (
  id                 text primary key,
  document_id        text not null references documents(id) on delete cascade,
  norm_hash          text not null,
  kind               text not null,           -- article | appendix | addendum | preamble | section
  label              text not null,
  path               text[] not null default '{}',
  text               text not null,
  tokens             int  not null,
  material           boolean not null default true, -- false: deleted clauses, empty forms
  created_version_id text not null,
  created_at         timestamptz not null default now(),
  unique (document_id, norm_hash)
);
create index segments_hash on segments(norm_hash);

create table version_segments (
  version_id      text not null references document_versions(id) on delete cascade,
  ordinal         int  not null,
  segment_id      text not null references segments(id) on delete cascade,
  key             text not null,                -- identity that survives edits: "제12조", "별표 1"
  label           text not null,
  path            text[] not null default '{}',
  page_start      int,
  page_end        int,
  prev_segment_id text,                        -- the segment of the previous version this one replaces
  change          text not null default 'added', -- same | modified | moved | added
  similarity      real,
  primary key (version_id, ordinal)
);
create index version_segments_segment on version_segments(segment_id);

-- Segments of the previous version that have no successor in this version.
create table version_removed (
  version_id text not null references document_versions(id) on delete cascade,
  segment_id text not null references segments(id) on delete cascade,
  primary key (version_id, segment_id)
);

-- ───────────────────────── wiki ─────────────────────────

-- A topic is the editorial unit: "there should be an article about this".
--   doc      one per document: overview, structure, revision history
--   section  scoped to one document; the section topics of a document together
--            cover every segment of its current version
--   concept  spans documents; gets its own article once evidence comes from two
--            or more documents, until then it redirects to the section article
--   changes  what a revision of a document changed
create table topics (
  id           text primary key,
  kind         text not null,
  document_id  text references documents(id) on delete cascade,
  version_id   text,                           -- for 'changes' topics
  name         text not null,
  name_norm    text not null,
  descriptor   text not null default '',
  status       text not null default 'active', -- active | merged | retired
  merged_into  text,
  dirty        boolean not null default true,
  dirty_reasons jsonb not null default '[]',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index topics_doc on topics(document_id, kind);
create index topics_dirty on topics(dirty) where dirty;
create index topics_name on topics(kind, name_norm);
-- A concept exists once. Two documents processed at the same moment both try to
-- create "특별휴가"; the second insert loses and attaches to the first.
create unique index topics_concept_name on topics(name_norm) where kind = 'concept' and status = 'active';

-- Internal name registry used to resolve "is this the same topic?" across documents.
-- A name is recorded with the document that used it: a reader is only ever shown
-- names that come from documents they may read.
create table topic_names (
  topic_id    text not null references topics(id) on delete cascade,
  name        text not null,
  norm        text not null,
  document_id text not null references documents(id) on delete cascade,
  primary key (topic_id, norm, document_id)
);
create index topic_names_norm on topic_names(norm);
create index topic_names_trgm on topic_names using gin (norm gin_trgm_ops);

create table topic_evidence (
  topic_id    text not null references topics(id) on delete cascade,
  segment_id  text not null references segments(id) on delete cascade,
  document_id text not null,
  origin      text not null default 'outline', -- outline | carried | retrieval | manual
  created_at  timestamptz not null default now(),
  primary key (topic_id, segment_id)
);
create index topic_evidence_segment on topic_evidence(segment_id);
create index topic_evidence_document on topic_evidence(document_id);

create table topic_relations (
  topic_id   text not null references topics(id) on delete cascade,
  related_id text not null references topics(id) on delete cascade,
  relation   text not null,                    -- detail | parent | related
  primary key (topic_id, related_id, relation)
);

-- An article is one readable variant of a topic for one set of required audiences.
-- Every user-visible string of a variant comes only from that variant's evidence.
create table articles (
  id                  text primary key,
  topic_id            text not null references topics(id) on delete cascade,
  variant_key         text not null,           -- sorted audience ids joined with '+'
  required_audiences  text[] not null,
  level               int  not null default 0,
  title               text not null,
  title_norm          text not null,
  summary             text not null default '',
  current_revision_id text,
  status              text not null default 'published', -- published | needs_review | retired
  quality             jsonb not null default '{}',
  inlinks             int  not null default 0,
  views               int  not null default 0,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (topic_id, variant_key)
);
create index articles_title_norm on articles(title_norm);

-- Every name an article answers to: its title, aliases, former titles, redirects.
create table article_names (
  article_id text not null references articles(id) on delete cascade,
  name       text not null,
  norm       text not null,
  kind       text not null,                    -- title | alias | former | concept
  primary key (article_id, norm)
);
create index article_names_norm on article_names(norm);

create table revisions (
  id                    text primary key,
  article_id            text not null references articles(id) on delete cascade,
  seq                   int  not null,
  title                 text not null,
  summary               text not null default '',
  body                  text not null,
  meta                  jsonb not null default '{}',  -- aliases, questions, categories
  evidence_segment_ids  text[] not null default '{}', -- everything shown to the writer
  evidence_document_ids text[] not null default '{}',
  required_audiences    text[] not null,
  level                 int  not null default 0,
  input_hash            text not null,
  change_kind           text not null,          -- create | update | source_revision | repair | manual
  note                  text not null default '',
  author                text not null,          -- agent:writer | user:<id>
  model                 text,
  stats                 jsonb not null default '{}',
  created_at            timestamptz not null default now(),
  unique (article_id, seq)
);

create table citations (
  revision_id text not null references revisions(id) on delete cascade,
  segment_id  text not null references segments(id) on delete cascade,
  uses        int  not null default 1,
  primary key (revision_id, segment_id)
);
create index citations_segment on citations(segment_id);

create table links (
  from_article_id text not null references articles(id) on delete cascade,
  target_norm     text not null,
  target_text     text not null,
  to_topic_id     text,
  primary key (from_article_id, target_norm)
);
create index links_target on links(target_norm);
create index links_to_topic on links(to_topic_id);

-- A correction or instruction left by a person. Articles are rebuilt from sources,
-- so a human fix cannot live in the article text: it lives here, is handed to the
-- writer on every rebuild, and is re-checked afterwards.
create table pins (
  id         text primary key,
  topic_id   text not null references topics(id) on delete cascade,
  kind       text not null,                    -- correction | instruction | note
  body       text not null,
  anchor     text,                             -- section heading it refers to, if any
  author     text not null,
  status     text not null default 'active',   -- active | resolved
  created_at timestamptz not null default now()
);
create index pins_topic on pins(topic_id) where status = 'active';

-- ───────────────────────── pipeline ─────────────────────────

create table tasks (
  id           bigint generated always as identity primary key,
  kind         text not null,
  key          text not null,                  -- dedupe key within a kind
  payload      jsonb not null default '{}',
  priority     int  not null default 100,      -- lower runs first
  status       text not null default 'queued', -- queued | running | done | failed | cancelled
  attempts     int  not null default 0,
  max_attempts int  not null default 3,
  run_after    timestamptz not null default now(),
  locked_by    text,
  locked_at    timestamptz,
  last_error   text,
  result       jsonb,
  created_at   timestamptz not null default now(),
  started_at   timestamptz,
  finished_at  timestamptz
);
-- At most one queued task per (kind, key): repeated triggers coalesce.
create unique index tasks_queued_unique on tasks(kind, key) where status = 'queued';
create index tasks_pick on tasks(priority, id) where status = 'queued';
create index tasks_running on tasks(kind, key) where status = 'running';

-- Vectors are cached by content so that rebuilding the search index, or re-indexing
-- a document whose text did not change, never calls the embedding model again.
create table embedding_cache (
  hash       text primary key,                 -- sha256(model + text)
  model      text not null,
  vec        bytea not null,                   -- little-endian float32
  created_at timestamptz not null default now()
);

create table llm_calls (
  id                bigint generated always as identity primary key,
  task_id           bigint,
  purpose           text not null,
  model             text not null,
  prompt_tokens     int not null default 0,
  completion_tokens int not null default 0,
  cost_usd          numeric(12,6) not null default 0,
  latency_ms        int not null default 0,
  ok                boolean not null default true,
  error             text,
  created_at        timestamptz not null default now()
);
create index llm_calls_created on llm_calls(created_at);

-- Recent changes and audit trail. Rows carry the permission of their subject so the
-- feed can be filtered like everything else.
create table events (
  id                 bigint generated always as identity primary key,
  at                 timestamptz not null default now(),
  kind               text not null,
  actor              text not null,
  subject_type       text not null,
  subject_id         text not null,
  title              text not null default '',
  data               jsonb not null default '{}',
  required_audiences text[] not null default '{}',
  level              int not null default 0
);
create index events_at on events(at desc);

create table search_log (
  id        bigint generated always as identity primary key,
  at        timestamptz not null default now(),
  user_id   text,
  q         text not null,
  q_norm    text not null,
  vertical  text not null default 'all',
  n_results int  not null default 0,
  top_score real,
  took_ms   int  not null default 0,
  via       text not null default 'web'        -- web | agent
);
create index search_log_at on search_log(at desc);
create index search_log_q on search_log(q_norm);

create table click_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  search_id  bigint,
  user_id    text,
  target     text not null,
  position   int  not null
);
