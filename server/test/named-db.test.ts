/**
 * The pages a page names, kept with its links and led to by the sources the two share (compile/named.ts,
 * compile/links.ts), against a database of its own. Every name here is made up.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_BASE_URL: 'http://127.0.0.1:1',
  LLM_MODEL: 'none',
});

describe.skipIf(!db)('names kept with the links of a page', () => {
  let sql: typeof import('../src/db.ts').sql;
  let links: typeof import('../src/compile/links.ts');
  let views: typeof import('../src/api/views.ts');
  const reader = (audiences: string[]) =>
    ({ userId: 'usr_r', login: 'r', name: 'R', isAdmin: false, audiences, clearance: 0 }) as never;

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    await assertThrowaway(dbm.sql);
    await dbm.migrate();
    sql = dbm.sql;
    links = await import('../src/compile/links.ts');
    views = await import('../src/api/views.ts');
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}'), ('aud_few', 'few', 'Few', '{few}') on conflict do nothing`;
    await sql`insert into collections (id, name, audience_id) values ('col_1', 'Rules', 'aud_all') on conflict do nothing`;
  });
  afterAll(async () => {
    await sql?.end();
    await db?.drop();
  });
  beforeEach(async () => {
    await sql`delete from documents`;
    await sql`delete from topics`;
    for (const d of ['harbour', 'library']) {
      await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values (${`doc_${d}`}, 'col_1', ${d}, ${d}, 'aud_all')`;
      await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq) values (${`ver_${d}`}, ${`doc_${d}`}, 'col_1', ${`${d}.txt`}, 'text', 1, ${d}, ${d}, 'ready', 1)`;
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${`seg_${d}`}, ${`doc_${d}`}, ${d}, 'paragraph', ${d}, '내용', 100, ${`ver_${d}`})`;
    }
  });

  /** A published page: what it says, the sources it rests on, and the other names it is found under. */
  const page = async (
    id: string,
    title: string,
    o: { body?: string; docs: string[]; names?: string[]; within?: string; audience?: string },
  ) => {
    const norm = title.replace(/\s/g, '').toLowerCase();
    const kind = o.within ? 'section' : 'concept';
    const audience = [o.audience ?? 'aud_all'];
    await sql`insert into topics (id, kind, name, name_norm, document_id, dirty) values (${`top_${id}`}, ${kind}, ${title}, ${norm}, ${o.within ? `doc_${o.within}` : null}, false)`;
    await sql`insert into articles (id, topic_id, variant_key, required_audiences, title, title_norm, current_revision_id, status) values (${`art_${id}`}, ${`top_${id}`}, 'all', ${audience}, ${title}, ${norm}, ${`rev_${id}`}, 'published')`;
    await sql`
      insert into revisions (id, article_id, seq, title, body, meta, required_audiences, evidence_document_ids, input_hash, change_kind, author, stats)
      values (${`rev_${id}`}, ${`art_${id}`}, 1, ${title}, ${o.body ?? '글.'}, '{}', ${audience}, ${o.docs.map((d) => `doc_${d}`)}, 'h', 'created', 'agent', '{}')`;
    if (!o.within)
      for (const d of o.docs)
        await sql`insert into topic_evidence (topic_id, segment_id, document_id) values (${`top_${id}`}, ${`seg_${d}`}, ${`doc_${d}`})`;
    await sql`insert into article_names (article_id, name, norm, kind) values (${`art_${id}`}, ${title}, ${norm}, 'title')`;
    for (const name of o.names ?? [])
      await sql`insert into article_names (article_id, name, norm, kind) values (${`art_${id}`}, ${name}, ${name.replace(/\s/g, '').toLowerCase()}, ${o.within ? 'concept' : 'alias'})`;
  };
  const named = async (from: string) =>
    Object.fromEntries(
      (
        await sql<
          { target_text: string; to_topic_id: string }[]
        >`select target_text, to_topic_id from links where from_article_id = ${`art_${from}`} and named order by 1`
      ).map((r) => [r.target_text, r.to_topic_id]),
    );
  const inlinks = async (id: string) =>
    (await sql<{ inlinks: number }[]>`select inlinks from articles where id = ${`art_${id}`}`)[0]!.inlinks;

  it('leads by the sources two pages share, and nowhere where a name may be either of two', async () => {
    await page('lamp', '등대 심의회', { docs: ['harbour'], names: ['심의회'] });
    await page('book', '장서 심의회', { docs: ['library'], names: ['심의회'] });
    await page('a', '항만 점검', { docs: ['harbour'], body: '점검 결과는 심의회에 올린다.' });
    await page('b', '장서 점검', { docs: ['library'], body: '점검 결과는 심의회에 올린다.' });
    await page('c', '합동 점검', { docs: ['harbour', 'library'], body: '심의회와 등대 심의회에 올린다.' });
    await links.relinkWhole();
    expect(await named('a')).toEqual({ 심의회: 'top_lamp' });
    expect(await named('b')).toEqual({ 심의회: 'top_book' });
    expect(await named('c')).toEqual({ '등대 심의회': 'top_lamp' });
    expect([await inlinks('lamp'), await inlinks('book')]).toEqual([2, 1]);
  });

  it('takes a short form of a name for it only where the source that shortens it so is spoken of', async () => {
    await page('lamp', '등대 심의회', { docs: ['harbour', 'library'], names: ['심의회'] });
    await sql`update revisions set meta = ${sql.json({ alias_sources: [{ name: '심의회', segment_id: 'seg_harbour' }] })} where id = 'rev_lamp'`;
    await page('a', '항만 점검', { docs: ['harbour'], body: '점검 결과는 심의회에 올린다.' });
    await page('b', '장서 점검', { docs: ['library'], body: '점검 결과는 심의회에 올린다.' });
    await links.relinkWhole();
    expect(await named('a')).toEqual({ 심의회: 'top_lamp' });
    expect(await named('b')).toEqual({});
  });

  it('knows a word that ends the names of several pages for the word of their kind', async () => {
    const { endsIn, kindWords } = await import('../src/compile/kind-words.ts');
    expect(endsIn('Harbour Safety Committee', 'Committee')).toBe(true);
    expect(endsIn('Training Program', 'RAM')).toBe(false);
    expect(endsIn('심의회', '심의회')).toBe(false);
    await page('lamp', '등대 심의회', { docs: ['harbour'], names: ['심의회', '등심'] });
    await page('book', '장서 심의회', { docs: ['library'] });
    expect(await kindWords(['심의회', '등심'], ['top_lamp'])).toEqual(new Set());
    await page('closed', '비상 심의회', { docs: ['harbour'], audience: 'aud_few' });
    expect(await kindWords(['심의회', '등심'], ['top_lamp'])).toEqual(new Set(['심의회']));
    // A page is not told of others that some of its readers may not open.
    expect(await kindWords(['심의회'], ['top_lamp'], { required_audiences: ['aud_all'], level: 0 })).toEqual(new Set());
    const { otherNamesIn } = await import('../src/search/names.ts');
    expect(await otherNamesIn('심의회 구성', reader(['aud_all', 'aud_few']))).toEqual([]);
    expect(await otherNamesIn('등심 구성', reader(['aud_all', 'aud_few']))).toEqual([
      { said: '등심', as: ['등대 심의회'] },
    ]);
  });

  it('prefers the page a name is the name of to a section that tells of it', async () => {
    await page('told', '기준표 만들기', { docs: ['harbour'], within: 'harbour', names: ['분류기준표'] });
    await page('a', '항만 문서', { docs: ['harbour'], body: '분류기준표를 쓴다.' });
    await links.relink({ articleIds: ['art_a', 'art_told'] });
    expect(await named('a')).toEqual({ 분류기준표: 'top_told' });
    // A page of its own appears, and the page written yesterday leads to it.
    await page('own', '분류기준표', { docs: ['harbour'] });
    await links.relink({ articleIds: ['art_own'] });
    expect(await named('a')).toEqual({ 분류기준표: 'top_own' });
    expect([await inlinks('told'), await inlinks('own')]).toEqual([0, 1]);
    // It goes, and the section is what is left.
    await sql`update articles set status = 'retired' where id = 'art_own'`;
    await links.relink({ articleIds: ['art_own'] });
    expect(await named('a')).toEqual({ 분류기준표: 'top_told' });
    expect(await inlinks('told')).toBe(1);
  });

  it('is laid on the text for those who may open the page', async () => {
    await page('closed', '비상 연락망', { docs: ['harbour'], audience: 'aud_few' });
    await page('open', '항만본부', { docs: ['harbour'] });
    await page('a', '야간 근무', { docs: ['harbour'], body: '항만본부는 비상 연락망을 쓴다. 항만본부가 정한다.' });
    await links.relinkWhole();
    expect((await views.loadArticle(reader(['aud_all', 'aud_few']), 'art_a'))?.body).toBe(
      '[[항만본부]]는 [[비상 연락망]]을 쓴다. 항만본부가 정한다.',
    );
    expect((await views.loadArticle(reader(['aud_all']), 'art_a'))?.body).toBe(
      '[[항만본부]]는 비상 연락망을 쓴다. 항만본부가 정한다.',
    );
  });
});
