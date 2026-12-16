-- Terms people searched for that the patrol has considered for a page of their own.
-- One row per term, so a term that did not qualify is not examined again every round.
create table demand_terms (
  q_norm     text primary key,
  q          text not null,
  searches   int  not null,
  outcome    text not null,                    -- created | attached | thin | exists
  topic_id   text,
  decided_at timestamptz not null default now()
);
