/**
 * The directory and the calendar over HTTP, against a database of their own: what the sources say of who works where
 * and what is due, put together for each reader from the sources that reader may read. A phone list everybody reads, a
 * list only some read, and a chart that is worked from and not shown. The company and everybody in it are made up.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Duty, Said, Seat, UnitSaid } from '../src/people/said.ts';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-people-'));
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
  LOG_LEVEL: 'silent',
});

// Read once the settings above are in place: whatever is loaded before them goes by the ones of the machine.
const { plusDays } = await import('../src/people/due.ts');
const { blankSeat } = await import('../src/people/said.ts');
const { localDay } = await import('../src/util/day.ts');

const today = localDay();
const seat = (person: string | null, units: string[], more: Partial<Seat> = {}): Seat => ({
  ...blankSeat('s'),
  person,
  units,
  listed: true,
  ...more,
});
const call = (number: string) => ({ phones: [{ name: null, number }] });
const duty = (what: string, more: Partial<Duty>): Duty => ({
  ...{ segment_id: 's', who: null, what, when: null, due: [], deadline: false },
  ...{ time: null, place: null, to: null, form: null },
  ...more,
});
const unit = (name: string, under: string | null): UnitSaid => ({ segment_id: 's', name, under, short: [], was: [] });

describe.skipIf(!db)('the directory and the calendar', () => {
  let sql: typeof import('../src/db.ts').sql;
  let app: typeof import('../src/api/app.ts').app;
  const token: Record<string, string> = {};
  const id: Record<string, string> = {};
  let col = '';

  const ask = (who: string, path: string, init: RequestInit = {}) =>
    app.request(path, {
      ...init,
      headers: {
        ...(token[who] ? { authorization: `Bearer ${token[who]}` } : {}),
        'accept-language': 'en',
        ...(init.body ? { 'content-type': 'application/json' } : {}),
      },
    });
  // biome-ignore lint/suspicious/noExplicitAny: answers of many shapes come back here, checked by the expect calls
  type Answer = { status: number; body: Record<string, any> };
  const answer = async (res: Response): Promise<Answer> => ({
    status: res.status,
    body: (await res.json()) as Answer['body'],
  });
  const get = async (who: string, path: string) => answer(await ask(who, path));
  const send = async (who: string, method: string, path: string, body?: unknown) =>
    answer(await ask(who, path, { method, ...(body ? { body: JSON.stringify(body) } : {}) }));
  const names = async (who: string, path = '/api/people') =>
    ((await get(who, path)).body.people as Array<{ name: string }>).map((p) => p.name);

  /** A file handed in and joined to a source, and what a reading would have found in it. */
  const handIn = async (name: string, told: Partial<Said>, shown = true) => {
    const form = new FormData();
    form.append('files', new File([`${name}\n\nWho is who.`], `${name}.txt`, { type: 'text/plain' }));
    if (!shown) form.append('shown', 'false');
    const { body } = await answer(
      await app.request(`/api/collections/${col}/upload`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token.boss}` },
        body: form,
      }),
    );
    const versionId = body.results[0].version_id as string;
    await (await import('../src/ingest/parse-task.ts')).parseTask({ versionId }, { id: '1' });
    const { linkTask } = await import('../src/ingest/link-task.ts');
    const { documentId } = (await linkTask({ versionId })) as { documentId: string };
    const { rowsOf } = await import('../src/people/task.ts');
    const [segment] = await sql<{ id: string }[]>`select id from segments where document_id = ${documentId} limit 1`;
    const rows = rowsOf(documentId, { seats: [], units: [], roles: [], duties: [], as_of: [], ...told });
    await sql`insert into people_said ${sql(
      rows.map((r, ordinal) => ({
        document_id: documentId,
        id: r.id.slice(documentId.length + 1),
        version_id: versionId,
        ordinal,
        kind: r.kind,
        segment_id: segment!.id,
        said: sql.json({ ...r.said, segment_id: segment!.id } as never),
      })),
    )}`;
    await sql`insert into people_readings (version_id, reading, found) values (${versionId}, 1, ${rows.length})`;
    (await import('../src/util/scoped.ts')).forgetKept();
    return documentId;
  };

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    col = (await (await import('../src/seed.ts')).seed()).collectionId;
    ({ app } = await import('../src/api/app.ts'));
    const { createUser, login } = await import('../src/auth/session.ts');
    for (const who of ['boss', 'crew', 'other']) {
      id[who] = await createUser({ login: who, name: who, password: `${who}-password-1`, isAdmin: who === 'boss' });
      token[who] = (await login(who, `${who}-password-1`))!.token;
    }
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('are nobody and nothing where no source names anybody', async () => {
    expect((await get('other', '/api/me')).body).toMatchObject({ people: false, dates: false });
    expect((await get('other', '/api/people')).body).toEqual({
      ...{ all: 0, total: 0, people: [], next: null },
      ...{ unit: null, asked: null },
    });
    expect((await get('other', '/api/units')).body).toEqual({ units: [] });
    expect((await get('other', '/api/calendar/next')).body).toEqual({ entries: [] });
    expect((await get('other', '/api/people?q=Mara')).body.people).toEqual([]);
    expect((await get('other', '/api/people/Mara')).status).toBe(404);
  });

  it('are put together from the sources a reader may read, and only those', async () => {
    const list = await handIn('Larkfield phone list', {
      seats: [
        seat('Mara Quill', ['Larkfield', 'Sales'], { post: 'Head of Sales', contact: call('555-0101') }),
        seat('Ivo Brandt', ['Larkfield', 'Sales'], { post: 'Buyer', contact: call('555-0102') }),
        seat('Tess Okoro', ['Larkfield', 'Payroll'], { post: 'Clerk', contact: call('555-0103'), about: 'expenses' }),
      ],
      units: [unit('Sales', 'Larkfield'), unit('Payroll', 'Larkfield')],
      duties: [
        duty('Sales review', {
          ...{ who: 'Sales', when: 'in three days', time: '10:00', place: 'Room 4' },
          due: [{ on: plusDays(today, 3) }],
        }),
        duty('Expense claims', {
          ...{ who: 'Tess Okoro', when: 'in five days', deadline: true },
          due: [{ on: plusDays(today, 5) }],
        }),
      ],
    });
    const crewList = await handIn('Night crew', {
      seats: [seat('Odile Marsh', ['Larkfield', 'Night crew'], { post: 'Foreman', contact: call('555-0199') })],
      duties: [duty('Night handover', { who: 'Odile Marsh', when: 'tomorrow', due: [{ on: plusDays(today, 1) }] })],
    });
    const group = (await send('boss', 'POST', '/api/admin/groups', { name: 'Night', color: 'blue' })).body.id as string;
    await send('boss', 'POST', `/api/admin/groups/${group}/members`, { user_ids: [id.crew] });
    await send('boss', 'POST', '/api/drive/security', { documents: [crewList], security: [group] });
    (await import('../src/util/scoped.ts')).forgetKept();

    expect((await get('other', '/api/me')).body).toMatchObject({ people: true, dates: true });
    expect(await names('other')).toEqual(['Mara Quill', 'Ivo Brandt', 'Tess Okoro']);
    expect((await names('crew')).sort()).toEqual(['Ivo Brandt', 'Mara Quill', 'Odile Marsh', 'Tess Okoro']);

    // Nothing anywhere says to the one that there is more.
    for (const path of [
      ...['/api/people', '/api/people?q=Odile', '/api/people?q=night', '/api/people.csv', '/api/units'],
      ...['/api/suggest?q=Odi', '/api/suggest?q=Night', '/api/calendar', '/api/calendar?q=handover'],
      ...['/api/calendar.ics', '/api/calendar/next'],
    ]) {
      const text = async (who: string) => (await ask(who, path)).text();
      expect(await text('other'), path).not.toMatch(/Odile Marsh|Night crew|Night handover|555-0199/);
      expect(await text('crew'), path).toMatch(/Odile Marsh|Night crew|Night handover/);
    }
    expect((await get('other', '/api/people/Odile%20Marsh')).status).toBe(404);
    expect((await get('crew', '/api/people/Odile%20Marsh')).status).toBe(200);

    const { body } = await get('other', '/api/people/Tess%20Okoro');
    expect(body.person).toMatchObject({
      ...{ name: 'Tess Okoro', post: 'Clerk', about: 'expenses' },
      phones: [{ number: '555-0103' }],
      duties: [{ what: 'Expense claims', deadline: true, next: { on: plusDays(today, 5) } }],
      sources: [{ document_id: list }],
    });
    expect(body).toMatchObject({ several: null, can_settle: false, settled: [] });
  });

  it('are found by a unit, a post and a word, and open at a unit with all it holds', async () => {
    expect(await names('other', '/api/people?q=Sales')).toEqual(['Mara Quill', 'Ivo Brandt']);
    expect(await names('other', '/api/people?q=head+of+sales')).toEqual(['Mara Quill']);
    expect(await names('other', '/api/people?q=555-0102')).toEqual(['Ivo Brandt']);
    const units = (await get('other', '/api/units')).body.units as Array<{ id: string; name: string; n: number }>;
    expect(units.map((u) => [u.name, u.n])).toEqual([
      ['Larkfield', 3],
      ['Sales', 2],
      ['Payroll', 1],
    ]);
    const sales = units.find((u) => u.name === 'Sales')!.id;
    const page = (await get('other', `/api/people?unit=${encodeURIComponent(sales)}`)).body;
    expect(page.people.map((p: { name: string }) => p.name)).toEqual(['Mara Quill', 'Ivo Brandt']);
    expect(page.unit).toMatchObject({ name: 'Sales', head: { name: 'Mara Quill' }, dates: 1 });

    const csv = await ask('other', `/api/people.csv?unit=${encodeURIComponent(sales)}`);
    expect(csv.headers.get('content-type')).toContain('text/csv');
    const lines = (await csv.text()).trim().split(/\r?\n/);
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain('Mara Quill');
    expect(lines[1]).toContain('Larkfield > Sales');
    expect(lines[1]).toContain('555-0101');
  });

  it('have the days named, for a stretch, a unit or a calendar program', async () => {
    const whats = async (path: string) =>
      ((await get('other', path)).body.entries as Array<{ what: string; on: string }>).map((e) => [e.what, e.on]);
    const both = [
      ['Sales review', plusDays(today, 3)],
      ['Expense claims', plusDays(today, 5)],
    ];
    expect(await whats('/api/calendar')).toEqual(both);
    expect(await whats('/api/calendar/next')).toEqual(both);
    expect(await whats(`/api/calendar?from=${plusDays(today, 4)}`)).toEqual([both[1]]);
    expect(await whats(`/api/calendar?from=${today}&to=${plusDays(today, 4)}`)).toEqual([both[0]]);
    for (const bad of ['from=2027-02-30', 'from=soon', `from=${today}&to=${plusDays(today, -1)}`, 'to=2999-01-01'])
      expect((await get('other', `/api/calendar?${bad}`)).status, bad).toBe(400);
    expect((await get('other', '/api/calendar?unit=nowhere')).status).toBe(404);

    const file = await ask('other', '/api/calendar.ics');
    expect(file.headers.get('content-type')).toContain('text/calendar');
    const text = await file.text();
    expect(text).toContain('SUMMARY:Sales review');
    expect(text).toContain('LOCATION:Room 4');
    expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(2);
  });

  it('know what a source that is not shown says, and name it to nobody', async () => {
    const chart = await handIn(
      'Marigold chart',
      {
        seats: [seat('Pia Lund', ['Larkfield', 'Stores'], { post: 'Keeper', contact: call('555-0150') })],
        duties: [duty('Stock count', { who: 'Pia Lund', when: 'in two days', due: [{ on: plusDays(today, 2) }] })],
      },
      false,
    );
    for (const who of ['other', 'crew', 'boss']) {
      const { body } = await get(who, '/api/people/Pia%20Lund');
      expect(body.person).toMatchObject({ name: 'Pia Lund', phones: [{ number: '555-0150' }], sources: [] });
      for (const path of [
        ...['/api/people', '/api/people/Pia%20Lund', '/api/people?q=Pia', '/api/calendar', '/api/calendar.ics'],
        ...['/api/calendar/next', '/api/calendar?q=stock', '/api/suggest?q=Pia', '/api/units'],
      ]) {
        const text = await (await ask(who, path)).text();
        expect(text, `${who} ${path}`).not.toContain('Marigold');
        expect(text, `${who} ${path}`).not.toContain(chart);
      }
    }
    expect((await get('other', '/api/calendar')).body.entries[0]).toMatchObject({ what: 'Stock count', sources: [] });
  });

  it('have two of one name as two, until an administrator says that they are one', async () => {
    await handIn('Fair helpers', {
      seats: [seat('Ivo Brandt', ['Larkfield', 'Front desk'], { listed: false })],
    });
    const page = async (who: string) => (await get(who, '/api/people/Ivo%20Brandt')).body;
    const several = (await page('boss')).several as Array<{ id: string }> | null;
    expect(several).toHaveLength(2);
    const [a, b] = several!.map((p) => p.id);
    const settle = (who: string, same = true) => send(who, 'POST', '/api/people/settle', { a, b, same });
    expect((await settle('other')).status).toBe(403);
    expect((await send('boss', 'POST', '/api/people/settle', { a, b: a, same: true })).status).toBe(400);
    expect((await send('boss', 'POST', '/api/people/settle', { a, b: 'nobody', same: true })).status).toBe(404);
    expect((await settle('boss')).status).toBe(200);

    const one = await page('boss');
    expect(one.several).toBeNull();
    expect(one.person.places).toHaveLength(2);
    // It holds for everybody, and only administrators see what there is to take back.
    expect((await page('other')).person.places).toHaveLength(2);
    expect((await page('other')).settled).toEqual([]);

    expect((await settle('boss', true)).status).toBe(400);
    const { sql: again } = await import('../src/db.ts');
    const [kept] = await again<{ id: string }[]>`select id from people_settled where same limit 1`;
    expect((await send('other', 'DELETE', `/api/people/settle/${kept!.id}`)).status).toBe(403);
    expect((await send('boss', 'DELETE', '/api/people/settle/none')).status).toBe(404);
    expect((await send('boss', 'DELETE', `/api/people/settle/${kept!.id}`)).status).toBe(200);
    expect((await page('boss')).several).toHaveLength(2);
  });

  it('take a name for one read wrong off a picture where nobody else has it and one letter makes it theirs', async () => {
    const lead = (person: string) => ({ seats: [seat(person, ['Larkfield', 'Archive'], { post: 'Archivist' })] });
    await handIn('Archive list', lead('Odile Marsh'));
    const photo = await handIn('Photo of the board', lead('Odile Marsk'));
    const here = () => names('boss', '/api/people?q=Archivist');
    expect((await here()).sort()).toEqual(['Odile Marsh', 'Odile Marsk']);
    await sql`
      insert into passage_quality (version_id, ordinal, flags)
      select vs.version_id, vs.ordinal, '{from_picture}' from version_segments vs
      join documents d on d.current_version_id = vs.version_id where d.id = ${photo}
      on conflict (version_id, ordinal) do update set flags = excluded.flags`;
    await sql`update people_readings set read_at = now() + interval '1 second'`;
    (await import('../src/util/scoped.ts')).forgetKept();
    expect(await here()).toEqual(['Odile Marsh']);
  });

  it('is where the page of a phone book leaves its people, and the way to them stands beside it', async () => {
    const staff = (company: string, n: number) =>
      Array.from({ length: n }, (_, i) =>
        seat(`${String.fromCharCode(65 + i)}na ${company}er`, [`Larkfield ${company}`, i % 2 ? 'Stores' : 'Buying'], {
          post: i ? 'Clerk' : 'Managing Director',
        }),
      );
    const book = await handIn('Retail phone book', { seats: staff('Retail', 14) });
    const team = await handIn('Energy night team', { seats: staff('Energy', 5) });
    const { listedIn } = await import('../src/people/listed.ts');
    const passages = await sql<{ id: string; document_id: string }[]>`
      select id, document_id from segments where document_id = any(${[book, team]})`;
    const of = (doc: string) => passages.find((p) => p.document_id === doc)!.id;
    const listed = await listedIn(passages.map((p) => p.id));
    expect([...listed.keys()]).toEqual([of(book)]);
    expect(listed.get(of(book))!.people).toHaveLength(14);
    expect(listed.get(of(book))).toMatchObject({
      total: 14,
      units: [
        { name: 'Larkfield Retail', depth: 0, people: 14 },
        { name: 'Buying', depth: 1, people: 7 },
        { name: 'Stores', depth: 1, people: 7 },
      ],
    });

    // What a long list comes to is a passage of its own: it is told from the same people.
    await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) select 'seg_tally_book', document_id, 'tally_book', 'tally', '집계', '[집계] 표의 14행을 모두 센 값', 10, created_version_id from segments where id = ${of(book)}`;
    expect((await listedIn(['seg_tally_book'])).get('seg_tally_book')).toMatchObject({
      people: [],
      here: 14,
      total: 14,
    });

    // Another agent reviewing a page checks its lines against passages it asks for by id: it is told the same.
    const { passagesAsEvidence, renderEvidence } = await import('../src/compile/write/evidence.ts');
    const { ev, docs } = await passagesAsEvidence([of(book), of(team)]);
    expect(ev[0]?.lists).toHaveLength(14);
    expect(ev[1]?.lists).toBeUndefined();
    expect(renderEvidence(ev, docs)).toMatch(/Buying: 7/);

    const { peopleListedBy } = await import('../src/api/people.ts');
    const { guestViewer } = await import('../src/auth/acl.ts');
    const viewer = await guestViewer();
    expect(await peopleListedBy(viewer, book)).toMatchObject({
      total: 14,
      units: [{ name: 'Larkfield Retail', n: 14 }],
    });
    expect(await peopleListedBy(viewer, team)).toBeNull();
  });

  it('is the same directory until what it is made from changes', async () => {
    const { directoryFor } = await import('../src/people/store.ts');
    const { guestViewer } = await import('../src/auth/acl.ts');
    const { forgetKept } = await import('../src/util/scoped.ts');
    const viewer = await guestViewer();
    const again = async () => {
      forgetKept();
      return directoryFor(viewer);
    };
    const first = await again();
    expect(await again()).toBe(first);
    await sql`update documents set title = title || ' (2)' where id = (select document_id from people_said limit 1)`;
    const renamed = await again();
    expect(renamed).not.toBe(first);
    await sql`update people_readings set read_at = now() + interval '1 second'`;
    expect(await again()).not.toBe(renamed);
  });

  it('go by the zone an administrator is in, where nobody has said where this stands', async () => {
    const set = (who: string, zone: unknown) => send(who, 'PATCH', '/api/admin/settings', { time_zone: zone });
    expect((await set('other', 'Asia/Seoul')).status).toBe(403);
    expect((await set('boss', 'Asia/Nowhere')).status).toBe(400);
    expect((await set('boss', 9)).status).toBe(400);
    expect((await set('boss', 'Asia/Seoul')).status).toBe(200);
    expect((await get('boss', '/api/me')).body.zone_wanted).toBeUndefined();
    expect((await get('other', '/api/me')).body.zone_wanted).toBeUndefined();
  });
});
