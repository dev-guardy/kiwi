-- How often something was drawn on, by day: a document opened by a reader, downloaded, used as a
-- source of an AI answer, handed to an outside agent, reached from a search result.
create table if not exists usage_daily (
  subject_type text not null,
  subject_id   text not null,
  kind         text not null,
  day          date not null,
  n            int not null default 0,
  primary key (subject_type, subject_id, kind, day)
);
create index if not exists usage_daily_subject on usage_daily (subject_type, subject_id);
