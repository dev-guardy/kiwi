-- When an edition first took its place in a document. Reading the same file again later
-- (after a parser upgrade) moves linked_at but not this, which is how a page can tell
-- "the regulation was amended" from "the same edition was read again".
alter table document_versions add column first_linked_at timestamptz;
update document_versions set first_linked_at = coalesce(linked_at, created_at) where status in ('linked', 'alternate', 'planned');
