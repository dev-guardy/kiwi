/**
 * The drive against a database of its own, over HTTP where people use it: folders made, named and
 * moved; files handed in to a folder or as a directory; the agents filing what waits and drawing a
 * tree anew (with the model replaced by a stub that answers by title); what a person placed staying
 * where it is; a round taken back; and the trash, which takes out what was made from a source at
 * once and keeps the source to be taken back out. Every source here is made up.
 */
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

/** What the stub model was asked, and what it answers: by the words in each source's title. */
const model = vi.hoisted(() => ({ asked: [] as Array<{ purpose: string; user: string }> }));
vi.mock('../src/llm/client.ts', async (original) => {
  const real = await original<typeof import('../src/llm/client.ts')>();
  /** The numbered sources of a request, by their titles. */
  const numbered = (user: string) =>
    [...user.matchAll(/^N(\d+) "([^"]*)"/gm)].map((m) => ({ n: Number(m[1]), title: m[2]! }));
  const folderNumber = (user: string, name: string) => {
    const m = [...user.matchAll(/^\s*F(\d+) ([^—(\n]+)/gm)].find((x) => x[2]!.trim() === name);
    return m ? Number(m[1]) : null;
  };
  return {
    ...real,
    chatJson: vi.fn(async (o: { purpose: string; user: string }, schema: { parse: (x: unknown) => unknown }) => {
      model.asked.push({ purpose: o.purpose, user: o.user });
      const sources = numbered(o.user);
      if (o.purpose === 'drive.arrange') {
        // Two bodies with rules of the same kind: by body at the top. What applies to both stays above them.
        return schema.parse({
          keep: false,
          axes: 'By branch, the rules of each apart.',
          folders: [
            { key: 'n', parent: null, name: 'Northern branch', about: 'Rules of the northern branch.', was: null },
            { key: 's', parent: null, name: 'Southern branch', about: 'Rules of the southern branch.', was: null },
          ],
          files: sources.map((s) => ({
            file: s.n,
            folder: /North/.test(s.title) ? 'n' : /South/.test(s.title) ? 's' : null,
          })),
          reason: 'Rules of two branches, kept apart.',
        });
      }
      if (o.purpose === 'drive.file') {
        return schema.parse({
          files: sources.map((s) => ({
            file: s.n,
            folder: /North/.test(s.title) ? folderNumber(o.user, 'Northern branch') : null,
            new: /Audit/.test(s.title) ? { parent: null, name: 'Audits', about: 'Audit reports.' } : null,
            confidence: /Unclear/.test(s.title) ? 0.2 : 0.9,
            reason: `${s.title} goes there.`,
          })),
          strained: false,
          why: '',
        });
      }
      throw new Error(`unexpected call ${o.purpose}`);
    }),
  };
});

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-drive-'));
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|WATCH_DIR$|WEB_)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  LLM_BASE_URL: '',
  LLM_MODEL: '',
  VISION_MODEL: '',
  VISION_BASE_URL: '',
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: '',
  LOG_LEVEL: 'error',
});

const rule = (title: string, n: number) =>
  [
    title,
    '',
    `제1조(목적) 이 규정은 ${title}의 운영 절차 ${n}을 정한다.`,
    `제2조(주기) 담당자는 매월 ${n}회 점검한다.`,
  ].join('\n');

describe.skipIf(!db)('the drive', () => {
  let sql: typeof import('../src/db.ts').sql;
  let app: typeof import('../src/api/app.ts').app;
  let config: typeof import('../src/config.ts').config;
  let librarian: typeof import('../src/drive/librarian.ts');
  let admin = '';
  let col = '';

  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: {
        authorization: `Bearer ${admin}`,
        'accept-language': 'en',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    // biome-ignore lint/suspicious/noExplicitAny: answers of many shapes, checked by the expect calls
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };

  /** A file handed in the way the drive sends it, read and linked as the worker would: the source it became. */
  const hand = async (title: string, n: number, fields: Record<string, string> = {}) => {
    const form = new FormData();
    form.append('files', new File([rule(title, n)], `${title}.txt`, { type: 'text/plain' }));
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    const res = await app.request(`/api/collections/${col}/upload`, {
      method: 'POST',
      headers: { authorization: `Bearer ${admin}` },
      body: form,
    });
    const sent = (await res.json()) as { results: Array<{ ok: boolean; version_id: string }> };
    expect(sent.results[0]?.ok, title).toBe(true);
    const versionId = sent.results[0]!.version_id;
    await (await import('../src/ingest/parse-task.ts')).parseTask({ versionId }, { id: '1' });
    return ((await (await import('../src/ingest/link-task.ts')).linkTask({ versionId })) as { documentId: string })
      .documentId;
  };

  const where = async (id: string) =>
    (
      await sql<{ folder: string | null; filed_by: string }[]>`
        select f.name as folder, d.filed_by from documents d left join folders f on f.id = d.folder_id where d.id = ${id}`
    )[0];

  const round = () => librarian.fileTask({ collectionId: col }, { id: '7', key: col });

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    // An administrator held to the read rule as anyone else is (settings.ts, adminsRead).
    await (await import('../src/settings.ts')).setSetting('access.admins', 'own', null);
    col = (await (await import('../src/seed.ts')).seed()).collectionId;
    ({ app } = await import('../src/api/app.ts'));
    ({ config } = await import('../src/config.ts'));
    librarian = await import('../src/drive/librarian.ts');
    const { createUser, login } = await import('../src/auth/session.ts');
    await createUser({ login: 'keeper', name: 'Keeper', password: 'keeper-password-1', isAdmin: true });
    admin = (await login('keeper', 'keeper-password-1'))!.token;
    // Filing on its own: what arrives saying nothing new is weighed in weed-db.test.ts.
    await (await import('../src/settings.ts')).setSetting('drive.weeding', 'keep', null);
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('makes, names and moves folders, and refuses what would break the tree', async () => {
    const made = await call('POST', `/api/drive/${col}/folders`, { parent: null, name: '  Manuals  ' });
    expect(made.status).toBe(200);
    expect(made.body.folder).toMatchObject({ name: 'Manuals', made_by: 'person', parent_id: null });
    const manuals = made.body.folder.id as string;
    expect((await call('POST', `/api/drive/${col}/folders`, { parent: null, name: 'manuals' })).status).toBe(409);
    expect((await call('POST', `/api/drive/${col}/folders`, { parent: null, name: '\t' })).status).toBe(400);
    const inner = (await call('POST', `/api/drive/${col}/folders`, { parent: manuals, name: 'Old' })).body.folder
      .id as string;
    // Under itself: refused, and nothing moved.
    expect((await call('POST', `/api/drive/${col}/move`, { folders: [manuals], to: inner })).status).toBe(400);
    const renamed = await call('PATCH', `/api/drive/${col}/folders/${inner}`, {
      name: 'Archive',
      about: 'Superseded manuals.',
    });
    expect(renamed.body.folder).toMatchObject({ name: 'Archive', about: 'Superseded manuals.' });
    const tree = await call('GET', '/api/drive');
    const mine = tree.body.collections.find((c: { id: string }) => c.id === col);
    expect(mine.folders.map((f: { name: string; parent_id: string | null }) => [f.name, f.parent_id])).toEqual([
      ['Archive', manuals],
      ['Manuals', null],
    ]);
    expect(tree.body.can_change).toBe(true);
    // A folder of another collection, or none at all, is not a place to move to.
    expect((await call('POST', `/api/drive/${col}/move`, { folders: [inner], to: 'fld_nowhere' })).status).toBe(404);
  });

  it('puts what is handed in to a folder there, makes the folders of a directory, and leaves the rest to the agents', async () => {
    const [manuals] = await sql<{ id: string }[]>`select id from folders where name = 'Manuals'`;
    const placed = await hand('Field Manual Alpha', 1, { folder: manuals!.id });
    expect(await where(placed)).toEqual({ folder: 'Manuals', filed_by: 'person' });
    const deep = await hand('Field Manual Beta', 2, { folder: manuals!.id, path: 'Vehicles/Trucks' });
    expect(await where(deep)).toEqual({ folder: 'Trucks', filed_by: 'person' });
    const chain = await sql<{ name: string; parent: string | null; made_by: string }[]>`
      select f.name, p.name as parent, f.made_by from folders f left join folders p on p.id = f.parent_id
      where f.name in ('Vehicles', 'Trucks') order by f.name desc`;
    expect(chain).toEqual([
      { name: 'Vehicles', parent: 'Manuals', made_by: 'person' },
      { name: 'Trucks', parent: 'Vehicles', made_by: 'person' },
    ]);
    const loose = await hand('North Parking Rules', 3);
    expect(await where(loose)).toEqual({ folder: null, filed_by: 'none' });
    // Where it lies is said on its page.
    const page = await call('GET', `/api/documents/${deep}`);
    expect(page.body.folder_path.map((f: { name: string }) => f.name)).toEqual(['Manuals', 'Vehicles', 'Trucks']);
    expect(page.body.filed_by).toBe('person');
  });

  it("draws a tree from what waits when there is none of the agents' yet, and leaves a person's placements", async () => {
    for (const [i, t] of [
      'North Vehicle Rules',
      'North Duty Rules',
      'South Vehicle Rules',
      'South Duty Rules',
      'Shared Leave Rules',
    ].entries())
      await hand(t, 10 + i);
    // No model, no filing: they wait.
    expect(await round()).toEqual({ skipped: 'no model' });
    // The drive says that it is a model they wait for, and nothing is marked as under way.
    expect((await call('GET', '/api/drive')).body).toMatchObject({ filing: 'agent', filing_waits: 'model' });
    (config.llm as { model: string }).model = 'stub-librarian';
    try {
      const r = (await round()) as Record<string, unknown>;
      expect(r).toMatchObject({ arranged: true, filed: 6, folders: 2 });
      expect(model.asked.map((a) => a.purpose)).toEqual(['drive.arrange']);
      // A person's folders and sources are shown as fixed and were not touched.
      expect(model.asked[0]!.user).toMatch(/\[(fixed|고정)\]/);
      const placed = await sql<{ title: string; folder: string | null; filed_by: string }[]>`
        select d.title, f.name as folder, d.filed_by from documents d left join folders f on f.id = d.folder_id order by d.title`;
      expect(placed).toEqual([
        { title: 'Field Manual Alpha', folder: 'Manuals', filed_by: 'person' },
        { title: 'Field Manual Beta', folder: 'Trucks', filed_by: 'person' },
        { title: 'North Duty Rules', folder: 'Northern branch', filed_by: 'agent' },
        { title: 'North Parking Rules', folder: 'Northern branch', filed_by: 'agent' },
        { title: 'North Vehicle Rules', folder: 'Northern branch', filed_by: 'agent' },
        // Applies to both: above them, filed.
        { title: 'Shared Leave Rules', folder: null, filed_by: 'agent' },
        { title: 'South Duty Rules', folder: 'Southern branch', filed_by: 'agent' },
        { title: 'South Vehicle Rules', folder: 'Southern branch', filed_by: 'agent' },
      ]);
      const folders = await sql<{ name: string; made_by: string; about: string }[]>`
        select name, made_by, about from folders where made_by = 'agent' order by name`;
      expect(folders).toEqual([
        { name: 'Northern branch', made_by: 'agent', about: 'Rules of the northern branch.' },
        { name: 'Southern branch', made_by: 'agent', about: 'Rules of the southern branch.' },
      ]);

      // What arrives later is filed into the tree there is; a new folder for one source beside the folders there are;
      // and one the model doubts waits where a person sees it.
      model.asked = [];
      const later = await hand('North Fuel Rules', 30);
      const audit = await hand('Audit of Spending', 31);
      const unclear = await hand('Unclear Memo', 32);
      const r2 = (await round()) as Record<string, unknown>;
      expect(model.asked.map((a) => a.purpose)).toEqual(['drive.file']);
      expect(r2).toMatchObject({ arranged: false, filed: 3, folders: 1 });
      expect(await where(later)).toEqual({ folder: 'Northern branch', filed_by: 'agent' });
      expect(await where(audit)).toEqual({ folder: 'Audits', filed_by: 'agent' });
      expect(await where(unclear)).toEqual({ folder: null, filed_by: 'agent' });
      // Each filing says why, in the record people read.
      const activity = await call('GET', `/api/drive/${col}/activity`);
      const filed = activity.body.batches[0];
      expect(filed.actor.type).toBe('agent');
      expect(filed.items.find((x: { title: string }) => x.title === 'North Fuel Rules')).toMatchObject({
        kind: 'filed',
        to: { name: 'Northern branch' },
        reason: 'North Fuel Rules goes there.',
      });
      expect(filed.undoable).toBe(true);

      // Taken back: each source goes back where it was, as a person's decision the agents leave.
      const undone = await call('POST', `/api/drive/batches/${filed.id}/undo`);
      expect(undone.body).toMatchObject({ undone: 4, left: 0 });
      expect(await where(later)).toEqual({ folder: null, filed_by: 'person' });
      expect((await sql`select 1 from folders where name = 'Audits'`).length).toBe(0);
      model.asked = [];
      await round();
      expect(model.asked).toEqual([]);
    } finally {
      (config.llm as { model: string }).model = '';
    }
  });

  it('hands a folder back to the agents, and keeps one for a person', async () => {
    const [north] = await sql<{ id: string }[]>`select id from folders where name = 'Northern branch'`;
    expect(
      (await call('POST', `/api/drive/${col}/keep`, { folders: [north!.id], keeper: 'person' })).body.changed,
    ).toBe(1);
    expect((await sql`select made_by from folders where id = ${north!.id}`)[0]).toEqual({ made_by: 'person' });
    expect((await call('POST', `/api/drive/${col}/keep`, { folders: [north!.id], keeper: 'nobody' })).status).toBe(400);
  });

  it('puts a source in the trash with all that was made from it, keeps its file, and takes it back out', async () => {
    const id = await hand('Shredder Rules', 40, {
      folder: (await sql<{ id: string }[]>`select id from folders where name = 'Southern branch'`)[0]!.id,
    });
    const [file] = await sql<
      { storage_key: string }[]
    >`select storage_key from document_versions where document_id = ${id}`;
    const out = await call('DELETE', `/api/documents/${id}`);
    expect(out.status).toBe(200);
    expect(out.body.trash.days).toBe(30);
    expect((await sql`select 1 from documents where id = ${id}`).length).toBe(0);
    // The bytes stay while it is in the trash.
    await access(join(dataDir, file!.storage_key));
    const trash = await call('GET', `/api/drive/${col}/trash`);
    expect(trash.body.items).toHaveLength(1);
    expect(trash.body.items[0]).toMatchObject({ title: 'Shredder Rules', folder_path: ['Southern branch'], files: 1 });
    const tree = (await call('GET', '/api/drive')).body.collections.find((c: { id: string }) => c.id === col);
    expect(tree.trash).toBe(1);

    const back = await call('POST', `/api/drive/trash/${trash.body.items[0].id}/restore`);
    expect(back.body.restored).toMatchObject({ title: 'Shredder Rules', files: 1, lost: 0 });
    const [again] = await sql<{ id: string; folder: string; filed_by: string }[]>`
      select v.id, f.name as folder, v.filed_by from document_versions v join folders f on f.id = v.folder_id where v.document_id is null`;
    expect(again).toMatchObject({ folder: 'Southern branch', filed_by: 'person' });
    expect((await call('GET', `/api/drive/${col}/trash`)).body.items).toEqual([]);
  });

  it('puts a folder in the trash with everything in it, and drops the files for good when it is emptied', async () => {
    const [manuals] = await sql<{ id: string }[]>`select id from folders where name = 'Manuals'`;
    const inside = await sql<{ storage_key: string }[]>`
      select v.storage_key from document_versions v join documents d on d.id = v.document_id
      where d.title in ('Field Manual Alpha', 'Field Manual Beta')`;
    expect(inside).toHaveLength(2);
    const r = await call('POST', `/api/drive/${col}/trash`, { folders: [manuals!.id] });
    expect(r.body).toMatchObject({ trashed: 2, folders: 1 });
    expect((await sql`select 1 from folders where name in ('Manuals', 'Vehicles', 'Trucks', 'Archive')`).length).toBe(
      0,
    );
    const items = (await call('GET', `/api/drive/${col}/trash`)).body.items as Array<{
      id: string;
      folder_path: string[];
    }>;
    expect(items.map((t) => t.folder_path).sort()).toEqual([['Manuals'], ['Manuals', 'Vehicles', 'Trucks']]);
    for (const t of items) expect((await call('DELETE', `/api/drive/trash/${t.id}`)).body.purged).toBe(true);
    for (const f of inside) await expect(access(join(dataDir, f.storage_key))).rejects.toThrow();
    // Taking the folder's removal back makes its folders again.
    const [removal] = await sql<{ batch_id: string }[]>`
      select batch_id from drive_events where kind = 'folder_removed' and title = 'Manuals'`;
    expect((await call('POST', `/api/drive/batches/${removal!.batch_id}/undo`)).body.left).toBe(0);
    expect(
      (await sql`select name from folders where name in ('Manuals', 'Vehicles', 'Trucks', 'Archive') order by name`)
        .length,
    ).toBe(4);
  });
  it('moves a source to another collection, which gives it that collection’s readers, and leaves one already there', async () => {
    const [keeper] = await sql<{ id: string }[]>`select id from users where login = 'keeper'`;
    await sql`insert into groups (id, key, name) values ('grp_k', 'k', 'K')`;
    await sql`insert into group_members (group_id, user_id) values ('grp_k', ${keeper!.id})`;
    const aud = await (await import('../src/auth/acl.ts')).ensureAudience(['group:grp_k'], 'K');
    await sql`insert into collections (id, name, description, audience_id, level) values ('col_k', 'Kept apart', '', ${aud}, 0)`;
    // A new sign-in: who the administrator is now includes the group.
    admin = (await (await import('../src/auth/session.ts')).login('keeper', 'keeper-password-1'))!.token;
    const [doc] = await sql<{ id: string }[]>`select id from documents where title = 'North Fuel Rules'`;
    const r = await call('POST', '/api/drive/move-collection', { documents: [doc!.id], to: 'col_k', folder: null });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ moved: 1, skipped: [] });
    expect(
      await sql`select collection_id, audience_id, filed_by, folder_id from documents where id = ${doc!.id}`,
    ).toEqual([{ collection_id: 'col_k', audience_id: aud, filed_by: 'none', folder_id: null }]);
    expect(await sql`select distinct collection_id from document_versions where document_id = ${doc!.id}`).toEqual([
      { collection_id: 'col_k' },
    ]);
    // Said in both collections' records, to their own readers.
    expect(
      await sql`select collection_id, kind from drive_events where document_id = ${doc!.id} and kind in ('moved_out', 'moved_in') order by id`,
    ).toEqual([
      { collection_id: col, kind: 'moved_out' },
      { collection_id: 'col_k', kind: 'moved_in' },
    ]);
    // Moved again where it is: nothing to do.
    expect(
      (await call('POST', '/api/drive/move-collection', { documents: [doc!.id], to: 'col_k' })).body.skipped,
    ).toEqual([{ id: doc!.id, title: 'North Fuel Rules', why: 'same' }]);
    // Only an administrator moves sources between collections.
    const { createUser, login } = await import('../src/auth/session.ts');
    await createUser({ login: 'reader2', name: 'Reader', password: 'reader-password-2' });
    const reader = (await login('reader2', 'reader-password-2'))!.token;
    const refused = await app.request('/api/drive/move-collection', {
      method: 'POST',
      headers: { authorization: `Bearer ${reader}`, 'content-type': 'application/json' },
      body: JSON.stringify({ documents: [doc!.id], to: col }),
    });
    expect(refused.status).toBe(403);
  });
  it('marks what is dropped in a security folder with its groups: only their members find it, administrators included', async () => {
    const { createUser, login } = await import('../src/auth/session.ts');
    const made = await call('POST', '/api/admin/groups', { name: 'Air staff', color: 'blue' });
    expect(made.status).toBe(201);
    expect(made.body.group).toMatchObject({ name: 'Air staff', color: 'blue', member_count: 0 });
    const group = made.body.id as string;
    const inside = await createUser({ login: 'airman', name: 'Airman', password: 'airman-password-1' });
    await createUser({ login: 'outsider', name: 'Outsider', password: 'outsider-password-1' });
    await createUser({ login: 'auditor', name: 'Auditor', password: 'auditor-password-1', isAdmin: true });
    await call('POST', `/api/admin/groups/${group}/members`, { user_ids: [inside] });
    const as = async (who: string, path: string) => {
      const res = await app.request(path, {
        headers: {
          authorization: `Bearer ${(await login(who, `${who}-password-1`))!.token}`,
          'accept-language': 'en',
        },
      });
      // biome-ignore lint/suspicious/noExplicitAny: answers of many shapes, checked by the expect calls
      return { status: res.status, body: (await res.json()) as Record<string, any> };
    };

    const folder = await call('POST', `/api/drive/${col}/folders`, {
      parent: null,
      name: 'Air only',
      area: 'inbox',
      security: [group],
    });
    expect(folder.body.folder).toMatchObject({ area: 'inbox', security: [group], made_by: 'person' });
    const air = folder.body.folder.id as string;
    const doc = await hand('Flight Line Rules', 50, { folder: air });
    expect(await sql`select security, filed_by, folder_id from documents where id = ${doc}`).toEqual([
      { security: [group], filed_by: 'none', folder_id: air },
    ]);
    // Read by the group's members and by nobody else. An administrator outside the group is not told it is there.
    expect((await as('airman', `/api/documents/${doc}`)).status).toBe(200);
    expect((await as('outsider', `/api/documents/${doc}`)).status).toBe(404);
    expect((await call('GET', `/api/documents/${doc}`)).status).toBe(404);
    expect((await as('airman', '/api/drive')).status).toBe(403);
    const before = await call('GET', '/api/drive');
    // biome-ignore lint/suspicious/noExplicitAny: the drive's answer, checked by the expect calls
    const folderIn = (tree: Record<string, any>) =>
      tree.collections.find((c: { id: string }) => c.id === col).folders.find((f: { id: string }) => f.id === air);
    expect(folderIn(before.body)).toMatchObject({ area: 'inbox', security: [group], sources: 0 });
    expect(before.body.groups.find((g: { id: string }) => g.id === group)).toMatchObject({
      color: 'blue',
      members: 1,
      mine: false,
    });
    // Not theirs to move, mark or throw away either.
    expect((await call('POST', `/api/drive/${col}/move`, { documents: [doc], to: null })).status).toBe(404);
    expect((await call('POST', '/api/drive/security', { documents: [doc], security: [] })).status).toBe(404);
    expect((await call('POST', `/api/drive/${col}/trash`, { folders: [air] })).status).toBe(409);

    // An administrator who puts themselves in the group reads it; that is recorded as a change to their own rights.
    const keeper = (await sql<{ id: string }[]>`select id from users where login = 'keeper'`)[0]!.id;
    await call('POST', `/api/admin/groups/${group}/members`, { user_ids: [keeper] });
    expect(
      await sql`select action, own from access_changes where subject_id = ${group} and action = 'group.members_added' order by id`,
    ).toEqual([
      { action: 'group.members_added', own: false },
      { action: 'group.members_added', own: true },
    ]);
    expect((await call('GET', `/api/documents/${doc}`)).status).toBe(200);
    const after = await call('GET', '/api/drive');
    expect(folderIn(after.body)).toMatchObject({ sources: 1 });
    expect(after.body.groups.find((g: { id: string }) => g.id === group)).toMatchObject({ mine: true });

    // A folder the agents named after it is not shown to an administrator outside the group.
    const named = (
      await sql<{ id: string }[]>`
      insert into folders (id, collection_id, parent_id, name, name_norm, made_by) values ('fld_air_ops', ${col}, null, 'Flight line', 'flight line', 'agent') returning id`
    )[0]!.id;
    await sql`update documents set folder_id = ${named}, filed_by = 'agent' where id = ${doc}`;
    const seenBy = async (who: string) =>
      (await as(who, '/api/drive')).body.collections
        .find((c: { id: string }) => c.id === col)
        .folders.map((f: { id: string }) => f.id);
    expect(await seenBy('auditor')).not.toContain(named);
    expect(await seenBy('auditor')).toContain(air);
    expect(
      (await call('GET', '/api/drive')).body.collections.find((c: { id: string }) => c.id === col).folders,
    ).toEqual(expect.arrayContaining([expect.objectContaining({ id: named, sources: 1 })]));
    await call('POST', `/api/drive/${col}/move`, { documents: [doc], to: air });

    // Unmarked, it is read by its collection's readers again; recorded as a change of who reads the source.
    expect((await call('POST', '/api/drive/security', { documents: [doc], security: [] })).body.changed).toBe(1);
    expect((await as('outsider', `/api/documents/${doc}`)).status).toBe(200);
    expect(
      await sql`select action, before, after from access_changes where subject_type = 'document' and subject_id = ${doc} order by id`,
    ).toEqual([{ action: 'document.secured', before: { groups: ['Air staff'] }, after: { groups: [] } }]);
    // Marked again by moving it into the folder.
    await call('POST', `/api/drive/${col}/move`, { documents: [doc], to: air });
    expect(await sql`select security from documents where id = ${doc}`).toEqual([{ security: [group] }]);
    expect((await as('outsider', `/api/documents/${doc}`)).status).toBe(404);

    // Through the trash and back, it keeps its groups.
    const out = await call('DELETE', `/api/documents/${doc}`);
    expect(await sql`select security from trashed_sources where id = ${out.body.trash.id}`).toEqual([
      { security: [group] },
    ]);
    await call('POST', `/api/drive/trash/${out.body.trash.id}/restore`);
    expect(
      await sql`select security from document_versions where document_id is null and filename = 'Flight Line Rules.txt'`,
    ).toEqual([{ security: [group] }]);
    // A group a folder marks with is not removed from under it.
    expect((await call('DELETE', `/api/admin/groups/${group}`)).status).toBe(409);
  });
});
