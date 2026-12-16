-- What the planner decided about each block of a document it considered, and why
-- (compile/page-rule.ts): a page of its own, or held by the document's overview because it is
-- about the document rather than its subject, rests on poorly read numbers, is short, or the
-- overview says enough of it. Read by administrators and by the evaluation. `rule` is the
-- version of the rule the decision was made under (PAGE_RULE_VERSION).
create table if not exists plan_decisions (
  id          bigint generated always as identity primary key,
  document_id text not null references documents(id) on delete cascade,
  version_id  text not null,
  task_id     bigint,
  rule        text not null,
  title       text not null,
  summary     text not null default '',
  -- The block's own passages, in the document's order, and their length together.
  segments    text[] not null default '{}',
  tokens      int not null default 0,
  page        boolean not null,
  why         text not null check (why in ('page', 'needed', 'aside', 'untrusted', 'overview', 'short')),
  -- What the planner said of it, in its words.
  reason      text not null default '',
  -- The page made of it, when one was.
  topic_id    text references topics(id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists plan_decisions_document on plan_decisions (document_id, created_at desc);

-- A section page the rule would not make now can be folded into its document's overview: proposed
-- to a person, never done by the agents (compile/fold.ts).
alter table editorial_decisions drop constraint if exists editorial_decisions_action_check;
alter table editorial_decisions add constraint editorial_decisions_action_check
  check (action in ('new_page', 'extend', 'dated_section', 'link', 'merge', 'hold', 'fold'));
