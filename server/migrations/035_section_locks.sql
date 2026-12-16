-- Sections of a page a person has locked against automatic editing (compile/section-locks.ts).
-- A section is known by its key: the anchor of its heading (the heading's words, as the page's
-- address for it reads). While locked, whatever the agents write for the page keeps the section's
-- text word for word; what they would have changed in it becomes a proposal for a person.
-- People's own edits are not held by it.
create table if not exists section_locks (
  article_id  text not null references articles(id) on delete cascade,
  key         text not null,
  -- The heading as it read when the section was locked, for lists that name it.
  heading     text not null,
  reason      text not null default '',
  locked_by   text references users(id) on delete set null,
  locked_by_name text,
  locked_at   timestamptz not null default now(),
  primary key (article_id, key)
);

-- A patrol's maintenance pass (refresh, review) is one run in recent changes, not a line per page
-- (api/views.ts). The writer records it on the revision (stats.run); revisions written before it did
-- are known from their task, while the task is kept.
update revisions r set stats = r.stats || jsonb_build_object('run', k.payload->>'patrol')
from articles a, tasks k
where a.id = r.article_id and r.author_type = 'agent' and not (r.stats ? 'run')
  and k.kind = 'write' and k.key = a.topic_id and k.status = 'done' and k.payload ? 'patrol'
  and k.result->'variants' @> jsonb_build_array(jsonb_build_object('article', r.article_id, 'seq', r.seq));
