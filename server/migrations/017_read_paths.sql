-- Indexes for reads that walked whole tables. Each was found by filling a wiki of ten
-- thousand documents (server/bench) and reading the plan of every query the pages and the
-- recurring jobs run; what each one is for is said beside it.

-- "Which page is this revision the text of": a document's page asks it for every clause to
-- list the pages citing it, and the counts of how much a document is cited start from it.
create index if not exists articles_current_revision on articles (current_revision_id) where current_revision_id is not null;

-- The history of one piece of work, whatever became of it: has this document been planned,
-- did writing this page fail lately, was it tried under these instructions before. The
-- patrol asks this once per page it considers, and every finished task asks it to clear
-- its earlier failures; without the index each of those reads every task ever run.
create index if not exists tasks_kind_key on tasks (kind, key);

-- What is waiting, running or failed, by kind: the pipeline page, the administrator's
-- overview and task list. Finished tasks are nearly all of the table and are counted from
-- the index alone.
create index if not exists tasks_status_kind on tasks (status, kind);

-- The most recently finished tasks, for estimating what the waiting work will cost.
create index if not exists tasks_finished on tasks (finished_at desc) where status = 'done';

-- When someone last signed in, per person, on the administrator's list of people.
create index if not exists sessions_user on sessions (user_id, created_at desc);

-- The pages written from a given document. Asked when a collection's readers change (every
-- page drawing on its documents is re-derived), when a document is removed, and to count
-- how often a document is reached through its pages.
create index if not exists revisions_evidence_documents on revisions using gin (evidence_document_ids);

-- Pages holding lines written by people, and pages on which two documents were found to
-- disagree. Both are a fraction of a percent of all revisions. The predicates are written
-- with operators, not functions: the planner assumes a function is true for a third of the
-- rows and then prefers reading every revision to using the index.
create index if not exists revisions_edited on revisions (article_id) where meta ? 'human';
create index if not exists revisions_disputed on revisions (article_id) where meta @? '$.conflicts.items[0]';

-- The change feed is read newest first through one of its filters. After a large import the
-- newest hundred thousand events are first drafts, a person's edit is one event in hundreds
-- and a document's one in dozens, so each filter has the short index it is read through.
create index if not exists events_changes on events (id) where kind <> 'article.created';
create index if not exists events_people on events (id) where actor like 'user:%';
create index if not exists events_documents on events (id) where subject_type = 'document';
