/**
 * Fold proposals answered by source (api/editorial.ts, GET /folds and POST /folds/:document), in
 * a database of its own: an administrator sees, and can answer, only the proposals about pages
 * they may open; a source's pages are folded together, and its overview is written again once.
 */
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

// A search engine that accepts everything and finds nothing: folding takes pages out of the index.
const engine = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    const body = (req.url ?? '').includes('/_search')
      ? { hits: { hits: [] } }
      : (req.url ?? '').startsWith('/_bulk')
        ? { errors: false, items: [] }
        : {};
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  });
});
await new Promise<void>((done) => engine.listen(0, '127.0.0.1', done));

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-fold-routes-'));
for (const name of Object.keys(process.env))
  if (
    /^(LLM_|EMBEDDING_|RERANK_|VISION_|OIDC_|WATCH_DIR$|KIWI_SERVICE_TOKEN$|PUBLIC_URL$|API_TRUSTED_PROXIES$)/.test(
      name,
    )
  )
    delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: `http://127.0.0.1:${(engine.address() as AddressInfo).port}`,
  INDEX_PREFIX: `kiwi_test_${randomBytes(4).toString('hex')}`,
  LLM_BASE_URL: 'http://127.0.0.1:1',
  LOG_LEVEL: 'error',
});

describe.skipIf(!db)('fold proposals answered by source', () => {
  let sql: typeof import('../src/db.ts').sql;
  let app: typeof import('../src/api/app.ts').app;
  let token = '';

  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'accept-language': 'en' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    // biome-ignore lint/suspicious/noExplicitAny: answers of many shapes come back here, checked by the expect calls
    return { status: res.status, body: (text.startsWith('{') ? JSON.parse(text) : {}) as Record<string, any> };
  };

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    // An administrator held to the read rule as anyone else is (settings.ts, adminsRead).
    await (await import('../src/settings.ts')).setSetting('access.admins', 'own', null);
    const openCol = (await (await import('../src/seed.ts')).seed()).collectionId;
    ({ app } = await import('../src/api/app.ts'));
    const acl = await import('../src/auth/acl.ts');
    const { createUser, login } = await import('../src/auth/session.ts');
    await createUser({ login: 'boss', name: 'Boss Park', password: 'boss-password-1', isAdmin: true });
    token = (await login('boss', 'boss-password-1'))!.token;
    // A collection the administrator is not among the readers of.
    await sql`insert into groups (id, key, name) values ('grp_closed', 'closed', 'Closed')`;
    const closed = await acl.ensureAudience(['group:grp_closed'], 'Closed');
    await sql`insert into collections (id, name, description, audience_id, level) values ('col_closed', 'Closed files', '', ${closed}, 0)`;
    const all = acl.ALL_AUDIENCE_ID;

    const source = async (doc: string, col: string, audience: string, title: string) => {
      await sql`insert into documents (id, collection_id, title, title_norm, audience_id, level) values (${doc}, ${col}, ${title}, ${title}, ${audience}, 0)`;
      await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
                values (${`ver_${doc}`}, ${doc}, ${col}, ${`${doc}.txt`}, 'txt', 1, ${doc}, ${`k/${doc}`}, 'linked', 1)`;
      await sql`update documents set current_version_id = ${`ver_${doc}`} where id = ${doc}`;
    };
    const page = async (topic: string, kind: string, doc: string, audience: string, name: string) => {
      const seg = `seg_${topic}`;
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${seg}, ${doc}, ${seg}, 'paragraph', ${seg}, '내용', 100, ${`ver_${doc}`})`;
      await sql`insert into topics (id, kind, document_id, name, name_norm, dirty) values (${topic}, ${kind}, ${doc}, ${name}, ${name}, false)`;
      await sql`insert into topic_evidence (topic_id, segment_id, document_id, origin) values (${topic}, ${seg}, ${doc}, 'outline')`;
      await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary, status) values (${`art_${topic}`}, ${topic}, ${audience}, ${[audience]}, 0, ${name}, ${name}, '', 'published')`;
      await sql`insert into revisions (id, article_id, seq, title, summary, body, required_audiences, level, input_hash, change_kind, author)
                values (${`rev_${topic}`}, ${`art_${topic}`}, 1, ${name}, '', '본문이다.', ${[audience]}, 0, 'h', 'created', 'agent:1')`;
      await sql`update articles set current_revision_id = ${`rev_${topic}`} where id = ${`art_${topic}`}`;
      await sql`insert into article_names (article_id, name, norm, kind) values (${`art_${topic}`}, ${name}, ${name}, 'title')`;
    };
    await source('doc_open', openCol, all, '업무 안내');
    await page('top_over', 'doc', 'doc_open', all, '업무 안내');
    await page('top_a', 'section', 'doc_open', all, '휴무');
    await page('top_b', 'section', 'doc_open', all, '근무 시간');
    await page('top_c', 'section', 'doc_open', all, '연락처');
    await source('doc_closed', 'col_closed', closed, '닫힌 명부');
    await page('top_cover', 'doc', 'doc_closed', closed, '닫힌 명부');
    await page('top_cx', 'section', 'doc_closed', closed, '닫힌 절');

    const NAMES: Record<string, string> = { top_a: '휴무', top_b: '근무 시간', top_c: '연락처', top_cx: '닫힌 절' };
    const propose = (id: string, doc: string, from: string, into: string, why: string) =>
      sql`insert into editorial_decisions (id, candidate_key, fingerprint, documents, segments, pages, action, title, reason, targets, status, answers)
          values (${id}, ${`fold:${from}`}, ${id}, ${[doc]}, ${[`seg_${from}`]}, ${[from, into]}, 'fold', ${NAMES[from] ?? ''}, '개요 글로 충분하다', ${[from, into]}, 'proposed', ${sql.json({ why } as never)})`;
    await propose('edd_a', 'doc_open', 'top_a', 'top_over', 'overview');
    await propose('edd_b', 'doc_open', 'top_b', 'top_over', 'short');
    await propose('edd_c', 'doc_open', 'top_c', 'top_over', 'aside');
    await propose('edd_cx', 'doc_closed', 'top_cx', 'top_cover', 'overview');
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
    engine.close();
  });

  it('lists the folds waiting by source, and counts those about pages the administrator may not open', async () => {
    // A section page is stored under its source's title; listed under the source, it goes by its own name.
    await sql`update articles set title = '업무 안내/휴무' where id = 'art_top_a'`;
    const r = await call('GET', '/api/admin/editorial/folds');
    expect(r.status).toBe(200);
    expect(r.body.hidden).toBe(1);
    expect(r.body.groups).toHaveLength(1);
    const [g] = r.body.groups;
    expect(g.document_id).toBe('doc_open');
    expect(g.overview).toEqual({ article_id: 'art_top_over', title: '업무 안내' });
    expect(g.items.map((i: { article_id: string }) => i.article_id)).toEqual(['art_top_a', 'art_top_b', 'art_top_c']);
    expect(g.items[0].why).toBeTruthy();
    expect(g.items[0].title).toBe('휴무');
    // Nothing about the closed source reaches the answer.
    expect(JSON.stringify(r.body)).not.toContain('닫힌');
    // The one-by-one list leaves the folds waiting out, and counts them apart.
    const list = await call('GET', '/api/admin/editorial?show=proposed');
    expect(list.body.items).toHaveLength(0);
    expect(list.body.counts.folds).toBe(4);
  });

  it('answers only the proposals named, and refuses a source whose pages the administrator may not open', async () => {
    expect((await call('POST', '/api/admin/editorial/folds/doc_closed', { accept: true })).status).toBe(404);
    expect((await sql`select status from topics where id = 'top_cx'`)[0]!.status).toBe('active');
    expect((await call('POST', '/api/admin/editorial/folds/doc_open', { accept: 'yes' })).status).toBe(400);
    const left = await call('POST', '/api/admin/editorial/folds/doc_open', { accept: false, ids: ['edd_c'] });
    expect(left.body).toEqual({ accepted: 0, dismissed: 1, refused: 0, decided: 0 });
    expect((await sql`select status from topics where id = 'top_c'`)[0]!.status).toBe('active');
  });

  it('folds the rest of a source together and writes its overview again once', async () => {
    const r = await call('POST', '/api/admin/editorial/folds/doc_open', { accept: true });
    expect(r.body).toEqual({ accepted: 2, dismissed: 0, refused: 0, decided: 0 });
    expect(
      (
        await sql<
          { id: string; status: string }[]
        >`select id, status from topics where id in ('top_a', 'top_b', 'top_c') order by id`
      ).map((x) => x.status),
    ).toEqual(['merged', 'merged', 'active']);
    const writes = await sql`select 1 from tasks where kind = 'write' and key = 'top_over' and status = 'queued'`;
    expect(writes).toHaveLength(1);
    // A folded page is withdrawn, not hidden from the one who folded it: the decision names it by the title it had.
    const done = (await call('GET', '/api/admin/editorial?show=applied')).body.items.find(
      (d: { id: string }) => d.id === 'edd_a',
    );
    expect(done.targets[0]).toEqual({ article_id: null, title: '휴무', restricted: false });
    // Nothing is left waiting for this source; answering again finds nothing.
    expect((await call('GET', '/api/admin/editorial/folds')).body.groups).toHaveLength(0);
    expect((await call('POST', '/api/admin/editorial/folds/doc_open', { accept: true })).status).toBe(404);
  });
});
