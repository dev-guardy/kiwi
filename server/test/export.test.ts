/**
 * Export: an archive holds exactly what its reader may read.
 *
 * Against a database of its own (helpers/testdb.ts), skipped when no server answers. No model
 * and no search engine: the wiki is laid down as rows, the way the pipeline leaves them. Two
 * collections, one open and one for a group; a concept written twice, once from the open
 * document and once from both; and four people: a member of the group, a member outside it,
 * an administrator outside it and an administrator inside it.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-export-'));
for (const name of Object.keys(process.env))
  if (
    /^(LLM_|EMBEDDING_|RERANK_|VISION_|OIDC_|EXPORT_|WATCH_DIR$|SOFFICE_PATH$|KIWI_SERVICE_TOKEN$|PUBLIC_URL$)/.test(
      name,
    )
  )
    delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  // Nothing here searches or writes; an address where nothing answers keeps it that way.
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  INDEX_PREFIX: `kiwi_test_${randomBytes(4).toString('hex')}`,
  LLM_BASE_URL: 'http://127.0.0.1:1',
  GUEST_ACCESS: 'on',
  LOG_LEVEL: 'error',
});

// The restricted document's name and a word only it holds: neither may reach anyone outside the group.
const CLOSED_TITLE = 'Bluefin personnel guideline';
const CLOSED_WORD = 'Bluefin';
const CLOSED_COLLECTION = 'Personnel files';
const OPEN_TITLE = 'Security inspection rules';
const CONCEPT = 'Security officer';
const BASE = 'https://wiki.test';

const ORIGINAL = {
  open1: 'first edition of the inspection rules',
  open2: 'second edition of the inspection rules',
  closed: `${CLOSED_WORD} personnel guideline, the only edition`,
};

type Zip = import('../src/parse/zip.ts').Zip;

describe.skipIf(!db)('export', () => {
  let sql: typeof import('../src/db.ts').sql;
  let exp: typeof import('../src/api/export.ts');
  let acl: typeof import('../src/auth/acl.ts');
  let openZip: typeof import('../src/parse/zip.ts').openZip;
  let app: typeof import('../src/api/app.ts').app;
  let openCollection = '';
  const users: Record<'member' | 'outsider' | 'admin' | 'hrAdmin', string> = {
    member: '',
    outsider: '',
    admin: '',
    hrAdmin: '',
  };
  let tokenOf: (login: string, password: string) => Promise<string>;

  const viewer = async (who: keyof typeof users) => (await acl.loadViewer(users[who]))!;

  /** The archive as a reader of it sees it: every entry checked against its size and checksum. */
  const archive = async (
    req: Omit<import('../src/api/export.ts').ExportRequest, 'viewer'> & { who: keyof typeof users },
  ) => {
    const { who, ...rest } = req;
    const plan = await exp.planExport({ viewer: await viewer(who), base: BASE, ...rest });
    const chunks: Uint8Array[] = [];
    for await (const chunk of exp.exportArchive(plan)) chunks.push(chunk);
    return openZip(Buffer.concat(chunks));
  };
  const text = (zip: Zip, name: string) => Buffer.from(zip.read(name)!).toString('utf8');
  /** Every entry of the archive as one text: what someone would find by unpacking it and searching. */
  const everything = (zip: Zip) =>
    zip
      .names()
      .map((n) => `${n}\n${text(zip, n)}`)
      .join('\n');
  const pageIds = (zip: Zip) =>
    zip
      .names()
      .filter((n) => n.startsWith('pages/'))
      .map((n) => n.slice('pages/'.length).split('-', 1)[0]!.replace(/\.md$/, ''))
      .sort();
  const manifestOf = (zip: Zip) =>
    JSON.parse(text(zip, 'manifest.json')) as {
      complete: boolean;
      cut_at_bytes: number | null;
      pages_scope: string;
      pages: Array<{
        id: string;
        path: string;
        status: string;
        revision: number;
        collections: string[];
        documents: string[];
      }>;
      originals: Array<{ version_id: string; path: string; sha256: string; bytes: number }>;
      collections: Array<{ id: string; name: string }>;
    };
  const pageFile = (zip: Zip, id: string) =>
    zip.names().find((n) => n.startsWith(`pages/${id}-`) || n === `pages/${id}.md`)!;

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    // An administrator held to the read rule as anyone else is (settings.ts, adminsRead).
    await (await import('../src/settings.ts')).setSetting('access.admins', 'own', null);
    openCollection = (await (await import('../src/seed.ts')).seed()).collectionId;
    acl = await import('../src/auth/acl.ts');
    exp = await import('../src/api/export.ts');
    ({ openZip } = await import('../src/parse/zip.ts'));
    ({ app } = await import('../src/api/app.ts'));
    const { normName } = await import('../src/util/text.ts');
    const { putFile, storageKeyFor } = await import('../src/storage.ts');
    const { createUser, login } = await import('../src/auth/session.ts');
    tokenOf = async (name, password) => (await login(name, password))!.token;

    users.member = await createUser({ login: 'member', name: 'Member', password: 'member-password-1' });
    users.outsider = await createUser({ login: 'outsider', name: 'Outsider', password: 'outsider-password-1' });
    users.admin = (await sql<{ id: string }[]>`select id from users where login = 'admin'`)[0]!.id;
    users.hrAdmin = await createUser({
      login: 'hradmin',
      name: 'HR administrator',
      password: 'hradmin-password-1',
      isAdmin: true,
    });
    await sql`insert into groups (id, key, name) values ('grp_hr', 'hr', 'HR')`;
    await sql`insert into group_members (group_id, user_id) values ('grp_hr', ${users.member}), ('grp_hr', ${users.hrAdmin})`;
    const hr = await acl.ensureAudience(['group:grp_hr'], 'HR');
    const all = acl.ALL_AUDIENCE_ID;
    await sql`insert into collections (id, name, description, audience_id, level) values ('col_closed', ${CLOSED_COLLECTION}, '', ${hr}, 0)`;

    // Documents and their files: the open one in two editions, the restricted one in one.
    const file = async (version: string, document: string, collection: string, seq: number, content: string) => {
      const data = new TextEncoder().encode(content);
      const sha = createHash('sha256').update(data).digest('hex');
      const key = storageKeyFor(sha, 'txt');
      await putFile(key, data);
      await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq, issued_date)
                values (${version}, ${document}, ${collection}, ${`${version}.txt`}, 'txt', ${data.length}, ${sha}, ${key}, 'linked', ${seq}, ${`2026-0${seq + 2}-01`})`;
    };
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id, level, current_version_id)
              values ('doc_open', ${openCollection}, ${OPEN_TITLE}, ${normName(OPEN_TITLE)}, ${all}, 0, 'ver_open2'),
                     ('doc_closed', 'col_closed', ${CLOSED_TITLE}, ${normName(CLOSED_TITLE)}, ${hr}, 0, 'ver_closed1')`;
    await file('ver_open1', 'doc_open', openCollection, 1, ORIGINAL.open1);
    await file('ver_open2', 'doc_open', openCollection, 2, ORIGINAL.open2);
    await file('ver_closed1', 'doc_closed', 'col_closed', 1, ORIGINAL.closed);

    // Passages: seg_o2 was dropped by the second edition, seg_o3 came with it.
    const segment = (id: string, doc: string, label: string, body: string, created: string) =>
      sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${id}, ${doc}, ${id}, 'article', ${label}, ${body}, 10, ${created})`;
    await segment('seg_o1', 'doc_open', 'Article 1', 'Inspections take place every month.', 'ver_open1');
    await segment('seg_o2', 'doc_open', 'Article 2', 'Reports are due within 5 days.', 'ver_open1');
    await segment('seg_o3', 'doc_open', 'Article 3', 'Night patrols are recorded.', 'ver_open2');
    await segment('seg_c1', 'doc_closed', 'Article 1', `${CLOSED_WORD} records are kept locked.`, 'ver_closed1');
    await sql`insert into version_segments (version_id, ordinal, segment_id, key, label, change) values
      ('ver_open1', 1, 'seg_o1', 'a1', 'Article 1', 'added'), ('ver_open1', 2, 'seg_o2', 'a2', 'Article 2', 'added'),
      ('ver_open2', 1, 'seg_o1', 'a1', 'Article 1', 'same'), ('ver_open2', 2, 'seg_o3', 'a3', 'Article 3', 'added'),
      ('ver_closed1', 1, 'seg_c1', 'a1', 'Article 1', 'added')`;

    // Pages, each with one revision, as the writer leaves them.
    const page = async (p: {
      id: string;
      topic: string;
      kind: string;
      document: string | null;
      name: string;
      audiences: string[];
      docs: string[];
      summary: string;
      body: string;
      status?: string;
      meta?: object;
    }) => {
      await sql`insert into topics (id, kind, document_id, name, name_norm, dirty) values (${p.topic}, ${p.kind}, ${p.document}, ${p.name}, ${normName(p.name)}, false) on conflict (id) do nothing`;
      await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary, status)
                values (${p.id}, ${p.topic}, ${p.audiences.join('+')}, ${p.audiences}, 0, ${p.name}, ${normName(p.name)}, ${p.summary}, ${p.status ?? 'published'})`;
      await sql`insert into revisions (id, article_id, seq, title, summary, body, meta, evidence_segment_ids, evidence_document_ids, required_audiences, level, input_hash, change_kind, author)
                values (${`rev_${p.id}`}, ${p.id}, 1, ${p.name}, ${p.summary}, ${p.body}, ${sql.json((p.meta ?? {}) as never)}, '{}', ${p.docs}, ${p.audiences}, 0, 'x', 'create', 'agent:writer')`;
      await sql`update articles set current_revision_id = ${`rev_${p.id}`} where id = ${p.id}`;
      await sql`insert into article_names (article_id, name, norm, kind) values (${p.id}, ${p.name}, ${normName(p.name)}, 'title')`;
    };
    await page({
      id: 'art_open',
      topic: 'top_open',
      kind: 'doc',
      document: 'doc_open',
      name: OPEN_TITLE,
      audiences: [all],
      docs: ['doc_open'],
      summary: 'How offices are inspected. [@seg_o1]',
      body: [
        '## Inspections',
        '',
        '- Inspections take place every month.{{개정:mk_mod}} [@seg_o1]',
        '- {{삭제:mk_gone}}',
        '- Night patrols are recorded. [@seg_o3]',
        '',
        '{{원문:seg_o2}}',
        '',
        `See [[${CONCEPT}]] and [[No such page|a page nobody wrote]].`,
      ].join('\n'),
      meta: {
        amendments: [
          {
            id: 'mk_mod',
            kind: 'modified',
            why: 'revision',
            document_id: 'doc_open',
            version_id: 'ver_open2',
            date: '2026-04-01',
            rule_no: null,
            label: 'Article 1',
          },
          {
            id: 'mk_gone',
            kind: 'removed',
            why: 'revision',
            document_id: 'doc_open',
            version_id: 'ver_open2',
            date: '2026-04-01',
            rule_no: null,
            label: 'Article 2',
            before: 'Reports are kept.',
          },
        ],
      },
    });
    await page({
      id: 'art_closed',
      topic: 'top_closed',
      kind: 'doc',
      document: 'doc_closed',
      name: CLOSED_TITLE,
      audiences: [hr],
      docs: ['doc_closed'],
      summary: `What the ${CLOSED_WORD} guideline covers. [@seg_c1]`,
      body: `- ${CLOSED_WORD} records are kept locked. [@seg_c1]`,
    });
    const concept = {
      topic: 'top_concept',
      kind: 'concept',
      document: null,
      name: CONCEPT,
      summary: 'The officer who inspects. [@seg_o1]',
    };
    await page({
      ...concept,
      id: 'art_concept_open',
      audiences: [all],
      docs: ['doc_open'],
      body: '- Officers inspect every month. [@seg_o1]',
    });
    await page({
      ...concept,
      id: 'art_concept_full',
      audiences: [all, hr].sort(),
      docs: ['doc_open', 'doc_closed'],
      body: `- Officers inspect every month. [@seg_o1]\n- Officers check the ${CLOSED_WORD} cabinet. [@seg_c1]`,
    });
    await page({
      id: 'art_retired',
      topic: 'top_retired',
      kind: 'section',
      document: 'doc_open',
      name: 'Retired page',
      audiences: [all],
      docs: ['doc_open'],
      summary: 'Gone. [@seg_o1]',
      body: '- Gone. [@seg_o1]',
      status: 'retired',
    });
  }, 120_000);

  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('gives a guest nothing', async () => {
    await expect(exp.planExport({ viewer: await acl.guestViewer() })).rejects.toMatchObject({ status: 401 });
    // Guest access is on, so the request itself is let in as a guest; the export is what refuses.
    const res = await app.request('/api/export');
    expect(res.status).toBe(401);
    expect(res.headers.get('content-type')).toContain('application/json');
  });

  it('never gives a member a page or a name they may not read', async () => {
    const zip = await archive({ who: 'outsider' });
    expect(pageIds(zip)).toEqual(['art_concept_open', 'art_open']);
    const all = everything(zip);
    expect(all).not.toContain(CLOSED_WORD);
    expect(all).not.toContain(CLOSED_COLLECTION);
    expect(all).not.toContain('seg_c1');
    expect(all).not.toContain('doc_closed');
    expect(all).not.toContain('art_concept_full');
    expect(all).not.toContain('art_retired');
    // Asking for the restricted collection is answered as if it did not exist, and originals are for administrators.
    await expect(archive({ who: 'outsider', collections: ['col_closed'] })).rejects.toMatchObject({ status: 404 });
    await expect(archive({ who: 'outsider', collections: ['col_nothing'] })).rejects.toMatchObject({ status: 404 });
    await expect(archive({ who: 'outsider', originals: true })).rejects.toMatchObject({ status: 403 });
  });

  it('gives a member of the group the restricted pages, and of a concept only the fullest page', async () => {
    const zip = await archive({ who: 'member' });
    expect(pageIds(zip)).toEqual(['art_closed', 'art_concept_full', 'art_open']);
    expect(text(zip, pageFile(zip, 'art_closed'))).toContain(`${CLOSED_WORD} records are kept locked.`);
    // A link goes to the page this reader gets under that name, as a file in the archive.
    expect(text(zip, pageFile(zip, 'art_open'))).toContain(
      `[${CONCEPT}](${pageFile(zip, 'art_concept_full').slice('pages/'.length)})`,
    );
    const outsiders = await archive({ who: 'outsider' });
    expect(text(outsiders, pageFile(outsiders, 'art_open'))).toContain(
      `[${CONCEPT}](${pageFile(outsiders, 'art_concept_open').slice('pages/'.length)})`,
    );
  });

  it('writes each page as the Markdown its own address gives, naming its sources by document, edition and passage', async () => {
    const zip = await archive({ who: 'outsider' });
    const md = text(zip, pageFile(zip, 'art_open'));
    // One serializer (page-record.ts): the front matter is the one /a/<id>.md gives this reader, field for field.
    const { pageMarkdown, pageRecord } = await import('../src/api/page-record.ts');
    const frontOf = (s: string) => s.split('\n---\n', 1)[0]!;
    expect(frontOf(md)).toBe(frontOf(pageMarkdown((await pageRecord(await viewer('outsider'), 'art_open', BASE))!)));
    expect(frontOf(md).split('\n').slice(1)).toEqual([
      'id: "art_open"',
      `title: "${OPEN_TITLE}"`,
      'kind: "doc"',
      `url: "${BASE}/a/art_open-Security-inspection-rules"`,
      'language: "ko"',
      'as_of: null',
      expect.stringMatching(/^modified: "\d{4}-\d\d-\d\dT[\d:.]+Z"$/),
      'revision: 1',
      'sources:',
      '  - document_id: "doc_open"',
      `    title: "${OPEN_TITLE}"`,
      '    version_id: "ver_open2"',
      '    issued: null',
      `    url: "${BASE}/d/doc_open"`,
      '    passages:',
      '      - id: "seg_o1"',
      '        label: "Article 1"',
      '        page: null',
      '        version_id: "ver_open2"',
      `        url: "${BASE}/d/doc_open#seg_o1"`,
      '      - id: "seg_o3"',
      '        label: "Article 3"',
      '        page: null',
      '        version_id: "ver_open2"',
      `        url: "${BASE}/d/doc_open#seg_o3"`,
      // A passage the edition in force no longer has is named with the edition that had it.
      '      - id: "seg_o2"',
      '        label: "Article 2"',
      '        page: null',
      '        version_id: "ver_open1"',
      `        url: "${BASE}/d/doc_open?version=ver_open1#seg_o2"`,
    ]);
    const body = md.slice(md.indexOf('\n---\n') + 5);
    expect(body).toContain(`# ${OPEN_TITLE}`);
    // Citations are footnotes named by passage; the stored markup is gone.
    expect(body).toContain('Inspections take place every month. 〈개정 2026-04-01〉 [^seg_o1]');
    expect(body).toContain(`[^seg_o1]: [Security inspection rules · Article 1](${BASE}/d/doc_open#seg_o1)`);
    expect(body).toContain('> Reports are due within 5 days. [^seg_o2]');
    expect(body).not.toMatch(/\[@|\{\{|\[\[/);
    // A struck line is history, not what the page says now; a link to nothing is its words.
    expect(body).not.toContain('삭제');
    expect(body).toContain('and a page nobody wrote.');

    const manifest = manifestOf(zip);
    expect(manifest).toMatchObject({ complete: true, cut_at_bytes: null, pages_scope: 'all', originals: [] });
    expect(manifest.pages.map((p) => p.path).sort()).toEqual(
      zip
        .names()
        .filter((n) => n.startsWith('pages/'))
        .sort(),
    );
    // What the front matter does not say of a page, the manifest does: its state and its collections.
    expect(manifest.pages.find((p) => p.id === 'art_open')).toMatchObject({
      status: 'published',
      revision: 1,
      collections: [openCollection],
      documents: ['doc_open'],
    });
  });

  it('gives an administrator the originals they may read, and no others', async () => {
    const zip = await archive({ who: 'admin', originals: true });
    const manifest = manifestOf(zip);
    expect(manifest.originals.map((o) => o.version_id)).toEqual(['ver_open1', 'ver_open2']);
    for (const o of manifest.originals) {
      const bytes = zip.read(o.path)!;
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(o.sha256);
    }
    expect(text(zip, manifest.originals[1]!.path)).toBe(ORIGINAL.open2);
    expect(everything(zip)).not.toContain(CLOSED_WORD);
    // Being an administrator does not open the group's collection.
    await expect(archive({ who: 'admin', collections: ['col_closed'], originals: true })).rejects.toMatchObject({
      status: 404,
    });

    const hr = await archive({ who: 'hrAdmin', collections: ['col_closed'], originals: true });
    expect(manifestOf(hr).originals.map((o) => o.version_id)).toEqual(['ver_closed1']);
    expect(text(hr, manifestOf(hr).originals[0]!.path)).toBe(ORIGINAL.closed);
    // With a collection named, the pages are those written from its documents.
    expect(pageIds(hr)).toEqual(['art_closed', 'art_concept_full']);
    expect(manifestOf(hr).pages_scope).toBe('collections');
  });

  it('refuses an export larger than the cap before sending anything, and ends one that grows past it with a manifest that says so', async () => {
    await expect(
      exp.planExport({ viewer: await viewer('admin'), originals: true, maxBytes: 64 }),
    ).rejects.toMatchObject({ status: 400, key: 'export.tooLarge' });

    const plan = await exp.planExport({ viewer: await viewer('member'), base: BASE });
    const first: Uint8Array[] = [];
    for await (const chunk of exp.exportArchive(plan)) first.push(chunk);
    const full = openZip(Buffer.concat(first));
    const firstPage = full.names().filter((n) => n.startsWith('pages/'))[0]!;
    // Room for the first page and not for the second.
    plan.maxBytes = full.read(firstPage)!.length + 1;
    const cut: Uint8Array[] = [];
    for await (const chunk of exp.exportArchive(plan)) cut.push(chunk);
    const zip = openZip(Buffer.concat(cut));
    expect(zip.names().filter((n) => n.startsWith('pages/'))).toEqual([firstPage]);
    expect(manifestOf(zip)).toMatchObject({ complete: false, cut_at_bytes: plan.maxBytes });
  });

  it('answers over HTTP with a ZIP for a signed-in member', async () => {
    const token = await tokenOf('member', 'member-password-1');
    const res = await app.request('/api/export?collection=col_closed', {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="kiwi-export-\d{4}-\d\d-\d\d\.zip"$/);
    const zip = openZip(new Uint8Array(await res.arrayBuffer()));
    expect(pageIds(zip)).toEqual(['art_closed', 'art_concept_full']);
    const asked = await app.request('/api/export?originals=1', { headers: { authorization: `Bearer ${token}` } });
    expect(asked.status).toBe(403);
  });
});
