-- A post no longer says in its text when and why it was brought up to date (social/revise.ts): the day it was last
-- changed stands under its title, and what changed in its history. The lines earlier versions wrote at its head
-- ("> Updated (16 Dec 2026): …") go, from every revision, so that comparing two of them shows what a reader saw change.
create temporary table posts_told on commit drop as
  select r.id, r.article_id, r.seq,
         btrim(regexp_replace(regexp_replace(r.body, '^>[ \t]*(업데이트|Updated?)[ \t]*[(（][^)）\n]*[)）][^\n]*$', '', 'gin'), '\n{3,}', E'\n\n', 'g'), E' \n') as body
  from revisions r join articles a on a.id = r.article_id join topics t on t.id = a.topic_id
  where t.kind = 'post';
update revisions r set body = p.body from posts_told p where p.id = r.id and r.body <> p.body and r.body ~* '(^|\n)>[ \t]*(업데이트|updated?)[ \t]*[(（]';

-- What was then written again without a word of the post changing is no revision of it. The first of a run that says
-- the same stands for all of them, and is the current one where the last was.
create temporary table posts_same on commit drop as
  select x.id, x.article_id, first_value(x.id) over (partition by x.article_id, x.run order by x.seq) as stands
  from (
    select r.id, r.article_id, r.seq, count(*) filter (where r.changed) over (partition by r.article_id order by r.seq) as run
    from (
      select r.id, r.article_id, r.seq, r.change_kind,
             (r.title, r.summary, r.body) is distinct from
             (lag(r.title) over w, lag(r.summary) over w, lag(r.body) over w) or r.change_kind not in ('source_revision', 'repair') as changed
      from revisions r join posts_told p on p.id = r.id
      window w as (partition by r.article_id order by r.seq)
    ) r
  ) x;
update articles a set current_revision_id = s.stands from posts_same s where s.id = a.current_revision_id and s.stands <> s.id;
delete from events e using posts_same s where e.subject_type = 'article' and e.subject_id = s.article_id and e.data->>'revision_id' = s.id and s.stands <> s.id;
delete from revisions r using posts_same s where s.id = r.id and s.stands <> s.id;
