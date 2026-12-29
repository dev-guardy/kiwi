-- The pages a page names without linking to them are kept with its links (compile/named.ts).
alter table links add column if not exists named boolean not null default false;
-- Every page is read for the names in it on the next round of the patrol.
delete from job_state where name = 'patrol.relink';
