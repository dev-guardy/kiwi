-- The concepts most pages link to, for the front page: read from the most linked-to page
-- down until enough concepts are found. Without this index the question is answered by
-- ordering every page the reader may read, a pass over the whole table for fourteen rows.
create index if not exists articles_inlinks on articles (inlinks desc, updated_at desc);
