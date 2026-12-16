-- Knowledge that keeps itself current (server/src/knowledge/, docs/ARCHITECTURE.md "Learn, discover, challenge,
-- revise"): what the wiki, the blog and the community state, one claim at a time; what each claim rests on; where it is
-- stated; and the challenges raised when new material bears on it. Nothing here is evidence: a claim is what a piece of
-- content says, and the passages are what it says it from.

create table if not exists claims (
  id                 text primary key,
  -- The claim in one sentence, as the content states it, and taken apart: what it is about, what is said of it, the
  -- value, and to whom or what it applies. Dates are those the sources give, never a guess.
  statement          text not null,
  subject            text not null default '',
  predicate          text not null default '',
  object             text not null default '',
  scope              text not null default '',
  valid_from         date,
  valid_until        date,
  -- current: held against the sources in force. reviewing: new material bears on it, being read. challenged: a
  -- challenge is open. conflicting: the sources in force say otherwise and the content does not yet. scheduled: a
  -- change to it takes effect later. historical: true of a time that is past. withdrawn: stated nowhere any more.
  status             text not null default 'current'
                     check (status in ('current', 'reviewing', 'challenged', 'conflicting', 'scheduled', 'historical', 'withdrawn')),
  status_note        text,
  status_at          timestamptz not null default now(),
  -- When it was last held against the sources in force, and found to stand.
  checked_at         timestamptz,
  -- Read as the content it is stated in: those who hold all the audiences of what it rests on.
  required_audiences text[] not null default '{}',
  level              int not null default 0,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists claims_unsettled on claims (status) where status <> 'current';

create table if not exists claim_sources (
  claim_id    text not null references claims(id) on delete cascade,
  segment_id  text not null references segments(id) on delete cascade,
  -- rests_on: a passage the content cites for it. The others are what new material was judged to do to it
  -- (knowledge/reconsider.ts): bear it out, contradict it, replace it, make it precise, make an exception to it, apply
  -- to others than it does, answer a question it left open, or leave it unsure.
  relation    text not null
              check (relation in ('rests_on', 'supports', 'contradicts', 'supersedes', 'refines', 'exception', 'different_scope', 'answers', 'uncertain')),
  -- The words of the passage that bear on it, as they stand there.
  evidence    text not null default '',
  judged_by   text,
  created_at  timestamptz not null default now(),
  primary key (claim_id, segment_id, relation)
);
create index if not exists claim_sources_segment on claim_sources (segment_id, relation);

create table if not exists claim_occurrences (
  claim_id     text not null references claims(id) on delete cascade,
  -- page: a wiki page; post: a blog post (both articles); answer: an answer in the community (a comment).
  content_type text not null check (content_type in ('page', 'post', 'answer')),
  content_id   text not null,
  -- The revision of a page or a post it was read in; null for an answer, which is edited in place.
  revision_id  text,
  -- The line it stands in, by its words (compile/human.ts, lineKey), and the line as it reads.
  block        text not null,
  sentence     text not null default '',
  created_at   timestamptz not null default now(),
  primary key (claim_id, content_type, content_id, block)
);
create index if not exists claim_occurrences_content on claim_occurrences (content_type, content_id);

-- What of each piece of content has been read for its claims: the revision, and the lines, so that a new revision is
-- read only where its lines changed.
create table if not exists claim_reads (
  content_type text not null,
  content_id   text not null,
  revision_id  text,
  lines        text[] not null default '{}',
  claims       int not null default 0,
  read_at      timestamptz not null default now(),
  primary key (content_type, content_id)
);

-- New material read against what is already known: one row for each edition of a source read in.
create table if not exists reconsiderations (
  version_id   text primary key references document_versions(id) on delete cascade,
  document_id  text not null,
  status       text not null default 'queued' check (status in ('queued', 'reading', 'done', 'failed')),
  -- What it found: claims read, what each relation counted, challenges raised, questions answered.
  stats        jsonb not null default '{}',
  by_profile   text,
  started_at   timestamptz,
  finished_at  timestamptz,
  created_at   timestamptz not null default now()
);
create index if not exists reconsiderations_recent on reconsiderations (created_at desc);

create table if not exists challenges (
  id                 text primary key,
  claim_id           text not null references claims(id) on delete cascade,
  relation           text not null
                     check (relation in ('contradicts', 'supersedes', 'refines', 'exception', 'different_scope', 'uncertain')),
  -- The passage of the new material that raised it, and the one the claim rested on.
  new_segment_id     text references segments(id) on delete set null,
  new_document_id    text,
  old_segment_id     text references segments(id) on delete set null,
  -- When what the new material says takes effect, where it says.
  effective_from     date,
  reason             text not null,
  -- open: raised, its turns to come. settled: resolved. unresolved: talked over to the limit and not agreed: kept as it
  -- is, said to be open. dismissed: the content no longer says it, or its material is gone.
  status             text not null default 'open' check (status in ('open', 'settled', 'unresolved', 'dismissed')),
  resolution         text check (resolution in ('revised', 'scheduled', 'scoped', 'kept', 'withdrawn')),
  resolution_note    text,
  -- Turns taken in the talk so far (knowledge/debate.ts, at most ROUNDS).
  turns              int not null default 0,
  -- Where it is talked over: the comments of a page (wiki or blog) or of a thread (an answer's).
  target_type        text not null check (target_type in ('page', 'thread')),
  target_id          text not null,
  content_type       text not null check (content_type in ('page', 'post', 'answer')),
  content_id         text not null,
  opened_by          text,
  comment_id         text,
  -- What waits to be said once it is so: the closing word until the content is corrected, and the other content the
  -- conclusion was carried to, until each is (knowledge/debate.ts).
  meta               jsonb not null default '{}',
  required_audiences text[] not null default '{}',
  level              int not null default 0,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  settled_at         timestamptz
);
create index if not exists challenges_open on challenges (created_at) where status = 'open';
create index if not exists challenges_content on challenges (content_type, content_id);
-- One challenge for one claim from one source for one reason: the same material does not raise it twice.
create unique index if not exists challenges_once on challenges (claim_id, coalesce(new_document_id, ''), relation);

-- What a person is told: an answer to a question they asked, found when new material came in, and the like.
create table if not exists notifications (
  id                 bigserial primary key,
  user_id            text not null references users(id) on delete cascade,
  kind               text not null,
  subject_type       text not null,
  subject_id         text not null,
  title              text not null,
  facts              jsonb not null default '{}',
  required_audiences text[] not null default '{}',
  level              int not null default 0,
  created_at         timestamptz not null default now(),
  read_at            timestamptz
);
create index if not exists notifications_user on notifications (user_id, created_at desc);
create index if not exists notifications_unread on notifications (user_id) where read_at is null;

-- Whom a runner's agent works with now (a challenge raised on another's post, talked over at another's desk): the room
-- shows it going over to them (web: office/studio.ts). An editor profile's id; null when it works alone.
alter table agents add column if not exists partner text;

-- The work of the loop: reading content for its claims (the install's own), reading new material against what is known,
-- a turn in a challenge, and answering an old question with new material (an agent's). All of them wait on the model.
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
    when 'claims' then 'model'
    when 'reconsider' then 'model'
    when 'challenge' then 'model'
    when 'revisit' then 'model'
    when 'patrol' then 'control'
    when 'fetch' then 'web'
    else 'light'
  end
);
