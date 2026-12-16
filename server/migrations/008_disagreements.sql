-- What a person decided about a place where two documents say different things.
--
-- The patrol finds such places and keeps them with the revision it read. A page is
-- written again and again, so the decision is not kept with the revision: it is kept
-- by what was compared (the two clauses and the two quotations), and found again
-- whenever the same pair turns up.
create table if not exists disagreement_reviews (
  key          text primary key,
  -- 'acknowledged': known, both stand as they are. 'resolved': one of them is being or has been corrected.
  status       text not null,
  note         text not null default '',
  reviewed_by  text,
  reviewed_at  timestamptz not null default now()
);
