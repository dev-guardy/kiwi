-- A name that another source gives a source ("「…에 관한 법률」(이하 “…법”이라 한다)"), beside those its own title has:
-- taken back when no source that gives it is left, or when fewer may read the one that does (search/linked.ts).
alter table document_names add column if not exists lent boolean not null default false;
