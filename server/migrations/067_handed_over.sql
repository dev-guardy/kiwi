-- People on their way here from a platform that has signed them in already (auth/handover.ts): a code that opens a
-- session once, within a minute, and the page they were going to. Kept as a hash, as a session is.
create table handovers (
  code_hash  text primary key,
  user_id    text not null references users(id) on delete cascade,
  path       text not null,
  expires_at timestamptz not null
);

-- A session a platform opened: a short one, which the platform can end, and which gives way to the next person's.
alter table sessions add column by_platform boolean not null default false;
