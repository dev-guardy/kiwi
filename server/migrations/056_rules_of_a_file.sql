-- A file may hold several rules, each laid down in articles of its own (segment/rules.ts): each goes by its own name, so
-- that an article is asked for, and cited, by the rule it is of. Which rule of the file a name is of: 0 for the source as
-- a whole. The keys of the passages of the second and those after it end in the rule's number ("제3조 [2]").
alter table document_names add column if not exists rule int not null default 0;
-- The name as printed, for a rule of a file: the source's own title is on the document.
alter table document_names add column if not exists printed text;
