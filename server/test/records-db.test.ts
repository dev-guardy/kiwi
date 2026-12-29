/**
 * The cases sources report, from a source's passages to what a reader is told (records/), in a database of its own with
 * a model that says what each test gives it: what is stored, how cases get the names they are counted by, what happens
 * when a source's readers change, and what the wiki's list of cases answers.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../src/auth/acl.ts';
import { modelServer, type Reply } from './helpers/model-server.ts';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

const db = await createTestDatabase();
let replies: unknown[] = [];
const server = await modelServer({
  reply: (body): Reply => ({ text: body.max_tokens === 1 ? '{' : JSON.stringify(replies.shift() ?? {}) }),
});
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_BASE_URL: `${server.url}/v1`,
  LLM_MODEL: 'small',
  CONTENT_LANG: 'en',
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: '',
  LOG_LEVEL: 'error',
});
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const reader = (...audiences: string[]): Viewer =>
  ({
    userId: audiences.join(),
    login: 'u',
    name: 'u',
    isAdmin: false,
    clearance: 0,
    principals: ['all'],
    audiences,
  }) as never;
const asked = () => server.asked.filter((a) => a.body.max_tokens !== 1).length;

describe.skipIf(!db)('the cases sources report', () => {
  let sql: typeof import('../src/db.ts').sql;
  let recordsTask: typeof import('../src/records/task.ts').recordsTask;
  let themes: typeof import('../src/records/themes.ts');
  let store: typeof import('../src/records/store.ts');

  const source = async (id: string, audience: string, title: string, passages: Array<[kind: string, text: string]>) => {
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id, current_version_id) values (${id}, 'col_all', ${title}, ${title}, ${audience}, ${`ver_${id}`})`;
    await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq, title)
              values (${`ver_${id}`}, ${id}, 'col_all', ${`${title}.txt`}, 'txt', 1, ${id}, ${id}, 'linked', 1, ${title})`;
    for (const [i, [kind, text]] of passages.entries()) {
      const seg = `seg_${id}_${i}`;
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${seg}, ${id}, ${seg}, ${kind}, ${`p. ${i + 1}`}, ${text}, 40, ${`ver_${id}`})`;
      await sql`insert into version_segments (version_id, ordinal, segment_id, key, label, change) values (${`ver_${id}`}, ${i}, ${seg}, ${`p${i}`}, ${`p. ${i + 1}`}, 'added')`;
    }
  };
  const told = (title: string, who: string, on: string, x: Record<string, unknown> = {}) => ({
    ...{ kind: 'question', title, who, on, asked: null, outcome: null, state: 'done', passages: [1] },
    ...x,
  });
  const read = async (documentId: string) => recordsTask({ documentId });

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    ({ recordsTask } = await import('../src/records/task.ts'));
    themes = await import('../src/records/themes.ts');
    store = await import('../src/records/store.ts');
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}'), ('aud_few', 'few', 'A few', '{few}') on conflict do nothing`;
    await sql`insert into collections (id, name, audience_id) values ('col_all', 'Letters', 'aud_all') on conflict do nothing`;
  });
  beforeEach(async () => {
    replies = [];
    server.asked.length = 0;
    await sql`delete from documents`;
    await sql`delete from record_themes`;
    await sql`delete from tasks`;
    (await import('../src/util/scoped.ts')).forgetKept();
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await server.close();
    await db?.drop();
  });

  it('are told with the passages they stand in, where a source tells several', async () => {
    await source('doc_book', 'aud_all', 'Enquiries of 2025', [
      ['para', 'Robin Vale asked on 4 May 2025 why the crane stops.'],
      ['para', 'The belt was replaced on 9 May 2025. Sam Reed asked on 6 May 2025 when the pier opens.'],
      ['para', 'It opens at eight.'],
    ]);
    replies = [
      {
        cases: [
          told('Crane stopping', 'Robin Vale', '2025-05-04', { outcome_on: '2025-05-09', passages: [1, 2] }),
          told('Pier hours', 'Sam Reed', '2025-05-06', { passages: [2, 3] }),
        ],
      },
      { asker: null, one: false },
    ];
    expect(await read('doc_book')).toMatchObject({ cases: 2 });
    await source('doc_one', 'aud_all', 'One reply', [['para', 'Robin Vale asked on 4 May 2025 why the crane stops.']]);
    replies = [{ cases: [told('Crane stopping', 'Robin Vale', '2025-05-04')] }];
    expect(await read('doc_one')).toMatchObject({ cases: 1 });
    const { casesAround } = await import('../src/records/around.ts');
    const around = await casesAround(['seg_doc_book_0', 'seg_doc_book_1', 'seg_doc_book_2', 'seg_doc_one_0']);
    // The second passage is of two cases, and a source of one case has that case's day for its own.
    expect([...around.keys()].sort()).toEqual(['seg_doc_book_0', 'seg_doc_book_2']);
    expect(around.get('seg_doc_book_0')).toMatchObject({
      title: 'Crane stopping',
      raised_by: 'Robin Vale',
      raised_on: '2025-05-04',
      outcome_on: '2025-05-09',
    });
    // Of a source that is worked from and not shown, who asked is told to nobody; what is written from it needs the year.
    await sql`insert into audiences (id, key, name, principals) values ('kept:usr_a:aud_all', 'kept', 'Kept', '{all}') on conflict do nothing`;
    await sql`update documents set audience_id = 'kept:usr_a:aud_all' where id = 'doc_book'`;
    expect((await casesAround(['seg_doc_book_0'])).size).toBe(1);
    expect((await casesAround(['seg_doc_book_0'], { toTell: true })).size).toBe(0);
  });

  it('give their passages their own year, and have the pages that cite these looked at again', async () => {
    await source('doc_bound', 'aud_all', 'Replies bound in 2020', [
      ['para', 'Robin Vale asked on 4 May 2014 whether the crane may stand overnight. It may.'],
      ['para', 'Sam Reed asked on 6 May 2018 when the pier opens. At eight.'],
      ['para', 'Printed in 2020.'],
    ]);
    const cited = async (kind: string, id: string, segments: string[]) => {
      await sql`insert into topics (id, kind, name, name_norm, status) values (${`top_${id}`}, ${kind}, ${id}, ${id}, 'active')`;
      await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary, status)
                values (${`art_${id}`}, ${`top_${id}`}, 'aud_all', '{aud_all}', 0, ${id}, ${id}, '', 'published')`;
      await sql`insert into revisions (id, article_id, seq, title, summary, body, evidence_segment_ids, evidence_document_ids, required_audiences, level, input_hash, change_kind, author)
                values (${`rev_${id}`}, ${`art_${id}`}, 1, ${id}, '', ${`As a reply of 2020 has it [@${segments[0]!}].`}, ${segments}, '{doc_bound}', '{aud_all}', 0, 'h', 'create', 'ai')`;
      await sql`update articles set current_revision_id = ${`rev_${id}`} where id = ${`art_${id}`}`;
    };
    await cited('concept', 'crane', ['seg_doc_bound_0']);
    await cited('concept', 'printing', ['seg_doc_bound_2']);
    const cases = {
      cases: [
        told('Crane overnight', 'Robin Vale', '2014-05-04'),
        told('Pier hours', 'Sam Reed', '2018-05-06', { passages: [2] }),
      ],
    };
    replies = [cases, { asker: null, one: false }];
    expect(await read('doc_bound')).toMatchObject({ cases: 2 });
    const queued = async () =>
      (await sql<{ key: string }[]>`select key from tasks where kind = 'write' and status = 'queued'`).map(
        (t) => t.key,
      );
    expect(await queued()).toEqual(['top_crane']);
    // Read again to the same end, there is nothing to look at.
    await sql`delete from tasks where kind = 'write'`;
    replies = [cases, { asker: null, one: false }];
    await read('doc_bound');
    expect(await queued()).toEqual([]);

    // What the page had as of the year of the book is put right without a model.
    await sql`update document_versions set issued_date = '2020-04-29' where id = 'ver_doc_bound'`;
    const { tidyPages } = await import('../src/compile/tidy.ts');
    expect(await tidyPages()).toBe(1);
    const bodies = await sql<{ body: string }[]>`
      select r.body from articles a join revisions r on r.id = a.current_revision_id where a.id in ('art_crane', 'art_printing') order by a.id`;
    expect(bodies.map((b) => b.body)).toEqual([
      'As a reply of 2014 has it [@seg_doc_bound_0].',
      'As a reply of 2020 has it [@seg_doc_bound_2].',
    ]);

    const { withCaseYears, yearOf } = await import('../src/compile/write/evidence.ts');
    const book = { id: 'doc_bound', said_in: '2020', tells_its_time: true };
    const years = async (doc: object) => {
      const docs = new Map([['doc_bound', doc]]) as never;
      const ev = [0, 1, 2].map((i) => ({ id: `seg_doc_bound_${i}`, document_id: 'doc_bound' })) as never;
      return (await withCaseYears(ev, docs)).map((e) => yearOf(e, docs));
    };
    expect(await years(book)).toEqual(['2014', '2018', '2020']);
    // A page that bears the name of its one source is not told the years line by line.
    expect(await years({ id: 'doc_bound' })).toEqual([undefined, undefined, undefined]);
  });

  it('are kept as the source tells them, and named by its case where its heading would stand over any', async () => {
    await source('doc_a', 'aud_all', 'Reply', [
      ['para', 'To Robin Vale, who asked on 4 May 2025 why the crane stops. The belt was replaced on 9 May 2025.'],
    ]);
    replies = [
      {
        heading: 'any',
        cases: [
          told('Crane stopping', 'Robin Vale', '2025-05-04', {
            outcome: 'The belt was replaced.',
            outcome_on: '2025-05-09',
          }),
        ],
      },
    ];
    expect(await read('doc_a')).toMatchObject({ cases: 1 });
    expect(asked()).toBe(1);
    const [c] = await store.casesFor(reader('aud_all'));
    expect(c).toMatchObject({
      title: 'Crane stopping',
      raised_by: 'Robin Vale',
      raised_on: '2025-05-04',
      outcome_on: '2025-05-09',
      state: 'done',
    });
    expect((await sql`select title from documents where id = 'doc_a'`)[0]!.title).toContain('Robin Vale');
    expect(
      (await sql`select kind from tasks where kind in ('themes', 'relate') order by kind`).map((r) => r.kind),
    ).toEqual(['relate', 'themes']);
    // Read again as what reports no case, it goes by its own heading, under which it was read.
    replies = [{ heading: 'own', cases: [] }];
    expect(await read('doc_a')).toMatchObject({ cases: 0, title: 'Reply' });
    expect(JSON.stringify(server.asked.at(-1))).not.toContain('Crane stopping');
  });

  it('are one where the source is the answer to one question, whatever the answer lists', async () => {
    await source('doc_a', 'aud_all', 'Findings', [
      [
        'para',
        'Robin Vale asked on 4 May 2025 what was found. On 1 May 2025 the Quay Watch found: 1. a worn belt, 2. a lamp out.',
      ],
    ]);
    const listed = [told('Worn belt', 'Quay Watch', '2025-05-01'), told('Lamp out', 'Quay Watch', '2025-05-01')];
    const whole = told('What was found', 'Robin Vale', '2025-05-04');
    replies = [{ cases: listed }, { asker: 'Robin Vale', asked: 'what was found', one: true }, { cases: [whole] }];
    expect(await read('doc_a')).toMatchObject({ cases: 1 });
    replies = [{ cases: listed }, { asker: null, asked: null, one: false }];
    expect(await read('doc_a')).toMatchObject({ cases: 2 });
  });

  it('are taken from a register row by row, by the columns the model names', async () => {
    const rows = Array.from(
      { length: 12 },
      (_, i) =>
        `| ${i + 1} | 2025-05-${String(i + 1).padStart(2, '0')} | Robin Vale | Matter ${i + 1} | ${i < 10 ? 'closed' : 'waiting'} |`,
    );
    await source('doc_a', 'aud_all', 'Register', [
      ['rows', ['| No | Received | Name | Matter | Status |', ...rows].join('\n')],
    ]);
    replies = [
      {
        cases: true,
        kind: 'request',
        who: 'Name',
        on: 'Received',
        title: 'Matter',
        state: 'Status',
        open: ['waiting'],
      },
    ];
    expect(await read('doc_a')).toMatchObject({ cases: 12 });
    expect(asked()).toBe(1);
    const all = await store.casesFor(reader('aud_all'));
    expect([all.length, all.filter((c) => c.state === 'open').length]).toEqual([12, 2]);
  });

  const three = async () => {
    for (const [id, title, who, day] of [
      ['doc_a', 'Crane stops', 'Robin Vale', '04'],
      ['doc_b', 'Crane is slow', 'Sam Reed', '05'],
      ['doc_c', 'Lamp out', 'Robin Vale', '06'],
    ] as const) {
      await source(id, id === 'doc_c' ? 'aud_few' : 'aud_all', title, [
        ['para', `${who} asked on ${Number(day)} May 2025. ${title}.`],
      ]);
      replies = [
        { heading: 'own', cases: [told(title, who, `2025-05-${day}`, id === 'doc_b' ? { kind: 'request' } : {})] },
      ];
      await read(id);
    }
  };

  it('are named by what they are about within one set of readers, with one word for one sort of record', async () => {
    await three();
    replies = [
      { themes: [{ theme: 'Crane', cases: [1] }] },
      { themes: [] },
      { groups: [{ keep: 'question', same: ['request'] }] },
    ];
    await themes.themesTask({ audienceId: 'aud_all', level: 0 });
    // The one no reply named goes by its own title, and is not asked about on every round.
    const seen = await store.casesFor(reader('aud_all'));
    expect(seen.map((c) => [c.title, c.theme, c.kind])).toEqual([
      ['Crane is slow', 'Crane is slow', 'question'],
      ['Crane stops', 'Crane', 'question'],
    ]);
    expect(await themes.queueDueThemes()).toBe(1);
    expect((await sql`select key from tasks where kind = 'themes' and status = 'queued'`).map((r) => r.key)).toContain(
      'aud_few@0',
    );
  });

  it('are put under a few areas once their themes are many, and a new theme under one of those', async () => {
    const letters = Array.from({ length: 11 }, (_, i) => `Matter ${String.fromCharCode(65 + i)}`);
    const asks = (title: string) => told(title, 'Robin Vale', '2025-05-04');
    await source('doc_a', 'aud_all', 'Letters', [['para', `Robin Vale asked on 4 May 2025: ${letters.join(', ')}.`]]);
    replies = [{ cases: letters.slice(0, 10).map(asks) }, { asker: null, one: false }];
    expect(await read('doc_a')).toMatchObject({ cases: 10 });
    const each = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
    replies = [
      { themes: letters.slice(0, 10).map((theme, i) => ({ theme, cases: [i + 1] })) },
      { groups: [] },
      { themes: [...each(10).map((n) => [n, n > 5 ? 'Charges' : 'Machines']), [99, 'Charges']] },
      // Looked at again one subject at a time: what stands under the wrong one goes to its own.
      { themes: each(5).map((n) => [n, 'a machine', true]) },
      { themes: each(5).map((n) => [n, 'a charge', n !== 1]) },
      { themes: [[1, 'a machine', 'machines']] },
    ];
    await themes.themesTask({ audienceId: 'aud_all', level: 0 });
    const areas = async () => {
      (await import('../src/util/scoped.ts')).forgetKept();
      return store.tallied((await store.casesFor(reader('aud_all'))).map((c) => c.area));
    };
    expect(await areas()).toEqual([
      { name: 'Machines', count: 6 },
      { name: 'Charges', count: 4 },
    ]);
    expect(await themes.queueDueThemes()).toBe(0);
    await source('doc_b', 'aud_all', 'Letter', [['para', 'Robin Vale asked on 6 May 2025: Matter K.']]);
    replies = [{ cases: [told('Matter K', 'Robin Vale', '2025-05-06')] }];
    await read('doc_b');
    replies = [
      { themes: [{ theme: 'Matter K', cases: [1] }] },
      { themes: [[1, 'charges']] },
      { themes: [[1, 'a charge', true]] },
    ];
    await themes.themesTask({ audienceId: 'aud_all', level: 0 });
    expect(JSON.stringify(server.asked.at(-2))).toContain('- Machines');
    expect(await areas()).toContainEqual({ name: 'Charges', count: 5 });
    // One that is no matter of any subject counts under none.
    await source('doc_c', 'aud_all', 'Letter', [['para', 'Robin Vale asked on 7 May 2025: Matter L.']]);
    replies = [{ cases: [told('Matter L', 'Robin Vale', '2025-05-07')] }];
    await read('doc_c');
    replies = [
      { themes: [{ theme: 'Matter L', cases: [1] }] },
      { themes: [[1, 'Charges']] },
      { themes: [[1, 'a rumour', false]] },
      { themes: [[1, 'a rumour', null]] },
    ];
    await themes.themesTask({ audienceId: 'aud_all', level: 0 });
    expect(await areas()).toEqual([
      { name: 'Machines', count: 6 },
      { name: 'Charges', count: 5 },
    ]);
  });

  it('are told to each reader from the sources that reader may read, and lose a name made for others', async () => {
    await three();
    replies = [{ themes: [{ theme: 'Quay lamps', cases: [1] }] }];
    await themes.themesTask({ audienceId: 'aud_few', level: 0 });
    expect((await store.casesFor(reader('aud_all'))).map((c) => c.title)).toEqual(['Crane is slow', 'Crane stops']);
    expect(await store.casesFor(reader('aud_none'))).toEqual([]);
    expect([await store.hasCases(reader('aud_none')), await store.hasCases(reader('aud_few'))]).toEqual([false, true]);
    // Opened to everyone afterwards, its case is counted for them; what it was called among the few is not told.
    await sql`update documents set audience_id = 'aud_all' where id = 'doc_c'`;
    (await import('../src/util/scoped.ts')).forgetKept();
    const lamp = (await store.casesFor(reader('aud_all'))).find((c) => c.title === 'Lamp out');
    expect(lamp?.theme).toBeNull();
    await sql`delete from tasks`;
    expect(await themes.queueDueThemes()).toBe(1);
    expect((await sql`select key from tasks where kind = 'themes' and status = 'queued'`).map((r) => r.key)).toEqual([
      'aud_all@0',
    ]);
  });

  it('answer a question about how many and who most', async () => {
    await three();
    const { catalogued } = await import('../src/tables/catalogue.ts');
    replies = [
      {
        queries: [
          { sql: 'select "Raised by", count(*) as n from t5 group by 1 order by n desc, 1', says: 'cases by person' },
        ],
      },
    ];
    const text = (await catalogued(reader('aud_all', 'aud_few'), 'Who asked most?'))?.text ?? '';
    expect(text).toMatch(/Robin Vale \| 2/);
    replies = [
      {
        queries: [
          { sql: 'select "Raised by", count(*) as n from t5 group by 1 order by n desc, 1', says: 'cases by person' },
        ],
      },
    ];
    expect((await catalogued(reader('aud_all'), 'Who asked most?'))?.text).toMatch(/Robin Vale \| 1/);
    expect(JSON.stringify(server.asked.at(-1))).not.toContain('Lamp out');
  });

  it('count all the cases a question is about where a query lists only the first of them', async () => {
    const days = [2, 9, 4, 7, 3, 5];
    await source('doc_a', 'aud_all', 'Letters', [
      [
        'para',
        `Robin Vale asked on 4 May 2025: ${days.map((n, i) => `Matter ${i + 1}, mended on ${4 + n} May 2025`).join('; ')}.`,
      ],
    ]);
    replies = [
      {
        cases: days.map((n, i) =>
          told(`Matter ${i + 1}`, 'Robin Vale', '2025-05-04', {
            outcome: 'Mended.',
            outcome_on: `2025-05-${String(4 + n).padStart(2, '0')}`,
          }),
        ),
      },
      { asker: null, one: false },
    ];
    expect(await read('doc_a')).toMatchObject({ cases: 6 });
    const { catalogued } = await import('../src/tables/catalogue.ts');
    const list = (limit: string) => ({
      queries: [
        {
          sql: `select "No.", "Title", julianday("Settled on") - julianday("Date") as days from t5 where "Settled on" is not null order by days desc${limit}`,
          says: 'longest first',
        },
      ],
    });
    const asks = async (limit: string) => {
      (await import('../src/util/scoped.ts')).forgetKept();
      replies = [list(limit)];
      return (await catalogued(reader('aud_all'), 'Which took longest?'))?.text ?? '';
    };
    const first = await asks(' limit 2');
    expect(first).toMatch(/Matter 2 \| 9/);
    expect(first).toContain('the first 2 of the 6 cases');
    expect(first).toContain('took 30 days, 5 on average');
    const every = await asks('');
    expect(every).not.toContain('are only the first');
    expect(every).toContain('took 30 days, 5 on average');
  });
});
