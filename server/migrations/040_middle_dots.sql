-- Names as they are shown (util/text.ts, shownDots): the marks Korean documents type for a middle
-- dot that no typeface draws as one, "․" (U+2024, a dot leader on the baseline) and "ㆍ"/"ᆞ" (the
-- letter araea), become "·" in the titles of sources, pages and their revisions and in the names
-- of topics and pages. "주차․견인" read on screen as "주차.견인". New titles are written so
-- (ingest/cover.ts, compile/write.ts). The normalised forms used to compare names drop every middle
-- dot already, so nothing found by a name before is lost. Passages keep the marks they were printed with.
update documents set title = translate(title, U&'\2024\318D\119E', U&'\00B7\00B7\00B7') where title ~ U&'[\2024\318D\119E]';
update articles set title = translate(title, U&'\2024\318D\119E', U&'\00B7\00B7\00B7') where title ~ U&'[\2024\318D\119E]';
update revisions set title = translate(title, U&'\2024\318D\119E', U&'\00B7\00B7\00B7') where title ~ U&'[\2024\318D\119E]';
update topics set name = translate(name, U&'\2024\318D\119E', U&'\00B7\00B7\00B7') where name ~ U&'[\2024\318D\119E]';
update article_names set name = translate(name, U&'\2024\318D\119E', U&'\00B7\00B7\00B7') where name ~ U&'[\2024\318D\119E]';
