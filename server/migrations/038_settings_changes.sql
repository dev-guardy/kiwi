-- Who changed a setting an administrator controls (settings.ts setSetting), when, and from what to
-- what: who may upload and edit, the number of runners, the daily budget, the patrol, how the AI
-- editors publish, the pause. The settings table keeps only the latest value; this keeps every
-- change. A row is written in the transaction that changes the value, and only when the value
-- changed. Rows are only ever added.
--
-- No setting holds a secret today. A key that could (its name says secret, token, password or
-- key) is recorded as changed without its values (`redacted`).
create table if not exists settings_changes (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  key         text not null,
  -- Who made the change, with the login and name they had then. Null for the system's own changes.
  actor_id    text,
  actor_login text,
  actor_name  text,
  before      jsonb,
  after       jsonb,
  redacted    boolean not null default false
);
create index if not exists settings_changes_at on settings_changes (at desc, id desc);
create index if not exists settings_changes_key on settings_changes (key, at desc);
