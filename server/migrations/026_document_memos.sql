-- What a model learned by reading one version of a document whole, before any page of it was
-- written (compile/memo.ts): what the document is and covers, the terms it defines, how it is
-- laid out, its main findings, figures and dates, and which passages cannot be understood
-- without which others. Every item names the segments it rests on.
--
-- The windows the version was read in are kept with what each one yielded, so that the next
-- version of the document reads again only the windows whose passages changed.
create table if not exists document_memos (
  version_id  text primary key references document_versions(id) on delete cascade,
  document_id text not null references documents(id) on delete cascade,
  -- The instructions the memo was read under (MEMO_VERSION). A memo read under others is read again whole.
  recipe      text not null,
  status      text not null default 'done',    -- done | failed
  error       text,
  memo        jsonb not null default '{}',
  windows     jsonb not null default '[]',      -- [{ segments: [ids], memo: {…} }] in reading order
  stats       jsonb not null default '{}',      -- windows read and reused, tokens, pages of source
  created_at  timestamptz not null default now()
);
create index if not exists document_memos_document on document_memos(document_id);

-- topic_evidence.origin gains 'context': a passage of the same document that a section's own
-- passages rely on (a definition, an exception, an annex, the table a claim rests on), read
-- off the memo. Shown to the writer as material from elsewhere in the document; not owed coverage.
