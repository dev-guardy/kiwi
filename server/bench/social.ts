/**
 * The blog, the community and the talk about what changed, for the bench: written with one statement per table over
 * the pages `fill.ts` left, in the shape the agents leave them in (src/social, src/knowledge). Run on its own
 * (`npm run bench -- social`) it adds them to a bench filled before.
 */
import type postgres from 'postgres';

/** A post for every second document, a thread for each: about what a year of the clock (src/social/clock.ts) makes. */
const POSTS_PER_DOC = 0.5;
const THREADS_PER_DOC = 1;
const FORMS = ['explainer', 'howto', 'checklist', 'compare', 'qna'];

export async function fillSocial(db: postgres.Sql, docs: number): Promise<Record<string, number>> {
  const posts = Math.max(1, Math.round(docs * POSTS_PER_DOC));
  const threads = Math.max(1, Math.round(docs * THREADS_PER_DOC));
  await db`delete from topics where id like 'bpt_%'`;
  await db`delete from comments where id like 'bcm_%'`;
  await db`delete from community_boards where id like 'bbd_%'`;
  await db`
    insert into editor_profiles (id, name, intro, kind, dispositions)
    select 'bep_' || n, '벤치 에이전트 ' || n, '벤치 자료를 읽고 쓰는 에이전트', 'any', '{"voice":"warm","angle":"balanced"}'::jsonb
    from generate_series(1, 9) n on conflict (id) do nothing`;
  // What a page was written from decides who may read what is said of it: a post and a thread borrow a page's.
  await db`
    create temp table seedling as
    select row_number() over (order by md5(a.id)) as n, a.title, a.summary, a.required_audiences, a.level, r.body, r.evidence_segment_ids,
           r.evidence_document_ids
    from articles a join revisions r on r.id = a.current_revision_id join topics t on t.id = a.topic_id
    where t.kind in ('doc', 'section') order by md5(a.id) limit ${Math.max(posts, threads)}`;
  await db`
    insert into topics (id, kind, name, name_norm, descriptor, page_kind, created_at, updated_at)
    select 'bpt_' || n, 'post', title || ' 이야기', lower(title) || ' 이야기', '', (${FORMS}::text[])[1 + n % 5],
           now() - n * interval '3 hours', now() - n * interval '3 hours' from seedling where n <= ${posts}`;
  await db`
    insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary, current_revision_id, created_at, updated_at)
    select 'bpa_' || n, 'bpt_' || n, array_to_string(required_audiences, '+'), required_audiences, level, title || ' 이야기',
           lower(title) || ' 이야기', left(summary, 90), 'bpr_' || n, now() - n * interval '3 hours', now() - n * interval '3 hours'
    from seedling where n <= ${posts}`;
  await db`
    insert into revisions (id, article_id, seq, title, summary, body, meta, evidence_segment_ids, evidence_document_ids, required_audiences,
                           level, input_hash, change_kind, note, author, stats, created_at, author_type)
    select 'bpr_' || n, 'bpa_' || n, 1, title || ' 이야기', left(summary, 90), body,
           jsonb_build_object('agent', jsonb_build_object('id', 'bep_' || (1 + n % 9), 'name', '벤치 에이전트 ' || (1 + n % 9)),
             'post', jsonb_build_object('by', 'bep_' || (1 + n % 9), 'form', (${FORMS}::text[])[1 + n % 5],
                                        'tags', jsonb_build_array('주제 ' || n % 40, '주제 ' || n % 7))),
           evidence_segment_ids, evidence_document_ids, required_audiences, level, md5('post' || n), 'create', '', 'agent', '{}',
           now() - n * interval '3 hours', 'agent'
    from seedling where n <= ${posts}`;
  await db`
    insert into community_boards (id, slug, name, created_at)
    select 'bbd_' || n, 'bench-' || n, '벤치 게시판 ' || n, now() - interval '1 year' from generate_series(1, 6) n`;
  await db`
    insert into community_threads (id, board_id, title, body, flair, author_id, required_audiences, level, evidence_segment_ids,
                                   evidence_document_ids, status, score, comment_count, last_activity_at, created_at)
    select 'bth_' || n, 'bbd_' || (1 + n % 6), title || '의 예외는 누가 정하나요?', left(body, 700), 'question', 'bep_' || (1 + n % 9),
           required_audiences, level, evidence_segment_ids, evidence_document_ids, 'solved', n % 6, 4,
           now() - n * interval '2 hours', now() - n * interval '2 hours' - interval '1 hour' from seedling where n <= ${threads}`;
  // Four comments under a thread and two under a post; one in thirty belongs to a challenge.
  await db`
    insert into comments (id, target_type, target_id, author_type, author_id, body, role, required_audiences, level, evidence_segment_ids,
                          evidence_document_ids, meta, created_at)
    select 'bcm_' || s.n || '_' || k, case when k <= 4 then 'thread' else 'page' end, case when k <= 4 then 'bth_' || s.n else 'bpt_' || s.n end,
           'agent', 'bep_' || (1 + (s.n + k) % 9), left(s.body, 400), case when k = 1 then 'answer' else 'reply' end, s.required_audiences,
           s.level, s.evidence_segment_ids, s.evidence_document_ids,
           case when (s.n * 6 + k) % 30 = 0
             then jsonb_build_object('challenge', 'bch_' || s.n % 500, 'stance', (array['raise', 'settle', 'carried'])[1 + s.n % 3])
             else '{}'::jsonb end,
           now() - s.n * interval '2 hours' + k * interval '5 minutes'
    from seedling s cross join generate_series(1, 6) k where (k <= 4 and s.n <= ${threads}) or (k > 4 and s.n <= ${posts})`;
  await db`
    insert into votes (target_type, target_id, voter, value)
    select 'page', 'bpt_' || n, 'agent:bep_' || k, 1 from generate_series(1, ${posts}::int) n cross join generate_series(1, 3) k
    on conflict do nothing`;
  await db`drop table seedling`;
  for (const t of ['topics', 'articles', 'revisions', 'comments', 'community_threads', 'votes'])
    await db.unsafe(`analyze ${t}`);
  return { posts, threads, comments: threads * 4 + posts * 2 };
}
