-- What a file was when it was taken in, kept as it was: the name it came under (not
-- normalised), its size and hash, when and how it came (an upload by a person, the
-- watched folder and the path there, an archive or a mail it came out of), the media
-- type its bytes were recognised as and the one it was sent with. Reading the file again
-- never changes it; the stored original (storage_key) is never changed either.
alter table document_versions add column if not exists intake jsonb;

-- Versions taken in before this column: what the version row itself recorded then.
update document_versions
   set intake = jsonb_build_object('filename', filename, 'bytes', bytes, 'sha256', sha256, 'received_at', created_at,
                                   'uploaded_by', uploaded_by, 'format', format, 'recorded', 'after')
 where intake is null;

-- Once written, the intake record stays as it is.
create or replace function document_versions_intake_fixed() returns trigger language plpgsql as $$
begin
  if old.intake is not null and new.intake is distinct from old.intake then
    raise exception 'document_versions.intake is kept as the file was taken in and cannot be changed';
  end if;
  return new;
end $$;

drop trigger if exists document_versions_intake_fixed on document_versions;
create trigger document_versions_intake_fixed before update of intake on document_versions
  for each row execute function document_versions_intake_fixed();

-- How far each passage of a version can be trusted as read (parse/quality.ts): rows only for
-- passages with a flag, keyed by the passage's place in its version (version_segments.ordinal).
-- Written with the version's draft when the file is read, replaced when it is read again.
--   numbers or table structure not trustworthy: table_flattened, table_broken, value_missing, ocr_low_quality
--   text order uncertain: order_uncertain
--   picture, chart or scanned page not interpreted: figure_unread
--   informational: from_picture
create table if not exists passage_quality (
  version_id text not null references document_versions(id) on delete cascade,
  ordinal    int  not null,
  flags      text[] not null,
  detail     jsonb not null default '{}',
  primary key (version_id, ordinal)
);
create index if not exists passage_quality_flags on passage_quality using gin (flags);

-- The page numbers a file prints or declares (parse/pdf.ts: a PDF's page labels, else the number
-- printed in the header or footer band where neighbouring pages agree), by page, null where none
-- is known. A passage carries the label of the page it starts on, set when the passage is stored
-- in its version: "p. 18 · printed 16" when they differ.
alter table document_versions add column if not exists page_labels text[];
alter table version_segments add column if not exists page_label text;

create or replace function version_segments_page_label() returns trigger language plpgsql as $$
begin
  if new.page_start is not null then
    new.page_label := (select v.page_labels[new.page_start] from document_versions v where v.id = new.version_id);
  else
    new.page_label := null;
  end if;
  return new;
end $$;

drop trigger if exists version_segments_page_label on version_segments;
create trigger version_segments_page_label before insert or update of page_start, version_id on version_segments
  for each row execute function version_segments_page_label();
