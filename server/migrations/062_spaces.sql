-- Spaces: a wiki of one's own beside the wiki everybody reads, for one person or the people they ask in.
--
-- A space is a collection of kind 'space'. Its sources are read by its members and nobody else: its audience names
-- the space itself ("space:<collection id>"), and who is a member is kept here, so that asking somebody in or out
-- changes no source, page or index entry. What is written from its sources is of the space too: no page, link or
-- concept crosses between a space and the wiki, or between two spaces (documents.space_id, topics.space_id).
alter table collections add column kind text not null default 'shared' check (kind in ('shared', 'space'));
-- Taken away by its owner: kept for as long as the trash keeps things, then removed with all in it (spaces/remove.ts).
alter table collections add column removed_at timestamptz;
alter table collections add column removed_by text references users(id) on delete set null;

-- The wiki's collections are told apart by name; a space is one person's to name, and two people may choose the same.
alter table collections drop constraint collections_name_key;
create unique index collections_shared_name on collections (name) where kind = 'shared';

create table space_members (
  space_id   text not null references collections(id) on delete cascade,
  principal  text not null check (principal ~ '^(user|group):'),
  role       text not null check (role in ('owner', 'editor', 'reader')),
  added_by   text references users(id) on delete set null,
  added_at   timestamptz not null default now(),
  primary key (space_id, principal)
);
create index space_members_principal on space_members (principal);

-- When a person last looked at a space with nothing in it still being read, and when they were last told that what they
-- put in it could be used (spaces/news.ts): what was added since is news to them.
create table space_seen (
  space_id   text not null references collections(id) on delete cascade,
  user_id    text not null references users(id) on delete cascade,
  seen_at    timestamptz,
  told_at    timestamptz,
  primary key (space_id, user_id)
);

-- The space a source is in, from its collection; null for the wiki's own.
alter table documents add column space_id text;
create index documents_space on documents (space_id) where space_id is not null;

create function document_space() returns trigger language plpgsql as $$
begin
  new.space_id := (select c.id from collections c where c.id = new.collection_id and c.kind = 'space');
  return new;
end $$;
create trigger document_space before insert or update of collection_id on documents
  for each row execute function document_space();

-- The space a page is of. A page of one source is where the source is; a page across sources is given its space when
-- it is begun, and is written only from sources of it.
alter table topics add column space_id text;
create index topics_space on topics (space_id) where space_id is not null;

create function topic_space() returns trigger language plpgsql as $$
begin
  if new.document_id is not null then
    new.space_id := (select d.space_id from documents d where d.id = new.document_id);
  end if;
  return new;
end $$;
create trigger topic_space before insert or update of document_id on topics
  for each row execute function topic_space();

-- One concept of a name in the wiki, and one in each space.
drop index topics_concept_name;
create unique index topics_concept_name on topics (name_norm, coalesce(space_id, '')) where kind = 'concept' and status = 'active';

-- Making a space, taking it away, and who is asked in are kept with the other changes of who reads what (auth/audit.ts).
alter table access_changes drop constraint if exists access_changes_subject_type_check;
alter table access_changes add constraint access_changes_subject_type_check
  check (subject_type in ('user', 'group', 'collection', 'document', 'space'));
