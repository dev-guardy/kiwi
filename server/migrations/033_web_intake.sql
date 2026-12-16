-- Web intake (server/src/web, docs/WEB-INTAKE.md): pages collected from the web into a
-- collection under rules an administrator set. Nothing is fetched without a web source, and a
-- web source fetches only inside its own allow-list: with no row here, nothing leaves the server.

-- What an administrator allowed to be collected into a collection, and how politely.
create table if not exists web_sources (
  id             text primary key,
  collection_id  text not null references collections(id) on delete cascade,
  name           text not null,
  -- 'https://example.org', or with a port only when the port was named: 'https://example.org:8443'.
  origins        text[] not null,
  path_prefixes  text[] not null default '{/}',
  start_urls     text[] not null,
  -- pages: only the listed addresses (and ones added one at a time); follow: links inside the allow-list too.
  mode           text not null default 'pages' check (mode in ('pages', 'follow')),
  max_depth      int not null default 1 check (max_depth between 0 and 10),
  max_pages      int not null default 50 check (max_pages between 1 and 10000),
  max_bytes      int not null default 10485760 check (max_bytes between 1024 and 1073741824),
  per_minute     int not null default 12 check (per_minute between 1 and 600),
  -- Checked again every so many hours; null: only when someone asks.
  recheck_hours  int check (recheck_hours is null or recheck_hours between 1 and 8760),
  enabled        boolean not null default true,
  created_by     text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  last_run_id    text,
  last_run_at    timestamptz,
  next_run_at    timestamptz
);
create index if not exists web_sources_collection on web_sources (collection_id);
create index if not exists web_sources_due on web_sources (next_run_at) where enabled and recheck_hours is not null;

-- Each address known in a collection. The canonical address is the page's identity: a page
-- whose content changes becomes a new version of the same source; a page fetched again with the
-- same content leaves only `last_checked_at` behind. A page that disappears is marked, never
-- deleted. Kept when its web source is deleted, so the identity of its source survives.
create table if not exists web_pages (
  id               text primary key,
  collection_id    text not null references collections(id) on delete cascade,
  source_id        text references web_sources(id) on delete set null,
  url              text not null,
  -- Addresses that turned out to be this page (a redirect, rel=canonical).
  aliases          text[] not null default '{}',
  depth            int not null default 0,
  found_from       text,
  -- A person who added this address by hand; null for addresses the source's rules found.
  added_by         text,
  state            text not null default 'queued' check (state in ('queued', 'fetched', 'unchanged', 'skipped', 'failed', 'gone')),
  reason           text,
  detail           text,
  http_status      int,
  final_url        text,
  etag             text,
  last_modified    text,
  sha256           text,
  version_id       text,
  -- Answers of 404 or 410 in a row; at WEB_GONE_AFTER the page is marked gone.
  misses           int not null default 0,
  fetches          int not null default 0,
  -- When this page's next request to its host may start (booked against web_hosts).
  slot_at          timestamptz,
  run_id           text,
  checked_run      text,
  created_at       timestamptz not null default now(),
  first_fetched_at timestamptz,
  last_checked_at  timestamptz,
  last_changed_at  timestamptz,
  gone_at          timestamptz,
  unique (collection_id, url)
);
create index if not exists web_pages_source on web_pages (source_id, state);
create index if not exists web_pages_aliases on web_pages using gin (aliases);

-- Politeness per host, shared by every worker process: the time the next request may start,
-- and the requests running now (each with a lease, so a process that died frees its place).
create table if not exists web_hosts (
  host     text primary key,
  next_at  timestamptz not null default now()
);
create table if not exists web_host_leases (
  host     text not null,
  page_id  text not null,
  until    timestamptz not null,
  primary key (host, page_id)
);

-- robots.txt per origin, kept a day. `status` null: it could not be fetched.
create table if not exists web_robots (
  origin      text primary key,
  status      int,
  body        text,
  fetched_at  timestamptz not null default now()
);

-- A fetch waits on the network and on the politeness owed to other people's servers, not on a
-- model: it has a lane of its own (tasks/lanes.ts). Every kind of the latest statement (030) is
-- kept; tasks/lanes.ts holds the same table and a test compares the two.
alter table tasks alter column lane set expression as (
  case kind
    when 'parse' then 'intake'
    when 'plan' then 'model'
    when 'write' then 'model'
    when 'profile' then 'model'
    when 'relate' then 'model'
    when 'discover' then 'model'
    when 'review' then 'model'
    when 'organise' then 'model'
    when 'trial' then 'model'
    when 'patrol' then 'control'
    when 'fetch' then 'web'
    else 'light'
  end
);
