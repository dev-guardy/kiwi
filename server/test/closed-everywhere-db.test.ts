/**
 * One closed source beside an open one, and everything made of it: its page, a page written from both, a post, a
 * thread, comments, its cases and what they are about, names, relations, notifications, work that failed, a file still
 * waiting to be read. Every GET route there is, with every id there is, is asked as a guest, as a signed-in reader and
 * as an administrator held to the read rule, and no answer may hold the one word that only the closed material has. The
 * routes are taken from the application itself, so a route added later is asked too. A space (spaces/store.ts) with a
 * source of its own stands beside them: the wiki tells nobody of what is in it, its members included, and inside it
 * nothing of the wiki is told. And a source that is worked from and not shown (auth/acl.ts, keptAudience): the pages,
 * the post, the thread, the people and the cases made of it are read by everybody, and nothing anywhere leads to it.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 100_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-closed-'));
/** The search engine, which finds nothing, and the web server's page the application fills in. */
const engine = createServer((req, res) => {
  let asked = '';
  req.on('data', (part) => {
    asked += part;
  });
  req.on('end', () => {
    if (req.url === '/shell.html')
      return void res.end(
        '<!doctype html><html><head><title>x</title></head><body><div id="root"></div></body></html>',
      );
    const none = { hits: { total: { value: 0 }, hits: [] } };
    const each = asked.split('\n').filter(Boolean).length / 2;
    const url = req.url ?? '';
    const found = url.includes('_msearch')
      ? { responses: Array(each).fill(none) }
      : url.includes('_search')
        ? none
        : {};
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(found));
  });
});
await new Promise<void>((done) => engine.listen(0, '127.0.0.1', done));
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
  WEB_SHELL_URL: `http://127.0.0.1:${(engine.address() as AddressInfo).port}/shell.html`,
  GUEST_ACCESS: 'on',
  LOG_LEVEL: 'error',
});

/** Only the closed source and what was made of it have this word. */
const CLOSED = 'Bluefin';
/** Only what is in the space has this one, and only what is in the wiki has that one. */
const SPACED = 'Kestrel';
const SHARED = 'belt';
/** The source that is not shown has this one in its name, its file, its text and the id of all that is of it. */
const KEPT = 'magpie';
const SPACE = 'col_nest';
const ASKERS = ['guest', 'reader', 'boss'] as const;
const LANES = 6;
/** Routes that answer without end, or that hand over to another server. */
const LEFT_OUT = /stream|oidc|pdfjs|\*/;

describe.skipIf(!db)('what is made of a closed source', () => {
  let sql: typeof import('../src/db.ts').sql;
  let app: typeof import('../src/api/app.ts').app;
  let paths: string[] = [];
  const cookies: Record<string, string> = {};
  const failed = new Set<string>();

  const get = async (who: string, path: string) =>
    app.request(path, { headers: { ...(cookies[who] ? { cookie: cookies[who] } : {}), 'accept-language': 'en' } });
  /** The paths whose answer to this asker holds the word; with `at`, asked inside the space. */
  const told = async (who: string, word = CLOSED, at = ''): Promise<string[]> => {
    const found: string[] = [];
    let next = 0;
    const lane = async () => {
      while (next < paths.length) {
        const path = paths[next++]!;
        const res = await get(who, `${at}${path}`);
        if (res.status >= 500) failed.add(`${res.status} ${at}${path}`);
        // What was asked for is not told by saying it back ("there is no page at …").
        const text = `${await res.text()} ${decodeURIComponent(res.headers.get('location') ?? '')}`
          .replaceAll(path, '')
          .replaceAll(path.replaceAll('&', '&amp;'), '');
        if (text.toLowerCase().includes(word.toLowerCase())) found.push(path);
      }
    };
    await Promise.all(Array.from({ length: LANES }, lane));
    return found.sort();
  };

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    const settings = await import('../src/settings.ts');
    await settings.setSetting('access.admins', 'own', null);
    const col = (await (await import('../src/seed.ts')).seed()).collectionId;
    ({ app } = await import('../src/api/app.ts'));
    const acl = await import('../src/auth/acl.ts');
    const { normName } = await import('../src/util/text.ts');
    const { createUser } = await import('../src/auth/session.ts');
    const boss = await createUser({ login: 'boss', name: 'Boss Park', password: 'boss-password-1', isAdmin: true });
    const reader = await createUser({ login: 'reader', name: 'Reader Lee', password: 'reader-password-1' });
    const insider = await createUser({ login: 'insider', name: 'Insider Choi', password: 'insider-password-1' });
    await sql`insert into groups (id, key, name) values ('grp_closed', 'closed', 'Closed')`;
    await sql`insert into group_members (group_id, user_id) values ('grp_closed', ${insider})`;
    const all = acl.ALL_AUDIENCE_ID;
    const closed = await acl.ensureAudience(['group:grp_closed'], 'Closed');
    const both = [all, closed].sort();

    // The closed source lies in the same collection as the open one, marked with a security group.
    await sql`insert into folders (id, collection_id, name, name_norm, security) values ('fld_in', ${col}, 'Handed in', 'handedin', '{grp_closed}')`;
    const source = async (
      id: string,
      title: string,
      audience: string,
      security: string[],
      texts: string[],
      into = col,
    ) => {
      const version = `ver_${id}`;
      const sha = createHash('sha256').update(id).digest('hex');
      await sql`insert into documents (id, collection_id, title, title_norm, audience_id, level, security, current_version_id, issuer)
                values (${id}, ${into}, ${title}, ${normName(title)}, ${audience}, 0, ${security}, ${version}, ${`${title} office`})`;
      await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq, security, title, uploaded_by, linked_at)
                values (${version}, ${id}, ${into}, ${`${title}.txt`}, 'txt', 10, ${sha}, ${`k/${sha}`}, 'linked', 1, ${security}, ${title}, ${insider}, now())`;
      for (const [i, text] of texts.entries()) {
        const seg = `seg_${id}_${i}`;
        await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${seg}, ${id}, ${seg}, 'para', ${`${title} ${i + 1}`}, ${text}, 9, ${version})`;
        await sql`insert into version_segments (version_id, ordinal, segment_id, key, label, change) values (${version}, ${i}, ${seg}, ${`p${i}`}, ${`${title} ${i + 1}`}, 'added')`;
      }
      const at = { segments: [0], confidence: 0.9 };
      await sql`insert into document_profiles (version_id, profile, kinds, terms, input_hash, prompt_version) values (${version}, ${sql.json(
        {
          ...{
            dates: {},
            identifiers: {},
            stance: [],
            kinds: [{ value: 'letter', ...at }],
            title: { value: title, ...at },
          },
          ...{
            authors: { value: [title], ...at },
            subjects: { value: [title], ...at },
            issuer: { value: title, ...at },
          },
          applies_to: { value: { text: texts[0], entities: [title] }, ...at },
          type_specific: { sender: { value: title, ...at } },
        } as never,
      )}, '{letter}', ${[normName(title)]}, 'x', 'x')`;
      await sql`insert into document_names (document_id, name) values (${id}, ${normName(title)})`;
      await sql`insert into events (kind, actor, subject_type, subject_id, title, required_audiences, level) values ('document.added', 'system', 'document', ${id}, ${title}, ${[audience]}, 0)`;
      await sql`insert into names_given (document_id, short, name, printed) values (${id}, ${normName(title)}, ${normName(`${title} order`)}, ${`${title} order`})`;
      await sql`insert into passage_refs (segment_id, n, document_id, name, printed, place, said) values (${`seg_${id}_0`}, 0, ${id}, ${normName(`${title} order`)}, ${`${title} order`}, null, ${`the ${title} order`})`;
    };
    await source(
      'doc_open',
      'Harbour letters',
      all,
      [],
      ['Robin Vale asked on 4 May 2025 why the crane stops.', 'The belt was replaced.'],
    );
    await source(
      'doc_closed',
      `${CLOSED} letters`,
      closed,
      ['grp_closed'],
      [`Nadia Orlo of ${CLOSED} asked on 6 May 2025 why the crane stops.`, `The ${CLOSED} nets were paid for.`],
    );
    // Handed in to be worked from: its audience is its bringer's, and what is made of it is everybody's.
    const back = await acl.keptAudience(all, insider);
    const doc = `doc_${KEPT}`;
    await source(
      doc,
      'Magpie notes',
      back,
      [],
      ['Magpie: the nets are mended on Mondays by Ines Holm.', 'Magpie: a net costs 40.'],
    );
    await sql`insert into document_versions (id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq, uploaded_by, original_open)
              values (${`ver_${KEPT}_waiting`}, ${col}, 'Magpie waiting.txt', 'txt', 10, ${KEPT}, ${`k/${KEPT}`}, 'failed', 1, ${insider}, false)`;
    await sql`insert into document_relations (id, from_document_id, to_document_id, kind, status, decided_by, note) values ('rel_kept', 'doc_open', ${doc}, 'same_subject', 'confirmed', 'rule', 'Both on magpie nets')`;
    const spaced = acl.spaceAudience(SPACE);
    await sql`insert into audiences (id, key, name, principals) values (${spaced}, 'nest', 'Nest', ${[`space:${SPACE}`]})`;
    await sql`insert into collections (id, name, description, audience_id, level, kind, ai_publish) values (${SPACE}, 'Nest', '', ${spaced}, 0, 'space', 'auto')`;
    await sql`insert into space_members (space_id, principal, role) values (${SPACE}, ${`user:${insider}`}, 'owner')`;
    await source(
      'doc_spaced',
      `${SPACED} letters`,
      spaced,
      [],
      [`Nadia Orlo of ${SPACED} asked on 7 May 2025 why the crane stops.`, `The ${SPACED} ropes were paid for.`],
      SPACE,
    );
    const sha = createHash('sha256').update('waiting').digest('hex');
    await sql`insert into document_versions (id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq, security, folder_id, uploaded_by, error)
              values ('ver_waiting', ${col}, ${`${CLOSED} waiting.txt`}, 'txt', 10, ${sha}, ${`k/${sha}`}, 'failed', 1, '{grp_closed}', 'fld_in', ${insider}, ${`${CLOSED} could not be read`})`;
    await sql`insert into document_relations (id, from_document_id, to_document_id, kind, status, decided_by, note) values ('rel_a', 'doc_open', 'doc_closed', 'same_subject', 'uncertain', 'rule', ${`both on ${CLOSED}`})`;

    // Who works where and what comes when, as each source tells it (people/).
    const directory = async (doc: string, name: string, what: string) => {
      const seat = { person: name, units: ['Harbour', `${what} crew`], post: `${what} lead`, listed: true };
      const phone = { phones: [{ name: null, number: '555-0100' }] };
      const none = { rank: null, about: what, traits: [], also: [], key: null, reports_to: null, row: 0 };
      const span = { state: 'now', from: null, until: null };
      const due = [{ weekdays: [1, 2] }, { on: new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10) }];
      const duty = { who: name, what: `${what} meeting`, when: 'soon', due };
      const rest = { deadline: false, time: null, place: `${what} room`, to: null, form: null };
      const seg = { segment_id: `seg_${doc}_0` };
      const rows = [
        { kind: 'seat', said: { ...seat, contact: phone, ...none, ...span, ...seg } },
        { kind: 'duty', said: { ...duty, ...rest, ...seg } },
        { kind: 'role', said: { name: `${what} warden`, is: name, ...seg } },
      ];
      await sql`insert into people_readings (version_id, reading, found) values (${`ver_${doc}`}, 1, ${rows.length})`;
      for (const [ordinal, { kind, said }] of rows.entries())
        await sql`insert into people_said (document_id, id, version_id, ordinal, kind, segment_id, said)
                  values (${doc}, ${`${kind}_${doc.slice(4).replace(KEPT, 'back')}`}, ${`ver_${doc}`}, ${ordinal}, ${kind}, ${`seg_${doc}_0`}, ${sql.json(said as never)})`;
    };
    await directory('doc_open', 'Robin Vale', 'crane');
    await directory('doc_closed', `Nadia ${CLOSED}`, `${CLOSED} nets`);
    await directory(`doc_${KEPT}`, 'Ines Holm', 'mended nets');
    await directory('doc_spaced', `Nadia ${SPACED}`, `${SPACED} ropes`);

    await sql`insert into record_themes (id, audience_id, level, name, name_norm) values ('thm_open', ${all}, 0, 'Crane', 'crane'), ('thm_closed', ${closed}, 0, ${`${CLOSED} nets`}, ${normName(`${CLOSED} nets`)})`;
    const record = (id: string, doc: string, title: string, who: string, on: string, theme: string) => sql`
      insert into records (id, document_id, version_id, ordinal, kind, title, raised_by, raised_norm, raised_on, asked, handled_by, state, passages, theme_id, materials, fields)
      values (${id}, ${doc}, ${`ver_${doc}`}, 0, ${doc === 'doc_closed' ? `${CLOSED} question` : 'question'}, ${title}, ${who}, ${normName(who)}, ${on}, ${title}, ${`${title} desk`}, 'open', '{0}', ${theme},
              ${sql.json([{ name: title, as: 'text', at: 1 }] as never)}, ${sql.json([{ name: 'Place', value: title }] as never)})`;
    await record('rec_open', 'doc_open', 'Crane stops', 'Robin Vale', '2025-05-04', 'thm_open');
    await sql`insert into record_themes (id, audience_id, level, name, name_norm) values ('thm_spaced', ${spaced}, 0, ${`${SPACED} ropes`}, ${normName(`${SPACED} ropes`)})`;
    await record('rec_spaced', 'doc_spaced', `${SPACED} ropes paid for`, `Nadia ${SPACED}`, '2025-05-07', 'thm_spaced');
    await record('rec_closed', 'doc_closed', `${CLOSED} nets paid for`, `Nadia ${CLOSED}`, '2025-05-06', 'thm_closed');

    const { id: agent } = await (await import('../src/agents/store.ts')).defaultAgent();
    const page = async (
      id: string,
      topic: string,
      kind: string,
      doc: string | null,
      title: string,
      readers: string[],
      docs: string[],
      text: string,
    ) => {
      const segs = docs.map((d) => `seg_${d}_0`);
      await sql`insert into topics (id, kind, document_id, name, name_norm, dirty) values (${topic}, ${kind}, ${doc}, ${title}, ${normName(title)}, true) on conflict (id) do nothing`;
      await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary, status)
                values (${id}, ${topic}, ${readers.join('+')}, ${readers}, 0, ${title}, ${normName(title)}, ${text}, 'published')`;
      await sql`insert into revisions (id, article_id, seq, title, summary, body, meta, evidence_segment_ids, evidence_document_ids, required_audiences, level, input_hash, change_kind, note, author)
                values (${`rev_${id}`}, ${id}, 1, ${title}, ${text}, ${`${text} [@${segs[0]}]\n\n## More\n\n${text} [[Harbour letters]]`}, '{}', ${segs}, ${docs}, ${readers}, 0, 'x', 'create', ${text}, ${`agent:${agent}`})`;
      await sql`update articles set current_revision_id = ${`rev_${id}`} where id = ${id}`;
      await sql`insert into article_names (article_id, name, norm, kind) values (${id}, ${title}, ${normName(title)}, 'title')`;
      for (const d of docs)
        await sql`insert into topic_evidence (topic_id, segment_id, document_id) values (${topic}, ${`seg_${d}_0`}, ${d}) on conflict do nothing`;
    };
    await page(
      'art_open',
      'top_open',
      'doc',
      'doc_open',
      'Harbour letters',
      [all],
      ['doc_open'],
      'Letters of the harbour.',
    );
    await page(
      'art_closed',
      'top_closed',
      'doc',
      'doc_closed',
      `${CLOSED} letters`,
      [closed],
      ['doc_closed'],
      `Letters of ${CLOSED}.`,
    );
    await page(
      'art_spaced',
      'top_spaced',
      'doc',
      'doc_spaced',
      `${SPACED} letters`,
      [spaced],
      ['doc_spaced'],
      `Letters of ${SPACED}.`,
    );
    await sql`insert into topics (id, kind, name, name_norm, space_id) values ('top_spaced_crane', 'concept', 'Crane', 'crane', ${SPACE})`;
    await page(
      'art_spaced_crane',
      'top_spaced_crane',
      'concept',
      null,
      'Crane',
      [spaced],
      ['doc_spaced'],
      `It stopped ${SPACED} in May.`,
    );
    await page('art_few', 'top_crane', 'concept', null, 'Crane', [all], ['doc_open'], 'It stopped in May.');
    await page(
      'art_full',
      'top_crane',
      'concept',
      null,
      'Crane',
      both,
      ['doc_open', 'doc_closed'],
      `It stopped ${CLOSED} in May.`,
    );
    await page(
      'art_post',
      'top_post',
      'post',
      null,
      `What ${CLOSED} asks`,
      both,
      ['doc_open', 'doc_closed'],
      `A post on ${CLOSED}.`,
    );
    for (const [id, topic, variant, title, readers] of [
      ['prp_open', 'top_open', all, 'Harbour letters', [all]],
      ['prp_closed', 'top_closed', closed, `${CLOSED} letters`, [closed]],
    ] as const)
      await sql`
        insert into proposals (id, topic_id, variant_key, title, summary, body, required_audiences, level, change_kind, evidence_segment_ids, evidence_document_ids, input_hash, fingerprint, author_profile_id, author_profile_version)
        values (${id}, ${topic}, ${variant}, ${title}, ${title}, ${title}, ${[...readers]}, 0, 'update', '{}', '{}', ${id}, ${id}, ${agent}, 1)`;

    const noted = `The nets are mended on Mondays. [@seg_${doc}_0]\n\n{{원문:seg_${doc}_1}}\n\n## Prices\n\nA net costs 40. [@seg_${doc}_1][@seg_doc_open_0] {{개정:ver_${doc}}}`;
    await page('art_notes', 'top_notes', 'doc', doc, 'Notes on nets', [all], [doc], noted);
    await page('art_nets', 'top_nets', 'concept', null, 'Nets', [all], ['doc_open', doc], noted);
    await page('art_mending', 'top_mending', 'post', null, 'When nets are mended', [all], ['doc_open', doc], noted);
    await sql`update articles set summary = ${`Nets are mended. [@seg_${doc}_0]`} where id = any(${['art_notes', 'art_nets', 'art_mending']})`;
    await sql`update revisions set note = ${`Nets. [@seg_${doc}_0]`}, evidence_segment_ids = ${[`seg_${doc}_0`, `seg_${doc}_1`, 'seg_doc_open_0']}, meta = ${sql.json(
      {
        amendments: [{ id: `ver_${doc}`, version_id: `ver_${doc}`, document_id: doc }],
        conflicts: {
          items: [
            {
              topic: 'Nets',
              a: { segment_id: `seg_${doc}_0`, quote: 'Magpie' },
              b: { segment_id: 'seg_doc_open_0', quote: 'Robin' },
            },
          ],
        },
      } as never,
    )} where article_id = any(${['art_notes', 'art_nets', 'art_mending']})`;
    // The pages a post was written from stand under it: each reader is named those they may read.
    await sql`update revisions set meta = meta || ${sql.json({ post: { by: agent, items: ['top_nets', 'top_closed', 'top_spaced', 'top_crane', 'top_open', 'thr_open'] } } as never)} where article_id = 'art_mending'`;
    for (const id of ['art_notes', 'art_nets', 'art_mending'])
      await sql`insert into events (kind, actor, subject_type, subject_id, title, required_audiences, level, data) values ('article.created', 'agent:writer', 'article', ${id}, 'Nets', ${[all]}, 0, ${sql.json({ revision_id: `rev_${id}`, seq: 1, document_ids: [doc] } as never)})`;
    // What a check left out of a page, and why, is in the words of the source.
    await sql`update revisions set stats = ${sql.json({ verify: { ok: 1 }, held: [{ why: 'unverified', line: 'Magpie: a net costs 40.' }] } as never)} where article_id = 'art_nets'`;
    await sql`insert into community_boards (id, slug, name) values ('brd_a', 'quay', 'The quay') on conflict do nothing`;
    const thread = (id: string, title: string, readers: string[], docs: string[]) => sql`
      insert into community_threads (id, board_id, title, body, flair, author_id, origin, required_audiences, evidence_segment_ids, evidence_document_ids, comment_count)
      values (${id}, 'brd_a', ${title}, ${title}, 'question', ${agent}, ${sql.json({ kind: 'segment', id: `seg_${docs[0]}_0`, title } as never)}, ${readers}, ${docs.map((d) => `seg_${d}_0`)}, ${docs}, 2)`;
    await thread('thr_open', 'Why does the crane stop?', [all], ['doc_open']);
    await thread('thr_closed', `Why does ${CLOSED} ask?`, both, ['doc_closed']);
    await sql`
      insert into community_threads (id, board_id, title, body, flair, author_id, origin, required_audiences, evidence_segment_ids, evidence_document_ids, comment_count)
      values ('thr_nets', 'brd_a', 'When are nets mended?', ${`On Mondays? [@seg_${doc}_0]`}, 'question', ${agent}, ${sql.json({ kind: 'segment', id: `seg_${doc}_0`, title: 'Magpie notes 1', quote: 'Magpie: the nets' } as never)}, ${[all]}, ${[`seg_${doc}_0`]}, ${[doc]}, 1)`;
    // Raised by words a page had before they were put in others: the quote stands nowhere any more.
    await sql`
      insert into community_threads (id, board_id, title, body, flair, author_id, origin, required_audiences, evidence_segment_ids, evidence_document_ids, comment_count)
      values ('thr_quoted', 'brd_a', 'What does a net cost?', 'Is it still 40?', 'question', ${agent}, ${sql.json({ kind: 'article', article_id: 'art_nets', title: 'Nets', quote: 'By the Magpie notes, a net costs 40.' } as never)}, ${[all]}, ${[`seg_${doc}_1`]}, ${[doc]}, 0)`;
    const comment = (
      id: string,
      on: string,
      target: string,
      body: string,
      readers: string[],
      by: [string, string],
    ) => sql`
      insert into comments (id, target_type, target_id, author_type, author_id, body, role, required_audiences) values (${id}, ${on}, ${target}, ${by[0]}, ${by[1]}, ${body}, 'comment', ${readers})`;
    await comment('cmt_open', 'thread', 'thr_open', 'The belt was worn.', [all], ['user', reader]);
    await comment('cmt_closed', 'thread', 'thr_open', `${CLOSED} paid.`, both, ['agent', agent]);
    await comment('cmt_page', 'page', 'top_crane', `${CLOSED} paid for it.`, both, ['user', insider]);

    await comment('cmt_nets', 'thread', 'thr_nets', `On Mondays. [@seg_${doc}_0]`, [all], ['agent', agent]);
    await sql`update comments set evidence_segment_ids = ${[`seg_${doc}_0`]}, evidence_document_ids = ${[doc]} where id = 'cmt_nets'`;
    for (const user of [boss, reader])
      await sql`insert into notifications (user_id, kind, subject_type, subject_id, title, required_audiences) values (${user}, 'reply', 'thread', 'thr_closed', ${`Why does ${CLOSED} ask?`}, ${both})`;
    for (const [kind, key] of [
      ['parse', 'ver_waiting'],
      ['records', 'doc_closed'],
      ['profile', 'doc_closed'],
      ['write', 'top_closed'],
      ['themes', `${closed}@0`],
      ['records', 'doc_spaced'],
      ['write', 'top_spaced'],
      ['profile', doc],
      ['themes', `${spaced}@0`],
    ] as const)
      await sql`insert into tasks (kind, key, status, last_error, finished_at) values (${kind}, ${key}, 'failed', ${`${key.includes('spaced') || key.startsWith(spaced) ? SPACED : CLOSED} went wrong`}, now())`;

    for (const who of ['boss', 'reader', 'insider']) {
      const res = await app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ login: who, password: `${who}-password-1` }),
      });
      cookies[who] = res.headers.get('set-cookie')!.split(';')[0]!;
    }

    // Every id there is, for every place in a route that takes one.
    const ids = [
      ...(await sql<{ id: string }[]>`
        select id from documents union all select id from document_versions union all select id from segments union all select id from articles
        union all select id from topics union all select id from community_threads union all select id from proposals union all select id from groups
        union all select id from editor_profiles union all select id from collections union all select id::text from tasks`),
    ].map((r) => r.id);
    const taken = (name: string, before: string): string[] => {
      if (name === 'n') return ['1'];
      if (name === 'hash') return ['0123456789abcdef'];
      if (name === 'picture') return ['1'];
      if (name === 'board') return ['quay'];
      if (before === 'people')
        return ['Crane', 'Harbour letters', 'Robin Vale', 'Ines Holm', `Nadia ${CLOSED}`, `Nadia ${SPACED}`];
      if (name === 'title' || name === 'name') return ['Crane', 'Harbour letters'];
      if (name === 'file')
        return before === 'sitemaps'
          ? [`articles-${all}.xml`, `articles-${closed}.xml`]
          : ['art_closed.png', 'art_full.png', 'thr_closed.png'];
      if (before === 'a') return ids.flatMap((id) => (id.startsWith('art_') ? [id, `${id}.md`, `${id}.json`] : []));
      return ids;
    };
    const routes = [...new Set(app.routes.filter((r) => r.method === 'GET').map((r) => r.path))].filter(
      (p) => !LEFT_OUT.test(p),
    );
    paths = routes.flatMap((route) =>
      route.split('/').reduce<string[]>(
        (soFar, part, i, parts) => {
          if (!i) return soFar;
          const name = /^:(\w+)/.exec(part)?.[1];
          return soFar.flatMap((p) =>
            (name ? taken(name, parts[i - 1]!) : [part]).map((x) => `${p}/${encodeURIComponent(x)}`),
          );
        },
        [''],
      ),
    );
    const words = ['crane', 'letters', 'nets paid for', 'Nadia', 'harbour', 'waiting'].map(encodeURIComponent);
    for (const p of [
      '/api/search',
      '/api/suggest',
      '/api/agent/search',
      '/api/agent/records',
      '/api/cases',
      '/api/cases.csv',
      '/api/people',
      '/api/people.csv',
      '/api/calendar',
      '/api/calendar.ics',
      '/api/wiki',
      '/api/documents',
      '/api/blog',
      '/api/community/threads',
      '/search',
    ])
      for (const w of words) paths.push(`${p}?q=${w}`);
    for (const id of ids)
      paths.push(
        ...['article', 'document', 'segment', 'thread'].map((kind) => `/api/agent/open?ref=${kind}:${id}`),
        `/api/comments?article=${id}`,
        `/api/comments?thread=${id}`,
        `/api/drive?folder=${id}`,
      );
    for (const show of ['pages', 'changes', 'people', 'documents', 'all']) paths.push(`/api/events?show=${show}`);
    for (const ask of ['state=open', 'on=2025-05', 'who=nadiaorlo', 'offset=0'])
      paths.push(`/api/cases?${ask}`, `/api/cases.csv?${ask}`);
  });

  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await new Promise<void>((done) => engine.close(() => done()));
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it.each(ASKERS)('is told by no route to one who may not read it: %s', async (who) => {
    expect(paths.length).toBeGreaterThan(500);
    expect(await told(who)).toEqual([]);
  });

  it.each(ASKERS)('nor what is in a space, to anybody outside it: %s', async (who) => {
    expect(await told(who, SPACED)).toEqual([]);
  });
  it('nor to its owner, by anything but the list of its files', async () => {
    expect(await told('insider', SPACED)).toEqual([`/api/spaces/${SPACE}`]);
  });

  it.each(ASKERS)('nor what is worked from and not shown, though what is made of it is: %s', async (who) => {
    expect(await told(who, KEPT)).toEqual([]);
    const read = await told(who, 'mended');
    for (const p of [
      '/api/articles/art_nets',
      '/api/articles/art_notes',
      '/a/art_nets.md',
      '/api/blog',
      '/api/community/threads',
      '/api/people',
      '/api/people.csv',
      '/api/units',
      '/api/calendar',
      '/api/calendar.ics',
      '/api/calendar/next',
    ])
      expect(read, p).toContain(p);
  });
  it('names the pages behind a post, each reader those they may read', async () => {
    const behind = async (who: string) => {
      const read = (await (await get(who, '/api/articles/art_mending')).json()) as {
        post: { pages: { id: string }[] };
      };
      return read.post.pages.map((p) => p.id);
    };
    expect(await behind('reader')).toEqual(['art_nets', 'art_few', 'art_open']);
    expect(await behind('insider')).toEqual(['art_nets', 'art_closed', 'art_full', 'art_open']);
  });
  it('and only the source itself is there for whoever brought it in', async () => {
    const found = await told('insider', KEPT);
    expect(found).toContain(`/api/documents/doc_${KEPT}`);
    expect(
      found.filter((p) => /^\/(api\/)?(a|articles|blog|community|wiki)\b/.test(p)),
      'what is written from it reads the same to all',
    ).toEqual([]);
    // An assistant's answers are read by others: it is given none of it, whoever it works for.
    expect(found.filter((p) => p.startsWith('/api/agent'))).toEqual([]);
  });

  it('is told inside the space to those who are in it, and nothing of the wiki with it', async () => {
    const at = `/s/${SPACE}`;
    const found = await told('insider', SPACED, at);
    for (const p of [
      '/api/cases',
      '/api/cases.csv',
      '/api/documents',
      '/api/documents/doc_spaced',
      '/api/articles/art_spaced',
      '/api/people',
      '/api/calendar',
    ])
      expect(found, p).toContain(p);
    expect(await told('insider', SHARED, at)).toEqual([]);
    expect(await told('insider', CLOSED, at)).toEqual([]);
    // To anybody else there is no such place.
    for (const who of ASKERS) expect(await told(who, SPACED, at)).toEqual([]);
    expect((await get('reader', `${at}/api/me`)).status).toBe(404);
    expect((await get('guest', `${at}/api/me`)).status).toBe(404);
    expect([...failed]).toEqual([]);
  });

  it('is there for those who may read it, so that the word is looked for where it would stand', async () => {
    const found = await told('insider');
    for (const p of [
      '/api/cases',
      '/api/cases.csv',
      '/api/documents',
      '/api/documents/doc_closed',
      '/a/art_closed.md',
      '/api/community/threads',
      '/api/blog',
      '/api/people',
      '/api/people.csv',
      '/api/units',
      '/api/calendar',
      '/api/calendar.ics',
      '/api/calendar/next',
    ])
      expect(found, p).toContain(p);
    expect(found.length).toBeGreaterThan(25);
    // An answer that failed says nothing of what it would have told.
    expect([...failed]).toEqual([]);
  });

  it('is marked as kept from others wherever those who may read it are shown it, and what everybody reads is not', async () => {
    const json = async <T>(path: string) => (await (await get('insider', path)).json()) as T;
    type Listed = { title: string; restricted?: boolean };
    const lists = {
      posts: (await json<{ posts: Listed[] }>('/api/blog')).posts,
      threads: (await json<{ threads: Listed[] }>('/api/community/threads')).threads,
      sources: (await json<{ sources: Listed[] }>('/api/wiki/front')).sources,
    };
    for (const [name, rows] of Object.entries(lists)) {
      const marked = rows.filter((r) => r.restricted);
      expect(marked.length, name).toBeGreaterThan(0);
      for (const r of rows.filter((x) => JSON.stringify(x).includes(CLOSED))) expect(r.restricted, name).toBe(true);
    }
    expect(lists.sources.filter((r) => !r.restricted).length).toBeGreaterThan(0);
    // The page names who may read it.
    const page = await json<{ restricted: boolean; readers?: string[] }>('/api/articles/art_closed');
    expect(page).toMatchObject({ restricted: true, readers: [expect.any(String)] });
    expect(await json<object>('/api/articles/art_open')).toMatchObject({ restricted: false });
    // So does the file taken from it, and what an assistant is given to pass on.
    expect(await (await get('insider', '/a/art_closed.md')).text()).toMatch(/^restricted: true$/m);
    expect(await (await get('insider', '/a/art_open.md')).text()).not.toMatch(/^restricted:/m);
    const { agentOpen } = await import('../src/api/agent.ts');
    const { viewerFromLogin } = await import('../src/auth/session.ts');
    const insider = (await viewerFromLogin('insider'))!;
    for (const ref of ['article:art_closed', 'document:doc_closed'])
      expect(await agentOpen(insider, ref), ref).toMatchObject({ restricted: true });
    for (const ref of ['article:art_open', 'document:doc_open'])
      expect(await agentOpen(insider, ref), ref).not.toHaveProperty('restricted');
    // An open thread with one reply that is not everybody's is not everybody's to pass on whole.
    const { threadRecord } = await import('../src/api/social-record.ts');
    expect(await threadRecord(insider, 'thr_open', '')).toMatchObject({ restricted: true });
    expect(await threadRecord((await viewerFromLogin('reader'))!, 'thr_open', '')).not.toHaveProperty('restricted');
  });

  it('is told of, by its refs, to nobody who may not read it, for a platform that kept what another was given', async () => {
    const refs = [
      'article:art_open',
      'article:art_closed',
      'document:doc_open',
      'document:doc_closed',
      'thread:thr_open',
    ];
    const asked = `/api/agent/readable?refs=${[...refs, 'thread:thr_closed', 'article:art_none', 'what'].join(',')}`;
    const readable = async (who: string) => ((await (await get(who, asked)).json()) as { readable: string[] }).readable;
    expect(await readable('insider')).toEqual([...refs, 'thread:thr_closed']);
    expect(await readable('reader')).toEqual(['article:art_open', 'document:doc_open']);
    expect(await readable('guest')).toEqual(['article:art_open', 'document:doc_open']);
  });

  it('counts for a reader the cases of the sources that reader may read, and for an administrator who reads all, all', async () => {
    const counted = async (who: string) => ((await (await get(who, '/api/cases')).json()) as { all: number }).all;
    expect([await counted('guest'), await counted('reader'), await counted('boss'), await counted('insider')]).toEqual([
      1, 1, 1, 2,
    ]);
    // So are an assistant's words of what there is to ask about.
    const instructed = async (who: string) => {
      const asked = { method: 'POST', headers: { cookie: cookies[who]!, 'content-type': 'application/json' } };
      const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
      return (await app.request('/mcp', { ...asked, body })).text();
    };
    expect(await instructed('reader')).toContain('question: 1 (1 open), 2025-05-04 to 2025-05-04');
    expect(await instructed('reader')).not.toContain(CLOSED);
    expect(await instructed('insider')).toContain(`${CLOSED} question: 1`);
    await (await import('../src/settings.ts')).setSetting('access.admins', 'all', null);
    (await import('../src/auth/session.ts')).forgetViewers();
    expect(await counted('boss')).toBe(2);
    expect(await counted('reader')).toBe(1);
    const seen = await told('boss');
    expect(seen).toEqual(expect.arrayContaining(['/api/documents/doc_closed', '/a/art_closed.md', '/api/cases']));
    // What is in a space is read in the space, by such an administrator too, who changes nothing there.
    expect(await told('boss', SPACED)).toEqual([`/api/spaces/${SPACE}`]);
    expect(await told('boss', SPACED, `/s/${SPACE}`)).toContain('/api/documents/doc_spaced');
    const me = (await (await get('boss', `/s/${SPACE}/api/me`)).json()) as { can_upload: boolean; can_edit: boolean };
    expect(me).toMatchObject({ can_upload: false, can_edit: false });
  });
});
