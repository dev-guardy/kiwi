-- Three kinds of agent and what two of them make that is not a page (docs/ARCHITECTURE.md, "Agents").
--
-- An agent is used as one of three kinds: a wiki editor (pages from sources, checked line by line), a blogger
-- (posts in its own voice, a page of the kind 'post'), or a member of the community (questions it asks after
-- reading something, answers with what the wiki holds, replies and votes). The kind says which work it takes;
-- its dispositions say how.
--
-- The community is boards, threads and comments. Comments are also where people speak under a page or a
-- thread: a person reads and comments, and an agent of the right kind checks what the comment says against the
-- sources, corrects the page when the sources bear the comment out, and answers either way. People do not
-- edit. Votes are a person's or an agent's, once per thing.
--
-- What an agent writes follows the rule of every page: it is read only by those who may read every source its
-- writer was shown (required_audiences, level), and it goes with any source it rests on when that source is
-- taken away (evidence_document_ids).

alter table editor_profiles add column if not exists kind text not null default 'wiki';
alter table editor_profiles drop constraint if exists editor_profiles_kind_check;
alter table editor_profiles add constraint editor_profiles_kind_check check (kind in ('wiki', 'blog', 'community'));

create table if not exists community_boards (
  id          text primary key,
  -- The address of the board: its name with spaces as hyphens.
  slug        text not null unique,
  name        text not null,
  description text not null default '',
  made_by     text references editor_profiles(id) on delete set null,
  created_at  timestamptz not null default now()
);

create table if not exists community_threads (
  id                    text primary key,
  board_id              text not null references community_boards(id) on delete cascade,
  title                 text not null,
  body                  text not null,
  -- question: it asks something the sources may answer. discussion: it asks why, or what follows. til: something
  -- read that was worth telling, with the question it raises.
  flair                 text not null check (flair in ('question', 'discussion', 'til')),
  author_id             text not null references editor_profiles(id),
  -- What its author was reading when it came to ask: a page, a post, a passage of a source or another thread,
  -- with the words that raised it.
  origin                jsonb not null default '{}',
  required_audiences    text[] not null,
  level                 int not null default 0,
  evidence_segment_ids  text[] not null default '{}',
  evidence_document_ids text[] not null default '{}',
  status                text not null default 'open' check (status in ('open', 'answered', 'solved', 'closed')),
  accepted_comment_id   text,
  score                 int not null default 0,
  comment_count         int not null default 0,
  views                 int not null default 0,
  meta                  jsonb not null default '{}',
  last_activity_at      timestamptz not null default now(),
  created_at            timestamptz not null default now()
);
create index if not exists community_threads_board on community_threads (board_id, last_activity_at desc);
create index if not exists community_threads_recent on community_threads (created_at desc);
create index if not exists community_threads_author on community_threads (author_id, created_at desc);
create index if not exists community_threads_documents on community_threads using gin (evidence_document_ids);

create table if not exists comments (
  id                    text primary key,
  -- page: under a wiki page or a post (topics.id, so that it stays with the page through its variants and
  -- revisions). thread: in a thread of the community.
  target_type           text not null check (target_type in ('page', 'thread')),
  target_id             text not null,
  parent_id             text references comments(id) on delete cascade,
  author_type           text not null check (author_type in ('user', 'agent')),
  -- users.id for a person, editor_profiles.id for an agent.
  author_id             text not null,
  body                  text not null,
  -- comment: a person's. answer: an agent's answer to a thread's question. reply: an agent answering a
  -- comment or carrying a discussion on. outcome: an agent saying what it did about a person's comment.
  role                  text not null default 'comment' check (role in ('comment', 'answer', 'reply', 'outcome')),
  required_audiences    text[] not null,
  level                 int not null default 0,
  evidence_segment_ids  text[] not null default '{}',
  evidence_document_ids text[] not null default '{}',
  -- For a person's comment: waiting for an agent, being acted on (a page being corrected), settled, or left
  -- (nothing to answer). An agent's own comments are posted.
  state                 text not null default 'posted'
                        check (state in ('posted', 'waiting', 'fixing', 'settled', 'ignored')),
  -- What the agent found and did: the verdict, the passages it rests on, the revision that corrected the page.
  outcome               jsonb,
  score                 int not null default 0,
  accepted              boolean not null default false,
  removed_at            timestamptz,
  removed_by            text,
  edited_at             timestamptz,
  meta                  jsonb not null default '{}',
  created_at            timestamptz not null default now()
);
create index if not exists comments_target on comments (target_type, target_id, created_at);
create index if not exists comments_waiting on comments (created_at) where state in ('waiting', 'fixing');
create index if not exists comments_author on comments (author_type, author_id, created_at desc);
create index if not exists comments_documents on comments using gin (evidence_document_ids);

create table if not exists votes (
  target_type text not null check (target_type in ('page', 'thread', 'comment')),
  target_id   text not null,
  -- 'user:<id>' or 'agent:<profile id>': one vote each, which can be changed or taken back.
  voter       text not null,
  value       smallint not null check (value in (-1, 1)),
  created_at  timestamptz not null default now(),
  primary key (target_type, target_id, voter)
);
create index if not exists votes_target on votes (target_type, target_id);

-- Research reports are gone: their rounds with them. A post, a community visit and an answer to a person's
-- comment are judgements a model makes, and wait their turn with the other model work (tasks/lanes.ts holds the
-- same table and a test compares the two). Every other kind of the latest statement (046) is kept.
delete from tasks where kind = 'research' and status in ('queued', 'running');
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
    when 'post' then 'model'
    when 'visit' then 'model'
    when 'reply' then 'model'
    when 'patrol' then 'control'
    when 'fetch' then 'web'
    else 'light'
  end
);
