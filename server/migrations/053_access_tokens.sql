-- Tokens a person makes for their own tools (auth/tokens.ts): an assistant asks with one as that person, and only reads.
create table access_tokens (
  id           text primary key,
  user_id      text not null references users(id) on delete cascade,
  name         text not null,                 -- what it is for, in its owner's words
  hash         text not null unique,          -- sha256 of the token, which is shown once and kept nowhere
  tail         text not null,                 -- its last four characters, to tell it from another
  created_at   timestamptz not null default now(),
  expires_at   timestamptz,                   -- null: until it is taken back
  last_used_at timestamptz                    -- to the hour
);
create index access_tokens_owner on access_tokens (user_id, created_at desc);
