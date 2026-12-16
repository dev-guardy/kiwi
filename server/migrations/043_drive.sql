-- The drive: folders inside a collection, where each source lies in them, what was done to them, and the trash.
--
-- A collection stays what decides who may read a source. Folders are how the sources of one collection are
-- kept in order, by people or by the agents (server/src/drive/): moving a source between folders changes
-- nothing about who may read it, and nothing here moves a source between collections.

create table folders (
  id            text primary key,
  collection_id text not null references collections(id) on delete cascade,
  -- Null: directly under the collection.
  parent_id     text references folders(id) on delete cascade,
  name          text not null,
  name_norm     text not null,
  -- What it gathers, in a sentence.
  about         text not null default '',
  -- Whose it is. A person's folder (one a person made, renamed, moved or chose to keep) is the agents' to file
  -- into and build under, and not to rename, move or take away. An agent's is theirs to rearrange.
  made_by       text not null default 'person' check (made_by in ('person', 'agent')),
  created_by    text references users(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  -- No two folders of one name side by side. Deferrable: a reorganisation is one transaction of many
  -- renames and moves, right as a whole and not at every step.
  constraint folders_sibling_name unique nulls not distinct (collection_id, parent_id, name_norm) deferrable initially immediate
);
create index folders_parent on folders (parent_id) where parent_id is not null;

alter table documents
  add column folder_id text references folders(id) on delete set null,
  -- Who put it where it is: nobody yet (it waits to be filed), an agent, or a person, whose placement the agents leave.
  add column filed_by  text not null default 'none' check (filed_by in ('none', 'agent', 'person')),
  add column filed_at  timestamptz;
create index documents_folder on documents (folder_id) where folder_id is not null;
create index documents_unfiled on documents (collection_id) where filed_by = 'none';

-- Where a file was put when it was handed in, and whose that placement is: the place of the source it becomes
-- (ingest/link-task.ts). A file handed in with neither waits to be filed.
alter table document_versions
  add column folder_id text references folders(id) on delete set null,
  add column filed_by  text check (filed_by in ('agent', 'person'));

-- Everything done to the tree, one row a change. A round of an agent or one action of a person is a batch:
-- told as one line, and taken back as one.
create table drive_events (
  id            bigint generated always as identity primary key,
  at            timestamptz not null default now(),
  batch_id      text not null,
  collection_id text not null references collections(id) on delete cascade,
  kind          text not null check (kind in (
    'folder_made', 'folder_renamed', 'folder_described', 'folder_moved', 'folder_removed',
    'filed', 'moved', 'kept', 'released', 'trashed', 'restored', 'purged')),
  -- The folder made, renamed, described, moved, removed, kept (a person made it theirs) or released (handed back to
  -- the agents); or the source filed, moved, kept, released, trashed, restored or purged.
  -- Not foreign keys: the line stays when what it speaks of is gone.
  folder_id     text,
  document_id   text,
  -- Its name then.
  title         text not null default '',
  -- Out of and into (a folder's parent, a source's folder). Null: the collection itself.
  from_folder_id text,
  to_folder_id   text,
  -- What is needed to take the change back: the name, the description or the folder as it was, who had placed the source.
  before        jsonb not null default '{}',
  -- 'system': a rule of the wiki's own, such as the trash emptying itself after its days.
  actor_type    text not null check (actor_type in ('person', 'agent', 'system')),
  -- A user, or the agent's profile.
  actor_id      text,
  reason        text not null default '',
  task_id       bigint,
  undone_at     timestamptz,
  undone_by     text,
  -- Who may read of it: for a source, its readers; for a folder, the collection's.
  required_audiences text[] not null default '{}',
  level         int not null default 0
);
create index drive_events_batch on drive_events (batch_id);
create index drive_events_collection on drive_events (collection_id, at desc);

-- A source in the trash. Everything made from it went when it was put there (ingest/remove.ts); what is
-- kept is what it was and its files, so that it can be read again if it is taken back out.
create table trashed_sources (
  id            text primary key,
  collection_id text not null references collections(id) on delete cascade,
  -- The id it had: the source itself is gone.
  document_id   text not null,
  title         text not null,
  doc_type      text not null default 'document',
  issuer        text,
  -- Where it lay, and the names down to there, to make the folders again if they are gone too.
  folder_id     text references folders(id) on delete set null,
  folder_path   text[] not null default '{}',
  filed_by      text not null default 'none',
  -- Who could read it: who may see it in the trash.
  audience_id   text not null references audiences(id),
  level         int not null default 0,
  -- What went with it: pages written from it alone, and pages across sources written again without it.
  pages         int not null default 0,
  rewritten     int not null default 0,
  trashed_by    text references users(id) on delete set null,
  trashed_at    timestamptz not null default now()
);
create index trashed_sources_collection on trashed_sources (collection_id, trashed_at desc);

create table trashed_files (
  trash_id    text not null references trashed_sources(id) on delete cascade,
  seq         int not null,
  filename    text not null,
  format      text not null,
  bytes       bigint not null,
  sha256      text not null,
  storage_key text not null,
  uploaded_by text,
  uploaded_at timestamptz,
  primary key (trash_id, seq)
);
-- Stored bytes are dropped only when nothing points at them, the trash included.
create index trashed_files_key on trashed_files (storage_key);

-- Filing is a judgement a model makes: it waits its turn with the other model work (tasks/lanes.ts holds the
-- same table and a test compares the two). Every kind of the latest statement (033) is kept.
alter table tasks alter column lane set expression as (
  case kind
    when 'parse' then 'intake'
    when 'plan' then 'model'
    when 'write' then 'model'
    when 'profile' then 'model'
    when 'relate' then 'model'
    when 'discover' then 'model'
    when 'review' then 'model'
    when 'organise' then 'model'
    when 'trial' then 'model'
    when 'file' then 'model'
    when 'patrol' then 'control'
    when 'fetch' then 'web'
    else 'light'
  end
);
