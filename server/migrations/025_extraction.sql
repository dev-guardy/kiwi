-- How well each uploaded file was read: ok | partial | needs_ocr | encrypted | unsupported | failed,
-- a short machine reason, and the counts behind it (pages with no text, tables lost, figures
-- unread, rows left out, ...). Written by the parse task; null until a file has been parsed
-- with this column in place. See server/src/parse/status.ts and docs/FORMATS.md.
alter table document_versions add column if not exists extraction jsonb;

-- The files page asks for the files that were not read in full.
create index if not exists document_versions_extraction_status on document_versions ((extraction->>'status'))
  where extraction is not null and extraction->>'status' <> 'ok';
