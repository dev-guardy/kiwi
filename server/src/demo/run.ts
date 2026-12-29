/**
 * `cli demo run`: the demo pipeline, in the database and index the environment names (the
 * demo's own: scripts/demo/run.mts sets them). It never runs against the development database.
 *
 *   base        the corpus, less its amended editions, read and written up; then a
 *               person adds a line of their own to the regulation's page
 *   amendment   the amended editions arrive (the city regulation's, and the Dongbu
 *               District rules' under a file name of their own); the wiki is brought up
 *               to date, the person's line kept
 *   patrol-1/2  two patrol rounds; the second has nothing new to work on
 *   control     an administrator edits a page and undoes it, locks one page against the
 *               agents, holds another for review, and uploads a draft that will be withdrawn;
 *               then approves part of the proposal the review produced
 *   access      the members-only collection is given to the administrator alone and back,
 *               and the draft is deleted; pages derived from both must follow
 *
 * Each phase runs the worker until the queue is empty. When the model spend reaches the cap
 * (DEMO_MAX_USD, DEMO_MAX_TOKENS) the agents are paused the way an administrator pauses them,
 * the phase ends with what was written, and later phases are not run.
 * What happened is written to DATA_DIR/demo-run.json for the evaluation suite.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ALL_AUDIENCE_ID, ensureAudience } from '../auth/acl.ts';
import { createUser, startSession } from '../auth/session.ts';
import { changedHunks, compose, type Hunk } from '../compile/change.ts';
import { PATROL_KEY, patrolMinutes } from '../compile/patrol.ts';
import { config } from '../config.ts';
import { migrate, sql } from '../db.ts';
import { DEMO_DIR, loadExpectations } from '../eval/suite/expect.ts';
import { DEMO_MEMBER } from '../eval/suite/search.ts';
import { registerUpload } from '../ingest/upload.ts';
import { currentPause, setPause } from '../pause.ts';
import { seed } from '../seed.ts';
import { buildWorker } from '../tasks/handlers.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND, enqueueWrite } from '../tasks/schedule.ts';
import { randomId } from '../util/ids.ts';
import { errorMessage } from '../util/log.ts';
import { type DemoRun, type PageSnapshot, type PhaseRecord, runPath, writeRun } from './record.ts';

const MEMBER_PASSWORD = process.env.DEMO_MEMBER_PASSWORD || 'kiwi-demo';
const COLLECTIONS = { demo: 'Demo', members: 'Demo (members only)' } as const;

/** The development database and index are never the demo's. */
export function assertDemoTarget(): void {
  const db = new URL(config.databaseUrl).pathname.slice(1);
  if (db === 'kiwi' || config.indexPrefix === 'kiwi')
    throw new Error(
      `refusing to run the demo against database "${db}" / index prefix "${config.indexPrefix}": use pnpm demo, which sets the demo's own`,
    );
}

const now = async (): Promise<string> => (await sql<{ t: Date }[]>`select clock_timestamp() as t`)[0]!.t.toISOString();

async function spend(since?: string) {
  const [r] = await sql<{ calls: number; tokens: number; usd: number }[]>`
    select count(*)::int as calls, coalesce(sum(prompt_tokens + completion_tokens), 0)::int as tokens, coalesce(sum(cost_usd), 0)::float as usd
    from llm_calls ${since ? sql`where created_at >= ${since}` : sql``}`;
  return r!;
}

async function collection(name: string, audience: string): Promise<string> {
  await sql`insert into collections (id, name, description, audience_id, level)
            values (${randomId('col')}, ${name}, ${'KiWi demo corpus (fictional documents written for this project)'}, ${audience}, 0)
            on conflict (name) where kind = 'shared' do nothing`;
  return (await sql<{ id: string }[]>`select id from collections where kind = 'shared' and name = ${name}`)[0]!.id;
}

async function snapshot(): Promise<PageSnapshot> {
  const rows = await sql<{ id: string; revision_id: string; documents: string[]; segments: string[] | null }[]>`
    select a.id, a.current_revision_id as revision_id, r.evidence_document_ids as documents,
           (select array_agg(c.segment_id) from citations c where c.revision_id = r.id) as segments
    from articles a join revisions r on r.id = a.current_revision_id`;
  return Object.fromEntries(
    rows.map((r) => [r.id, { revision_id: r.revision_id, documents: r.documents, segments: r.segments ?? [] }]),
  );
}

export async function runDemo(): Promise<DemoRun> {
  assertDemoTarget();
  if (!config.llm.baseUrl || !config.llm.model)
    throw new Error(
      'no writer model: set LLM_BASE_URL and LLM_MODEL in .env (docs/DEMO.md), or load a finished wiki with `cli sample load en`',
    );
  await migrate();
  await seed();
  // The control steps go through the API: load it now, so that a server that cannot start fails
  // before anything is spent, and every step later runs the code the run started with.
  await import('../api/app.ts');
  if ((await patrolMinutes()) > 0)
    throw new Error('PATROL_MINUTES must be 0 for the demo: its patrol rounds are run on purpose, one at a time');
  const { expect, filesDir } = await loadExpectations();
  const members = await ensureAudience(['members'], 'Members');
  const cols = {
    demo: await collection(COLLECTIONS.demo, ALL_AUDIENCE_ID),
    members: await collection(COLLECTIONS.members, members),
  };
  await createUser({ login: DEMO_MEMBER, name: 'Demo member', password: MEMBER_PASSWORD });

  const cap = {
    usd: Number(process.env.DEMO_MAX_USD || 0.5),
    tokens: Number(process.env.DEMO_MAX_TOKENS || 4_000_000),
  };
  const run: DemoRun = {
    started_at: await now(),
    complete: false,
    cap,
    models: {
      llm: config.llm.model,
      vision: !!config.vision.model,
      embedding: !!config.embedding.baseUrl,
      rerank: !!config.rerank.baseUrl,
    },
    collections: cols,
    uploads: [],
    phases: [],
    snapshots: {},
    control: {},
  };
  const save = () => writeRun(run);
  await save();

  const upload = async (phase: 'base' | 'amendment') => {
    for (const [file, fx] of Object.entries(expect.files)) {
      if (fx.phase !== phase) continue;
      const collectionId = cols[fx.collection];
      try {
        const r = await registerUpload({
          collectionId,
          filename: file,
          data: new Uint8Array(await readFile(join(filesDir, file))),
        });
        run.uploads.push({ file, collection: fx.collection, version_id: r.versionId, duplicate: r.duplicate });
        console.log(`${r.duplicate ? 'duplicate' : 'queued   '}  ${file}`);
      } catch (e) {
        // A file the server refuses is part of what the demo shows: it is recorded, not fatal.
        run.uploads.push({
          file,
          collection: fx.collection,
          version_id: '',
          duplicate: false,
          error: errorMessage(e),
          reason: (e as { reason?: string }).reason,
        });
        console.log(`refused    ${file}: ${errorMessage(e)}`);
      }
    }
  };

  /** Run the worker until the queue is empty, or until the cap is reached. Returns false when capped. */
  const phase = async (
    name: PhaseRecord['name'],
    before?: () => Promise<void>,
    opts: { patrol?: boolean } = {},
  ): Promise<boolean> => {
    const p: PhaseRecord = { name, started_at: await now(), calls: 0, tokens: 0, cost_usd: 0 };
    run.phases.push(p);
    await save();
    console.log(`\n── ${name}`);
    await before?.();
    const worker = buildWorker(undefined, undefined, { patrol: opts.patrol });
    let checking = false;
    const watch = setInterval(() => {
      if (checking || run.capped) return;
      checking = true;
      void spend()
        .then(async (s) => {
          if (s.usd < cap.usd && s.tokens < cap.tokens) return;
          const reason =
            s.usd >= cap.usd
              ? `US$${s.usd.toFixed(4)} spent, cap US$${cap.usd}`
              : `${s.tokens} tokens used, cap ${cap.tokens}`;
          run.capped = { at: await now(), phase: name, reason };
          p.capped = true;
          console.log(`cost cap reached (${reason}): pausing the agents`);
          await setPause(true, { id: null, name: 'demo' }, `demo cost cap: ${reason}`);
        })
        .catch(() => {})
        .finally(() => (checking = false));
    }, 2000);
    const progress = setInterval(() => {
      void sql<{ kind: string; n: number; later: number; until: Date | null; retried: number }[]>`
        select kind, count(*)::int as n, count(*) filter (where status = 'queued' and run_after > now())::int as later,
               max(run_after) filter (where status = 'queued' and run_after > now()) as until, count(*) filter (where attempts > 0)::int as retried
        from tasks where status in ('queued', 'running') group by kind`
        .then(async (rows) => {
          const s = await spend(p.started_at);
          const waits = (r: (typeof rows)[number]) =>
            [
              r.later ? `${r.later} due by ${r.until?.toISOString().slice(11, 19)}` : '',
              r.retried ? `${r.retried} retried` : '',
            ]
              .filter(Boolean)
              .join(', ');
          console.log(
            `   ${rows.map((r) => `${r.kind} ${r.n}${waits(r) ? ` (${waits(r)})` : ''}`).join(', ') || 'finishing'} · ${s.calls} calls, US$${s.usd.toFixed(4)} this phase`,
          );
        })
        .catch(() => {});
    }, 15_000);
    try {
      await worker.drain(3000);
    } finally {
      clearInterval(watch);
      clearInterval(progress);
    }
    const s = await spend(p.started_at);
    Object.assign(p, { finished_at: await now(), calls: s.calls, tokens: s.tokens, cost_usd: s.usd });
    await save();
    console.log(`   done: ${s.calls} model calls, ${s.tokens} tokens, US$${s.usd.toFixed(4)}`);
    return !run.capped && !(await currentPause());
  };

  const patrolRound = () =>
    enqueue('patrol', PATROL_KEY, {}, { priority: BAND.patrol, maxAttempts: 1 }).then(() => undefined);

  let go = await phase('base', () => upload('base'));
  if (go) {
    await humanLine(run);
    run.snapshots.before_amendment = await snapshot();
    go = await phase('amendment', () => upload('amendment'));
    run.snapshots.after_amendment = await snapshot();
  }
  if (go) go = await phase('patrol-1', patrolRound, { patrol: true });
  if (go) go = await phase('patrol-2', patrolRound, { patrol: true });
  if (go) go = await phase('control', () => control(run));
  if (run.phases.some((p) => p.name === 'control')) await afterControl(run);
  if (go) go = await phase('access', () => access(run, expect.control.restricted_file));
  if (go) await stopTest(run);
  run.complete = go;
  run.finished_at = await now();
  await save();
  return run;
}

// ───────────────────────── control: what a person does ─────────────────────────

/** The page written for one document, readable by everyone. */
async function documentPage(
  file: string,
  avoid: string[],
): Promise<{ id: string; topic_id: string; title: string; revision_id: string } | undefined> {
  const rows = await sql<{ id: string; topic_id: string; title: string; revision_id: string; filename: string }[]>`
    select a.id, a.topic_id, a.title, a.current_revision_id as revision_id, v.filename
    from articles a join topics t on t.id = a.topic_id join documents d on d.id = t.document_id join document_versions v on v.id = d.current_version_id
    where t.kind = 'doc' and a.status <> 'retired' and a.current_revision_id is not null and a.required_audiences = ${[ALL_AUDIENCE_ID]}
    order by (v.filename = ${file}) desc, a.created_at`;
  return rows.find((r) => !avoid.includes(r.id));
}

type Call = (
  method: string,
  path: string,
  body?: unknown,
) => Promise<{ status: number; json: Record<string, unknown> }>;

/** The API as the signed-in user with this login would use it. */
async function signedIn(login: string): Promise<{ id: string; call: Call }> {
  const { app } = await import('../api/app.ts');
  const [user] = await sql<{ id: string }[]>`select id from users where login = ${login}`;
  if (!user) throw new Error(`no user ${login}`);
  const session = await startSession(user.id);
  return {
    id: user.id,
    call: async (method, path, body) => {
      const res = await app.request(path, {
        method,
        headers: { authorization: `Bearer ${session!.token}`, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
    },
  };
}

/** Pages that are pages for someone: every non-retired page whose current revision draws on the document. */
const pagesDrawingOn = (documentId: string) =>
  sql<{ id: string; title: string; required_audiences: string[] }[]>`
    select a.id, a.title, a.required_audiences from articles a join revisions r on r.id = a.current_revision_id
    where a.status <> 'retired' and ${documentId} = any(r.evidence_document_ids) order by a.id`;

async function control(run: DemoRun): Promise<void> {
  const { call } = await signedIn('admin');
  const used: string[] = [];

  // 1. An edit by a person, then undone.
  const e = await documentPage('dongbu-parking-rules.txt', used);
  if (e) {
    used.push(e.id);
    const rec: NonNullable<DemoRun['control']['edit']> = {
      article_id: e.id,
      title: e.title,
      original_seq: 0,
      original_revision_id: e.revision_id,
    };
    run.control.edit = rec;
    try {
      const src = await call('GET', `/api/articles/${e.id}/source`);
      if (src.status !== 200) throw new Error(`source: HTTP ${src.status}`);
      rec.original_seq = Number(src.json.seq);
      const line =
        config.contentLang === 'ko'
          ? '이 줄은 편집을 되돌릴 수 있음을 보이려고 시연 스크립트가 덧붙였다.'
          : 'This line was added by the demo script to show that an edit can be undone.';
      const ed = await call('POST', `/api/articles/${e.id}/edit`, {
        base_revision_id: src.json.revision_id,
        summary: src.json.summary,
        body: `${String(src.json.body).trimEnd()}\n\n${line}`,
        note: 'demo: an edit to undo',
      });
      if (ed.status !== 200) throw new Error(`edit: HTTP ${ed.status} ${JSON.stringify(ed.json).slice(0, 200)}`);
      rec.edit_revision_id = String(ed.json.revision_id);
      const rv = await call('POST', `/api/articles/${e.id}/revert`, {
        seq: rec.original_seq,
        reason: 'demo: undo the edit',
      });
      if (rv.status !== 200) throw new Error(`revert: HTTP ${rv.status} ${JSON.stringify(rv.json).slice(0, 200)}`);
      rec.revert_revision_id = String(rv.json.revision_id);
      console.log(`edited and reverted "${e.title}"`);
      // A second editor still holding the first revision saves over the page: refused, not saved over.
      const stale = await call('POST', `/api/articles/${e.id}/edit`, {
        base_revision_id: rec.original_revision_id,
        summary: src.json.summary,
        body: `${String(src.json.body).trimEnd()}\n\n${line}`,
        note: 'demo: a stale edit',
      });
      run.control.stale_edit = { article_id: e.id, status: stale.status };
    } catch (err) {
      rec.error = errorMessage(err);
    }
  }

  // Every file again, as a second import of the same folder would bring them: nothing new is taken in.
  try {
    const { expect, filesDir } = await loadExpectations();
    const since = await now();
    let duplicates = 0;
    const names = Object.keys(expect.files);
    for (const file of names) {
      const r = await registerUpload({
        collectionId: run.collections[expect.files[file]!.collection],
        filename: file,
        data: new Uint8Array(await readFile(join(filesDir, file))),
      }).catch(() => undefined);
      if (r?.duplicate) duplicates++;
    }
    const [t] = await sql<{ n: number }[]>`select count(*)::int as n from tasks where created_at >= ${since}`;
    run.control.again = { files: names.length, duplicates, new_tasks: t!.n };
  } catch (err) {
    run.control.again = { files: 0, duplicates: 0, new_tasks: 0, error: errorMessage(err) };
  }

  // 2. A page locked against the agents: "write again" is refused, and a write task leaves it alone.
  const l = await documentPage('rovedock-manual.pdf', used);
  if (l) {
    used.push(l.id);
    const rec: NonNullable<DemoRun['control']['lock']> = {
      article_id: l.id,
      title: l.title,
      revision_before: l.revision_id,
    };
    run.control.lock = rec;
    try {
      const m = await call('PUT', `/api/articles/${l.id}/ai-mode`, { mode: 'locked' });
      if (m.status !== 200) throw new Error(`ai-mode: HTTP ${m.status}`);
      rec.rebuild_refused = (await call('POST', `/api/articles/${l.id}/rebuild`, {})).status;
      // As if one of its sources had changed: the writer is asked to write it again.
      await enqueueWrite(l.topic_id, { force: true });
      console.log(`locked "${l.title}"`);
    } catch (err) {
      rec.error = errorMessage(err);
    }
  }

  // 3. A page held for review: written again on an administrator's order, it waits as a proposal.
  const r = await documentPage('garam-mobility-bulletin-02.md', used);
  if (r) {
    used.push(r.id);
    const rec: NonNullable<DemoRun['control']['review']> = {
      article_id: r.id,
      title: r.title,
      revision_before: r.revision_id,
    };
    run.control.review = rec;
    try {
      const m = await call('PUT', `/api/articles/${r.id}/ai-mode`, { mode: 'review' });
      if (m.status !== 200) throw new Error(`ai-mode: HTTP ${m.status}`);
      const b = await call('POST', `/api/articles/${r.id}/rebuild`, {});
      if (b.status !== 200) throw new Error(`rebuild: HTTP ${b.status} ${JSON.stringify(b.json).slice(0, 200)}`);
      console.log(`held "${r.title}" for review and ordered it written again`);
    } catch (err) {
      rec.error = errorMessage(err);
    }
  }

  // 4. A draft that will be withdrawn: taken in and written from now, deleted in the access phase.
  const { expect } = await loadExpectations();
  const draft = expect.control.removed_file;
  if (draft) {
    try {
      const u = await registerUpload({
        collectionId: run.collections.demo,
        filename: draft,
        data: new Uint8Array(await readFile(join(DEMO_DIR, 'extra', draft))),
      });
      run.control.removal = { file: draft, pages_before: [] };
      run.uploads.push({ file: draft, collection: 'demo', version_id: u.versionId, duplicate: u.duplicate });
      console.log(`queued     ${draft} (to be deleted)`);
    } catch (err) {
      run.control.removal = { file: draft, pages_before: [], error: errorMessage(err) };
    }
  }
}

/**
 * A person adds a line of their own to the regulation's page, before the amendment arrives.
 * When the amendment is written into the page, the line must stand as they wrote it.
 */
async function humanLine(run: DemoRun): Promise<void> {
  const h = await documentPage('garam-parking-regulation-2026-03.hwpx', []);
  if (!h) return;
  const line =
    config.contentLang === 'ko'
      ? '사람이 쓴 이 줄은 규정이 개정되어도 그대로 남아야 한다.'
      : 'A person wrote this line; it must stay when the regulation is amended.';
  const rec: NonNullable<DemoRun['control']['human']> = { article_id: h.id, title: h.title, line };
  run.control.human = rec;
  try {
    const { call } = await signedIn('admin');
    const src = await call('GET', `/api/articles/${h.id}/source`);
    if (src.status !== 200) throw new Error(`source: HTTP ${src.status}`);
    const ed = await call('POST', `/api/articles/${h.id}/edit`, {
      base_revision_id: src.json.revision_id,
      summary: src.json.summary,
      body: `${String(src.json.body).trimEnd()}\n\n${line}`,
      note: 'demo: a line of my own',
    });
    if (ed.status !== 200) throw new Error(`edit: HTTP ${ed.status} ${JSON.stringify(ed.json).slice(0, 200)}`);
    rec.edit_revision_id = String(ed.json.revision_id);
    console.log(`added a line of a person's own to "${h.title}"`);
  } catch (err) {
    rec.error = errorMessage(err);
  }
}

/**
 * After the control phase has run its worker: what the write tasks for the locked, reviewed and
 * edited pages said, and the review's proposal approved in part, as a reviewer would.
 */
async function afterControl(run: DemoRun): Promise<void> {
  await controlResults(run);
  const r = run.control.review;
  if (!r || r.error) return;
  const { call } = await signedIn('admin');
  const [page] = await sql<
    { current_revision_id: string; topic_id: string }[]
  >`select current_revision_id, topic_id from articles where id = ${r.article_id}`;
  const proposals = await sql<
    { id: string; status: string }[]
  >`select id, status from proposals where topic_id = ${page?.topic_id ?? ''} order by created_at desc`;
  r.after_write = { revision_id: page?.current_revision_id ?? '', proposals };
  const pending = proposals.find((p) => p.status === 'pending');
  if (!pending) return;
  // Approve part of it: the first changed passage of the body, not the rest.
  const rec: NonNullable<DemoRun['control']['partial']> = {
    proposal_id: pending.id,
    article_id: r.article_id,
    changed: [],
    take: [],
  };
  run.control.partial = rec;
  try {
    const got = await call('GET', `/api/proposals/${pending.id}`);
    if (got.status !== 200) throw new Error(`proposal: HTTP ${got.status}`);
    const hunks = (got.json.hunks ?? []) as Hunk[];
    rec.changed = changedHunks(hunks);
    const body = hunks.filter((x) => x.kind === 'change' && x.part === 'body').map((x) => x.i);
    rec.take = body.length > 1 ? [body[0]!] : [];
    if (!rec.take.length) {
      rec.note = `the proposal changes ${body.length} passage(s) of the body: nothing to approve in part`;
      return;
    }
    rec.expected = compose(hunks, new Set(rec.take));
    const ok = await call('POST', `/api/proposals/${pending.id}/approve`, { take: rec.take });
    rec.status = ok.status;
    rec.response = ok.json;
    console.log(`approved ${rec.take.length} of ${rec.changed.length} changes proposed for "${r.title}"`);
  } catch (err) {
    rec.error = errorMessage(err);
  }
}

/**
 * Who may read, changed after the fact: the members-only collection is given to the
 * administrator alone, then back. Pages drawing on it follow at once (the change is done when
 * the call returns); the demo member can open them before and after, not during. Then the
 * withdrawn draft is deleted.
 */
async function access(run: DemoRun, restrictedFile: string): Promise<void> {
  const admin = await signedIn('admin');
  const member = await signedIn(DEMO_MEMBER);
  const colId = run.collections.members;
  const restricted = run.uploads.find((u) => u.file === restrictedFile && u.version_id);
  const [doc] = restricted
    ? await sql<
        { document_id: string }[]
      >`select document_id from document_versions where id = ${restricted.version_id}`
    : [];
  const [col] = await sql<
    { principals: string[] }[]
  >`select a.principals from collections c join audiences a on a.id = c.audience_id where c.id = ${colId}`;
  const rec: NonNullable<DemoRun['control']['access']> = {
    collection_id: colId,
    principals_before: col?.principals ?? [],
    principals_during: [`user:${admin.id}`],
    patch_status: [],
    pages: [],
  };
  run.control.access = rec;
  try {
    if (!doc) throw new Error(`${restrictedFile} was not taken in`);
    const look = async (stage: 'before' | 'during' | 'after') => {
      for (const p of await pagesDrawingOn(doc.document_id)) {
        let entry = rec.pages.find((x) => x.article_id === p.id);
        if (!entry) {
          entry = {
            article_id: p.id,
            title: p.title,
            audiences: { before: [], during: [], after: [] },
            member: { before: 0, during: 0, after: 0 },
          };
          rec.pages.push(entry);
        }
        entry.audiences[stage] = p.required_audiences;
        entry.member[stage] = (await member.call('GET', `/api/articles/${p.id}`)).status;
      }
    };
    await look('before');
    rec.patch_status.push(
      (await admin.call('PATCH', `/api/admin/collections/${colId}`, { principals: rec.principals_during })).status,
    );
    await look('during');
    rec.patch_status.push(
      (await admin.call('PATCH', `/api/admin/collections/${colId}`, { principals: rec.principals_before })).status,
    );
    await look('after');
    console.log(
      `gave "${COLLECTIONS.members}" to the administrator alone and back: ${rec.pages.length} pages drawing on it`,
    );
  } catch (err) {
    rec.error = errorMessage(err);
  }

  const removal = run.control.removal;
  if (removal && !removal.error) {
    try {
      const up = run.uploads.find((u) => u.file === removal.file);
      const [d] = up
        ? await sql<{ document_id: string }[]>`select document_id from document_versions where id = ${up.version_id}`
        : [];
      if (!d) throw new Error(`${removal.file} was not taken in`);
      removal.document_id = d.document_id;
      removal.pages_before = (await pagesDrawingOn(d.document_id)).map((p) => p.id);
      const del = await admin.call('DELETE', `/api/documents/${d.document_id}`);
      removal.delete_status = del.status;
      removal.result = del.json;
      console.log(`deleted ${removal.file}: ${removal.pages_before.length} pages drew on it`);
    } catch (err) {
      removal.error = errorMessage(err);
    }
  }
}

/**
 * Stopping the agents: an administrator pauses them through the API and orders a page written
 * again. A worker runs for a while; the order must wait, with no model called. Then they are
 * resumed, and the order is withdrawn so the demo spends nothing on it.
 */
async function stopTest(run: DemoRun): Promise<void> {
  const admin = await signedIn('admin');
  const call = async (method: string, path: string, body?: unknown) => (await admin.call(method, path, body)).status;
  const page = await documentPage(
    'parking-compliance-note.pdf',
    [run.control.edit?.article_id, run.control.lock?.article_id, run.control.review?.article_id].filter(
      (x): x is string => !!x,
    ),
  );
  if (!page) return;
  const rec: NonNullable<DemoRun['control']['stop']> = {
    article_id: page.id,
    paused_status: 0,
    calls_while_paused: 0,
    task_status: '',
  };
  run.control.stop = rec;
  try {
    rec.paused_status = await call('PATCH', '/api/admin/ai/settings', {
      pause: { paused: true, reason: 'demo: stop the agents' },
    });
    const since = await now();
    await call('POST', `/api/articles/${page.id}/rebuild`, {});
    const worker = buildWorker();
    const running = worker.run();
    await new Promise((r) => setTimeout(r, 8000));
    worker.stop();
    await running;
    rec.calls_while_paused = (await spend(since)).calls;
    const [t] = await sql<
      { status: string }[]
    >`select status from tasks where kind = 'write' and key = ${page.topic_id} order by created_at desc limit 1`;
    rec.task_status = t?.status ?? 'none';
    await sql`update tasks set status = 'cancelled', finished_at = now() where kind = 'write' and key = ${page.topic_id} and status = 'queued'`;
    rec.resumed_status = await call('PATCH', '/api/admin/ai/settings', { pause: { paused: false } });
    console.log(
      `paused the agents with "${page.title}" ordered: ${rec.calls_while_paused} model calls, the order ${rec.task_status}`,
    );
  } catch (err) {
    rec.error = errorMessage(err);
  }
}

/** After the control phase has run its worker: what the write tasks for the locked and reviewed pages said. */
async function controlResults(run: DemoRun): Promise<void> {
  for (const rec of [run.control.lock, run.control.review, run.control.human]) {
    if (!rec || rec.error) continue;
    const [t] = await sql<{ result: unknown; status: string; last_error: string | null }[]>`
      select k.result, k.status, k.last_error from tasks k join articles a on a.topic_id = k.key
      where k.kind = 'write' and a.id = ${rec.article_id} order by k.created_at desc limit 1`;
    rec.write_result = t ? { status: t.status, result: t.result, error: t.last_error } : null;
  }
}

/** One line per phase and the totals, for the terminal. */
export async function summary(run: DemoRun): Promise<string> {
  const [pages] = await sql<{ pages: number; review: number; docs: number }[]>`
    select (select count(*)::int from articles where status <> 'retired' and current_revision_id is not null) as pages,
           (select count(*)::int from articles where status = 'needs_review') as review,
           (select count(*)::int from documents) as docs`;
  const files = await sql<{ status: string; n: number }[]>`
    select coalesce(extraction->>'status', status) as status, count(*)::int as n from document_versions group by 1 order by 2 desc`;
  const total = await spend();
  const lines = [
    `documents: ${pages!.docs} (${files.map((f) => `${f.n} ${f.status}`).join(', ')})`,
    `pages written: ${pages!.pages} (${pages!.review} flagged for review)`,
    ...run.phases.map(
      (p) =>
        `  ${p.name.padEnd(10)} ${String(p.calls).padStart(5)} calls ${String(p.tokens).padStart(9)} tokens  US$${p.cost_usd.toFixed(4)}${p.capped ? '  (capped)' : ''}`,
    ),
    `model cost: US$${total.usd.toFixed(4)} (${total.calls} calls, ${total.tokens} tokens; cap US$${run.cap.usd})`,
    run.capped
      ? `stopped at the cost cap: ${run.capped.reason}; the agents are paused in this demo database`
      : run.complete
        ? 'all phases ran'
        : 'the run did not finish',
    `run record: ${runPath()}`,
  ];
  return lines.join('\n');
}

export async function demoCommand(args: string[]): Promise<number> {
  const sub = args[0] ?? 'run';
  if (sub === 'run') {
    const run = await runDemo();
    console.log(`\n${await summary(run)}`);
    return 0;
  }
  if (sub === 'summary') {
    const { readRun } = await import('./record.ts');
    const run = await readRun();
    if (!run) {
      console.log('no demo run recorded in this data directory');
      return 1;
    }
    console.log(await summary(run));
    return 0;
  }
  console.log('usage: cli demo <run|summary>');
  return 2;
}
