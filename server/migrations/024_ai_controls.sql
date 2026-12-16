-- What people decide about the AI editors (compile/proposals.ts, compile/approve.ts).
--
-- A page is written by the agents straight into its history unless people said otherwise: an
-- administrator can hold what the agents write for review, for the whole wiki (setting
-- 'ai.publish'), for a collection, or for one page, and can lock a page against AI writing
-- altogether. Text held for review waits here as a proposal. Approved, it becomes a revision
-- like any other; rejected, it stays here with the reviewer's reason, and the same inputs are
-- not written up again. A revision is what a page once was, and a proposal is not that until a
-- person says so: it has a table of its own, and the revisions keep meaning what they meant.

create table if not exists proposals (
  id                    text primary key,
  topic_id              text not null references topics(id) on delete cascade,
  -- The page it is for. A page that does not exist yet has no row in articles until a proposal
  -- for it is approved, so the page is named by its topic and variant.
  variant_key           text not null,
  article_id            text references articles(id) on delete cascade,
  -- The revision the agent wrote against (null for a new page). Approving it over a later one
  -- would undo whatever came in between, a person's edit among them.
  base_revision_id      text,
  -- pending: waits for a person. approved: became revision_id. rejected: a person said no.
  -- superseded: a newer proposal, or a revision the agents published, took its place.
  -- outdated: the page moved on under it, or was locked; the change is asked for again.
  status                text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'superseded', 'outdated')),
  -- What would be published, as the writer would have published it.
  title                 text not null,
  summary               text not null default '',
  body                  text not null,
  meta                  jsonb not null default '{}',
  evidence_segment_ids  text[] not null default '{}',
  evidence_document_ids text[] not null default '{}',
  required_audiences    text[] not null,
  level                 int not null default 0,
  page_status           text not null default 'published',
  links                 jsonb not null default '[]',
  aliases               text[] not null default '{}',
  change_kind           text not null,
  note                  text not null default '',
  author_id             text,
  author_name           text,
  model                 text,
  stats                 jsonb not null default '{}',
  -- The writer's inputs. The same inputs give the same text: once rejected, they are not
  -- written up again. Further inputs that came to exactly this text are added to the list.
  input_hash            text not null,
  input_hashes          text[] not null default '{}',
  -- The text without what differs from one writing of it to the next (the ids of marks).
  fingerprint           text not null,
  -- Why it was written (the topic's reasons, as the writer was given them), and the editions
  -- of each document it was written from.
  reasons               jsonb not null default '[]',
  sources               jsonb not null default '[]',
  created_at            timestamptz not null default now(),
  decided_by            text,
  decided_by_name       text,
  decided_at            timestamptz,
  decision_note         text not null default '',
  revision_id           text
);
-- One proposal waits per page: a newer one takes the place of the older.
create unique index if not exists proposals_waiting on proposals (topic_id, variant_key) where status = 'pending';
create index if not exists proposals_page on proposals (topic_id, variant_key, created_at desc);
create index if not exists proposals_status on proposals (status, created_at desc);
-- A collection's readers changing, or a document going, reaches every proposal written from it.
create index if not exists proposals_documents on proposals using gin (evidence_document_ids);

-- A page's own say over AI writing. Null follows its collections and the global setting.
--   auto    what the agents write is published
--   review  what the agents write waits for a person
--   locked  the agents write nothing for it; why they would have is kept in ai_held
alter table articles add column if not exists ai_mode text check (ai_mode in ('auto', 'review', 'locked'));
alter table articles add column if not exists ai_mode_by text;
alter table articles add column if not exists ai_mode_at timestamptz;
alter table articles add column if not exists ai_held jsonb not null default '[]';
create index if not exists articles_ai_mode on articles (ai_mode) where ai_mode is not null;

-- A collection may have what the agents write for its pages held for review. A page drawn from
-- several collections follows the strictest of them.
alter table collections add column if not exists ai_publish text check (ai_publish in ('auto', 'review'));
