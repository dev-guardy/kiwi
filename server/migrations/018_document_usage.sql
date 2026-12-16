-- How much each document is cited and used, counted ahead of time.
--
-- The counts come from every citation of every page in force and from the daily use counts
-- of every page: about a second of work at ten thousand documents, the same whether one
-- document is asked about or all of them. A list of documents sorted by use cannot do that
-- work on every request, so the counts are taken at most once every few minutes (usage.ts)
-- and the list, its order and the administrators' report are read from here. One document's
-- own page still counts live, through indexes, and is exact.
--
-- `days` is the window the uses were counted over; pages and citations do not depend on it
-- and are repeated in each window's rows so that one row answers one line of a list.
create table if not exists document_usage (
  days        int  not null,
  document_id text not null references documents(id) on delete cascade,
  pages       int  not null default 0,   -- pages in force written from the document
  citations   int  not null default 0,   -- places in those pages that cite it
  views       int  not null default 0,
  downloads   int  not null default 0,
  answers     int  not null default 0,
  agent       int  not null default 0,
  clicks      int  not null default 0,
  via_pages   int  not null default 0,   -- uses of the pages written from it
  total       int  not null default 0,   -- direct uses plus uses through pages
  last_used   date,
  primary key (days, document_id)
);

-- When each window was last counted.
create table if not exists document_usage_counted (
  days       int primary key,
  counted_at timestamptz not null
);
