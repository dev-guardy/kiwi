-- Uses of the pages written from a source, kept apart by kind (usage.ts, docs/GLOSSARY.md): a page
-- read by a person (via_views), an AI answer in search that drew on the page (via_answers), and a
-- connected AI or external tool fetching it (via_agent). `via_pages` and `total` added these
-- together with a source's own uses, and different events are not summed (spec §18); they are
-- kept for readers of the old columns and are no longer shown.
--
-- Nothing is estimated: the counts are taken again from usage_daily, which keeps every kind of
-- use per day, at the next count of each window.
alter table document_usage add column if not exists via_views int not null default 0;
alter table document_usage add column if not exists via_answers int not null default 0;
alter table document_usage add column if not exists via_agent int not null default 0;
-- Counts taken before these columns existed are taken again, so that no window shows zeros it never counted.
delete from document_usage_counted;
