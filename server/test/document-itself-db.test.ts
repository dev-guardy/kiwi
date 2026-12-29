/**
 * What is about a document itself (compile/aside.ts): a passage a second look names as a cover, a list of contents
 * or the like is written on no page, and one it calls content is. In a database of its own, with the model's reply
 * put in its place: what an earlier check confirmed stands until this one is made, and a document whose passage turns
 * out to be content after all is measured again.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

/** The reply to each request: the kind of every passage, by the words it opens with. */
let kinds: Record<string, string> = {};
let fails = false;
let asked: string[][] = [];
vi.mock('../src/llm/client.ts', async (original) => ({
  ...(await original<object>()),
  chatJson: async (x: { user: string }, schema: { parse: (v: unknown) => unknown }) => {
    if (fails) throw new Error('no answer');
    const words = Object.keys(kinds)
      .filter((w) => x.user.includes(w))
      .sort((a, b) => x.user.indexOf(a) - x.user.indexOf(b));
    asked.push(words);
    return schema.parse({ passages: words.map((w, i) => ({ n: i + 1, holds: w, kind: kinds[w] })) });
  },
}));

const db = await createTestDatabase();
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_BASE_URL: 'http://127.0.0.1:1',
  LLM_MODEL: 'none',
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: '',
});
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const { confirmAside, listsWorks, unlessMost } = await import('../src/compile/aside.ts');

describe('a passage taken to be about the document itself', () => {
  const pieces = [
    { id: 's1', label: 'p. 1', text: 'Riverside Lending Library. Annual report. Printed by the press office.' },
    { id: 's2', label: 'p. 2', text: 'Loans rose from 4,120 to 5,300 over the year.' },
    { id: 's3', label: 'p. 3', text: 'Contents 1. Loans 2. Members 3. Accounts' },
  ];

  it('is one only when it is named as one of the kinds', async () => {
    kinds = { 'Riverside Lending': 'Cover', 'Loans rose': 'content', 'Contents 1': 'a list of chapters' };
    const { confirmed, checked } = await confirmAside('Annual report', pieces);
    expect(checked).toBe(true);
    // Content is content, and a kind that was not asked about is none.
    expect([...confirmed]).toEqual(['s1']);
  });

  it('is not one when the reply leaves it out', async () => {
    kinds = { 'Riverside Lending': 'cover' };
    expect([...(await confirmAside('Annual report', pieces)).confirmed]).toEqual(['s1']);
  });

  it('is the list of works it cites, by its form', () => {
    for (const list of [
      'References\n1) ↑ "The lamp and the river". Harbour Post. 12 May 2019.\n2) 1 2 3 Quill, Mara: Lamps of the north. Retrieved 3 June 2020.',
      'Kaynakça\n14) ↑ Lindqvist, Teo (31 Aralık 2010). "Köprü".\n15) ↑ "Körfez". Erişim tarihi: 22 Mart 2015.',
      '[12] Mara Quill and Teo Lindqvist. 2018. Reading lamps in the dark. In Proceedings.\n[13] Ida Holm. 2019. Quays. arXiv.',
    ])
      expect(listsWorks(list), list).toBe(true);
    for (const text of [
      '1) The lamp is lit at dusk every day of 2019.\n2) The keeper signs the book before leaving.',
      '[1] is the lamp and [2] is the river, as the plan of 2019 shows them.',
      '- The lamp was replaced in 2019 after the storm.\n- The river rose in 2020 and the quay was closed.',
    ])
      expect(listsWorks(text), text).toBe(false);
  });

  it('is none where little of the document would be left', () => {
    const minutes = [{ id: 's1', text: 'Third board meeting, 14 April. Lights: the second offer is taken.' }];
    expect(unlessMost(new Set(['s1']), minutes).size).toBe(0);
    const report = [...minutes, { id: 's2', text: 'Contents 1. Loans 2. Members' }];
    expect([...unlessMost(new Set(['s2']), report)]).toEqual(['s2']);
    expect(unlessMost(new Set(['s1']), report).size).toBe(0);
  });

  it('is asked about again when no answer came', async () => {
    fails = true;
    const { confirmed, checked } = await confirmAside('Annual report', pieces);
    fails = false;
    expect({ confirmed: confirmed.size, checked }).toEqual({ confirmed: 0, checked: false });
  });
});

describe.skipIf(!db)('the marks a wiki already holds', () => {
  let sql: typeof import('../src/db.ts').sql;
  let memo: typeof import('../src/compile/memo.ts');
  let rule: typeof import('../src/compile/page-rule.ts');

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    memo = await import('../src/compile/memo.ts');
    rule = await import('../src/compile/page-rule.ts');
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}') on conflict do nothing`;
    await sql`insert into collections (id, name, audience_id) values ('col_all', 'Reports', 'aud_all') on conflict do nothing`;
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values ('doc_report', 'col_all', 'Annual report', 'annualreport', 'aud_all')`;
    await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
              values ('ver_report', 'doc_report', 'col_all', 'report.pdf', 'pdf', 1, 'x', 'x', 'linked', 1)`;
    const texts = [
      ['seg_cover', 'Riverside Lending Library. Annual report. Printed by the press office.'],
      ['seg_loans', 'Loans rose from 4,120 to 5,300 over the year.'],
      ['seg_minutes', 'The committee agreed to open on Sundays from May.'],
      ['seg_index', 'Index: accounts 9, loans 2, members 5'],
    ];
    for (const [ordinal, [id, text]] of texts.entries()) {
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id)
                values (${id!}, 'doc_report', ${id!}, 'paragraph', ${`p. ${ordinal + 1}`}, ${text!}, 40, 'ver_report')`;
      await sql`insert into version_segments (version_id, ordinal, segment_id, key, label, change)
                values ('ver_report', ${ordinal}, ${id!}, ${id!}, ${`p. ${ordinal + 1}`}, 'added')`;
    }
    await sql`update documents set current_version_id = 'ver_report' where id = 'doc_report'`;
    // Read and confirmed under the instructions before these: a cover, and a passage of findings taken for one.
    const held = {
      ...memo.emptyMemo(),
      aside: [
        { text: 'the cover', segments: ['seg_cover'] },
        { text: 'a note', segments: ['seg_loans'] },
      ],
    };
    await sql`insert into document_memos (version_id, document_id, recipe, status, memo, windows, stats)
              values ('ver_report', 'doc_report', ${memo.MEMO_VERSION}, 'done', ${sql.json(held as never)}, '[]', '{"aside_checked":"1"}')`;
    // And what the plan of the time set aside by itself.
    await sql`insert into plan_decisions (document_id, version_id, rule, title, segments, tokens, page, why, reason)
              values ('doc_report', 'ver_report', ${rule.PAGE_RULE_VERSION}, 'Minutes', '{seg_minutes}', 40, false, 'aside', '')`;
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });
  const confirmed = async () => [...((await memo.confirmedAside(['doc_report'])).get('doc_report') ?? [])].sort();
  const stale = async () =>
    (await sql`select 1 from document_coverage where document_id = 'doc_report' and stale`).length;

  it('stand until they are looked at again', async () => {
    await sql`update document_memos set created_at = now() - interval '3 days'`;
    const { documentsToUnderstand: owed } = await import('../src/compile/context.ts');
    expect(await owed(10)).toEqual(['doc_report']);
    fails = true;
    const read = await memo.ensureMemo('doc_report', 'ver_report');
    fails = false;
    expect(read?.aside.flatMap((i) => i.segments)).toEqual(['seg_cover', 'seg_loans']);
    expect(await confirmed()).toEqual(['seg_cover', 'seg_loans']);
    expect(await rule.asideSegments('doc_report')).toEqual(['seg_minutes']);
    // Tried today: the patrol leaves it for a day.
    expect(await owed(10)).toEqual([]);
  });

  it('are looked at again with those of the plan, and the document is measured again when one is content', async () => {
    await sql`insert into document_coverage (document_id, stale) values ('doc_report', false)
              on conflict (document_id) do update set stale = false`;
    kinds = { 'Riverside Lending': 'cover', 'Loans rose': 'content', 'committee agreed': 'content' };
    asked = [];
    await memo.ensureMemo('doc_report', 'ver_report');
    expect(asked).toEqual([['Riverside Lending', 'Loans rose', 'committee agreed']]);
    expect(await confirmed()).toEqual(['seg_cover']);
    expect(await rule.asideSegments('doc_report')).toEqual([]);
    expect(await stale()).toBe(1);

    // Once is enough.
    asked = [];
    await memo.ensureMemo('doc_report', 'ver_report');
    expect(asked).toEqual([]);
  });

  it('are joined by what a later plan finds', async () => {
    await memo.keepAside('ver_report', ['seg_index']);
    expect(await confirmed()).toEqual(['seg_cover', 'seg_index']);
  });
});
