-- The part of a source a passage names by the number English gives it ("Section 5.6.4", "Article 17"), beside the
-- passage of that source found under it (passage_refs.place). A part goes by the heading it stands under, and headings
-- print their numbers in their own ways, so the passage is found when either end is read (search/part-links.ts): what is
-- kept here is what was asked for, to be found again in another edition, or in a source that comes in later.
alter table passage_refs add column if not exists part text;
create index if not exists passage_refs_part on passage_refs (name) where part is not null and name is not null;
