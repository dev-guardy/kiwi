/**
 * What an agent that writes for people is given of a source that is not shown: the same as of any other. The index
 * holds nothing of such a source beside a page, so that a page leads no reader to it, and the passages a page was
 * written from are looked up for the writer. And a passage of an edition amended since is given as one.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });
const db = await createTestDatabase();
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  CONTENT_LANG: 'en',
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  LOG_LEVEL: 'silent',
});

describe.skipIf(!db)('what a writer is given', () => {
  let sql: typeof import('../src/db.ts').sql;

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    const col = (await (await import('../src/seed.ts')).seed()).collectionId;
    const { keptAudience } = await import('../src/auth/acl.ts');
    const kept = await keptAudience('aud_all', null);
    for (const [id, title, audience] of [
      ['doc_a', 'Larkfield Duty Guideline', kept],
      ['doc_b', 'Larkfield canteen hours', 'aud_all'],
    ] as const) {
      await sql`insert into documents (id, collection_id, title, title_norm, audience_id, level, rule_no) values (${id}, ${col}, ${title}, ${title}, ${audience}, 0, 'No. 12')`;
      // Section 1 is as it was; section 2 was amended in the second edition.
      for (const seq of [1, 2]) {
        const version = `ver_${id}_${seq}`;
        await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq, title, issued_date, linked_at, meta)
                  values (${version}, ${id}, ${col}, 'x.txt', 'txt', 1, ${version}, ${version}, 'linked', ${seq}, ${title}, ${`2026-0${seq}-01`}, now(), ${sql.json({ header: { rule_no: `No. ${10 + seq}` } } as never)})`;
        for (const [n, seg] of [`seg_${id}_same`, `seg_${id}_v${seq}`].entries()) {
          await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${seg}, ${id}, ${seg}, 'para', ${`Section ${n + 1}`}, ${`${seg} says so.`}, 9, ${version}) on conflict do nothing`;
          await sql`insert into version_segments (version_id, ordinal, segment_id, key, label) values (${version}, ${n}, ${seg}, ${`s${n + 1}`}, ${`Section ${n + 1}`})`;
        }
        await sql`update documents set current_version_id = ${version} where id = ${id}`;
      }
    }
    await sql`insert into topics (id, kind, name, name_norm) values ('top_a', 'concept', 'Hours', 'hours')`;
    await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary, status) values ('art_a', 'top_a', 'aud_all', '{aud_all}', 0, 'Hours', 'hours', '', 'published')`;
    await sql`insert into revisions (id, article_id, seq, title, summary, body, meta, evidence_segment_ids, evidence_document_ids, required_audiences, level, input_hash, change_kind, author)
              values ('rev_a', 'art_a', 1, 'Hours', '', ${'## Lunch\n\nAt twelve.[@seg_doc_b_same]\n\n## Handover\n\nAt eight.[@seg_doc_a_v2] After lunch.[@seg_doc_b_v2][@seg_doc_a_same]'}, '{}', '{}', '{doc_a,doc_b}', '{aud_all}', 0, 'x', 'create', 'agent:writer')`;
    await sql`update articles set current_revision_id = 'rev_a' where id = 'art_a'`;
  });
  afterAll(async () => {
    await sql?.end();
    await db?.drop();
  });

  it('of a page found are the passages of sources not shown that the section cites, which no search says', async () => {
    const { unshownCited } = await import('../src/social/material.ts');
    const sections = ['article:art_a#h-lunch', 'article:art_a#h-handover', 'article:art_a', 'segment:seg_doc_b_same'];
    expect([...(await unshownCited(sections))]).toEqual([
      ['article:art_a#h-lunch', []],
      ['article:art_a#h-handover', ['seg_doc_a_v2', 'seg_doc_a_same']],
    ]);
  });

  it('of an edition amended since is said to be of that edition, by its number and date', async () => {
    const { passagesAsEvidence, renderEvidence } = await import('../src/compile/write/evidence.ts');
    const { ev, docs } = await passagesAsEvidence(['seg_doc_b_v1', 'seg_doc_b_v2', 'seg_doc_b_same', 'seg_doc_a_v1']);
    // Of a source that is not shown, by its date alone.
    expect(ev.map((e) => e.former)).toEqual(['No. 11, 2026-01-01', undefined, undefined, '2026-01-01']);
    const [former, current] = renderEvidence(ev, docs).match(/^\[S[12]\].*$/gm)!;
    expect(former).toContain('from an earlier edition: No. 11, 2026-01-01');
    expect(current).toBe('[S2] Section 2');
  });
});
