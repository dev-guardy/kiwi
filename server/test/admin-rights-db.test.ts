/**
 * An administrator held to the read rule (SECURITY.md, "Access control"), over HTTP against a
 * database of its own: sources, failed work, files, tasks, orders, web sources and the AI-work list
 * of a collection the administrator may not read answer as if they did not exist. Who changed who
 * may read what is recorded, changes to one's own rights marked, and cached answers follow a change
 * of rights at once.
 *
 * Also here, because they rest on the same rows: a note on a page is for the readers of the version
 * it was written on, and its author is named only to those who sign in; an instruction reaches the
 * versions of a page its author may read; an order reaches the versions its giver may read; and a
 * link is counted for a page only from pages all of that page's readers may read.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

/** The search engine: a listener that says yes to everything and finds nothing. */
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
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-admin-rights-'));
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
  GUEST_ACCESS: 'on',
  LOG_LEVEL: 'error',
});

/** A word only the closed collection's material has: it must never reach someone who may not read it. */
const CLOSED = 'Bluefin';

describe.skipIf(!db)('an administrator held to the read rule', () => {
  let sql: typeof import('../src/db.ts').sql;
  let app: typeof import('../src/api/app.ts').app;
  let acl: typeof import('../src/auth/acl.ts');
  let openCol = '';
  let closedAud = '';
  let boss = '';
  let reader = '';
  let insider = '';
  const tokens: Record<string, string> = {};
  let closedTask = '';
  let openTask = '';
  let closedOrder = '';
  let closedWeb = '';
  let openWeb = '';

  const call = async (who: string | null, method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: {
        ...(who ? { authorization: `Bearer ${tokens[who]}` } : {}),
        'content-type': 'application/json',
        'accept-language': 'en',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    // biome-ignore lint/suspicious/noExplicitAny: answers of many shapes come back here, checked by the expect calls
    return { status: res.status, text, body: (text.startsWith('{') ? JSON.parse(text) : {}) as Record<string, any> };
  };

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    // An administrator held to the read rule as anyone else is (settings.ts, adminsRead).
    await (await import('../src/settings.ts')).setSetting('access.admins', 'own', null);
    openCol = (await (await import('../src/seed.ts')).seed()).collectionId;
    ({ app } = await import('../src/api/app.ts'));
    acl = await import('../src/auth/acl.ts');
    const { normName } = await import('../src/util/text.ts');
    const { createUser, login } = await import('../src/auth/session.ts');
    boss = await createUser({ login: 'boss', name: 'Boss Park', password: 'boss-password-1', isAdmin: true });
    reader = await createUser({ login: 'reader', name: 'Reader Lee', password: 'reader-password-1' });
    insider = await createUser({ login: 'insider', name: 'Insider Choi', password: 'insider-password-1' });
    for (const who of ['boss', 'reader', 'insider']) tokens[who] = (await login(who, `${who}-password-1`))!.token;

    await sql`insert into groups (id, key, name) values ('grp_closed', 'closed', 'Closed')`;
    await sql`insert into group_members (group_id, user_id) values ('grp_closed', ${insider})`;
    closedAud = await acl.ensureAudience(['group:grp_closed'], 'Closed');
    const all = acl.ALL_AUDIENCE_ID;
    await sql`insert into collections (id, name, description, audience_id, level) values ('col_closed', ${`${CLOSED} files`}, '', ${closedAud}, 0)`;

    const version = (id: string, document: string | null, collection: string, status: string) => {
      const sha = createHash('sha256').update(id).digest('hex');
      return sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
                 values (${id}, ${document}, ${collection}, ${`${id}.txt`}, 'txt', 10, ${sha}, ${`k/${sha}`}, ${status}, 1)`;
    };
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id, level, current_version_id)
              values ('doc_open', ${openCol}, 'Open rules', 'openrules', ${all}, 0, 'ver_open'),
                     ('doc_closed', 'col_closed', ${`${CLOSED} roster`}, ${normName(`${CLOSED} roster`)}, ${closedAud}, 0, 'ver_closed')`;
    await version('ver_open', 'doc_open', openCol, 'linked');
    await version('ver_closed', 'doc_closed', 'col_closed', 'linked');
    // Files taken in and not read: one in each collection.
    await version('ver_open_new', null, openCol, 'failed');
    await version('ver_closed_new', null, 'col_closed', 'failed');
    await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id)
              values ('seg_o1', 'doc_open', 'seg_o1', 'article', 'Article 1', 'Doors close at ten.', 5, 'ver_open'),
                     ('seg_c1', 'doc_closed', 'seg_c1', 'article', 'Article 1', ${`${CLOSED} duty is kept.`}, 5, 'ver_closed')`;

    const page = async (
      id: string,
      topic: string,
      kind: string,
      document: string | null,
      title: string,
      audiences: string[],
      docs: string[],
    ) => {
      await sql`insert into topics (id, kind, document_id, name, name_norm, dirty) values (${topic}, ${kind}, ${document}, ${title}, ${normName(title)}, false) on conflict (id) do nothing`;
      await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary, status)
                values (${id}, ${topic}, ${audiences.join('+')}, ${audiences}, 0, ${title}, ${normName(title)}, '', 'published')`;
      await sql`insert into revisions (id, article_id, seq, title, summary, body, meta, evidence_segment_ids, evidence_document_ids, required_audiences, level, input_hash, change_kind, author)
                values (${`rev_${id}`}, ${id}, 1, ${title}, '', '- text', '{}', '{}', ${docs}, ${audiences}, 0, 'x', 'create', 'agent:writer')`;
      await sql`update articles set current_revision_id = ${`rev_${id}`} where id = ${id}`;
      await sql`insert into article_names (article_id, name, norm, kind) values (${id}, ${title}, ${normName(title)}, 'title')`;
    };
    await page('art_open', 'top_open', 'doc', 'doc_open', 'Open rules', [all], ['doc_open']);
    await page('art_closed', 'top_closed', 'doc', 'doc_closed', `${CLOSED} roster`, [closedAud], ['doc_closed']);
    await page('art_concept_open', 'top_concept', 'concept', null, 'Duty', [all], ['doc_open']);
    await page('art_concept_full', 'top_concept', 'concept', null, 'Duty', [all, closedAud].sort(), [
      'doc_open',
      'doc_closed',
    ]);
    await sql`insert into topic_evidence (topic_id, segment_id, document_id) values ('top_concept', 'seg_o1', 'doc_open'), ('top_concept', 'seg_c1', 'doc_closed')`;

    // Work: failed readings of a file in each collection, pages waiting to be written, proposals waiting, an order.
    const [ct] = await sql<
      { id: string }[]
    >`insert into tasks (kind, key, status, last_error, finished_at) values ('parse', 'ver_closed_new', 'failed', ${`${CLOSED} parse failure`}, now()) returning id::text`;
    const [ot] = await sql<
      { id: string }[]
    >`insert into tasks (kind, key, status, last_error, finished_at) values ('parse', 'ver_open_new', 'failed', 'open parse failure', now()) returning id::text`;
    closedTask = ct!.id;
    openTask = ot!.id;
    await sql`insert into tasks (kind, key, status) values ('write', 'top_open', 'queued')`;
    const [order] = await sql<
      { id: string }[]
    >`insert into tasks (kind, key, status, ordered_by, ordered_at, payload) values ('write', 'top_closed', 'queued', ${boss}, now(), '{"topicId":"top_closed","force":true}') returning id::text`;
    closedOrder = order!.id;
    const general = (await (await import('../src/agents/store.ts')).defaultAgent()).id;
    for (const [id, topic, variant, title, aud] of [
      ['prp_open', 'top_open', all, 'Open rules', all],
      ['prp_closed', 'top_closed', closedAud, `${CLOSED} roster`, closedAud],
    ] as const) {
      await sql`
        insert into proposals (id, topic_id, variant_key, title, summary, body, required_audiences, level, change_kind, evidence_segment_ids, evidence_document_ids, input_hash, fingerprint, author_profile_id, author_profile_version)
        values (${id}, ${topic}, ${variant}, ${title}, '', 'x', ${[aud]}, 0, 'update', '{}', '{}', ${id}, ${id}, ${general}, 1)`;
    }
    await sql`insert into document_relations (id, from_document_id, to_document_id, kind, status, decided_by) values ('rel_mixed', 'doc_open', 'doc_closed', 'same_subject', 'uncertain', 'rule')`;

    const sources = await import('../src/web/sources.ts');
    const rules = (host: string) => {
      const r = sources.checkRules({ name: host, origins: [`https://${host}`], start_urls: [`https://${host}/a`] });
      if (!r.ok) throw new Error(JSON.stringify(r.problems));
      return r.rules;
    };
    closedWeb = await sources.createSource('col_closed', rules('bluefin.example'), null);
    openWeb = await sources.createSource(openCol, rules('open.example'), null);
  }, 120_000);

  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
    await new Promise<void>((done) => engine.close(() => done()));
  });

  it('answers about a source it may not read as about one that does not exist', async () => {
    const answers = [
      await call('boss', 'GET', '/api/admin/sources/doc_closed/plan'),
      await call('boss', 'PUT', '/api/admin/sources/doc_closed/fields/title', { value: 'Renamed' }),
      await call('boss', 'DELETE', '/api/admin/sources/doc_closed/fields/title'),
      await call('boss', 'POST', '/api/admin/sources/relations/rel_mixed', { status: 'confirmed' }),
      await call('boss', 'POST', '/api/admin/sources/versions/ver_closed/split', {}),
      await call('boss', 'POST', '/api/admin/sources/doc_open/merge', { into: 'doc_closed' }),
      await call('boss', 'POST', '/api/admin/sources/doc_closed/merge', { into: 'doc_open' }),
    ];
    expect(answers.map((a) => a.status)).toEqual([404, 404, 404, 404, 404, 404, 404]);
    for (const a of answers) expect(a.text).not.toContain(CLOSED);
    expect((await sql`select title from documents where id = 'doc_closed'`)[0]!.title).toBe(`${CLOSED} roster`);
    expect((await sql`select status from document_relations where id = 'rel_mixed'`)[0]!.status).toBe('uncertain');
    expect((await call('boss', 'GET', '/api/admin/sources/doc_open/plan')).status).toBe(200);
  });

  it('gives the key and error of failed work only to those who may read what it was about', async () => {
    const tasks = await call('boss', 'GET', '/api/admin/tasks?status=failed');
    expect(tasks.text).not.toContain(CLOSED);
    const byId = new Map((tasks.body.tasks as Array<Record<string, unknown>>).map((t) => [t.id, t]));
    expect(byId.get(closedTask)).toMatchObject({ kind: 'parse', key: null, error: null, restricted: true });
    expect(byId.get(openTask)).toMatchObject({ key: 'ver_open_new', error: 'open parse failure', restricted: false });
    const pipeline = await call('boss', 'GET', '/api/pipeline');
    expect(pipeline.text).not.toContain(CLOSED);
    expect(pipeline.body.failures).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: null, last_error: null, restricted: true }),
        expect.objectContaining({ key: 'ver_open_new', last_error: 'open parse failure' }),
      ]),
    );
    // Someone who may read it is told.
    await sql`insert into group_members (group_id, user_id) values ('grp_closed', ${boss})`;
    (await import('../src/auth/session.ts')).forgetViewers();
    try {
      const seen = await call('boss', 'GET', '/api/admin/tasks?status=failed');
      expect(seen.body.tasks.find((t: { id: string }) => t.id === closedTask)).toMatchObject({
        key: 'ver_closed_new',
        error: `${CLOSED} parse failure`,
      });
    } finally {
      await sql`delete from group_members where group_id = 'grp_closed' and user_id = ${boss}`;
      (await import('../src/auth/session.ts')).forgetViewers();
    }
  });

  it('removes, reads again, retries and takes back only what it may read', async () => {
    expect((await call('boss', 'POST', '/api/admin/versions/ver_closed_new/reparse')).status).toBe(404);
    expect((await call('boss', 'POST', '/api/versions/ver_closed_new/reparse')).status).toBe(404);
    expect((await call('boss', 'DELETE', '/api/versions/ver_closed_new')).status).toBe(404);
    expect((await call('boss', 'POST', '/api/admin/versions/reparse', { collection_id: 'col_closed' })).status).toBe(
      404,
    );
    expect((await call('boss', 'POST', `/api/admin/tasks/${closedTask}/retry`)).status).toBe(404);
    expect((await call('boss', 'DELETE', `/api/admin/orders/${closedOrder}`)).status).toBe(404);
    expect((await sql`select status from tasks where id = ${closedTask}`)[0]!.status).toBe('failed');
    expect((await sql`select ordered_by from tasks where id = ${closedOrder}`)[0]!.ordered_by).toBe(boss);
    expect((await sql`select count(*)::int as n from document_versions where id = 'ver_closed_new'`)[0]!.n).toBe(1);
    // Reading every collection again reads only the files of those it may read.
    const all = await call('boss', 'POST', '/api/admin/versions/reparse', {});
    expect(all.status).toBe(200);
    expect(
      (
        await sql`select count(*)::int as n from tasks where kind = 'parse' and key = 'ver_closed_new' and status = 'queued'`
      )[0]!.n,
    ).toBe(0);
    // What it may read, it may retry.
    await sql`delete from tasks where kind = 'parse' and key = 'ver_open_new' and status = 'queued'`;
    expect((await call('boss', 'POST', `/api/admin/tasks/${openTask}/retry`)).status).toBe(200);
  });

  it('lists and runs the web sources of the collections it may read, and no others', async () => {
    const answers = [
      await call('boss', 'GET', '/api/admin/web/collections/col_closed/sources'),
      await call('boss', 'POST', '/api/admin/web/collections/col_closed/preview', {
        name: 'x',
        origins: ['https://x.example'],
        start_urls: ['https://x.example/a'],
      }),
      await call('boss', 'GET', `/api/admin/web/sources/${closedWeb}/pages`),
      await call('boss', 'PATCH', `/api/admin/web/sources/${closedWeb}`, { enabled: false }),
      await call('boss', 'POST', `/api/admin/web/sources/${closedWeb}/run`),
      await call('boss', 'DELETE', `/api/admin/web/sources/${closedWeb}`),
    ];
    expect(answers.map((a) => a.status)).toEqual([404, 404, 404, 404, 404, 404]);
    for (const a of answers) expect(a.text).not.toContain('bluefin.example');
    expect((await sql`select enabled from web_sources where id = ${closedWeb}`)[0]!.enabled).toBe(true);
    const open = await call('boss', 'GET', `/api/admin/web/collections/${openCol}/sources`);
    expect(open.status).toBe(200);
    expect(open.body.sources.map((s: { id: string }) => s.id)).toEqual([openWeb]);
  });

  it('lists and counts in the AI-work list only work on pages it may read, and names a merged concept only to readers of a source that gives it', async () => {
    const { normName } = await import('../src/util/text.ts');
    await sql`insert into topic_names (topic_id, name, norm, document_id) values ('top_open', ${`${CLOSED} watch`}, ${normName(`${CLOSED} watch`)}, 'doc_closed'), ('top_open', 'Night watch', ${normName('Night watch')}, 'doc_open')`;
    await sql`update topics set dirty_reasons = ${sql.json([
      { type: 'merged', name: `${CLOSED} watch` },
      { type: 'merged', name: 'Night watch' },
    ] as never)} where id = 'top_open'`;
    const work = await call('boss', 'GET', '/api/admin/ai/work');
    expect(work.status).toBe(200);
    expect(work.text).not.toContain(CLOSED);
    expect(work.body.counts).toEqual({ proposed: 1, running: 0, queued: 1, locked: 0, rejected: 0 });
    expect(work.body.items.every((i: { restricted: boolean }) => !i.restricted)).toBe(true);
    const queued = work.body.items.find((i: { state: string }) => i.state === 'queued');
    expect(queued.reasons).toEqual([
      expect.objectContaining({ type: 'merged', name: null, restricted: true }),
      expect.objectContaining({ type: 'merged', name: 'Night watch', restricted: false }),
    ]);
    // Someone who may read the closed collection is shown its work and the name.
    const seen = await (async () => {
      await sql`update users set is_admin = true where id = ${insider}`;
      (await import('../src/auth/session.ts')).forgetViewers();
      try {
        return await call('insider', 'GET', '/api/admin/ai/work');
      } finally {
        await sql`update users set is_admin = false where id = ${insider}`;
        (await import('../src/auth/session.ts')).forgetViewers();
      }
    })();
    expect(seen.body.counts).toMatchObject({ proposed: 2, queued: 2 });
    expect(seen.text).toContain(`${CLOSED} watch`);
  });

  it('shows a note to the readers of the version it was written on, and its author only to those who sign in', async () => {
    expect(
      (
        await call('insider', 'POST', '/api/articles/art_concept_full/notes', {
          body: `${CLOSED} cabinet is checked too`,
        })
      ).status,
    ).toBe(200);
    expect(
      (await call('reader', 'POST', '/api/articles/art_concept_open/notes', { body: 'Check the doors' })).status,
    ).toBe(200);
    const notes = async (who: string | null, article: string) =>
      ((await call(who, 'GET', `/api/articles/${article}`)).body.notes ?? []) as Array<{
        body: string;
        author: string | null;
      }>;
    expect(await notes(null, 'art_concept_open')).toEqual([
      expect.objectContaining({ body: 'Check the doors', author: null }),
    ]);
    expect(await notes('reader', 'art_concept_open')).toEqual([
      expect.objectContaining({ body: 'Check the doors', author: 'Reader Lee' }),
    ]);
    expect((await notes('insider', 'art_concept_full')).map((n) => [n.body, n.author])).toEqual([
      [`${CLOSED} cabinet is checked too`, 'Insider Choi'],
      ['Check the doors', 'Reader Lee'],
    ]);
  });

  it('gives an instruction to the versions its author may read and that are at least as closed, and an order to those its giver may read', async () => {
    const write = await import('../src/compile/write/task.ts');
    const all = acl.ALL_AUDIENCE_ID;
    const open = { required_audiences: [all], level: 0 };
    const full = { required_audiences: [all, closedAud].sort(), level: 0 };
    await sql`insert into pins (id, topic_id, kind, body, author, required_audiences, level) values
      ('pin_open', 'top_concept', 'instruction', 'Say when doors close', ${`user:${reader}`}, ${[all]}, 0),
      ('pin_full', 'top_concept', 'instruction', ${`Name the ${CLOSED} cabinet`}, ${`user:${insider}`}, ${[all, closedAud].sort()}, 0),
      ('pin_gone', 'top_concept', 'instruction', 'From someone gone', 'user:usr_gone', ${[all]}, 0)`;
    const pinsFor = await write.instructionsFor('top_concept');
    expect(pinsFor(open)).toEqual(['Say when doors close']);
    // The reader who wrote the first may not read the fuller version: it is not theirs to instruct.
    expect(pinsFor(full)).toEqual([`Name the ${CLOSED} cabinet`]);
    await sql`insert into group_members (group_id, user_id) values ('grp_closed', ${reader})`;
    expect((await write.instructionsFor('top_concept'))(full)).toEqual([
      'Say when doors close',
      `Name the ${CLOSED} cabinet`,
    ]);
    await sql`delete from group_members where group_id = 'grp_closed' and user_id = ${reader}`;
    await sql`delete from pins where kind = 'instruction'`;

    const byBoss = await write.orderReaches({ ordered_by: boss });
    expect([byBoss(open), byBoss(full)]).toEqual([true, false]);
    expect((await write.orderReaches({ ordered_by: 'usr_gone' }))(open)).toBe(false);
    expect((await write.orderReaches({ ordered_by: null }))(full)).toBe(true);
  });

  it('counts a link to a page only from pages all of its readers may read', async () => {
    const links = await import('../src/compile/links.ts');
    const { normName } = await import('../src/util/text.ts');
    const inlinks = async () =>
      (await sql<{ inlinks: number }[]>`select inlinks from articles where id = 'art_open'`)[0]!.inlinks;
    await sql`insert into links (from_article_id, target_norm, target_text, to_topic_id) values
      ('art_closed', ${normName('Open rules')}, 'Open rules', 'top_open'), ('art_concept_open', ${normName('Open rules')}, 'Open rules', 'top_open'),
      ('art_concept_full', ${normName('Open rules')}, 'Open rules', 'top_open')`;
    await links.recountInlinks(['top_open']);
    expect(await inlinks()).toBe(1);
    await sql`update articles set inlinks = 9`;
    await links.relinkWhole();
    expect(await inlinks()).toBe(1);
    // A linking page whose readers change is recounted for the pages it links to, its links moved or not.
    await sql`update articles set required_audiences = ${[acl.ALL_AUDIENCE_ID]} where id = 'art_closed'`;
    await links.relink({ articleIds: ['art_closed'] });
    expect(await inlinks()).toBe(2);
    await sql`update articles set required_audiences = ${[closedAud]} where id = 'art_closed'`;
    await links.relink({ articleIds: ['art_closed'] });
    expect(await inlinks()).toBe(1);
  });

  it('reads everything where the setting gives administrators that, and gives it to nobody else', async () => {
    const said = async (who: string | null) => (await call(who, 'GET', '/api/documents/doc_closed')).status;
    expect([await said('boss'), await said('insider'), await said('reader'), await said(null)]).toEqual([
      404, 200, 404, 404,
    ]);
    const { loadViewerClasses } = await import('../src/auth/acl.ts');
    const classes = await loadViewerClasses();
    const before = (await call('boss', 'GET', '/api/admin/settings')).body;
    expect(before.admins_read).toBe('own');
    expect((await call('reader', 'PATCH', '/api/admin/settings', { admins_read: 'all' })).status).toBe(403);
    expect((await call('boss', 'PATCH', '/api/admin/settings', { admins_read: 'everyone' })).status).toBe(400);
    expect((await call('boss', 'PATCH', '/api/admin/settings', { admins_read: 'all' })).body.admins_read).toBe('all');
    try {
      expect([await said('boss'), await said('insider'), await said('reader'), await said(null)]).toEqual([
        200, 200, 404, 404,
      ]);
      expect((await call('boss', 'GET', '/api/articles/art_closed')).status).toBe(200);
      expect((await call('boss', 'GET', '/api/admin/tasks?status=failed')).text).toContain(CLOSED);
      // Readers made after the administrator was looked up are held too, before the lookup is made anew.
      const viewer = (await acl.loadViewer(boss))!;
      expect(acl.canSee(viewer, { required_audiences: ['aud_made_since'], level: 9 })).toBe(true);
      expect(acl.canSee(viewer, { required_audiences: [], level: 0 })).toBe(false);
      // The agents read as the groups make them: nothing is written for administrators alone.
      expect(await loadViewerClasses()).toEqual(classes);
    } finally {
      await call('boss', 'PATCH', '/api/admin/settings', { admins_read: 'own' });
    }
    expect(await said('boss')).toBe(404);
  });

  it('records who changed who may read what, marks changes to one’s own rights, and lets them take effect at once', async () => {
    expect((await call('reader', 'GET', '/api/admin/audit')).status).toBe(403);
    const before = (await call(null, 'GET', '/api/home')).body.documents as number;
    expect((await call('boss', 'GET', '/api/documents/doc_closed')).status).toBe(404);

    const made = await call('boss', 'POST', '/api/admin/users', {
      login: 'newcomer',
      password: 'newcomer-password-1',
      groups: ['grp_closed'],
    });
    expect(made.status).toBe(201);
    // Giving oneself a read right is recorded, and marked as one's own; it holds from the next request.
    expect((await call('boss', 'POST', '/api/admin/groups/grp_closed/members', { user_ids: [boss] })).status).toBe(200);
    expect((await call('boss', 'GET', '/api/documents/doc_closed')).status).toBe(200);
    expect(
      (await call('boss', 'POST', `/api/admin/users/${reader}/password`, { password: 'another-password-2' })).status,
    ).toBe(200);
    // A collection opened to everyone: a guest's home page counts it at once, not when its figures expire.
    expect((await call('boss', 'PATCH', '/api/admin/collections/col_closed', { principals: ['all'] })).status).toBe(
      200,
    );
    expect((await call(null, 'GET', '/api/home')).body.documents).toBe(before + 1);
    expect(
      (await call('boss', 'PATCH', '/api/admin/collections/col_closed', { principals: ['group:grp_closed'] })).status,
    ).toBe(200);
    expect((await call(null, 'GET', '/api/home')).body.documents).toBe(before);
    expect((await call('boss', 'DELETE', `/api/admin/groups/grp_closed/members/${boss}`)).status).toBe(200);
    expect((await call('boss', 'GET', '/api/documents/doc_closed')).status).toBe(404);

    const audit = await call('boss', 'GET', '/api/admin/audit');
    const changes = audit.body.changes as Array<{
      action: string;
      own: boolean;
      actor: { login: string };
      subject: { type: string; id: string };
      before: unknown;
      after: unknown;
    }>;
    expect(changes.map((x) => x.action)).toEqual([
      'group.member_removed',
      'collection.changed',
      'collection.changed',
      'user.password_reset',
      'group.members_added',
      'user.created',
    ]);
    expect(audit.body.total).toBe(6);
    expect(changes.every((x) => x.actor.login === 'boss')).toBe(true);
    expect(changes.find((x) => x.action === 'user.created')).toMatchObject({
      own: false,
      subject: { type: 'user', id: made.body.id },
      after: expect.objectContaining({ groups: [expect.objectContaining({ id: 'grp_closed' })] }),
    });
    expect(changes.filter((x) => x.action === 'collection.changed').map((x) => [x.before, x.after])).toEqual([
      [
        { principals: ['all'], level: 0 },
        { principals: ['group:grp_closed'], level: 0 },
      ],
      [
        { principals: ['group:grp_closed'], level: 0 },
        { principals: ['all'], level: 0 },
      ],
    ]);
    // A password is never in the record.
    expect(audit.text).not.toContain('another-password-2');
    expect(audit.text).not.toContain('newcomer-password-1');
    const own = await call('boss', 'GET', '/api/admin/audit?own=1');
    expect(own.body.changes.map((x: { action: string }) => x.action)).toEqual([
      'group.member_removed',
      'group.members_added',
    ]);
    expect(
      (await call('boss', 'GET', `/api/admin/audit?subject_type=user&subject_id=${reader}`)).body.changes.map(
        (x: { action: string }) => x.action,
      ),
    ).toEqual(['user.password_reset']);
  });
});
