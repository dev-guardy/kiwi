-- A source moved to another collection takes that collection's readers (drive/collections.ts). The drive's record
-- says so in both collections: out of the one, into the other. Such a move is not taken back from the record; it is
-- made again the other way, by an administrator, as the change of readers it is.
alter table drive_events drop constraint drive_events_kind_check;
alter table drive_events add constraint drive_events_kind_check check (kind in (
  'folder_made', 'folder_renamed', 'folder_described', 'folder_moved', 'folder_removed',
  'filed', 'moved', 'kept', 'released', 'trashed', 'restored', 'purged',
  'moved_out', 'moved_in'));
