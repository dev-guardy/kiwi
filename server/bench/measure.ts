/**
 * Times every read the application offers against a server running on the bench, as three
 * readers: a guest, a member of a few groups, and an administrator who is in every group.
 *
 * The server is a separate process (see README.md), so what is timed is what a browser
 * waits for: the route, its queries, the search engine, the JSON. Each address is asked for
 * once, which is the cold time (and for a search, how long the search took on the server), and
 * then `runs` times; the median and the slowest are reported with the size of the answer.
 * On a busy machine compare runs with each other, not with a budget, and read the query
 * plans (README.md) for what a number is made of.
 */
import { sql } from '../src/db.ts';

const API = process.env.BENCH_API ?? 'http://127.0.0.1:4121';

/** The cookie the bench's two sessions answer to is the login itself; a guest sends none. */
const READERS = [
  ['guest', ''],
  ['partial', 'kiwi_session=bench-partial'],
  ['admin', 'kiwi_session=bench-admin'],
] as const;

async function timed(
  path: string,
  cookie: string,
): Promise<{ ms: number; bytes: number; status: number; took?: number }> {
  const started = performance.now();
  const res = await fetch(API + path, { headers: cookie ? { cookie } : {} });
  const body = await res.text();
  let took: number | undefined;
  if (path.startsWith('/api/search') && res.ok) took = (JSON.parse(body) as { took_ms?: number }).took_ms;
  return { ms: performance.now() - started, bytes: body.length, status: res.status, took };
}

export async function measure(runs: number): Promise<void> {
  // Pages and documents that stress a route: the longest history, the most linked-to concept, the largest file.
  const [history] = await sql<
    { id: string }[]
  >`select article_id as id from revisions group by article_id order by count(*) desc, article_id limit 1`;
  const [concept] = await sql<{ id: string; title: string }[]>`
    select a.id, a.title from articles a join topics t on t.id = a.topic_id where t.kind = 'concept' and a.required_audiences = '{aud_all}' and a.level = 0 and a.status = 'published'
    order by a.inlinks desc, a.id limit 1`;
  const [section] = await sql<{ id: string }[]>`
    select a.id from articles a join topics t on t.id = a.topic_id where t.kind = 'section' and a.required_audiences = '{aud_all}' and a.level = 0 and a.status = 'published'
    order by (select count(*) from citations c where c.revision_id = a.current_revision_id) desc, a.id limit 1`;
  const [large] = await sql<{ id: string }[]>`
    select d.id from documents d join document_versions v on v.id = d.current_version_id where d.audience_id = 'aud_all' and d.level = 0 order by v.segment_count desc, d.id limit 1`;
  const [revised] = await sql<{ id: string; version: string }[]>`
    select d.id, d.current_version_id as version from documents d join document_versions v on v.id = d.current_version_id
    where d.audience_id = 'aud_all' and d.level = 0 order by v.version_seq desc, d.id limit 1`;
  const [group] = await sql<
    { id: string }[]
  >`select group_id as id from group_members group by group_id order by count(*) desc, group_id limit 1`;
  // What people and agents wrote over the pages: the newest post and thread everyone may read, and who writes.
  const [post] = await sql<{ id: string }[]>`
    select a.id from articles a join topics t on t.id = a.topic_id where t.kind = 'post' and a.required_audiences = '{aud_all}' and a.level = 0
    order by a.created_at desc limit 1`;
  const [thread] = await sql<{ id: string }[]>`
    select id from community_threads where required_audiences = '{aud_all}' and level = 0 order by created_at desc limit 1`;
  await sql.end();
  if (!history || !concept || !section || !large || !revised || !group || !post || !thread)
    throw new Error('the bench is empty: run `bench fill` first');
  // One file of the sitemap: the index names them by the first page each holds.
  const sitemap = await (await fetch(`${API}/sitemap.xml`)).text();
  const sitemapFile = /\/sitemaps\/articles-[a-z0-9_]+\.xml/.exec(sitemap)?.[0];

  const everyone = [
    '/api/me',
    '/api/home',
    '/api/documents',
    '/api/documents?sort=used',
    '/api/documents?sort=cited&page=3',
    '/api/documents?sort=issued&dir=asc&page=40',
    `/api/documents?doc_type=regulation&q=${encodeURIComponent('정보보호')}`,
    `/api/documents?q=${encodeURIComponent('정보보호')}`,
    `/api/documents?size=6&q=${encodeURIComponent('당직 근무')}`,
    '/api/documents?page=150',
    `/api/documents/${large.id}`,
    `/api/documents/${revised.id}`,
    `/api/versions/${revised.version}/compare`,
    `/api/articles/${concept.id}`,
    `/api/articles/${section.id}`,
    `/api/articles/${history.id}/history`,
    '/api/events?show=changes&limit=100',
    '/api/events?show=people&limit=100',
    '/api/events?show=documents&limit=100',
    '/api/events?show=all&limit=100',
    '/api/events?show=changes&limit=100&before=200000',
    `/api/search?q=${encodeURIComponent('정보보호')}`,
    `/api/search?q=${encodeURIComponent('정보보호 점검 기준')}&v=wiki`,
    `/api/search?q=${encodeURIComponent('개인정보 보관 기한')}&v=source`,
    `/api/search?q=${encodeURIComponent('휴가 개정')}&v=changes`,
    '/api/search?q=CCTV&page=3',
    // A page's exact title: the answer opens with that page.
    `/api/search?q=${encodeURIComponent(concept.title)}`,
    `/api/search?q=${encodeURIComponent('ㅈㅂㅂㅎ')}`,
    `/api/suggest?q=${encodeURIComponent('정보')}`,
    `/api/suggest?q=${encodeURIComponent('ㄱㅇㅈ')}`,
    '/api/suggest?q=cc',
    '/api/popular',
    '/api/agents',
    '/api/disagreements',
    // The wiki's front, the blog, the community, and what changed in what the wiki knows.
    '/api/wiki/front',
    '/api/blog',
    '/api/blog/authors',
    `/api/articles/${post.id}`,
    '/api/community/boards',
    '/api/community/members',
    '/api/community/threads',
    '/api/community/threads?sort=top&t=month',
    `/api/community/threads/${thread.id}`,
    '/api/knowledge/feed',
    `/api/agent/search?q=${encodeURIComponent('당직 근무 기준')}`,
    // What a crawler is served: the pages rendered on the server, and the sitemap.
    '/',
    '/docs',
    `/docs?sort=used&page=2&q=${encodeURIComponent('정보보호')}`,
    '/no-such-page',
    `/a/${concept.id}`,
    `/d/${large.id}`,
    '/sitemap.xml',
    '/sitemaps/site.xml',
    ...(sitemapFile ? [sitemapFile] : []),
  ];
  const members = ['/api/pipeline', '/api/collections'];
  const admins = [
    '/api/admin/overview',
    '/api/admin/collections',
    '/api/admin/users',
    '/api/admin/users?sort=last_login&page=3',
    `/api/admin/users?size=8&q=${encodeURIComponent('사용자 12')}`,
    '/api/admin/groups',
    `/api/admin/groups/${group.id}/members`,
    `/api/admin/groups/${group.id}/members?page=2&size=20&q=1`,
    '/api/admin/usage',
    '/api/admin/usage?days=90&sort=citations&page=40',
    `/api/admin/usage?show=unused&q=${encodeURIComponent('지침')}`,
    '/api/admin/orders',
    '/api/admin/backlog',
    '/api/admin/edited',
    '/api/admin/popularity',
    '/api/admin/tasks?status=failed',
    '/api/admin/tasks?status=queued',
    '/api/admin/settings',
    '/api/admin/ops/status',
  ];

  const rows: Array<Record<string, string | number>> = [];
  for (const [reader, cookie] of READERS) {
    const paths = [...everyone, ...(reader === 'guest' ? [] : members), ...(reader === 'admin' ? admins : [])];
    for (const path of paths) {
      const first = await timed(path, cookie);
      const times: number[] = [];
      for (let i = 0; i < runs; i++) times.push((await timed(path, cookie)).ms);
      times.sort((a, b) => a - b);
      rows.push({
        reader,
        path: decodeURIComponent(path),
        status: first.status,
        first_ms: Math.round(first.ms),
        median_ms: Math.round(times[Math.floor(times.length / 2)]!),
        max_ms: Math.round(times.at(-1)!),
        ...(first.took === undefined ? {} : { search_took_ms: first.took }),
        kb: Math.round(first.bytes / 102.4) / 10,
      });
    }
  }
  console.table(rows);
  if (process.env.BENCH_OUT) {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(process.env.BENCH_OUT, JSON.stringify(rows, null, 1));
  }
}
