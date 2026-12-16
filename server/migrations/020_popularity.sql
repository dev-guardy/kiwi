-- What people read, without keeping who read it.
--
-- One visitor reading a page ten times in a day is one reader. To know that, the day's
-- visitors are remembered as hashes salted with a value that exists for that day only. The
-- rows and the salt are deleted when the day is over; after that nothing can tell who they were.
create table if not exists visit_salts (
  day  date primary key,
  salt bytea not null
);
create table if not exists visits_seen (
  day     date  not null,
  key     text  not null,   -- 'v:<type>:<id>' a page read; 'c:<md5 of query>:<type>:<id>' a result opened
  visitor bytea not null,
  primary key (day, key, visitor)
);

-- How much a page is read lately. `weight` is a count of readers in which a reader counts
-- double for every half-life that passes after a fixed epoch (see popularity.ts), so a new
-- reader is one addition to one row and the order by weight is always the order by recent use.
create table if not exists popularity (
  subject_type text not null,
  subject_id   text not null,
  weight       double precision not null default 0,
  touched      date not null default current_date,
  primary key (subject_type, subject_id)
);
create index if not exists popularity_top on popularity (subject_type, weight desc);

-- "People who searched for this opened that", weighted the same way.
create table if not exists query_clicks (
  q_norm       text not null,
  subject_type text not null,
  subject_id   text not null,
  weight       double precision not null default 0,
  touched      date not null default current_date,
  primary key (q_norm, subject_type, subject_id)
);

-- For removing counts that are too old to matter.
create index if not exists usage_daily_day on usage_daily (day);
