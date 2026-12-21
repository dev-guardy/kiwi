/**
 * A page as data (api/page-record.ts) and at its Markdown and JSON addresses (api/page-formats.ts):
 * the fields are there, every citation resolves to a passage and a place in an edition, and a
 * page is given exactly to those who may read the page itself, a restricted page answering like
 * one that does not exist.
 *
 * Also here, because they rest on the same rows: a section of a source whose title has "/" in
 * it is named by its own name everywhere (never cut out of the full title), what a search may
 * say about a source that could not be read, and what of a query may be stored.
 *
 * Against a database of its own (helpers/testdb.ts), skipped when no server answers. The search
 * engine is a listener that keeps what it is sent, so the names the indexer writes can be read.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

// Setting up a database of its own takes a while where the database server is far away.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const SHELL =
  '<!doctype html><html lang="en"><head><title>KiWi</title></head><body><div id="root"></div></body></html>';
/** Every line sent to /_bulk, parsed. */
const bulk: Array<Record<string, unknown>> = [];
const engine = createServer((req, res) => {
  let raw = '';
  req.on('data', (c: Buffer) => (raw += c.toString('utf8')));
  req.on('end', () => {
    const send = (body: unknown) =>
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.method === 'HEAD') return void res.writeHead(200).end();
    // The app's page, into which the server writes a page for search engines.
    if (req.url === '/shell.html') return void res.writeHead(200, { 'content-type': 'text/html' }).end(SHELL);
    if ((req.url ?? '').startsWith('/_bulk')) {
      for (const line of raw.split('\n').filter(Boolean)) bulk.push(JSON.parse(line) as Record<string, unknown>);
      return send({ errors: false, items: [] });
    }
    if ((req.url ?? '').includes('/_delete_by_query')) return send({ deleted: 0 });
    if ((req.url ?? '').includes('/_search')) return send({ hits: { hits: [] } });
    send({});
  });
});
await new Promise<void>((done) => engine.listen(0, '127.0.0.1', done));

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-page-record-'));
for (const name of Object.keys(process.env))
  if (
    /^(LLM_|EMBEDDING_|RERANK_|VISION_|OIDC_|EXPORT_|WATCH_DIR$|SOFFICE_PATH$|KIWI_SERVICE_TOKEN$|PUBLIC_URL$)/.test(
      name,
    )
  )
    delete process.env[name];
const BASE = 'https://wiki.test';
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: `http://127.0.0.1:${(engine.address() as AddressInfo).port}`,
  INDEX_PREFIX: `kiwi_test_${randomBytes(4).toString('hex')}`,
  LLM_BASE_URL: 'http://127.0.0.1:1',
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: '',
  GUEST_ACCESS: 'on',
  PUBLIC_URL: BASE,
  WEB_SHELL_URL: `http://127.0.0.1:${(engine.address() as AddressInfo).port}/shell.html`,
  SEO_INDEXING: 'auto',
  LOG_LEVEL: 'error',
});

/**
 * Properties schema.org defines for the types the pages write (schema.org/Thing, CreativeWork,
 * Article, DigitalDocument, WebSite, BreadcrumbList, ListItem, Organization, ImageObject), as listed there.
 * Structured data with a property its type does not have is ignored by engines at best.
 */
const THING = [
  '@context',
  '@type',
  'name',
  'url',
  'description',
  'identifier',
  'image',
  'sameAs',
  'mainEntityOfPage',
  'potentialAction',
];
const CREATIVE_WORK = [
  ...THING,
  'headline',
  'author',
  'publisher',
  'datePublished',
  'dateModified',
  'dateCreated',
  'inLanguage',
  'isPartOf',
  'isBasedOn',
  'about',
  'keywords',
  'citation',
  'text',
  'version',
];
const SCHEMA: Record<string, string[]> = {
  Article: [...CREATIVE_WORK, 'articleBody', 'articleSection', 'wordCount'],
  DigitalDocument: [...CREATIVE_WORK, 'hasDigitalDocumentPermission'],
  WebSite: CREATIVE_WORK,
  BreadcrumbList: [...THING, 'itemListElement', 'numberOfItems', 'itemListOrder'],
  ListItem: [...THING, 'position', 'item', 'nextItem', 'previousItem'],
  Organization: [...THING, 'legalName', 'address', 'email', 'logo'],
  ImageObject: [...CREATIVE_WORK, 'contentUrl', 'width', 'height', 'caption', 'encodingFormat'],
};
/** Every object in a JSON-LD tree, with its type checked against the list above. */
function unknownProperties(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) for (const n of node) unknownProperties(n, out);
  else if (node && typeof node === 'object') {
    const o = node as Record<string, unknown>;
    const type = o['@type'] as string | undefined;
    if (type) {
      if (!SCHEMA[type]) out.push(`${type} (type)`);
      else for (const k of Object.keys(o)) if (!SCHEMA[type]!.includes(k)) out.push(`${type}.${k}`);
    }
    for (const v of Object.values(o)) unknownProperties(v, out);
  }
  return out;
}
const jsonLdOf = (html: string) =>
  [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(
    (m) => JSON.parse(m[1]!) as Record<string, unknown>,
  );

const OPEN_TITLE = 'Security inspection rules';
const CLOSED_TITLE = 'Bluefin personnel guideline';
const CLOSED_WORD = 'Bluefin';
/** A source title with "/" in it, as report titles and dates often have. */
const SLASH_TITLE = 'Quillon Mobility (900120/KS)';
const SECTION = 'Docking outlook';
const PENDING_TITLE = 'Report deadlines';

describe.skipIf(!db)('a page as data', () => {
  let sql: typeof import('../src/db.ts').sql;
  let acl: typeof import('../src/auth/acl.ts');
  let rec: typeof import('../src/api/page-record.ts');
  let app: typeof import('../src/api/app.ts').app;
  let member = '';
  let outsider = '';
  let memberToken = '';
  let outsiderToken = '';
  let openCollection = '';

  const guest = () => acl.guestViewer();
  const as = (token: string): Record<string, string> => (token ? { authorization: `Bearer ${token}` } : {});
  const get = (path: string, headers: Record<string, string> = {}) => app.request(path, { headers });

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    openCollection = (await (await import('../src/seed.ts')).seed()).collectionId;
    acl = await import('../src/auth/acl.ts');
    rec = await import('../src/api/page-record.ts');
    ({ app } = await import('../src/api/app.ts'));
    const { normName } = await import('../src/util/text.ts');
    const { createUser, login } = await import('../src/auth/session.ts');

    member = await createUser({ login: 'member', name: 'Member', password: 'member-password-1' });
    outsider = await createUser({ login: 'outsider', name: 'Outsider', password: 'outsider-password-1' });
    memberToken = (await login('member', 'member-password-1'))!.token;
    outsiderToken = (await login('outsider', 'outsider-password-1'))!.token;
    await sql`insert into groups (id, key, name) values ('grp_hr', 'hr', 'HR')`;
    await sql`insert into group_members (group_id, user_id) values ('grp_hr', ${member})`;
    const hr = await acl.ensureAudience(['group:grp_hr'], 'HR');
    const all = acl.ALL_AUDIENCE_ID;
    await sql`insert into collections (id, name, description, audience_id, level) values ('col_closed', 'Personnel files', '', ${hr}, 0)`;

    const version = async (
      id: string,
      document: string | null,
      collection: string,
      seq: number,
      status = 'linked',
      filename = `${id}.txt`,
    ) => {
      const sha = createHash('sha256').update(id).digest('hex');
      // The date of issue, where the reading of a file leaves it: in the edition's header and its column alike.
      const issued = `2026-0${seq + 2}-01`;
      await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq, issued_date, meta)
                values (${id}, ${document}, ${collection}, ${filename}, 'txt', 10, ${sha}, ${`k/${sha}`}, ${status}, ${seq}, ${issued}, ${sql.json({ header: { issued_date: issued } })})`;
    };
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id, level, current_version_id)
              values ('doc_open', ${openCollection}, ${OPEN_TITLE}, ${normName(OPEN_TITLE)}, ${all}, 0, 'ver_open2'),
                     ('doc_closed', 'col_closed', ${CLOSED_TITLE}, ${normName(CLOSED_TITLE)}, ${hr}, 0, 'ver_closed1'),
                     ('doc_slash', ${openCollection}, ${SLASH_TITLE}, ${normName(SLASH_TITLE)}, ${all}, 0, 'ver_slash1')`;
    await version('ver_open1', 'doc_open', openCollection, 1);
    await version('ver_open2', 'doc_open', openCollection, 2);
    await version('ver_closed1', 'doc_closed', 'col_closed', 1);
    await version('ver_slash1', 'doc_slash', openCollection, 1);
    // Files taken in and not read: one open, one in the restricted collection.
    await version('ver_failed_open', null, openCollection, 1, 'failed', 'Budget plan 2027.pdf');
    await version('ver_failed_closed', null, 'col_closed', 1, 'failed', `${CLOSED_WORD} duty roster.hwp`);

    const segment = (id: string, doc: string, label: string, body: string, created: string) =>
      sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${id}, ${doc}, ${id}, 'article', ${label}, ${body}, 10, ${created})`;
    await segment('seg_o1', 'doc_open', 'Article 1', 'Inspections take place every month.', 'ver_open1');
    await segment('seg_o2', 'doc_open', 'Article 2', 'Reports are due within 5 days.', 'ver_open1');
    await segment('seg_o3', 'doc_open', 'Article 3', 'Night patrols are recorded.', 'ver_open2');
    await segment('seg_c1', 'doc_closed', 'Article 1', `${CLOSED_WORD} records are kept locked.`, 'ver_closed1');
    await segment('seg_s1', 'doc_slash', 'Docking', 'Docking demand recovers in the second half.', 'ver_slash1');
    await sql`insert into version_segments (version_id, ordinal, segment_id, key, label, change, page_start) values
      ('ver_open1', 1, 'seg_o1', 'a1', 'Article 1', 'added', 1), ('ver_open1', 2, 'seg_o2', 'a2', 'Article 2', 'added', 2),
      ('ver_open2', 1, 'seg_o1', 'a1', 'Article 1', 'same', 1), ('ver_open2', 2, 'seg_o3', 'a3', 'Article 3', 'added', 3),
      ('ver_closed1', 1, 'seg_c1', 'a1', 'Article 1', 'added', 1), ('ver_slash1', 1, 'seg_s1', 's1', 'Docking', 'added', 4)`;

    const page = async (p: {
      id: string;
      topic: string;
      kind: string;
      document: string | null;
      name: string;
      title?: string;
      audiences: string[];
      docs: string[];
      summary: string;
      body: string;
    }) => {
      const title = p.title ?? p.name;
      await sql`insert into topics (id, kind, document_id, name, name_norm, dirty) values (${p.topic}, ${p.kind}, ${p.document}, ${p.name}, ${normName(p.name)}, false) on conflict (id) do nothing`;
      await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary, status)
                values (${p.id}, ${p.topic}, ${p.audiences.join('+')}, ${p.audiences}, 0, ${title}, ${normName(title)}, ${p.summary}, 'published')`;
      await sql`insert into revisions (id, article_id, seq, title, summary, body, meta, evidence_segment_ids, evidence_document_ids, required_audiences, level, input_hash, change_kind, author)
                values (${`rev_${p.id}`}, ${p.id}, 1, ${title}, ${p.summary}, ${p.body}, '{}', '{}', ${p.docs}, ${p.audiences}, 0, 'x', 'create', 'agent:writer')`;
      await sql`update articles set current_revision_id = ${`rev_${p.id}`} where id = ${p.id}`;
      await sql`insert into article_names (article_id, name, norm, kind) values (${p.id}, ${title}, ${normName(title)}, 'title')`;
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
        '- Inspections take place every month. [@seg_o1]',
        '- Night patrols are recorded. [@seg_o3]',
        '',
        '{{원문:seg_o2}}',
      ].join('\n'),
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
      name: 'Security officer',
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
      id: 'art_slash',
      topic: 'top_slash',
      kind: 'section',
      document: 'doc_slash',
      name: SECTION,
      title: `${SLASH_TITLE}/${SECTION}`,
      audiences: [all],
      docs: ['doc_slash'],
      summary: 'Where memory prices go. [@seg_s1]',
      body: '- Docking demand recovers in the second half. [@seg_s1]',
    });
    // Readable, but with its checks still open: not offered to search engines or language models yet.
    await page({
      id: 'art_pending',
      topic: 'top_pending',
      kind: 'doc',
      document: 'doc_open',
      name: PENDING_TITLE,
      audiences: [all],
      docs: ['doc_open'],
      summary: 'When reports fall due. [@seg_o2]',
      body: '- Reports are due within 5 days. [@seg_o2]',
    });
    await sql`update articles set status = 'needs_review' where id = 'art_pending'`;
  }, 120_000);

  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
    await new Promise<void>((done) => engine.close(() => done()));
  });

  it('carries what a page is, as of when, and where every statement stands', async () => {
    const p = (await rec.pageRecord(await guest(), 'art_open', BASE))!;
    expect(p).toMatchObject({
      id: 'art_open',
      ref: 'article:art_open',
      url: `${BASE}/a/art_open-Security-inspection-rules`,
      title: OPEN_TITLE,
      kind: 'doc',
      as_of: '2026-04-01',
      revision: { seq: 1, change_kind: 'create' },
    });
    expect(p.modified).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(p.citations.map((c) => c.id).sort()).toEqual(['seg_o1', 'seg_o2', 'seg_o3']);
    for (const c of p.citations) {
      expect(c).toMatchObject({ document_id: 'doc_open', document_title: OPEN_TITLE });
      expect(c.url.startsWith(`${BASE}/d/doc_open`)).toBe(true);
      expect(c.url.endsWith(`#${c.id}`)).toBe(true);
    }
    // A passage the current edition dropped is placed in the edition that had it.
    expect(p.citations.find((c) => c.id === 'seg_o2')).toMatchObject({ version_id: 'ver_open1', page: 2 });
    expect(p.citations.find((c) => c.id === 'seg_o2')!.url).toContain('?version=ver_open1');
    expect(p.citations.find((c) => c.id === 'seg_o3')).toMatchObject({ version_id: 'ver_open2', page: 3 });
    expect(p.sources).toEqual([
      expect.objectContaining({ document_id: 'doc_open', version_id: 'ver_open2', issued: '2026-04-01' }),
    ]);
    // The body cites by footnote, and every footnote it uses is defined.
    const md = rec.pageMarkdown(p);
    for (const id of ['seg_o1', 'seg_o3']) {
      expect(md).toContain(`[^${id}]`);
      expect(md).toMatch(
        new RegExp(
          `^\\[\\^${id}\\]: \\[${OPEN_TITLE} · Article \\d · p\\. \\d\\]\\(${BASE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/d/doc_open`,
          'm',
        ),
      );
    }
    expect(md.startsWith('---\nid: "art_open"\n')).toBe(true);
    expect(md).toContain('as_of: "2026-04-01"');
  });

  it('gives a restricted page only to those who may read it, and names nothing of it to others', async () => {
    expect(await rec.pageRecord(await guest(), 'art_closed', BASE)).toBeUndefined();
    expect(await rec.pageRecord((await acl.loadViewer(outsider))!, 'art_closed', BASE)).toBeUndefined();
    expect((await rec.pageRecord((await acl.loadViewer(member))!, 'art_closed', BASE))?.title).toBe(CLOSED_TITLE);
    // A page a reader may read cites, for them, only the passages they may read.
    const open = (await rec.pageRecord(await guest(), 'art_concept_open', BASE))!;
    expect(JSON.stringify(open)).not.toContain(CLOSED_WORD);
  });

  it('names a section by its own name when the source title has "/" in it', async () => {
    const p = (await rec.pageRecord(await guest(), 'art_slash', BASE))!;
    expect(p.title).toBe(SECTION);
    expect(p.part_of).toEqual({ document_id: 'doc_slash', title: SLASH_TITLE, url: `${BASE}/d/doc_slash` });
    const md = rec.pageMarkdown(p);
    expect(md).toContain(`\n# ${SECTION}\n`);
    expect(md).toContain(`  title: ${JSON.stringify(SLASH_TITLE)}`);
    expect(md).not.toContain('KS)/');
  });

  it('indexes a section by its own name, with its source beside it', async () => {
    const { indexArticle } = await import('../src/search/indexer.ts');
    bulk.length = 0;
    await indexArticle('art_slash', { refresh: false });
    const names = bulk.filter((l) => typeof l.display === 'string') as Array<{
      text: string;
      display: string;
      context?: string;
      kind: string;
    }>;
    const title = names.find((n) => n.kind === 'title')!;
    expect(title.display).toBe(SECTION);
    expect(title.context).toBe(SLASH_TITLE);
    // The full title stays a name it is found by.
    expect(title.text).toBe(`${SLASH_TITLE}/${SECTION}`);
    expect(names.every((n) => !n.display.startsWith('KS)'))).toBe(true);
  });

  it('indexes a concept a section covers as what it covers, not as a name of it', async () => {
    const { indexArticle } = await import('../src/search/indexer.ts');
    const { normName } = await import('../src/util/text.ts');
    await sql`insert into article_names (article_id, name, norm, kind) values
      ('art_slash', 'Joint Chiefs Chairman', ${normName('Joint Chiefs Chairman')}, 'concept'),
      ('art_slash', 'Sizing table', ${normName('Sizing table')}, 'alias')`;
    try {
      bulk.length = 0;
      await indexArticle('art_slash', { refresh: false });
      const page = bulk.find((l) => l.article_id === 'art_slash' && 'title_exact' in l) as {
        aliases: string[];
        aliases_exact: string[];
        covers?: string[];
      };
      expect(page.aliases).toEqual(['Sizing table']);
      expect(page.aliases_exact).toEqual([normName('Sizing table')]);
      expect(page.covers).toEqual(['Joint Chiefs Chairman']);
      // Nor is it offered as a way to the section while the reader types.
      const offered = bulk.filter((l) => typeof l.display === 'string').map((l) => l.display);
      expect(offered).toContain('Sizing table');
      expect(offered).not.toContain('Joint Chiefs Chairman');
    } finally {
      await sql`delete from article_names where article_id = 'art_slash' and kind in ('concept', 'alias')`;
    }
  });

  describe('at its own addresses', () => {
    it('answers Markdown at /a/<id>.md for a guest, with its canonical page named', async () => {
      const res = await get('/a/art_open.md');
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
      expect(res.headers.get('link')).toBe(`<${BASE}/a/art_open-Security-inspection-rules>; rel="canonical"`);
      expect(res.headers.get('cache-control')).toBe('no-cache');
      const body = await res.text();
      expect(body).toContain('[^seg_o1]: ');
      // The same answer, asked again with its tag, is not sent again.
      expect((await get('/a/art_open.md', { 'if-none-match': res.headers.get('etag')! })).status).toBe(304);
    });

    it('answers a restricted page exactly like one that does not exist', async () => {
      const closed = await get('/a/art_closed.md');
      const none = await get('/a/art_nothing.md');
      expect(closed.status).toBe(404);
      expect(none.status).toBe(404);
      expect(await closed.text()).toBe(await none.text());
      expect((await get('/a/art_closed.md', as(outsiderToken))).status).toBe(404);
      expect((await get('/a/art_closed.json', as(outsiderToken))).status).toBe(404);
      const forMember = await get('/a/art_closed.md', as(memberToken));
      expect(forMember.status).toBe(200);
      expect(forMember.headers.get('cache-control')).toBe('private, no-cache');
    });

    it('sends a reader on to the fullest version they may read', async () => {
      expect((await get('/a/art_concept_full.md', as(outsiderToken))).status).toBe(404);
      const res = await get('/a/art_concept_open.md', as(memberToken));
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('/a/art_concept_full.md');
    });

    it('takes a name, a titled address, a JSON address and an Accept header', async () => {
      const named = await get(`/w/${encodeURIComponent(OPEN_TITLE)}.md`);
      expect(named.status).toBe(302);
      expect(named.headers.get('location')).toBe('/a/art_open.md');
      const titled = await get('/a/art_open-Security-inspection-rules.md');
      expect(titled.status).toBe(301);
      expect(titled.headers.get('location')).toBe('/a/art_open.md');
      const json = (await (await get('/a/art_open.json')).json()) as Record<string, unknown>;
      expect(Object.keys(json)).toEqual(
        expect.arrayContaining(['id', 'url', 'title', 'as_of', 'modified', 'revision', 'citations', 'sources', 'body']),
      );
      const negotiated = await get('/a/art_open-Security-inspection-rules', { accept: 'text/markdown' });
      expect(negotiated.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
      // The answer differs by what is asked for (and, compressed, by how): Accept is among what it varies by.
      expect(negotiated.headers.get('vary')?.split(/,\s*/)).toContain('Accept');
      // A browser's Accept gets the page.
      const html = await get('/a/art_open-Security-inspection-rules', {
        accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
      });
      expect(html.headers.get('content-type') ?? '').not.toContain('markdown');
    });
  });

  describe('for connected AI', () => {
    const rpc = async (token: string, name: string, args: Record<string, unknown>) => {
      const res = await app.request('/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...as(token) },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      });
      const body = (await res.json()) as { result?: { content: Array<{ text: string }>; isError?: boolean } };
      return body.result!;
    };

    it('opens a page, asked for as JSON, as the same object as its JSON address', async () => {
      const opened = await rpc(memberToken, 'open', { ref: 'article:art_open', format: 'json' });
      expect(opened.isError).toBe(false);
      const record = JSON.parse(opened.content[0]!.text) as Record<string, unknown>;
      const json = (await (await get('/a/art_open.json', as(memberToken))).json()) as Record<string, unknown>;
      expect(record).toEqual(json);
      expect(Object.keys(record)).toEqual(
        expect.arrayContaining(['id', 'url', 'as_of', 'modified', 'revision', 'citations', 'sources']),
      );
    });

    it('opens a page as text a model reads: what it is, its sources numbered, each statement followed by its source', async () => {
      const opened = await rpc(memberToken, 'open', { ref: 'article:art_open' });
      expect(opened.isError).toBe(false);
      const text = opened.content[0]!.text;
      expect(text.split('\n')[0]).toMatch(
        new RegExp(
          `^${OPEN_TITLE} — the overview page of one source · as of 2026-04-01 · changed \\d{4}-\\d{2}-\\d{2} · ref article:art_open · ${BASE}/a/art_open-Security-inspection-rules$`,
        ),
      );
      expect(text).toMatch(/Sources, as the numbers in the text name them:\n\[S1\] [^\n]+ · \S+\/d\/doc_open/);
      expect(text).toContain('Inspections take place every month. [S1]');
      expect(text).not.toContain('[^seg_');
    });

    it('opens a section of a source by its own name, and a restricted page not at all', async () => {
      const section = JSON.parse(
        (await rpc(outsiderToken, 'open', { ref: 'article:art_slash', format: 'json' })).content[0]!.text,
      ) as { title: string; part_of: { title: string } };
      expect(section.title).toBe(SECTION);
      expect(section.part_of.title).toBe(SLASH_TITLE);
      expect(
        (await rpc(outsiderToken, 'open', { ref: 'article:art_slash' })).content[0]!.text.startsWith(
          `${SLASH_TITLE} / ${SECTION} — a topic page of one source`,
        ),
      ).toBe(true);
      for (const format of ['text', 'json']) {
        const closed = await rpc(outsiderToken, 'open', { ref: 'article:art_closed', format });
        expect(closed.isError).toBe(true);
        expect(closed.content[0]!.text).not.toContain(CLOSED_WORD);
      }
    });
  });

  it('names who corrected a field of a source to those who sign in, and tells a guest only that a person did and when', async () => {
    const CORRECTOR = 'Corrector Kim';
    await sql`update users set name = ${CORRECTOR} where id = ${member}`;
    await sql`insert into document_overrides (document_id, field, value, set_by, note) values ('doc_open', 'subject', ${sql.json('Every office')}, ${member}, 'as the cover says')`;
    try {
      const forGuest = (await rec.pageRecord(await guest(), 'art_open', BASE))!;
      expect(forGuest.sources[0]!.corrected).toEqual([{ field: 'subject', by: null, at: expect.any(String) }]);
      const forMember = (await rec.pageRecord((await acl.loadViewer(member))!, 'art_open', BASE))!;
      expect(forMember.sources[0]!.corrected).toEqual([{ field: 'subject', by: CORRECTOR, at: expect.any(String) }]);
      // The same at the page's own addresses (MCP open is the JSON one) and on the source's page.
      for (const path of ['/a/art_open.md', '/a/art_open.json', '/api/documents/doc_open']) {
        const text = await (await get(path)).text();
        expect(text).toContain('subject');
        expect(text).not.toContain(CORRECTOR);
        expect(text).not.toContain(member);
        expect(await (await get(path, as(memberToken))).text()).toContain(CORRECTOR);
      }
      const subject = (
        (await (await get('/api/documents/doc_open')).json()) as { identity: { subject: Record<string, unknown> } }
      ).identity.subject;
      expect(subject).toMatchObject({
        value: 'Every office',
        by: 'person',
        set_by: null,
        set_by_name: null,
        note: 'as the cover says',
      });
    } finally {
      await sql`delete from document_overrides where document_id = 'doc_open'`;
      await sql`update users set name = 'Member' where id = ${member}`;
    }
  });

  describe('when a search finds nothing', () => {
    it('says a matching source could not be read, only to readers who may read it', async () => {
      const { unreadSources } = await import('../src/search/situation.ts');
      expect(await unreadSources(await guest(), 'budget plan')).toEqual({
        kind: 'unread',
        state: 'failed',
        sources: ['Budget plan 2027.pdf'],
      });
      expect(await unreadSources(await guest(), `${CLOSED_WORD} duty`)).toBeUndefined();
      expect(await unreadSources((await acl.loadViewer(outsider))!, `${CLOSED_WORD} duty`)).toBeUndefined();
      expect((await unreadSources((await acl.loadViewer(member))!, `${CLOSED_WORD} duty`))?.sources).toEqual([
        `${CLOSED_WORD} duty roster.hwp`,
      ]);
    });

    it('offers an issuer to narrow by only to a reader who may read a source it issued', async () => {
      const { searchChoices } = await import('../src/search/choices.ts');
      await sql`update documents set issuer = case id when 'doc_open' then ' Security office ' when 'doc_closed' then ${`${CLOSED_WORD} HR division`} end where id in ('doc_open', 'doc_closed')`;
      // Choices are kept a minute per set of read rights: one reader that has asked for none yet.
      expect((await searchChoices((await acl.loadViewer(outsider))!)).issuers).toEqual(['Security office']);
      expect((await searchChoices((await acl.loadViewer(member))!)).issuers).toEqual([
        `${CLOSED_WORD} HR division`,
        'Security office',
      ]);
    });

    it('records a request for a page once a day per reader, and refuses a guest', async () => {
      const { requestPage } = await import('../src/search/query-log.ts');
      expect(await requestPage(member, 'night patrol rota')).toBe('recorded');
      expect(await requestPage(member, 'Night  patrol rota')).toBe('recorded');
      const [n] = await sql<
        { n: number }[]
      >`select count(*)::int as n from search_log where via = 'request' and user_id = ${member}`;
      expect(n!.n).toBe(1);
      expect(await requestPage(member, 'call 010-1234-5678')).toBe('withheld');
      const res = await app.request('/api/search/request', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ q: 'night patrol rota' }),
      });
      expect(res.status).toBe(401);
    });
  });
  describe('on the public web', () => {
    it('dates every sitemap file and every entry, and lists nothing a guest may not read', async () => {
      const index = await (await get('/sitemap.xml')).text();
      const files = [...index.matchAll(/<sitemap><loc>([^<]+)<\/loc>(<lastmod>[^<]+<\/lastmod>)?<\/sitemap>/g)];
      expect(files.length).toBeGreaterThanOrEqual(2);
      expect(files.every((f) => !!f[2])).toBe(true);
      const site = await (await get('/sitemaps/site.xml')).text();
      expect(site).toMatch(new RegExp(`<loc>${BASE}/</loc><lastmod>`));
      // The drive is the administrators': never offered to an engine. The blog and the community are.
      expect(site).not.toContain(`<loc>${BASE}/docs</loc>`);
      expect(site).toContain(`<loc>${BASE}/blog</loc>`);
      expect(site).toContain(`<loc>${BASE}/community</loc>`);
      expect(site).not.toContain('doc_closed');
      const pagesFile = files.find((f) => f[1]!.includes('/sitemaps/articles-'))![1]!.slice(BASE.length);
      const list = await (await get(pagesFile)).text();
      expect(list).toContain('/a/art_open-Security-inspection-rules</loc><lastmod>');
      expect(list).toContain('/a/art_slash-');
      expect(list).not.toContain('art_closed');
      expect(list).not.toContain('art_concept_full');
      expect(list).not.toContain(CLOSED_WORD);
      expect(list).not.toContain('art_pending');
      // The latest page's change dates the file it is in.
      const [latest] = await sql<
        { at: Date }[]
      >`select max(updated_at) as at from articles where id <> all(${['art_closed', 'art_concept_full', 'art_pending']})`;
      expect(files.find((f) => f[1]!.includes('/sitemaps/articles-'))![2]).toBe(
        `<lastmod>${latest!.at.toISOString()}</lastmod>`,
      );
    });

    it('writes a page with its other forms, valid structured data and no language alternates', async () => {
      const res = await get('/a/art_open-Security-inspection-rules', { accept: 'text/html' });
      expect(res.status).toBe(200);
      expect(res.headers.get('vary')?.split(/,\s*/)).toContain('Accept');
      const html = await res.text();
      expect(html).toContain(`<link rel="canonical" href="${BASE}/a/art_open-Security-inspection-rules" />`);
      expect(html).toContain(`<link rel="alternate" type="text/markdown" href="${BASE}/a/art_open.md" />`);
      expect(html).toContain('<meta property="article:published_time"');
      // One language, so no hreflang: there is no translation to point to.
      expect(html).not.toContain('hreflang');
      const data = jsonLdOf(html);
      expect(unknownProperties(data)).toEqual([]);
      const article = data.find((d) => d['@type'] === 'Article')!;
      expect(article).toMatchObject({
        headline: OPEN_TITLE,
        mainEntityOfPage: `${BASE}/a/art_open-Security-inspection-rules`,
        isBasedOn: [{ '@type': 'DigitalDocument', name: OPEN_TITLE, url: `${BASE}/d/doc_open` }],
      });
      expect(data.some((d) => d['@type'] === 'BreadcrumbList')).toBe(true);
      // A section is headed by its own name, and the source with "/" in its title is its parent.
      const section = await (
        await get(`/a/art_slash-${'Quillon-Mobility-900120-KS-Docking-outlook'}`, { accept: 'text/html' })
      ).text();
      const sectionData = jsonLdOf(section);
      expect(unknownProperties(sectionData)).toEqual([]);
      expect(sectionData.find((d) => d['@type'] === 'Article')).toMatchObject({ headline: SECTION });
    });

    it('describes a source as a document with the date it gives, and not one a guest may not read', async () => {
      const html = await (await get('/d/doc_open', { accept: 'text/html' })).text();
      const data = jsonLdOf(html);
      expect(unknownProperties(data)).toEqual([]);
      expect(data.find((d) => d['@type'] === 'DigitalDocument')).toMatchObject({
        name: OPEN_TITLE,
        url: `${BASE}/d/doc_open`,
        datePublished: '2026-04-01',
      });
      const closed = await get('/d/doc_closed', { accept: 'text/html' });
      expect(closed.status).toBe(404);
      expect(await closed.text()).not.toContain(CLOSED_WORD);
    });

    it('gives llms.txt as a guest sees the wiki, and claims nothing for it', async () => {
      const res = await get('/llms.txt');
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
      const text = await res.text();
      expect(text.startsWith('# KiWi\n')).toBe(true);
      expect(text).toContain(`${BASE}/a/<id>.md`);
      expect(text).toContain(`(${BASE}/a/art_open.md)`);
      expect(text).toContain(`(${BASE}/a/art_concept_open.md)`);
      expect(text).not.toContain('art_closed');
      expect(text).not.toContain('art_concept_full');
      expect(text).not.toContain('art_pending');
      expect(text).not.toContain(CLOSED_WORD);
      expect(text).not.toMatch(/guarantee|ensure|보장/i);
    });

    it('lets a guest read a page whose checks are open, but asks search engines not to index it yet', async () => {
      const res = await get('/a/art_pending-Report-deadlines', { accept: 'text/html' });
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain(PENDING_TITLE);
      expect(html).toMatch(/<meta name="robots" content="noindex/);
      const open = await (await get('/a/art_open-Security-inspection-rules', { accept: 'text/html' })).text();
      expect(open).not.toMatch(/<meta name="robots" content="noindex/);
    });
  });
});

describe('a citation in words', () => {
  it('gives the page only where the label does not already say where the passage is', async () => {
    const { passageName } = await import('../src/api/page-record.ts');
    expect(passageName({ document_title: '보고서', label: '투자의견 (3–5쪽)', page: 3 })).toBe(
      '보고서 · 투자의견 (3–5쪽)',
    );
    expect(passageName({ document_title: 'Report', label: 'Outlook (pp. 3–4)', page: 3 })).toBe(
      'Report · Outlook (pp. 3–4)',
    );
    expect(passageName({ document_title: '발표 자료', label: '슬라이드 4', page: 4 })).toBe('발표 자료 · 슬라이드 4');
    expect(passageName({ document_title: '규정', label: '제20조(휴가)', page: 7 })).toBe('규정 · 제20조(휴가) · p. 7');
  });
});
