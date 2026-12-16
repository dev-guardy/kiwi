-- A web page whose content goes back to what it was before (A → B → A) is taken in again as
-- an edition of its own, so that its source's current edition says what the page says now
-- (web/intake.ts). Its bytes are those of the earlier version, which `intake.same_as` names,
-- and the stored file is shared. Every other version stays unique by its bytes in a collection.
alter table document_versions drop constraint if exists document_versions_collection_id_sha256_key;
create unique index if not exists document_versions_collection_sha on document_versions (collection_id, sha256) where (intake ->> 'same_as') is null;
create index if not exists document_versions_sha on document_versions (collection_id, sha256);
