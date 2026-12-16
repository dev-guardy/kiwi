-- Security groups on sources (drive/security.ts). An administrator marks a source with groups; members of any of
-- them may read it, and what is written from it follows (auth/acl.ts: a page needs every audience of its sources).
-- A source with no group is read by its collection's readers, as before.
alter table groups add column if not exists color text not null default 'slate';
alter table documents add column if not exists security text[] not null default '{}';
-- Carried from the upload to the source it starts, and kept in the trash to be restored with it.
alter table document_versions add column if not exists security text[] not null default '{}';
alter table trashed_sources add column if not exists security text[] not null default '{}';

-- The drive has two areas: the folders the agents keep (tree), and, where files are handed in, folders a person
-- makes to mark what is dropped in them with security groups (inbox). A source dropped there waits to be filed and
-- keeps its groups wherever it is filed.
alter table folders add column if not exists area text not null default 'tree' check (area in ('tree', 'inbox'));
alter table folders add column if not exists security text[] not null default '{}';

alter table drive_events drop constraint drive_events_kind_check;
alter table drive_events add constraint drive_events_kind_check check (kind in (
  'folder_made', 'folder_renamed', 'folder_described', 'folder_moved', 'folder_removed',
  'filed', 'moved', 'kept', 'released', 'trashed', 'restored', 'purged',
  'moved_out', 'moved_in', 'secured'));

-- A source's groups decide who reads it: changing them is recorded with the other changes of who reads what
-- (auth/audit.ts), by source.
alter table access_changes drop constraint if exists access_changes_subject_type_check;
alter table access_changes add constraint access_changes_subject_type_check
  check (subject_type in ('user', 'group', 'collection', 'document'));
