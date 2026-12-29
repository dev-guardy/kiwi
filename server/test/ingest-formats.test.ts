/**
 * Taking files in (ingest/upload.ts) and reading them (ingest/parse-task.ts) for the
 * formats that are more than one document, or less than a readable one: a ZIP of
 * documents, a mail with an attachment, a scanned PDF nobody has read yet, an encrypted
 * PDF. What the version records (its extraction status) is what the files page shows.
 * In a database of its own, with no model: the environment is set before any module of
 * the server is loaded.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { fixture, makeTextPdf, makeZip } from './helpers/formats.ts';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-ingest-'));
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  LLM_BASE_URL: '',
  LLM_MODEL: '',
  VISION_MODEL: '',
  VISION_BASE_URL: '',
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: '',
  SOFFICE_PATH: '',
});
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

describe.skipIf(!db)('taking in and reading files of every kind', () => {
  type Sql = typeof import('../src/db.ts').sql;
  let sql: Sql;
  let registerUpload: typeof import('../src/ingest/upload.ts').registerUpload;
  let parseTask: typeof import('../src/ingest/parse-task.ts').parseTask;
  let words: typeof import('../src/content/index.ts').words;

  const version = async (id: string) =>
    (
      await sql<
        Array<{
          filename: string;
          format: string;
          status: string;
          error: string | null;
          extraction: { status: string; reason?: string; counts: Record<string, number> } | null;
        }>
      >`
    select filename, format, status, error, extraction from document_versions where id = ${id}`
    )[0]!;
  const parse = (id: string) => parseTask({ versionId: id }, { id: `task_${id}` });

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    ({ registerUpload } = await import('../src/ingest/upload.ts'));
    ({ parseTask } = await import('../src/ingest/parse-task.ts'));
    ({ words } = await import('../src/content/index.ts'));
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}') on conflict do nothing`;
    await sql`insert into collections (id, name, audience_id) values ('col1', '문서', 'aud_all')`;
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('takes each document in a ZIP as an upload of its own, and says what it left out', async () => {
    const zip = makeZip([
      // Windows on a Korean system: CP949 names without the UTF-8 flag.
      {
        name: '',
        raw: new Uint8Array(Buffer.from('b1d4c1a42e747874', 'hex')),
        data: '제1조(목적) 이 규정은 시험을 위한 것이다.',
      },
      // macOS: decomposed UTF-8 without the flag.
      {
        name: '',
        raw: new Uint8Array(Buffer.from('회의록.md'.normalize('NFD'), 'utf8')),
        data: '# 회의록\n\n시험 회의.',
      },
      { name: '__MACOSX/._회의록.md', data: 'x' },
      { name: '안쪽.zip', data: makeZip([{ name: 'a.txt', data: 'a' }]) },
      {
        name: '설치.exe',
        data: new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0, 4, 0, 0, 0, 0xff, 0xff, 0, 0]),
      },
    ]);
    const r = await registerUpload({ collectionId: 'col1', filename: '묶음.zip', data: zip });
    expect(r.duplicate).toBe(false);
    expect(r.members?.map((m) => [m.filename, m.ok, m.reason])).toEqual([
      ['규정.txt', true, undefined],
      ['회의록.md', true, undefined],
      ['a.txt', true, undefined],
      ['설치.exe', false, 'format'],
    ]);
    const taken = r.members!.filter((m) => m.ok);
    expect(r.versionId).toBe(taken[0]!.versionId);
    expect(await Promise.all(taken.map(async (m) => (await version(m.versionId!)).filename))).toEqual([
      '규정.txt',
      '회의록.md',
      'a.txt',
    ]);
    const tasks = await sql<Array<{ key: string }>>`select key from tasks where kind = 'parse' order by key`;
    expect(tasks.map((t) => t.key).sort()).toEqual(taken.map((m) => m.versionId!).sort());
    // The same archive again changes nothing.
    const again = await registerUpload({ collectionId: 'col1', filename: '묶음.zip', data: zip });
    expect(again.duplicate).toBe(true);
    expect(again.members?.filter((m) => m.ok).every((m) => m.duplicate)).toBe(true);
  });

  it('refuses a ZIP with no document in it', async () => {
    const zip = makeZip([
      { name: 'a.exe', data: new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0, 4, 0, 0, 0, 0xff, 0xff]) },
    ]);
    await expect(registerUpload({ collectionId: 'col1', filename: 'x.zip', data: zip })).rejects.toMatchObject({
      reason: 'archive',
      message: words.parse.zipNotDocument,
    });
  });

  it('takes a mail in with its attachment beside it', async () => {
    const r = await registerUpload({ collectionId: 'col1', filename: '메일.eml', data: fixture('sample.eml') });
    expect((await version(r.versionId)).format).toBe('eml');
    expect(r.members).toHaveLength(1);
    expect(r.members![0]).toMatchObject({ filename: '계획서.txt', ok: true, duplicate: false });
    expect((await version(r.members![0]!.versionId!)).format).toBe('txt');
  });

  it('takes in what is attached to a mail in an archive, and what is in an archive attached to a mail', async () => {
    const attached = makeZip([{ name: '도면 설명.txt', data: '제3부두 도면을 설명한 글입니다.' }]);
    const mail = [
      'From: vale@example.org',
      'To: harbour@example.org',
      'Subject: Pier drawings',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="b"',
      '',
      '--b',
      'Content-Type: text/plain',
      '',
      'The drawings are attached.',
      '--b',
      'Content-Type: application/zip; name="drawings.zip"',
      'Content-Disposition: attachment; filename="drawings.zip"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(attached).toString('base64'),
      '--b--',
    ].join('\r\n');
    const r = await registerUpload({
      collectionId: 'col1',
      filename: 'mails.zip',
      data: makeZip([{ name: 'pier.eml', data: mail }]),
    });
    expect(r.members?.map((m) => [m.filename, m.ok])).toEqual([
      ['pier.eml', true],
      ['도면 설명.txt', true],
    ]);
    const [, inner] = r.members!;
    expect((await version(inner!.versionId!)).filename).toBe('도면 설명.txt');
  });

  it('records a scanned PDF nobody has read as needing reading, not as empty', async () => {
    const r = await registerUpload({ collectionId: 'col1', filename: '스캔.pdf', data: fixture('scanned.pdf') });
    // With no vision model the pages are kept as pictures, to be seen; their text is not there, and the status says so.
    const out = (await parse(r.versionId)) as { extraction: string };
    expect(out.extraction).toBe('needs_ocr');
    const v = await version(r.versionId);
    expect(v.status).toBe('parsed');
    expect(v.extraction).toMatchObject({
      status: 'needs_ocr',
      reason: 'scans_unread',
      counts: { pages: 2, pages_scanned: 2, pages_unread: 2 },
    });
    const [meta] = await sql<
      Array<{ warnings: string[] }>
    >`select meta->'warnings' as warnings from document_versions where id = ${r.versionId}`;
    expect(meta!.warnings).toContain(words.parse.scansUnread);
  });

  it('records an encrypted PDF as encrypted', async () => {
    const r = await registerUpload({ collectionId: 'col1', filename: '암호.pdf', data: fixture('encrypted.pdf') });
    await expect(parse(r.versionId)).rejects.toBeTruthy();
    expect(await version(r.versionId)).toMatchObject({
      status: 'failed',
      error: words.parse.pdfEncrypted,
      extraction: { status: 'encrypted', reason: 'password', counts: {} },
    });
  });

  it('records a format whose converter is not installed as unsupported here', async () => {
    const r = await registerUpload({ collectionId: 'col1', filename: '옛문서.doc', data: fixture('sample.doc') });
    await expect(parse(r.versionId)).rejects.toBeTruthy();
    expect(await version(r.versionId)).toMatchObject({
      status: 'failed',
      format: 'doc',
      extraction: { status: 'unsupported', reason: 'converter_missing' },
    });
  });

  it('records what a page read in part left out', async () => {
    const r = await registerUpload({ collectionId: 'col1', filename: '공지.html', data: fixture('sample.html') });
    const out = (await parse(r.versionId)) as { extraction: string };
    expect(out.extraction).toBe('partial');
    const v = await version(r.versionId);
    expect(v.status).toBe('parsed');
    expect(v.extraction).toMatchObject({ status: 'partial', counts: { remote_skipped: 2, figures_unread: 1 } });
    expect(v.extraction!.counts.segments).toBeGreaterThan(0);
  });

  it('records a spreadsheet read whole as ok', async () => {
    const r = await registerUpload({ collectionId: 'col1', filename: '인원.csv', data: fixture('sample-cp949.csv') });
    await parse(r.versionId);
    expect((await version(r.versionId)).extraction).toMatchObject({ status: 'ok' });
  });

  it('keeps what a file was when it was taken in, unchanged', async () => {
    const r = await registerUpload({
      collectionId: 'col1',
      filename: `${'보고서'.normalize('NFD')}.txt`,
      data: new TextEncoder().encode('본문'),
      mime: 'text/plain',
      source: '받은편지함/보고서.txt',
      unattended: true,
    });
    const [row] = await sql<
      Array<{ intake: Record<string, unknown>; filename: string }>
    >`select intake, filename from document_versions where id = ${r.versionId}`;
    expect(row!.filename).toBe('보고서.txt');
    expect(row!.intake).toMatchObject({
      filename: `${'보고서'.normalize('NFD')}.txt`,
      bytes: 6,
      via: 'watch',
      source: '받은편지함/보고서.txt',
      mime: 'text/plain',
      declared_mime: 'text/plain',
      format: 'txt',
    });
    expect(row!.intake.sha256).toMatch(/^[0-9a-f]{64}$/);
    await expect(sql`update document_versions set intake = '{}'::jsonb where id = ${r.versionId}`).rejects.toThrow(
      /cannot be changed/,
    );
    // Reading it again leaves it as it was.
    await parse(r.versionId);
    expect(
      (await sql<Array<{ intake: unknown }>>`select intake from document_versions where id = ${r.versionId}`)[0]!
        .intake,
    ).toEqual(row!.intake);
  });

  it('reads a failed file again from what was kept, without a new upload, and only once at a time', async () => {
    const { retryExtraction, versionsToRetry } = await import('../src/ingest/retry.ts');
    await sql`update tasks set status = 'done' where kind = 'parse' and status = 'queued'`;
    const failed = await versionsToRetry({ statuses: ['encrypted', 'unsupported'] });
    expect(failed.length).toBe(2);
    expect(await retryExtraction([...failed, 'ver_nonexistent'])).toEqual({
      queued: failed,
      missing: ['ver_nonexistent'],
    });
    // Queued already: not taken twice.
    expect(await versionsToRetry({ statuses: ['encrypted', 'unsupported'] })).toEqual([]);
    await retryExtraction(failed);
    expect(
      (
        await sql<
          Array<{ n: number }>
        >`select count(*)::int as n from tasks where kind = 'parse' and status = 'queued' and key = any(${failed})`
      )[0]!.n,
    ).toBe(2);
  });

  it('flags passages when a file is read, and recomputes them for a version read before, without touching its passages', async () => {
    const { linkTask } = await import('../src/ingest/link-task.ts');
    const { backfillQuality } = await import('../src/ingest/quality-backfill.ts');
    const page = (n: number) => [
      { x: 60, y: 800, text: 'Sector Review 2026' },
      { x: 60, y: 760, text: `Part ${n}. Sales and margins by quarter, as reported by the companies covered.` },
      { x: 60, y: 740, text: '91.9 88.4 102.2 97.0' },
      { x: 60, y: 720, text: 'The figures above are in billions of won, before adjustments for one-off items.' },
      { x: 290, y: 30, text: `- ${n + 2} -` },
    ];
    const r = await registerUpload({
      collectionId: 'col1',
      filename: 'review.pdf',
      data: makeTextPdf([1, 2, 3].map(page)),
    });
    await parse(r.versionId);
    const flags = async () =>
      sql<
        Array<{ ordinal: number; flags: string[] }>
      >`select ordinal, flags from passage_quality where version_id = ${r.versionId} order by ordinal`;
    const first = await flags();
    expect(first.length).toBeGreaterThan(0);
    expect(first.every((f) => f.flags.includes('table_flattened'))).toBe(true);
    const parsedV = await version(r.versionId);
    expect(parsedV.extraction).toMatchObject({
      quality: 'parse',
      counts: { passages_flagged: first.length, passages_table_flattened: first.length },
    });
    const labels = async () =>
      (
        await sql<
          Array<{ page_labels: string[] | null }>
        >`select page_labels from document_versions where id = ${r.versionId}`
      )[0]!.page_labels;
    expect(await labels()).toEqual(['3', '4', '5']);

    // Linked: its passages get the printed number of the page they start on.
    await sql`update tasks set status = 'done' where kind = 'parse' and key = ${r.versionId}`;
    await linkTask({ versionId: r.versionId });
    const passages = async () => sql<
      Array<{
        ordinal: number;
        segment_id: string;
        key: string;
        text: string;
        page_start: number;
        page_label: string | null;
      }>
    >`
      select vs.ordinal, vs.segment_id, vs.key, s.text, vs.page_start, vs.page_label from version_segments vs join segments s on s.id = vs.segment_id
      where vs.version_id = ${r.versionId} order by vs.ordinal`;
    const linked = await passages();
    expect(linked.length).toBeGreaterThan(0);
    expect(linked.every((p) => p.page_label === String(p.page_start + 2))).toBe(true);

    // As a version read before any of this was recorded.
    await sql`delete from passage_quality where version_id = ${r.versionId}`;
    await sql`update document_versions set extraction = null, page_labels = null where id = ${r.versionId}`;
    await sql`update version_segments set page_label = null where version_id = ${r.versionId}`;
    const dry = await backfillQuality({ versionIds: [r.versionId], dryRun: true });
    expect(dry.versions).toMatchObject([
      { version_id: r.versionId, from: 'reparse', flagged: first.length, page_labels: 3 },
    ]);
    expect(await flags()).toEqual([]);
    expect(await labels()).toBeNull();

    const done = await backfillQuality({ versionIds: [r.versionId] });
    expect(done.versions).toMatchObject([
      { from: 'reparse', status: 'ok', flagged: first.length, flags: { table_flattened: first.length } },
    ]);
    expect(await flags()).toEqual(first);
    expect(await labels()).toEqual(['3', '4', '5']);
    expect((await version(r.versionId)).extraction).toMatchObject({
      status: 'ok',
      quality: 'reparse',
      counts: { passages_flagged: first.length },
    });
    // Passages, their ids, keys and text, as they were; their printed page numbers back.
    expect(await passages()).toEqual(linked);
    // Done: a second run has nothing to do.
    expect((await backfillQuality({ versionIds: [r.versionId] })).versions).toEqual([]);

    // The original gone: what the stored passages alone can tell.
    const [kept] = await sql<
      Array<{ storage_key: string }>
    >`select storage_key from document_versions where id = ${r.versionId}`;
    await rm(join(dataDir, kept!.storage_key));
    const stored = await backfillQuality({ versionIds: [r.versionId], again: true });
    expect(stored.versions).toMatchObject([{ from: 'stored', flags: { table_flattened: first.length } }]);
    expect(stored.versions[0]!.error).toBeTruthy();
    expect((await version(r.versionId)).extraction).toMatchObject({ status: 'ok', quality: 'stored' });
    expect(await passages()).toEqual(linked);
  });

  it('shows a passage of an earlier reading where it went when its file is read again', async () => {
    const { linkTask } = await import('../src/ingest/link-task.ts');
    const { segmentsByIds } = await import('../src/api/views.ts');
    const { passageContext } = await import('../src/segment/context.ts');
    const page = (n: number) => [
      {
        x: 60,
        y: 760,
        text: `Part ${['one', 'two', 'three'][n - 1]}. The plant ran at full capacity through the quarter, and orders kept coming in.`,
      },
      {
        x: 60,
        y: 740,
        text: `Margins held up as prices rose, and the outlook for part ${['one', 'two', 'three'][n - 1]} is set out below.`,
      },
    ];
    const r = await registerUpload({
      collectionId: 'col1',
      filename: 'plant.pdf',
      data: makeTextPdf([1, 2, 3].map(page)),
    });
    await parse(r.versionId);
    await sql`update tasks set status = 'done' where kind = 'parse' and key = ${r.versionId}`;
    const [draft] = await sql<
      Array<{ segments: Array<{ text: string; norm_hash: string; label: string }> }>
    >`select segments from version_drafts where version_id = ${r.versionId}`;
    const reading = draft!.segments;
    // An earlier, worse reading: a running header read into every passage.
    const earlier = reading.map((d) => ({
      ...d,
      text: `Quarterly Review 2026\n${d.text}`,
      norm_hash: `early${d.norm_hash}`.slice(0, 32),
      label: `${d.label} (before)`,
    }));
    await sql`update version_drafts set segments = ${sql.json(earlier as never)} where version_id = ${r.versionId}`;
    await linkTask({ versionId: r.versionId });
    const passages = async () => sql<Array<{ ordinal: number; segment_id: string; label: string; page_start: number }>>`
      select ordinal, segment_id, label, page_start from version_segments where version_id = ${r.versionId} order by ordinal`;
    const before = await passages();
    expect(before).toHaveLength(reading.length);

    // Read again, as `cli reparse` does: the reading as it is now.
    await sql`insert into version_drafts (version_id, segments) values (${r.versionId}, ${sql.json(reading as never)})`;
    await linkTask({ versionId: r.versionId });
    const after = await passages();
    expect(after.map((p) => p.segment_id)).not.toEqual(before.map((p) => p.segment_id));
    const successors = await sql<
      Array<{ segment_id: string; successor_id: string; share: number }>
    >`select segment_id, successor_id, share from passage_successors where version_id = ${r.versionId}`;
    const went = new Map(successors.map((x) => [x.segment_id, x.successor_id]));
    // Each passage went to the passage at its place in the new reading.
    expect(before.map((p) => went.get(p.segment_id))).toEqual(after.map((p) => p.segment_id));
    expect(successors.every((x) => x.share > 0.8)).toBe(true);

    // A page that cites an old passage shows it under its current name, on its current pages, at its current place.
    const old = before[0]!.segment_id;
    const [shown] = await segmentsByIds([old]);
    expect(shown).toMatchObject({
      id: old,
      at: after[0]!.segment_id,
      label: after[0]!.label,
      page: after[0]!.page_start,
      current: true,
    });
    expect(shown!.text).not.toContain('Quarterly Review');
    expect((await passageContext(old))?.passage.id).toBe(after[0]!.segment_id);
    // A passage still in an edition is shown as itself.
    expect((await segmentsByIds([after[0]!.segment_id]))[0]).toMatchObject({
      id: after[0]!.segment_id,
      at: after[0]!.segment_id,
    });

    // A page written again from its last revision cites the old passages as the passages that hold them now, so that
    // its lines keep their citations; a passage still in an edition, and one cited twice side by side, are kept so.
    const { passagesNow } = await import('../src/ingest/successors.ts');
    const { citingNow } = await import('../src/compile/markup.ts');
    const now = after[0]!.segment_id;
    const moved = await passagesNow([old, now]);
    expect(moved.get(old)).toBe(now);
    expect(moved.has(now)).toBe(false);
    expect(citingNow(`Revenue rose.[@${old}][@${now}]\n{{원문:${old}}}`, moved)).toBe(
      `Revenue rose.[@${now}]\n{{원문:${now}}}`,
    );
  });

  it('sets a passage out as its latest reading does when the words are the same', async () => {
    const { linkTask } = await import('../src/ingest/link-task.ts');
    const r = await registerUpload({
      collectionId: 'col1',
      filename: 'statement.pdf',
      data: makeTextPdf([
        [{ x: 60, y: 760, text: 'The statement of income for the year shows revenue and costs by quarter.' }],
      ]),
    });
    await parse(r.versionId);
    await sql`update tasks set status = 'done' where kind = 'parse' and key = ${r.versionId}`;
    const [draft] = await sql<
      Array<{ segments: Array<{ text: string; norm_hash: string }> }>
    >`select segments from version_drafts where version_id = ${r.versionId}`;
    const reading = draft!.segments;
    // An earlier reading ran a heading into the line under it: the same words, set out worse.
    const earlier = reading.map((d) => ({ ...d, text: d.text.replace(/\s+/g, '') }));
    await sql`update version_drafts set segments = ${sql.json(earlier as never)} where version_id = ${r.versionId}`;
    await linkTask({ versionId: r.versionId });
    const shown = async () => sql<Array<{ id: string; text: string }>>`
      select s.id, s.text from version_segments vs join segments s on s.id = vs.segment_id where vs.version_id = ${r.versionId} order by vs.ordinal`;
    const before = await shown();
    expect(before[0]!.text).not.toContain(' ');

    await sql`insert into version_drafts (version_id, segments) values (${r.versionId}, ${sql.json(reading as never)})`;
    await linkTask({ versionId: r.versionId });
    const after = await shown();
    // The same passage, which pages still cite, now set out as the file is read today.
    expect(after.map((p) => p.id)).toEqual(before.map((p) => p.id));
    expect(after.map((p) => p.text)).toEqual(reading.map((d) => d.text));
  });

  it('fills the intake record of versions taken in by code that did not write it', async () => {
    const { backfillQuality } = await import('../src/ingest/quality-backfill.ts');
    const r = await registerUpload({
      collectionId: 'col1',
      filename: '옛기록.txt',
      data: new TextEncoder().encode('예전에 올린 파일'),
    });
    await sql`alter table document_versions disable trigger document_versions_intake_fixed`;
    await sql`update document_versions set intake = null where id = ${r.versionId}`;
    await sql`alter table document_versions enable trigger document_versions_intake_fixed`;
    expect((await backfillQuality({ versionIds: [r.versionId], dryRun: true })).intake_filled).toBe(1);
    expect((await backfillQuality({ versionIds: [r.versionId] })).intake_filled).toBe(1);
    const [row] = await sql<
      Array<{ intake: Record<string, unknown> }>
    >`select intake from document_versions where id = ${r.versionId}`;
    expect(row!.intake).toMatchObject({ filename: '옛기록.txt', format: 'txt', recorded: 'after' });
  });

  it('checks a batch before anything is stored: what would be read, what is there already, what needs what', async () => {
    const { preflight } = await import('../src/ingest/preflight.ts');
    const { sha256 } = await import('../src/util/ids.ts');
    const before = (await sql<Array<{ n: number }>>`select count(*)::int as n from document_versions`)[0]!.n;
    const csv = fixture('sample-cp949.csv');
    const fresh = new TextEncoder().encode('# 새 회의록\n\n처음 올리는 파일.');
    const zip = makeZip([
      { name: '보고/요약.md', data: '# 요약\n\n본문.' },
      // Left out without a word, as the archive itself does (parse/archive.ts).
      { name: '보고/.DS_Store', data: 'x' },
      { name: '보고/안.zip', data: makeZip([{ name: 'a.txt', data: 'a' }]) },
    ]);
    const reader = {
      userId: 'usr_checker',
      login: 'checker',
      name: '점검자',
      isAdmin: false,
      clearance: 0,
      principals: ['all'],
      audiences: ['aud_all'],
    };
    const out = await preflight(
      'col1',
      [
        { name: '인원(2).csv', data: csv },
        { name: '새 회의록.md', data: fresh },
        { name: '사본/새 회의록.md', data: fresh },
        { name: '옛문서.doc', data: fixture('sample.doc') },
        { name: '암호.pdf', data: fixture('encrypted.pdf') },
        { name: '스캔.pdf', data: fixture('scanned.pdf') },
        { name: '묶음.zip', data: zip },
        { name: '실행.exe', data: new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0]) },
        { name: '큰 보고서.pdf', size: 3_000_000 },
        { name: '인원.csv', size: csv.byteLength, sha256: sha256(csv) },
        { name: '빈.txt', data: new Uint8Array() },
      ],
      reader,
    );
    expect(out).toBeDefined();
    const by = Object.fromEntries(out!.items.map((i) => [i.path ?? i.name, i]));
    expect(by['인원(2).csv']).toMatchObject({
      supported: true,
      format: 'csv',
      vision: 'none',
      duplicate: { filename: '인원.csv' },
    });
    expect(by['새 회의록.md']).toMatchObject({ supported: true, format: 'md' });
    expect(by['새 회의록.md']!.duplicate).toBeUndefined();
    expect(by['사본/새 회의록.md']).toMatchObject({ supported: true, repeated_in_batch: { name: '새 회의록.md' } });
    expect(by['옛문서.doc']).toMatchObject({
      supported: false,
      reason: 'converter_missing',
      converter: { to: 'docx', available: false },
    });
    expect(by['암호.pdf']).toMatchObject({ supported: false, reason: 'encrypted' });
    expect(by['스캔.pdf']).toMatchObject({ supported: true, vision: 'pages' });
    expect(by['묶음.zip']!.members!.map((m) => [m.path ?? m.name, m.supported, m.reason])).toEqual([
      ['보고/요약.md', true, undefined],
      ['보고/안.zip/a.txt', true, undefined],
    ]);
    expect(by['실행.exe']).toMatchObject({ supported: false, reason: 'format' });
    expect(by['큰 보고서.pdf']).toMatchObject({ supported: true, size: 3_000_000, vision: 'unknown' });
    expect(by['인원.csv']).toMatchObject({ duplicate: { filename: '인원.csv' } });
    expect(by['빈.txt']).toMatchObject({ supported: false, reason: 'empty' });
    expect(out!.collection).toMatchObject({ id: 'col1', readers: { audience_id: 'aud_all', everyone: true } });
    expect(out!.policy.publish).toMatch(/^(auto|review)$/);
    expect(out!.vision_available).toBe(false);
    // Nothing was stored.
    expect((await sql<Array<{ n: number }>>`select count(*)::int as n from document_versions`)[0]!.n).toBe(before);
    expect(await preflight('no_such_collection', [], reader)).toBeUndefined();
  });

  it('answers the upload page: the check before, the state of each file, reading again', async () => {
    const { app } = await import('../src/api/app.ts');
    const { createUser, login } = await import('../src/auth/session.ts');
    await createUser({ login: 'filer', name: 'Filer', password: 'filer-password-1', isAdmin: true });
    const auth = {
      authorization: `Bearer ${(await login('filer', 'filer-password-1'))!.token}`,
      'accept-language': 'ko',
    };

    const described = await app.request('/api/collections/col1/preflight', {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        files: [
          { name: '규정.hwp', size: 1000 },
          { name: '실행.exe', size: 10 },
        ],
      }),
    });
    expect(described.status).toBe(200);
    const d = (await described.json()) as {
      items: Array<{ name: string; supported: boolean; why?: string; notes: string[] }>;
      texts: Record<string, string>;
    };
    expect(d.items.map((i) => [i.name, i.supported, i.why])).toEqual([
      ['규정.hwp', true, undefined],
      ['실행.exe', false, expect.any(String)],
    ]);
    expect(d.texts.keep).toContain('「문서」');
    expect(d.texts.keep).toContain('올리는 것만으로 게시되는 것은 없음');

    const form = new FormData();
    form.append('files', new File([fixture('scanned.pdf')], '스캔.pdf'));
    const sent = await app.request('/api/collections/col1/preflight', { method: 'POST', headers: auth, body: form });
    const p = (await sent.json()) as { items: Array<{ vision: string; notes: string[]; duplicate?: unknown }> };
    expect(p.items[0]).toMatchObject({ vision: 'pages', duplicate: expect.anything() });
    expect(p.items[0]!.notes.length).toBe(2);
    expect(
      await (
        await app.request('/api/collections/col1/preflight', {
          method: 'POST',
          headers: { ...auth, 'content-type': 'application/json' },
          body: '{}',
        })
      ).status,
    ).toBe(400);

    // Each file says where it stands; a failed one can be read again from what was kept.
    const pipeline = (await (await app.request('/api/pipeline', { headers: auth })).json()) as {
      files?: Array<{ id: string; state: string; extraction: { status: string } | null }>;
    };
    const encrypted = pipeline.files?.find((f) => f.extraction?.status === 'encrypted');
    expect(encrypted?.state).toMatch(/^(encrypted|queued)$/);
    const again = await app.request(`/api/versions/${encrypted!.id}/reparse`, { method: 'POST', headers: auth });
    expect(await again.json()).toMatchObject({ ok: true, queued: 1 });
    expect((await app.request('/api/versions/ver_nonexistent/reparse', { method: 'POST', headers: auth })).status).toBe(
      404,
    );
  });
});
