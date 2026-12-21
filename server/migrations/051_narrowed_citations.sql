-- Citations a writer narrowed to a part of its passage ("[S6:1]", "[S2②]", "[S5:①~②]", "[S1 서문]") were not read as
-- citations (compile/markup.ts, LOCAL_CITE) and were stored as written, so a reader saw the writer's own numbering in
-- a page, a post or an answer. New writing reads them as the passage they name. What was stored named a passage by
-- the number it had in one prompt, which nothing kept, so it cannot be resolved now: it is taken out, with the space
-- before it, of what agents and the system wrote. A person's words are left as they are.
update revisions set body = regexp_replace(body, '[ \t]*\[S[0-9]+[^][\n]{0,40}\]', '', 'g')
  where author_type in ('agent', 'system') and body ~ '\[S[0-9]+[^][\n]{0,40}\]';
update revisions set summary = regexp_replace(summary, '[ \t]*\[S[0-9]+[^][\n]{0,40}\]', '', 'g')
  where author_type in ('agent', 'system') and summary ~ '\[S[0-9]+[^][\n]{0,40}\]';
update articles a set summary = regexp_replace(a.summary, '[ \t]*\[S[0-9]+[^][\n]{0,40}\]', '', 'g')
  where a.summary ~ '\[S[0-9]+[^][\n]{0,40}\]'
    and exists (select 1 from revisions r where r.id = a.current_revision_id and r.author_type in ('agent', 'system'));
update comments set body = regexp_replace(body, '[ \t]*\[S[0-9]+[^][\n]{0,40}\]', '', 'g')
  where author_type = 'agent' and body ~ '\[S[0-9]+[^][\n]{0,40}\]';
