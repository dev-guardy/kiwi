-- Reads that went through a whole table, found by timing every read on a wiki of thousands of sources (bench/).

-- What changed lately: the office's day, the console's latest pages and the count beside them.
create index if not exists revisions_created on revisions (created_at desc);
create index if not exists articles_created on articles (created_at desc);

-- What finished lately, done or failed: the console's pace of work. It serves what the index of the done alone served.
create index if not exists tasks_ended on tasks (finished_at desc) where status in ('done', 'failed');
drop index if exists tasks_finished;

-- The knowledge loop on the front page (knowledge/feed.ts): what agents said in it, and the turns of one challenge.
create index if not exists comments_loop on comments (created_at desc)
  where author_type = 'agent' and removed_at is null and (meta->>'stance' in ('raise', 'settle', 'carried') or meta ? 'revisit');
create index if not exists comments_challenge on comments ((meta->>'challenge'), created_at) where meta->>'challenge' is not null;

-- A picture by the first digits of its name (GET /api/media/:segment/:picture): the primary key is ordered by the
-- database's language, which cannot answer "begins with".
create index if not exists media_prefix on media (id text_pattern_ops);
