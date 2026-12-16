-- Pictures taken out of documents. One row per distinct picture, whatever number of
-- documents and versions contain it: the bytes are stored once and read by the
-- vision model once.
create table media (
  id          text primary key,                -- sha256 of the stored bytes
  mime        text not null,
  bytes       int  not null,
  width       int  not null,
  height      int  not null,
  storage_key text not null,
  -- What a vision model saw: {"kind", "description", "text"}. Null until read.
  reading     jsonb,
  read_model  text,
  created_at  timestamptz not null default now()
);

-- A figure is a segment like any other: it can be evidence, be cited, be searched,
-- and it follows its document's permissions. This points at its picture.
alter table segments add column media_id text references media(id);
create index segments_media on segments(media_id) where media_id is not null;
