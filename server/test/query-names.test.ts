/**
 * A query searched under the other names of what it names (search/names.ts): the parts of it that are
 * a page's title or alias, as written or without a particle, and that page's other names, from pages the
 * reader may open only.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

const db = await createTestDatabase();
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_BASE_URL: '',
  LLM_MODEL: '',
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: '',
  CONTENT_LANG: 'ko',
});
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });
// Read after the database is chosen: the module reaches the database through config.
const { nameSpans, sayOtherwise } = await import('../src/search/names.ts');

describe('the parts of a query that may be names', () => {
  it('reads words alone and together, and a Korean word without its particle', () => {
    const spans = nameSpans('공정위는 누구');
    expect(spans.map((s) => s.said)).toEqual(['공정위는', '공정위는 누구', '누구']);
    expect(spans[0]!.norms).toEqual(['공정위는', '공정위']);
    // Two syllables are always left, three where two are cut, and a word in Latin letters is read only as written.
    expect(nameSpans('국정').map((s) => s.norms)).toEqual([['국정']]);
    expect(nameSpans('기획조정실장에게')[0]!.norms).toEqual(['기획조정실장에게', '기획조정실장에', '기획조정실장']);
    expect(nameSpans('CISAs')[0]!.norms).toEqual(['cisas']);
  });

  it('writes the query again with each other name in the place of the one asked', () => {
    expect(
      sayOtherwise('공정위는 누가 맡나', [{ said: '공정위는', as: ['공정거래위원회', '공정거래 위원회'] }]),
    ).toEqual(['공정거래위원회 누가 맡나', '공정거래 위원회 누가 맡나']);
  });
});

describe.skipIf(!db)('the other names of what a query names', () => {
  type Sql = typeof import('../src/db.ts').sql;
  let sql: Sql;
  let names: typeof import('../src/search/names.ts');
  const everyone = {
    userId: '',
    login: '',
    name: '',
    isAdmin: false,
    clearance: 0,
    principals: ['all'],
    audiences: ['aud_all'],
    guest: true,
  };

  const page = async (id: string, kind: string, title: string, aliases: string[], audience = 'aud_all') => {
    await sql`insert into topics (id, kind, name, name_norm) values (${`top_${id}`}, ${kind}, ${title}, ${title.replace(/\s/g, '')})`;
    await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary, status)
              values (${`art_${id}`}, ${`top_${id}`}, ${audience}, ${[audience]}, 0, ${title}, ${title.replace(/\s/g, '')}, '', 'published')`;
    await sql`insert into revisions (id, article_id, seq, title, summary, body, meta, evidence_document_ids, required_audiences, input_hash, change_kind, author)
              values (${`rev_${id}`}, ${`art_${id}`}, 1, ${title}, '', '본문', '{}', '{}', ${[audience]}, 'h', 'created', 'agent:1')`;
    await sql`update articles set current_revision_id = ${`rev_${id}`} where id = ${`art_${id}`}`;
    await sql`insert into article_names (article_id, name, norm, kind) values (${`art_${id}`}, ${title}, ${title.replace(/\s/g, '').toLowerCase()}, 'title')`;
    for (const a of aliases)
      await sql`insert into article_names (article_id, name, norm, kind) values (${`art_${id}`}, ${a}, ${a.replace(/\s/g, '').toLowerCase()}, 'alias')`;
  };

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    names = await import('../src/search/names.ts');
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}'), ('aud_hr', 'hr', 'Personnel', '{group:hr}') on conflict do nothing`;
    await page('ftc', 'concept', '공정거래위원회', ['공정위']);
    await page('agency', 'concept', 'Cybersecurity and Infrastructure Security Agency', ['CISA']);
    await page('closed', 'concept', '인사위원회', ['인사위'], 'aud_hr');
    await page('part', 'section', '규정/심사 절차', ['심사 절차']);
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });

  it('gives a shortened name its full one, and the full one its shortened one', async () => {
    expect(await names.otherNamesIn('공정위는 누가 맡나', everyone)).toEqual([
      { said: '공정위는', as: ['공정거래위원회'] },
    ]);
    expect(await names.otherNamesIn('공정거래위원회 위원장', everyone)).toEqual([
      { said: '공정거래위원회', as: ['공정위'] },
    ]);
    expect(await names.otherNamesIn('who runs CISA', everyone)).toEqual([
      { said: 'CISA', as: ['Cybersecurity and Infrastructure Security Agency'] },
    ]);
  });

  it('lends no name of a page the reader may not open, nor of a part of a source', async () => {
    expect(await names.otherNamesIn('인사위 위원', everyone)).toEqual([]);
    expect(await names.otherNamesIn('심사 절차', everyone)).toEqual([]);
  });
});
