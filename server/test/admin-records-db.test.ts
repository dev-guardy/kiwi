/**
 * What the administrator console reads back, against a database of its own (helpers/testdb.ts):
 * every change to a setting is recorded with who made it and the value before, in the same
 * transaction, and only when the value changed (settings.ts, migrations/038); a source's uses
 * through its pages are counted by kind, never added into one figure (usage.ts, migrations/039).
 * Skipped when no database server answers. No model is called.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_BASE_URL: 'http://127.0.0.1:1',
  LOG_LEVEL: 'error',
});

describe.skipIf(!db)('records the console reads', () => {
  type Sql = typeof import('../src/db.ts').sql;
  let sql: Sql;
  let settings: typeof import('../src/settings.ts');
  let usage: typeof import('../src/usage.ts');

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    settings = await import('../src/settings.ts');
    usage = await import('../src/usage.ts');
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });

  it('records a change to a setting with who made it and the value before, once per change', async () => {
    await sql`insert into users (id, login, name, password_hash) values ('usr_rec', 'rec', '기록자', 'x') on conflict do nothing`;
    await settings.setSetting('upload.by', 'members', 'usr_rec');
    await settings.setSetting('upload.by', 'members', 'usr_rec');
    await settings.setSetting('upload.by', 'admins', null);
    const rows = await sql<
      {
        key: string;
        actor_login: string | null;
        actor_name: string | null;
        before: unknown;
        after: unknown;
        redacted: boolean;
      }[]
    >`
      select key, actor_login, actor_name, before, after, redacted from settings_changes where key = 'upload.by' order by id`;
    // Saving the value it already had records nothing.
    expect(rows).toEqual([
      { key: 'upload.by', actor_login: 'rec', actor_name: '기록자', before: null, after: 'members', redacted: false },
      { key: 'upload.by', actor_login: null, actor_name: null, before: 'members', after: 'admins', redacted: false },
    ]);
    const [now] = await sql<{ value: unknown }[]>`select value from settings where key = 'upload.by'`;
    expect(now?.value).toBe('admins');
  });

  it('keeps no value of a setting whose name says it could be a secret', async () => {
    expect(
      ['oidc.client_secret', 'llm.apiKey', 'service.token', 'smtp.password', 'web.key'].every(settings.secretSetting),
    ).toBe(true);
    expect(
      ['upload.by', 'ai.publish.important', 'budget', 'patrol.refreshPerRound', 'ai.paused'].some(
        settings.secretSetting,
      ),
    ).toBe(false);
    await settings.setSetting('test.token', 'abc', null);
    await settings.setSetting('test.token', 'def', null);
    const rows = await sql<
      { before: unknown; after: unknown; redacted: boolean }[]
    >`select before, after, redacted from settings_changes where key = 'test.token' order by id`;
    expect(rows).toEqual([
      { before: null, after: null, redacted: true },
      { before: null, after: null, redacted: true },
    ]);
  });

  it('counts the uses of a source through its pages by kind', async () => {
    const aud = await (await import('../src/auth/acl.ts')).ensureAudience(['all'], 'all');
    await sql`insert into collections (id, name, audience_id) values ('col_rec', '기록', ${aud}) on conflict do nothing`;
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values ('doc_rec', 'col_rec', '규정', '규정', ${aud}) on conflict do nothing`;
    await sql`insert into topics (id, kind, name, name_norm) values ('top_rec', 'concept', '휴가', '휴가') on conflict do nothing`;
    await sql`
      insert into articles (id, topic_id, variant_key, title, title_norm, status, required_audiences)
      values ('art_rec', 'top_rec', ${`${aud}@0`}, '휴가', '휴가', 'published', ${[aud]}) on conflict do nothing`;
    await sql`
      insert into revisions (id, article_id, seq, title, body, evidence_document_ids, required_audiences, input_hash, change_kind, author)
      values ('rev_rec', 'art_rec', 1, '휴가', '', '{doc_rec}', ${[aud]}, 'h', 'create', 'test') on conflict do nothing`;
    await sql`update articles set current_revision_id = 'rev_rec' where id = 'art_rec'`;
    await sql`
      insert into usage_daily (subject_type, subject_id, kind, day, n) values
        ('article', 'art_rec', 'view', current_date, 5), ('article', 'art_rec', 'answer', current_date, 3), ('article', 'art_rec', 'agent', current_date, 2),
        ('article', 'art_rec', 'click', current_date, 7), ('document', 'doc_rec', 'view', current_date, 4), ('document', 'doc_rec', 'download', current_date, 1)`;
    // A source reached only by a click on a search result: no use, and no day it was last used.
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values ('doc_rec2', 'col_rec', '서식', '서식', ${aud}) on conflict do nothing`;
    await sql`insert into usage_daily (subject_type, subject_id, kind, day, n) values ('document', 'doc_rec2', 'click', current_date, 3)`;
    await sql`delete from document_usage_counted`;
    await usage.usageCounted(30);
    const [row] = await sql<
      { views: number; downloads: number; via_views: number; via_answers: number; via_agent: number }[]
    >`
      select views, downloads, via_views, via_answers, via_agent from document_usage where days = 30 and document_id = 'doc_rec'`;
    // People reading the page, AI answers drawing on it and external tools fetching it stay apart; a click is how a visit began and is not a use.
    expect(row).toEqual({ views: 4, downloads: 1, via_views: 5, via_answers: 3, via_agent: 2 });
    const live = await usage.documentUsageOf('doc_rec', 30);
    expect({
      views: live.views,
      downloads: live.downloads,
      via_views: live.via_views,
      via_answers: live.via_answers,
      via_agent: live.via_agent,
    }).toEqual(row);
    const [clicked] = await sql<{ total: number; clicks: number; last_used: string | null }[]>`
      select total, clicks, last_used::text from document_usage where days = 30 and document_id = 'doc_rec2'`;
    expect(clicked).toEqual({ total: 0, clicks: 3, last_used: null });
    expect((await usage.documentUsageOf('doc_rec2', 30)).last_used).toBeNull();
  });
});
