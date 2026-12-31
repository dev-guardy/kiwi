/**
 * The drive over HTTP (mounted at /api/drive): each collection's folders, what was done to them
 * and by whom, the trash, and the security groups sources are marked with. The sources at one place
 * are listed by GET /api/documents with `place` (views.ts, listDocuments), so a folder's list sorts,
 * pages and narrows like any list.
 *
 * The drive is for administrators, and they are held to the read rule in it like anywhere else
 * (SECURITY.md): an administrator sees the collections and sources they may read, and a source
 * marked with groups they are in none of is, to them, not there. A folder the agents made only for
 * such sources is not shown to them either: its name was drawn from those sources. Folders a person
 * made are shown to every administrator, with the groups they mark with.
 */
import { Hono } from 'hono';
import { ALL_AUDIENCE_ID, canSee, nameShown, type Viewer } from '../auth/acl.ts';
import { knownGroups } from '../auth/groups.ts';
import { sql } from '../db.ts';
import { moveToCollection } from '../drive/collections.ts';
import { filing, filingWaits, queueFiling } from '../drive/librarian.ts';
import { FOLDER_DEPTH_MAX } from '../drive/plan.ts';
import { setSecurity, setShown } from '../drive/security.ts';
import {
  DriveRefusal,
  describeFolder,
  foldersOf,
  makeFolder,
  moveItems,
  renameFolder,
  setKeeper,
  undoBatch,
} from '../drive/store.ts';
import {
  purgeTrashed,
  removeEmptyFolder,
  restoreSource,
  sourcesUnder,
  trashDays,
  trashSource,
} from '../drive/trash.ts';
import { figureDescription } from '../segment/segmenter.ts';
import { mayUpload } from '../settings.ts';
import { countSpaces } from '../spaces/directory.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND } from '../tasks/schedule.ts';
import { forgetKept } from '../util/scoped.ts';
import { type Ctx, type Env, refuse } from './context.ts';
import { readRightsChanged } from './read-rights.ts';
import { documentVisible, mayRemove, visible } from './views.ts';

export const drive = new Hono<Env>();

// The drive is the administrators' place: where sources are kept, read and secured. Readers meet sources as
// original files and through what is written from them, never as the drive.
drive.use('*', async (c, next) => (c.get('viewer').isAdmin ? next() : refuse(c, 403, 'auth.adminsOnly')));

interface Collection {
  id: string;
  name: string;
  audience_id: string;
  level: number;
}

async function collections(viewer: Viewer): Promise<Collection[]> {
  const rows = await sql<Collection[]>`select id, name, audience_id, level from collections order by created_at, id`;
  return rows.filter((c) => canSee(viewer, { required_audiences: [c.audience_id], level: c.level }));
}

async function readable(viewer: Viewer, id: string): Promise<Collection | undefined> {
  return (await collections(viewer)).find((c) => c.id === id);
}

const REFUSED = {
  hidden: 'drive.hiddenInside',
  name: 'drive.name',
  taken: 'drive.taken',
  deep: 'drive.deep',
  missing: 'error.notFound',
  inside: 'drive.inside',
  other_collection: 'error.notFound',
} as const;

/** A refusal of the drive's own, in the reader's words; anything else goes on to the app's handler. */
function refused(c: Ctx, e: unknown) {
  if (e instanceof DriveRefusal)
    return refuse(
      c,
      e.why === 'missing' || e.why === 'other_collection' ? 404 : e.why === 'taken' ? 409 : 400,
      REFUSED[e.why],
      {
        levels: FOLDER_DEPTH_MAX,
      },
    );
  throw e;
}

/** A JSON body, or an empty one: every field is checked where it is read. */
const body = async (c: Ctx): Promise<Record<string, unknown>> => {
  const b = await c.req.json().catch(() => ({}));
  return b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
};
const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
/** A folder's id, or null for the collection itself. */
const place = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

const ids = (v: unknown): string[] =>
  Array.isArray(v)
    ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length < 64))].slice(0, 500)
    : [];

// ───────────────────────── the tree ─────────────────────────

/**
 * Every collection the viewer may read, with its folders (each with the sources lying in it and in
 * all of it), the sources waiting to be filed, and what is in its trash. Whole trees: a collection's
 * folders are few beside its sources.
 */
drive.get('/', async (c) => c.json(await driveTree(c.get('viewer'))));

/** The drive's collections with their folders and counts. */
async function driveTree(viewer: Viewer) {
  const cols = await collections(viewer);
  const colIds = cols.map((x) => x.id);
  const [folders, counts, held, trash, changes] = await Promise.all([
    colIds.length
      ? sql<
          {
            id: string;
            collection_id: string;
            parent_id: string | null;
            name: string;
            about: string;
            made_by: 'person' | 'agent';
            area: 'tree' | 'inbox';
            security: string[];
            updated_at: Date;
          }[]
        >`select id, collection_id, parent_id, name, about, made_by, area, security, updated_at from folders where collection_id = any(${colIds}) order by name_norm, id`
      : [],
    colIds.length
      ? sql<{ collection_id: string; folder_id: string | null; waiting: boolean; n: number }[]>`
          select d.collection_id, d.folder_id, d.filed_by = 'none' as waiting, count(*)::int as n
          from documents d where d.collection_id = any(${colIds}) and ${documentVisible(viewer)}
          group by 1, 2, 3`
      : [],
    // Every source in a folder, read or not: only to tell an empty folder from one whose sources are all hidden.
    colIds.length
      ? sql<{ folder_id: string; n: number }[]>`
          select folder_id, count(*)::int as n from documents
          where collection_id = any(${colIds}) and folder_id is not null group by 1`
      : [],
    colIds.length
      ? sql<{ collection_id: string; n: number }[]>`
          select collection_id, count(*)::int as n from trashed_sources where collection_id = any(${colIds}) group by 1`
      : [],
    mayUpload(viewer),
  ]);
  const direct = new Map<string, number>();
  // A folder of the tree holds what is filed in it; one where files are handed in, what waits in it.
  for (const r of counts) if (r.folder_id) direct.set(r.folder_id, (direct.get(r.folder_id) ?? 0) + r.n);
  const childrenOf = new Map<string | null, string[]>();
  for (const f of folders) childrenOf.set(f.parent_id, [...(childrenOf.get(f.parent_id) ?? []), f.id]);
  const summed = (of: Map<string, number>) => {
    const total = new Map<string, number>();
    const sum = (id: string): number => {
      if (total.has(id)) return total.get(id)!;
      const n = (of.get(id) ?? 0) + (childrenOf.get(id) ?? []).reduce((s, x) => s + sum(x), 0);
      total.set(id, n);
      return n;
    };
    return sum;
  };
  const sum = summed(direct);
  const sumAll = summed(new Map(held.map((r) => [r.folder_id, r.n])));
  // A folder the agents made, holding sources and none the viewer may read, is named after what they may not
  // read: it is left out, unless a person made a folder inside it.
  const byId = new Map(folders.map((f) => [f.id, f]));
  const shownCache = new Map<string, boolean>();
  const shown = (id: string): boolean => {
    if (shownCache.has(id)) return shownCache.get(id)!;
    const f = byId.get(id)!;
    const v =
      f.made_by === 'person' || sum(id) > 0 || sumAll(id) === 0 || (childrenOf.get(id) ?? []).some((x) => shown(x));
    shownCache.set(id, v);
    return v;
  };
  return {
    collections: cols.map((col) => {
      const mine = counts.filter((r) => r.collection_id === col.id);
      return {
        id: col.id,
        name: col.name,
        everyone: col.audience_id === ALL_AUDIENCE_ID && col.level === 0,
        sources: mine.filter((r) => !r.waiting).reduce((s, r) => s + r.n, 0),
        top: mine.filter((r) => !r.waiting && !r.folder_id).reduce((s, r) => s + r.n, 0),
        waiting: mine.filter((r) => r.waiting).reduce((s, r) => s + r.n, 0),
        // Waiting outside any folder where files are handed in.
        loose: mine.filter((r) => r.waiting && !r.folder_id).reduce((s, r) => s + r.n, 0),
        // The trash is for whoever may change the drive.
        trash: changes ? (trash.find((t) => t.collection_id === col.id)?.n ?? 0) : 0,
        folders: folders
          .filter((f) => f.collection_id === col.id && shown(f.id))
          .map((f) => ({
            id: f.id,
            parent_id: f.parent_id,
            name: f.name,
            about: f.about,
            made_by: f.made_by,
            area: f.area,
            security: f.security,
            sources: direct.get(f.id) ?? 0,
            total: sum(f.id),
          })),
      };
    }),
    can_change: changes,
    groups: await groupsList(viewer),
    filing: await filing(),
    filing_waits: await filingWaits(),
    trash_days: await trashDays(),
    levels: FOLDER_DEPTH_MAX,
    // People's own spaces lie beside the collections for whoever runs the wiki (spaces/directory.ts).
    ...(viewer.isAdmin && !viewer.space ? { spaces: await countSpaces() } : {}),
  };
}

// ───────────────────────── what was done ─────────────────────────

interface EventRow {
  id: string;
  at: Date;
  batch_id: string;
  kind: string;
  folder_id: string | null;
  document_id: string | null;
  title: string;
  from_folder_id: string | null;
  to_folder_id: string | null;
  actor_type: 'person' | 'agent' | 'system';
  actor_id: string | null;
  reason: string;
  undone_at: Date | null;
  person: string | null;
  agent: string | null;
}

/** Kinds a person can take back from the drive's record (the trash has its own way back). */
const UNDOABLE = new Set([
  'folder_made',
  'folder_renamed',
  'folder_described',
  'folder_moved',
  'folder_removed',
  'filed',
  'moved',
  'kept',
  'released',
]);

/**
 * What was done to a collection's tree, newest first, a line a batch: who did it (a person, an agent
 * and its profile's name, or the wiki itself), what, and why, with each change of the batch. Changes
 * to a source the viewer may not read are not shown. `before`: the id of the oldest batch already
 * shown, for the next page.
 */
drive.get('/:collection/activity', async (c) => {
  const viewer = c.get('viewer');
  const col = await readable(viewer, c.req.param('collection'));
  if (!col) return refuse(c, 404, 'error.notFound');
  const limit = Math.min(50, Math.max(1, Number(c.req.query('limit')) || 20));
  const before = Number(c.req.query('before')) || null;
  // One source's own lines: where it was put, by whom, and why.
  const about = c.req.query('document') || null;
  const rows = await sql<EventRow[]>`
    select e.id::text, e.at, e.batch_id, e.kind, e.folder_id, e.document_id, e.title, e.from_folder_id, e.to_folder_id, e.actor_type, e.actor_id,
           e.reason, e.undone_at, u.name as person, p.name as agent
    from drive_events e
    left join users u on e.actor_type = 'person' and u.id = e.actor_id
    left join editor_profiles p on e.actor_type = 'agent' and p.id = e.actor_id
    where e.collection_id = ${col.id} and ${visible(viewer, 'e')} ${about ? sql`and e.document_id = ${about}` : sql``}
      and e.batch_id in (
        select b.batch_id from drive_events b where b.collection_id = ${col.id} and ${visible(viewer, 'b')}
          ${before ? sql`and b.id < ${before}` : sql``} ${about ? sql`and b.document_id = ${about}` : sql``}
        group by b.batch_id order by max(b.id) desc limit ${limit})
    order by e.id desc`;
  const names = new Map((await foldersOf(col.id)).map((f) => [f.id, f.name]));
  const changes = await mayUpload(viewer);
  const batches: Array<Record<string, unknown>> = [];
  for (const e of rows) {
    let b = batches.find((x) => x.id === e.batch_id);
    if (!b) {
      b = {
        id: e.batch_id,
        at: e.at,
        oldest: e.id,
        actor: {
          type: e.actor_type,
          name: e.actor_type === 'person' ? nameShown(viewer, e.person) : e.actor_type === 'agent' ? e.agent : null,
        },
        reason: '',
        items: [] as unknown[],
        undoable: false,
        undone: true,
      };
      batches.push(b);
    }
    b.oldest = e.id;
    const items = b.items as unknown[];
    items.push({
      kind: e.kind,
      title: e.title,
      document_id: e.document_id,
      folder_id: e.folder_id,
      from: e.from_folder_id === null ? null : { id: e.from_folder_id, name: names.get(e.from_folder_id) ?? null },
      to: e.to_folder_id === null ? null : { id: e.to_folder_id, name: names.get(e.to_folder_id) ?? null },
      reason: e.reason,
      undone: !!e.undone_at,
    });
    // A round's lines share its reason; a filing gives each source its own.
    if (!b.reason && e.reason && !e.document_id) b.reason = e.reason;
    if (!e.undone_at) b.undone = false;
    if (changes && !e.undone_at && UNDOABLE.has(e.kind)) b.undoable = true;
  }
  for (const b of batches) (b.items as unknown[]).reverse();
  return c.json({ batches, more: batches.length === limit });
});

drive.post('/batches/:id/undo', async (c) => {
  const viewer = c.get('viewer');
  if (!(await mayUpload(viewer))) return refuse(c, 403, 'drive.denied');
  const [b] = await sql<
    { collection_id: string }[]
  >`select collection_id from drive_events where batch_id = ${c.req.param('id')} limit 1`;
  if (!b || !(await readable(viewer, b.collection_id))) return refuse(c, 404, 'error.notFound');
  const r = await undoBatch(viewer.userId, c.req.param('id'));
  if (!r) return refuse(c, 404, 'error.notFound');
  return c.json(r);
});

// ───────────────────────── changing the tree ─────────────────────────

/** Whether the viewer may read every one of these sources, all of this collection. */
async function allReadable(viewer: Viewer, collection: string, documents: string[]): Promise<boolean> {
  if (documents.length === 0) return true;
  const [r] = await sql<{ n: number }[]>`
    select count(*)::int as n from documents d
    where d.id = any(${documents}) and d.collection_id = ${collection} and ${documentVisible(viewer)}`;
  return r?.n === documents.length;
}

/** The collection a change is for, when the viewer may change it; else the refusal to answer with. */
async function changeable(c: Ctx, id: string) {
  const viewer = c.get('viewer');
  const col = await readable(viewer, id);
  if (!col) return { refusal: refuse(c, 404, 'error.notFound') };
  if (!(await mayUpload(viewer))) return { refusal: refuse(c, 403, 'drive.denied') };
  return { col, viewer };
}

drive.post('/:collection/folders', async (c) => {
  const ok = await changeable(c, c.req.param('collection'));
  if (ok.refusal) return ok.refusal;
  const b = await body(c);
  try {
    const inbox = b.area === 'inbox' ? { security: (await knownGroups(ids(b.security))).map((g) => g.id) } : undefined;
    const f = await makeFolder(ok.viewer.userId, ok.col.id, place(b.parent), text(b.name) ?? '', inbox);
    return c.json({ folder: f });
  } catch (e) {
    return refused(c, e);
  }
});

drive.patch('/:collection/folders/:id', async (c) => {
  const ok = await changeable(c, c.req.param('collection'));
  if (ok.refusal) return ok.refusal;
  const b = await body(c);
  try {
    let f = undefined as Awaited<ReturnType<typeof renameFolder>> | undefined;
    if (text(b.name) !== undefined)
      f = await renameFolder(ok.viewer.userId, ok.col.id, c.req.param('id'), text(b.name)!);
    if (Array.isArray(b.security)) {
      const groups = (await knownGroups(ids(b.security))).map((g) => g.id);
      const [inbox] = await sql<{ id: string }[]>`
        update folders set security = ${groups}, updated_at = now()
        where id = ${c.req.param('id')} and collection_id = ${ok.col.id} and area = 'inbox' returning id`;
      if (!inbox) return refuse(c, 400, 'error.badRequest');
      const waiting = await sql<{ id: string }[]>`
        select id from documents where folder_id = ${inbox.id} and filed_by = 'none'`;
      if (waiting.length) {
        await setSecurity(
          ok.viewer,
          waiting.map((d) => d.id),
          groups,
        );
        readRightsChanged();
      }
      f = (await foldersOf(ok.col.id)).find((x) => x.id === inbox.id);
    }
    if (text(b.about) !== undefined)
      f = await describeFolder(ok.viewer.userId, ok.col.id, c.req.param('id'), text(b.about)!);
    if (!f) return refuse(c, 400, 'error.badRequest');
    return c.json({ folder: f });
  } catch (e) {
    return refused(c, e);
  }
});

drive.post('/:collection/move', async (c) => {
  const ok = await changeable(c, c.req.param('collection'));
  if (ok.refusal) return ok.refusal;
  const b = await body(c);
  if (!(await allReadable(ok.viewer, ok.col.id, ids(b.documents)))) return refuse(c, 404, 'error.notFound');
  try {
    const r = await moveItems(
      ok.viewer.userId,
      ok.col.id,
      { documents: ids(b.documents), folders: ids(b.folders) },
      b.to === 'inbox' ? null : place(b.to),
      b.to === 'inbox',
    );
    // Dropped into a folder that marks with security groups: the sources take its groups.
    const docs = ids(b.documents);
    if (r.security && docs.length) {
      await setSecurity(ok.viewer, docs, r.security);
      readRightsChanged();
    }
    return c.json(r);
  } catch (e) {
    return refused(c, e);
  }
});

/**
 * Sources moved to another collection: a change of readers, for administrators (drive/collections.ts).
 * `{"documents": [...], "to": collection, "folder": id or null}`.
 */
drive.post('/move-collection', async (c) => {
  const viewer = c.get('viewer');
  if (!viewer.isAdmin) return refuse(c, 403, 'auth.adminsOnly');
  const b = await body(c);
  const to = text(b.to);
  const documents = ids(b.documents);
  if (!to || documents.length === 0) return refuse(c, 400, 'error.badRequest');
  if (!(await readable(viewer, to))) return refuse(c, 404, 'error.notFound');
  const rows = await sql<{ collection_id: string }[]>`
    select d.collection_id from documents d where d.id = any(${documents}) and ${documentVisible(viewer)}`;
  if (rows.length !== documents.length) return refuse(c, 404, 'error.notFound');
  try {
    const r = await moveToCollection(viewer.userId, documents, to, place(b.folder));
    forgetKept();
    return c.json(r);
  } catch (e) {
    return refused(c, e);
  }
});

/** Keep (the agents leave it) or hand back to the agents (they may rearrange it). */
drive.post('/:collection/keep', async (c) => {
  const ok = await changeable(c, c.req.param('collection'));
  if (ok.refusal) return ok.refusal;
  const b = await body(c);
  if (b.keeper !== 'person' && b.keeper !== 'agent') return refuse(c, 400, 'error.badRequest');
  const n = await setKeeper(
    ok.viewer.userId,
    ok.col.id,
    { documents: ids(b.documents), folders: ids(b.folders) },
    b.keeper,
  );
  // Handed back: the agents look at it in their next round.
  if (b.keeper === 'agent' && n > 0) await queueFiling(ok.col.id);
  return c.json({ changed: n });
});

/** Have the agents file what waits now, or draw the collection's tree anew (`arrange`). For administrators. */
drive.post('/:collection/file', async (c) => {
  const ok = await changeable(c, c.req.param('collection'));
  if (ok.refusal) return ok.refusal;
  if (!ok.viewer.isAdmin) return refuse(c, 403, 'auth.adminsOnly');
  const b = await body(c);
  await enqueue(
    'file',
    ok.col.id,
    { collectionId: ok.col.id, ...(b.arrange ? { arrange: true } : {}) },
    { priority: BAND.order, maxAttempts: 2, scope: ok.col.id, orderedBy: ok.viewer.userId },
  );
  return c.json({ queued: true });
});

// ───────────────────────── the trash ─────────────────────────

/**
 * Sources and folders put in the trash. A folder goes with everything in it, and each of its sources
 * is put in the trash the way one is (drive/trash.ts): its pages are withdrawn at once. Refused as a
 * whole when the viewer may not remove one of the sources.
 */
drive.post('/:collection/trash', async (c) => {
  const ok = await changeable(c, c.req.param('collection'));
  if (ok.refusal) return ok.refusal;
  const b = await body(c);
  const folders = ids(b.folders);
  const own = ids(b.documents);
  if (!(await allReadable(ok.viewer, ok.col.id, own))) return refuse(c, 404, 'error.notFound');
  const inside = (await Promise.all(folders.map((f) => sourcesUnder(ok.col.id, f)))).flat();
  const sources = [...new Set([...own, ...inside])];
  const rows = sources.length
    ? await sql<{ id: string }[]>`
        select d.id from documents d where d.id = any(${sources}) and d.collection_id = ${ok.col.id} and ${documentVisible(ok.viewer)}`
    : [];
  // A folder holding sources the viewer may not read is not theirs to throw away: they would go unseen.
  if (rows.length !== sources.length) return refuse(c, 409, REFUSED.hidden);
  for (const r of rows) if (!(await mayRemove(ok.viewer, r.id))) return refuse(c, 403, 'document.removeDenied');
  let pages = 0;
  let rewritten = 0;
  let trashed = 0;
  for (const id of sources) {
    const t = await trashSource(id, ok.viewer.userId);
    if (!t) continue;
    trashed++;
    pages += t.pages;
    rewritten += t.rewritten;
  }
  let removed = 0;
  for (const f of folders) if (await removeEmptyFolder(ok.col.id, f, ok.viewer.userId)) removed++;
  forgetKept();
  return c.json({ trashed, pages, rewritten, folders: removed });
});

/** What is in the trash: of one collection, or (`/api/drive/trash`) of every collection the viewer may change. */
async function trashOf(c: Ctx, collection: string | null) {
  const viewer = c.get('viewer');
  if (!(await mayUpload(viewer))) return refuse(c, 403, 'drive.denied');
  const cols = (await collections(viewer)).filter((x) => collection === null || x.id === collection);
  if (collection !== null && cols.length === 0) return refuse(c, 404, 'error.notFound');
  const ok = { viewer, ids: cols.map((x) => x.id) };
  const days = await trashDays();
  const rows = await sql<
    {
      id: string;
      collection_id: string;
      title: string;
      doc_type: string;
      issuer: string | null;
      folder_path: string[];
      pages: number;
      rewritten: number;
      trashed_at: Date;
      by: string | null;
      audience_id: string;
      level: number;
      files: number;
      bytes: string;
    }[]
  >`
    select t.id, t.collection_id, t.title, t.doc_type, t.issuer, t.folder_path, t.pages, t.rewritten, t.trashed_at, u.name as by, t.audience_id, t.level,
           (select count(*)::int from trashed_files f where f.trash_id = t.id) as files,
           (select coalesce(sum(f.bytes), 0)::text from trashed_files f where f.trash_id = t.id) as bytes
    from trashed_sources t left join users u on u.id = t.trashed_by
    where t.collection_id = any(${ok.ids}) order by t.trashed_at desc, t.id`;
  return c.json({
    days,
    items: rows
      .filter((r) => canSee(ok.viewer, { required_audiences: [r.audience_id], level: r.level }))
      .map(({ audience_id: _a, level: _l, by, bytes, ...r }) => ({
        ...r,
        bytes: Number(bytes),
        by: nameShown(ok.viewer, by),
        expires_at: new Date(r.trashed_at.getTime() + days * 86_400_000),
      })),
  });
}

drive.get('/trash', (c) => trashOf(c, null));
drive.get('/:collection/trash', (c) => trashOf(c, c.req.param('collection')));

/** The trashed source the viewer may change, or undefined. */
async function trashedFor(viewer: Viewer, id: string) {
  const [t] = await sql<{ collection_id: string; audience_id: string; level: number; trashed_by: string | null }[]>`
    select collection_id, audience_id, level, trashed_by from trashed_sources where id = ${id}`;
  if (!t || !canSee(viewer, { required_audiences: [t.audience_id], level: t.level })) return undefined;
  if (!(await readable(viewer, t.collection_id)) || !(await mayUpload(viewer))) return undefined;
  // Taken out of or emptied from the trash by an administrator, or by whoever put it there.
  if (!viewer.isAdmin && t.trashed_by !== viewer.userId) return undefined;
  return t;
}

drive.post('/trash/:id/restore', async (c) => {
  const viewer = c.get('viewer');
  if (!(await trashedFor(viewer, c.req.param('id')))) return refuse(c, 404, 'error.notFound');
  const r = await restoreSource(c.req.param('id'), viewer.userId);
  if (!r) return refuse(c, 404, 'error.notFound');
  if (r.files === 0 && r.already === 0) return refuse(c, 409, 'drive.restoreLost');
  forgetKept();
  return c.json({ restored: r });
});

drive.delete('/trash/:id', async (c) => {
  const viewer = c.get('viewer');
  if (!(await trashedFor(viewer, c.req.param('id')))) return refuse(c, 404, 'error.notFound');
  const gone = await purgeTrashed(c.req.param('id'), { type: 'person', id: viewer.userId });
  return gone ? c.json({ purged: true }) : refuse(c, 404, 'error.notFound');
});

// ───────────────────────── what was extracted ─────────────────────────

/** Rows and columns of a table shown in its preview. */
const TABLE_ROWS = 4;
const TABLE_COLUMNS = 6;
const CELL_CHARS = 40;

/** The first rows of the tables in a passage, read from its "| cell | cell |" lines; none when it holds no table. */
export function tablePreview(text: string): string[][] {
  const rows = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('|') && l.endsWith('|') && l.length > 2)
    // A line of dashes only separates the head from the body.
    .filter((l) => !/^\|[\s|:-]+\|$/.test(l))
    .map((l) =>
      l
        .slice(1, -1)
        .split('|')
        .slice(0, TABLE_COLUMNS)
        .map((c) => (c.trim().length > CELL_CHARS ? `${c.trim().slice(0, CELL_CHARS - 1)}…` : c.trim())),
    );
  return rows.length >= 2 ? rows.slice(0, TABLE_ROWS) : [];
}

/**
 * What the agents read out of the sources lying in a folder and every folder below it (or directly under the
 * collection, `folder` empty): the pictures (charts, diagrams, photos, read by the vision model) and the
 * tables, each with the source it is from and its place there. What a person browses by folder, the way the
 * writers find it by meaning.
 */
drive.get('/:collection/extracts', async (c) => {
  const viewer = c.get('viewer');
  const col = await readable(viewer, c.req.param('collection'));
  if (!col) return refuse(c, 404, 'error.notFound');
  const folder = c.req.query('folder') || null;
  const kind = c.req.query('kind') === 'table' ? 'table' : 'figure';
  const limit = Math.min(60, Math.max(1, Number(c.req.query('limit')) || 24));
  const offset = Math.max(0, Number(c.req.query('offset')) || 0);
  const under = folder
    ? sql`d.folder_id in (with recursive down as (
          select id from folders where id = ${folder} and collection_id = ${col.id}
          union all select f.id from folders f join down on f.parent_id = down.id) select id from down)`
    : sql`d.folder_id is null and d.filed_by <> 'none'`;
  const what =
    kind === 'figure'
      ? sql`s.kind = 'figure' and s.media_id is not null`
      : sql`s.kind <> 'figure' and s.text ~ '(^|\n)\|[^\n]*\|[ \t]*\n\|'`;
  const rows = await sql<
    {
      segment_id: string;
      document_id: string;
      title: string;
      label: string;
      text: string;
      width: number | null;
      height: number | null;
      total: number;
    }[]
  >`
    select s.id as segment_id, d.id as document_id, d.title, coalesce(vs.label, s.label) as label, left(s.text, 4000) as text,
           m.width, m.height, count(*) over ()::int as total
    from documents d
    join version_segments vs on vs.version_id = d.current_version_id
    join segments s on s.id = vs.segment_id
    left join media m on m.id = s.media_id
    where d.collection_id = ${col.id} and ${documentVisible(viewer)} and ${under} and ${what}
    order by d.title, d.id, vs.ordinal
    limit ${limit} offset ${offset}`;
  const items = rows.map((r) =>
    kind === 'figure'
      ? {
          segment_id: r.segment_id,
          document_id: r.document_id,
          source: r.title,
          label: r.label,
          caption: figureDescription(r.text).split('\n')[0]!.slice(0, 160),
          width: r.width,
          height: r.height,
        }
      : {
          segment_id: r.segment_id,
          document_id: r.document_id,
          source: r.title,
          label: r.label,
          rows: tablePreview(r.text),
        },
  );
  return c.json({
    kind,
    total: rows[0]?.total ?? 0,
    items: items.filter((i) => !('rows' in i) || (i.rows?.length ?? 0) > 0),
  });
});

// ───────────────────────── security groups ─────────────────────────

/** The groups sources can be marked with: each with its colour and how many people are in it. */
/**
 * The groups sources can be marked with, with their colours, how many people are in each, whether the viewer is (what
 * is marked only with groups they are not in, they will not see), and how many of the sources they see carry each. Groups are made and filled where people
 * are (api/admin.ts, Admin → Users).
 */
async function groupsList(viewer: Viewer) {
  return sql<{ id: string; name: string; color: string; members: number; mine: boolean; sources: number }[]>`
    select g.id, g.name, g.color, (select count(*)::int from group_members m where m.group_id = g.id) as members,
           ${`group:`} || g.id = any(${viewer.principals}::text[]) as mine,
           (select count(*)::int from documents d where g.id = any(d.security) and ${documentVisible(viewer)}) as sources
    from groups g order by g.name, g.id`;
}

/**
 * Sources marked with security groups (none: their collection's readers again). `{"documents": [...], "security": [...]}`.
 * Who may read them, and what is written from them, changes at once (drive/security.ts).
 */
drive.post('/security', async (c) => {
  const viewer = c.get('viewer');
  const b = await body(c);
  const documents = ids(b.documents);
  if (documents.length === 0 || !Array.isArray(b.security)) return refuse(c, 400, 'error.badRequest');
  const [seen] = await sql<{ n: number }[]>`
    select count(*)::int as n from documents d where d.id = any(${documents}) and ${documentVisible(viewer)}`;
  if (seen?.n !== documents.length) return refuse(c, 404, 'error.notFound');
  const groups = (await knownGroups(ids(b.security))).map((g) => g.id);
  const r = await setSecurity(viewer, documents, groups);
  readRightsChanged();
  forgetKept();
  return c.json(r);
});

/**
 * Whether sources are shown, or only worked from: `{"documents": [...], "shown": false}`. The wiki, the blog and the
 * community are written from one that is not as from any other, and nothing in them names it, quotes it or leads to it.
 */
drive.post('/shown', async (c) => {
  const viewer = c.get('viewer');
  const b = await body(c);
  const documents = ids(b.documents);
  if (documents.length === 0 || typeof b.shown !== 'boolean') return refuse(c, 400, 'error.badRequest');
  const [seen] = await sql<{ n: number }[]>`
    select count(*)::int as n from documents d where d.id = any(${documents}) and ${documentVisible(viewer)}`;
  if (seen?.n !== documents.length) return refuse(c, 404, 'error.notFound');
  const r = await setShown(viewer, documents, b.shown);
  readRightsChanged();
  forgetKept();
  return c.json(r);
});
