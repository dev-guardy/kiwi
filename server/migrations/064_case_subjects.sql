-- Which cases are about a word people ask after ("how many are about refunds?"), as it was judged: of the same cases the
-- same count is told whenever somebody asks, and only a case that came since is looked at. Kept by what a case says, never
-- by which case it is or whose, so that nothing here tells of a source to anybody.
create table case_subjects (
  subject text primary key,
  verdicts jsonb not null default '{}'::jsonb,
  judged_at timestamptz not null default now()
);
