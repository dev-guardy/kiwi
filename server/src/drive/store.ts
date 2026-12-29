/**
 * The drive in the database: the tree as it is, the changes people make to it, the changes an
 * agent's plan comes to (drive/plan.ts), the record of every change, and taking a batch back.
 *
 * Folders lie inside a collection, and a collection decides who may read its sources. Nothing
 * here moves a source or a folder to another collection: that changes its readers, which is the
 * work of auth/reaccess.ts and an administrator's decision.
 *
 * Whose a placement is decides who may change it. What a person made, named, moved or chose to
 * keep is theirs (folders.made_by, documents.filed_by = 'person') and the agents leave it;
 * `release` hands it back to them. Every change, a person's or an agent's, is a row of
 * drive_events with what it replaced; the rows of one action or one round share a batch, are told
 * as one line and are taken back together (`undoBatch`).
 *
 * All writes of one collection's tree run one at a time (`withLock`), with the rule that no two
 * siblings share a name checked at the end of the transaction, not at every step of it.
 */
import { sql, type Tx, withLock } from '../db.ts';
import { randomId } from '../util/ids.ts';
import { normName } from '../util/text.ts';
import { depthOf, FOLDER_DEPTH_MAX, folderName, type Op } from './plan.ts';

export interface FolderRow {
  id: string;
  collection_id: string;
  parent_id: string | null;
  name: string;
  about: string;
  made_by: 'person' | 'agent';
  /** 'tree': the folders the agents keep. 'inbox': where files are handed in, marking them with `security`. */
  area: 'tree' | 'inbox';
  security: string[];
  created_at: Date;
  updated_at: Date;
}

/** Who made a change: a person (a user's id), an agent (its profile's id) or a rule of the wiki's own, and the task it was part of. */
export interface Actor {
  type: 'person' | 'agent' | 'system';
  id: string | null;
  taskId?: string | number | null;
}

/** Why a change to the tree was refused: said to the person in their language by the route (api/drive.ts). */
export class DriveRefusal extends Error {
  constructor(public readonly why: 'name' | 'taken' | 'deep' | 'missing' | 'inside' | 'other_collection') {
    super(why);
  }
}

type Db = Tx | typeof sql;

export const foldersOf = (collectionId: string, db: Db = sql) => db<FolderRow[]>`
  select id, collection_id, parent_id, name, about, made_by, area, security, created_at, updated_at
  from folders where collection_id = ${collectionId} order by name_norm, id`;

const lockOf = (collectionId: string) => `drive:${collectionId}`;

/** One collection's tree changed inside one transaction, alone, with sibling names checked at its end. */
async function changing<T>(collectionId: string, fn: (tx: Tx, col: Collection) => Promise<T>): Promise<T> {
  return withLock(lockOf(collectionId), async (tx) => {
    const [col] = await tx<Collection[]>`select id, audience_id, level from collections where id = ${collectionId}`;
    if (!col) throw new DriveRefusal('missing');
    await tx`set constraints folders_sibling_name deferred`;
    return fn(tx, col);
  });
}

interface Collection {
  id: string;
  audience_id: string;
  level: number;
}

// ───────────────────────── the record ─────────────────────────

type Kind =
  | 'folder_made'
  | 'folder_renamed'
  | 'folder_described'
  | 'folder_moved'
  | 'folder_removed'
  | 'filed'
  | 'moved'
  | 'kept'
  | 'released'
  | 'trashed'
  | 'restored'
  | 'purged'
  | 'moved_out'
  | 'moved_in'
  | 'secured'
  | 'shown'
  | 'kept_back';

interface Change {
  kind: Kind;
  folder?: string | null;
  document?: string | null;
  title: string;
  from?: string | null;
  to?: string | null;
  before?: Record<string, unknown>;
  reason?: string;
  /** For a source: who may read it. A folder's line is the collection's readers'. */
  readers?: { audience: string; level: number };
}

/** A batch's id: one action of a person, or one round of an agent. */
export const newBatch = () => randomId('drb');

export async function record(tx: Db, batch: string, col: Collection, actor: Actor, changes: Change[]): Promise<void> {
  for (const c of changes) {
    await tx`
      insert into drive_events (batch_id, collection_id, kind, folder_id, document_id, title, from_folder_id, to_folder_id, before,
                                actor_type, actor_id, reason, task_id, required_audiences, level)
      values (${batch}, ${col.id}, ${c.kind}, ${c.folder ?? null}, ${c.document ?? null}, ${c.title}, ${c.from ?? null}, ${c.to ?? null},
              ${tx.json((c.before ?? {}) as never)}, ${actor.type}, ${actor.id}, ${(c.reason ?? '').slice(0, 500)},
              ${actor.taskId === undefined || actor.taskId === null ? null : String(actor.taskId)},
              ${[c.readers?.audience ?? col.audience_id]}, ${c.readers?.level ?? col.level})`;
  }
}

// ───────────────────────── what the tree is ─────────────────────────

async function folderIn(tx: Db, collectionId: string, id: string): Promise<FolderRow | undefined> {
  const [f] = await tx<FolderRow[]>`
    select id, collection_id, parent_id, name, about, made_by, area, security, created_at, updated_at from folders where id = ${id} and collection_id = ${collectionId}`;
  return f;
}

/** Whether `under` is the folder `id` or lies below it. */
async function isBelow(tx: Db, id: string, under: string | null): Promise<boolean> {
  if (under === null) return false;
  const [hit] = await tx<{ x: number }[]>`
    with recursive up as (
      select id, parent_id from folders where id = ${under}
      union all select f.id, f.parent_id from folders f join up on f.id = up.parent_id
    ) select 1 as x from up where id = ${id} limit 1`;
  return !!hit;
}

async function depthAt(tx: Db, id: string | null): Promise<number> {
  if (id === null) return 0;
  const [r] = await tx<{ n: number }[]>`
    with recursive up as (
      select id, parent_id from folders where id = ${id}
      union all select f.id, f.parent_id from folders f join up on f.id = up.parent_id
    ) select count(*)::int as n from up`;
  return r?.n ?? 0;
}

/** The levels of folders at and below a folder: 1 for one with no folders in it. */
async function heightOf(tx: Db, id: string): Promise<number> {
  const [r] = await tx<{ n: number }[]>`
    with recursive down as (
      select id, 1 as lv from folders where id = ${id}
      union all select f.id, d.lv + 1 from folders f join down d on f.parent_id = d.id
    ) select max(lv)::int as n from down`;
  return r?.n ?? 1;
}

async function siblingNamed(tx: Db, collectionId: string, parent: string | null, name: string, but?: string) {
  const [f] = await tx<{ id: string }[]>`
    select id from folders where collection_id = ${collectionId} and parent_id is not distinct from ${parent}
      and name_norm = ${normName(name)} and id <> ${but ?? ''} limit 1`;
  return f?.id;
}

// ───────────────────────── what people do ─────────────────────────

export async function makeFolder(
  by: string,
  collectionId: string,
  parentId: string | null,
  rawName: string,
  inbox?: { security: string[] },
): Promise<FolderRow> {
  const name = folderName(rawName);
  if (!name) throw new DriveRefusal('name');
  return changing(collectionId, async (tx, col) => {
    const parent = parentId !== null ? await folderIn(tx, collectionId, parentId) : undefined;
    if (parentId !== null && !parent) throw new DriveRefusal('missing');
    if ((await depthAt(tx, parentId)) + 1 > FOLDER_DEPTH_MAX) throw new DriveRefusal('deep');
    if (await siblingNamed(tx, collectionId, parentId, name)) throw new DriveRefusal('taken');
    // Where files are handed in, a folder marks what is dropped in it with security groups; inside one, a folder
    // marks with its parent's unless it says its own. The agents' tree has none of these.
    const area = inbox || parent?.area === 'inbox' ? 'inbox' : 'tree';
    const security = area === 'inbox' ? (inbox?.security ?? parent?.security ?? []) : [];
    const id = randomId('fld');
    await tx`
      insert into folders (id, collection_id, parent_id, name, name_norm, made_by, created_by, area, security)
      values (${id}, ${collectionId}, ${parentId}, ${name}, ${normName(name)}, 'person', ${by}, ${area}, ${security})`;
    await record(tx, newBatch(), col, { type: 'person', id: by }, [
      { kind: 'folder_made', folder: id, title: name, to: parentId },
    ]);
    return (await folderIn(tx, collectionId, id))!;
  });
}

/**
 * The folders along a path, made where they are missing: for a directory handed in whole, whose
 * own order is a person's and is kept. Returns the folder at its end. Levels past the depth the
 * tree allows are not made: what lies deeper goes into the deepest folder there is.
 */
export async function ensurePath(
  by: string | null,
  collectionId: string,
  under: string | null,
  names: string[],
  madeBy: 'person' | 'agent' = 'person',
): Promise<string | null> {
  const wanted = names.map(folderName).filter((n): n is string => !!n);
  if (wanted.length === 0) return under;
  return changing(collectionId, async (tx, col) => {
    let at = under !== null && (await folderIn(tx, collectionId, under)) ? under : null;
    let depth = await depthAt(tx, at);
    const made: Change[] = [];
    for (const name of wanted) {
      const there = await siblingNamed(tx, collectionId, at, name);
      if (there) {
        at = there;
        depth++;
        continue;
      }
      if (depth + 1 > FOLDER_DEPTH_MAX) break;
      const id = randomId('fld');
      await tx`
        insert into folders (id, collection_id, parent_id, name, name_norm, made_by, created_by)
        values (${id}, ${collectionId}, ${at}, ${name}, ${normName(name)}, ${madeBy}, ${by})`;
      made.push({ kind: 'folder_made', folder: id, title: name, to: at });
      at = id;
      depth++;
    }
    if (made.length) await record(tx, newBatch(), col, { type: madeBy, id: by }, made);
    return at;
  });
}

/** A new name for a folder. Naming it makes it the person's. */
export async function renameFolder(by: string, collectionId: string, id: string, rawName: string): Promise<FolderRow> {
  const name = folderName(rawName);
  if (!name) throw new DriveRefusal('name');
  return changing(collectionId, async (tx, col) => {
    const f = await folderIn(tx, collectionId, id);
    if (!f) throw new DriveRefusal('missing');
    if (await siblingNamed(tx, collectionId, f.parent_id, name, id)) throw new DriveRefusal('taken');
    if (name !== f.name || f.made_by !== 'person') {
      await tx`update folders set name = ${name}, name_norm = ${normName(name)}, made_by = 'person', updated_at = now() where id = ${id}`;
      await record(tx, newBatch(), col, { type: 'person', id: by }, [
        { kind: 'folder_renamed', folder: id, title: name, before: { name: f.name, made_by: f.made_by } },
      ]);
    }
    return (await folderIn(tx, collectionId, id))!;
  });
}

/** What a folder gathers, in a person's words. */
export async function describeFolder(by: string, collectionId: string, id: string, about: string): Promise<FolderRow> {
  const text = about.replace(/\s+/g, ' ').trim().slice(0, 300);
  return changing(collectionId, async (tx, col) => {
    const f = await folderIn(tx, collectionId, id);
    if (!f) throw new DriveRefusal('missing');
    if (text !== f.about) {
      await tx`update folders set about = ${text}, updated_at = now() where id = ${id}`;
      await record(tx, newBatch(), col, { type: 'person', id: by }, [
        { kind: 'folder_described', folder: id, title: f.name, before: { about: f.about } },
      ]);
    }
    return (await folderIn(tx, collectionId, id))!;
  });
}

export interface Items {
  documents?: string[];
  folders?: string[];
}

/**
 * Sources and folders moved by a person to a folder of the same collection (null: the collection
 * itself). What a person moves is theirs from then on. Returns the batch, for taking it back.
 */
export async function moveItems(
  by: string,
  collectionId: string,
  items: Items,
  to: string | null,
  /** Into the area where files are handed in: `to` is one of its folders, or null for that area itself. */
  inbox = false,
): Promise<{ batch: string; moved: number; security: string[] | null }> {
  return changing(collectionId, async (tx, col) => {
    const target = to !== null ? await folderIn(tx, collectionId, to) : undefined;
    if (to !== null && !target) throw new DriveRefusal('missing');
    // Where files are handed in, a source waits to be filed again (drive/librarian.ts).
    const waiting = inbox || target?.area === 'inbox';
    const area = waiting ? 'inbox' : 'tree';
    const changes: Change[] = [];
    for (const id of [...new Set(items.folders ?? [])]) {
      const f = await folderIn(tx, collectionId, id);
      if (!f) throw new DriveRefusal('other_collection');
      // A folder stays in its area: the agents' tree, or where files are handed in.
      if (f.area !== area) throw new DriveRefusal('inside');
      if (f.parent_id === to) continue;
      if (await isBelow(tx, id, to)) throw new DriveRefusal('inside');
      if ((await depthAt(tx, to)) + (await heightOf(tx, id)) > FOLDER_DEPTH_MAX) throw new DriveRefusal('deep');
      if (await siblingNamed(tx, collectionId, to, f.name, id)) throw new DriveRefusal('taken');
      await tx`update folders set parent_id = ${to}, made_by = 'person', updated_at = now() where id = ${id}`;
      changes.push({
        kind: 'folder_moved',
        folder: id,
        title: f.name,
        from: f.parent_id,
        to,
        before: { made_by: f.made_by },
      });
    }
    for (const id of [...new Set(items.documents ?? [])]) {
      const [d] = await tx<
        { title: string; folder_id: string | null; filed_by: string; audience_id: string; level: number }[]
      >`
        select title, folder_id, filed_by, audience_id, level from documents where id = ${id} and collection_id = ${collectionId} for update`;
      if (!d) throw new DriveRefusal('other_collection');
      if (d.folder_id === to && d.filed_by === (waiting ? 'none' : 'person')) continue;
      await tx`
        update documents set folder_id = ${to}, filed_by = ${waiting ? 'none' : 'person'}, filed_at = ${waiting ? null : new Date()}
        where id = ${id}`;
      changes.push({
        kind: d.filed_by === 'none' && !waiting ? 'filed' : 'moved',
        document: id,
        title: d.title,
        from: d.folder_id,
        to,
        before: { filed_by: d.filed_by },
        readers: { audience: d.audience_id, level: d.level },
      });
    }
    const batch = newBatch();
    await record(tx, batch, col, { type: 'person', id: by }, changes);
    // Dropped into a folder that marks with security groups: the caller marks the sources (drive/security.ts).
    return { batch, moved: changes.length, security: target?.area === 'inbox' ? target.security : null };
  });
}

/**
 * Whose a placement is, changed without moving anything: kept (a person makes a folder or a
 * source's place theirs, and the agents leave it) or released (handed back to the agents, who may
 * rearrange it in a later round).
 */
export async function setKeeper(
  by: string,
  collectionId: string,
  items: Items,
  keeper: 'person' | 'agent',
): Promise<number> {
  return changing(collectionId, async (tx, col) => {
    const kind = keeper === 'person' ? 'kept' : 'released';
    const changes: Change[] = [];
    for (const id of [...new Set(items.folders ?? [])]) {
      const f = await folderIn(tx, collectionId, id);
      if (!f || f.made_by === keeper) continue;
      await tx`update folders set made_by = ${keeper}, updated_at = now() where id = ${id}`;
      changes.push({ kind, folder: id, title: f.name, before: { made_by: f.made_by } });
    }
    for (const id of [...new Set(items.documents ?? [])]) {
      const [d] = await tx<{ title: string; filed_by: string; audience_id: string; level: number }[]>`
        select title, filed_by, audience_id, level from documents where id = ${id} and collection_id = ${collectionId} for update`;
      // One that waits to be filed is nobody's yet: there is nothing to keep or to hand back.
      if (!d || d.filed_by === keeper || d.filed_by === 'none') continue;
      await tx`update documents set filed_by = ${keeper} where id = ${id}`;
      changes.push({
        kind,
        document: id,
        title: d.title,
        before: { filed_by: d.filed_by },
        readers: { audience: d.audience_id, level: d.level },
      });
    }
    await record(tx, newBatch(), col, { type: 'person', id: by }, changes);
    return changes.length;
  });
}

// ───────────────────────── what an agent's plan comes to ─────────────────────────

export interface Applied {
  batch: string | null;
  created: number;
  renamed: number;
  moved_folders: number;
  filed: number;
  moved: number;
  removed: number;
}

/**
 * Carry out the changes a plan came to (drive/plan.ts), as one batch. Each is checked again against
 * the tree as it is now, because the plan was made from a reading of it: a folder that has become a
 * person's since is not renamed, moved or taken away, a source a person has placed since stays, and
 * a change whose folder is gone is left out.
 */
export async function applyOps(
  collectionId: string,
  ops: Op[],
  actor: Actor,
  why: { reason?: string; files?: Map<string, string> } = {},
): Promise<Applied> {
  const done: Applied = { batch: null, created: 0, renamed: 0, moved_folders: 0, filed: 0, moved: 0, removed: 0 };
  if (ops.length === 0) return done;
  return changing(collectionId, async (tx, col) => {
    const made = new Map<string, string>();
    /** A folder named by an op: one made earlier in this batch, or one that is there. Undefined: not there. */
    const at = async (ref: string | null): Promise<string | null | undefined> => {
      if (ref === null) return null;
      if (made.has(ref)) return made.get(ref)!;
      return (await folderIn(tx, collectionId, ref)) ? ref : undefined;
    };
    const changes: Change[] = [];
    for (const op of ops) {
      if (op.op === 'create') {
        const parent = await at(op.parent);
        if (parent === undefined) continue;
        if ((await depthAt(tx, parent)) + 1 > FOLDER_DEPTH_MAX) continue;
        const id = randomId('fld');
        await tx`
          insert into folders (id, collection_id, parent_id, name, name_norm, about, made_by)
          values (${id}, ${collectionId}, ${parent}, ${op.name}, ${normName(op.name)}, ${op.about.slice(0, 300)}, 'agent')`;
        made.set(op.key, id);
        changes.push({ kind: 'folder_made', folder: id, title: op.name, to: parent, reason: why.reason });
        done.created++;
      } else if (op.op === 'rename') {
        const f = await folderIn(tx, collectionId, op.folder);
        if (f?.made_by !== 'agent' || f.name === op.name) continue;
        await tx`update folders set name = ${op.name}, name_norm = ${normName(op.name)}, updated_at = now() where id = ${f.id}`;
        changes.push({
          kind: 'folder_renamed',
          folder: f.id,
          title: op.name,
          before: { name: f.name, made_by: 'agent' },
          reason: why.reason,
        });
        done.renamed++;
      } else if (op.op === 'describe') {
        const f = await folderIn(tx, collectionId, op.folder);
        if (f?.made_by !== 'agent' || f.about === op.about) continue;
        await tx`update folders set about = ${op.about.slice(0, 300)}, updated_at = now() where id = ${f.id}`;
        changes.push({ kind: 'folder_described', folder: f.id, title: f.name, before: { about: f.about } });
      } else if (op.op === 'move_folder') {
        const f = await folderIn(tx, collectionId, op.folder);
        const parent = await at(op.parent);
        if (f?.made_by !== 'agent' || parent === undefined || parent === f.parent_id) continue;
        if (await isBelow(tx, f.id, parent)) continue;
        if ((await depthAt(tx, parent)) + (await heightOf(tx, f.id)) > FOLDER_DEPTH_MAX) continue;
        await tx`update folders set parent_id = ${parent}, updated_at = now() where id = ${f.id}`;
        changes.push({
          kind: 'folder_moved',
          folder: f.id,
          title: f.name,
          from: f.parent_id,
          to: parent,
          before: { made_by: 'agent' },
          reason: why.reason,
        });
        done.moved_folders++;
      } else if (op.op === 'move_file') {
        const to = await at(op.folder);
        if (to === undefined) continue;
        const [d] = await tx<
          { title: string; folder_id: string | null; filed_by: string; audience_id: string; level: number }[]
        >`
          select title, folder_id, filed_by, audience_id, level from documents
          where id = ${op.file} and collection_id = ${collectionId} and filed_by <> 'person' for update`;
        if (!d || (d.folder_id === to && d.filed_by === 'agent')) continue;
        await tx`update documents set folder_id = ${to}, filed_by = 'agent', filed_at = now() where id = ${op.file}`;
        const first = d.filed_by === 'none';
        changes.push({
          kind: first ? 'filed' : 'moved',
          document: op.file,
          title: d.title,
          from: d.folder_id,
          to,
          before: { filed_by: d.filed_by },
          reason: why.files?.get(op.file) ?? why.reason,
          readers: { audience: d.audience_id, level: d.level },
        });
        if (first) done.filed++;
        else done.moved++;
      } else {
        const f = await folderIn(tx, collectionId, op.folder);
        if (f?.made_by !== 'agent') continue;
        const [inside] = await tx<{ x: number }[]>`
          select 1 as x from documents where folder_id = ${f.id} union all select 1 from folders where parent_id = ${f.id} limit 1`;
        if (inside) continue;
        await tx`delete from folders where id = ${f.id}`;
        changes.push({
          kind: 'folder_removed',
          folder: f.id,
          title: f.name,
          from: f.parent_id,
          before: { name: f.name, about: f.about, parent_id: f.parent_id, made_by: f.made_by },
        });
        done.removed++;
      }
    }
    if (changes.length === 0) return done;
    done.batch = newBatch();
    await record(tx, done.batch, col, actor, changes);
    return done;
  });
}

// ───────────────────────── taking a batch back ─────────────────────────

interface EventRow {
  id: string;
  collection_id: string;
  kind: Kind;
  folder_id: string | null;
  document_id: string | null;
  title: string;
  from_folder_id: string | null;
  to_folder_id: string | null;
  before: Record<string, unknown>;
}

/**
 * Take back the changes of one batch, last first, each as far as the tree still allows: a source is
 * put back only where it still lies where the batch put it, a folder is taken away again only once
 * it is empty, and a folder that was removed is made again under its old id. What is put back is a
 * person's decision from then on, so the agents do not make the same change again. Trashing and
 * what follows it are not taken back here (drive/trash.ts restores).
 */
export async function undoBatch(by: string, batchId: string): Promise<{ undone: number; left: number } | undefined> {
  const [first] = await sql<
    { collection_id: string }[]
  >`select collection_id from drive_events where batch_id = ${batchId} limit 1`;
  if (!first) return undefined;
  return changing(first.collection_id, async (tx) => {
    const events = await tx<EventRow[]>`
      select id, collection_id, kind, folder_id, document_id, title, from_folder_id, to_folder_id, before
      from drive_events where batch_id = ${batchId} and undone_at is null order by id desc for update`;
    const col = first.collection_id;
    let undone = 0;
    let left = 0;
    const folderThere = async (id: string | null) => id === null || !!(await folderIn(tx, col, id));
    for (const e of events) {
      let ok = false;
      if ((e.kind === 'filed' || e.kind === 'moved') && e.document_id) {
        const back = (await folderThere(e.from_folder_id)) ? e.from_folder_id : null;
        const r = await tx`
          update documents set folder_id = ${back}, filed_by = 'person', filed_at = now()
          where id = ${e.document_id} and collection_id = ${col} and folder_id is not distinct from ${e.to_folder_id}`;
        ok = r.count > 0;
      } else if ((e.kind === 'kept' || e.kind === 'released') && e.document_id) {
        const r =
          await tx`update documents set filed_by = ${String(e.before.filed_by ?? 'agent')} where id = ${e.document_id} and collection_id = ${col}`;
        ok = r.count > 0;
      } else if ((e.kind === 'kept' || e.kind === 'released') && e.folder_id) {
        const r =
          await tx`update folders set made_by = ${String(e.before.made_by ?? 'agent')} where id = ${e.folder_id} and collection_id = ${col}`;
        ok = r.count > 0;
      } else if (e.kind === 'folder_made' && e.folder_id) {
        const r = await tx`
          delete from folders f where f.id = ${e.folder_id} and f.collection_id = ${col}
            and not exists (select 1 from documents d where d.folder_id = f.id) and not exists (select 1 from folders c where c.parent_id = f.id)`;
        ok = r.count > 0;
      } else if (e.kind === 'folder_renamed' && e.folder_id) {
        const f = await folderIn(tx, col, e.folder_id);
        const name = String(e.before.name ?? '');
        if (f && name && !(await siblingNamed(tx, col, f.parent_id, name, f.id))) {
          await tx`update folders set name = ${name}, name_norm = ${normName(name)}, made_by = 'person', updated_at = now() where id = ${f.id}`;
          ok = true;
        }
      } else if (e.kind === 'folder_described' && e.folder_id) {
        const r =
          await tx`update folders set about = ${String(e.before.about ?? '')}, updated_at = now() where id = ${e.folder_id} and collection_id = ${col}`;
        ok = r.count > 0;
      } else if (e.kind === 'folder_moved' && e.folder_id) {
        const f = await folderIn(tx, col, e.folder_id);
        const back = e.from_folder_id;
        if (
          f &&
          (await folderThere(back)) &&
          !(await isBelow(tx, f.id, back)) &&
          !(await siblingNamed(tx, col, back, f.name, f.id)) &&
          (await depthAt(tx, back)) + (await heightOf(tx, f.id)) <= FOLDER_DEPTH_MAX
        ) {
          await tx`update folders set parent_id = ${back}, made_by = 'person', updated_at = now() where id = ${f.id}`;
          ok = true;
        }
      } else if (e.kind === 'folder_removed' && e.folder_id) {
        const name = String(e.before.name ?? e.title);
        const parent = (e.before.parent_id as string | null | undefined) ?? null;
        if (
          !(await folderIn(tx, col, e.folder_id)) &&
          (await folderThere(parent)) &&
          !(await siblingNamed(tx, col, parent, name))
        ) {
          await tx`
            insert into folders (id, collection_id, parent_id, name, name_norm, about, made_by)
            values (${e.folder_id}, ${col}, ${parent}, ${name}, ${normName(name)}, ${String(e.before.about ?? '')}, 'person')`;
          ok = true;
        }
      }
      if (ok) {
        await tx`update drive_events set undone_at = now(), undone_by = ${by} where id = ${e.id}`;
        undone++;
      } else left++;
    }
    return { undone, left };
  });
}

/** How deep a folder lies in a tree already read: for callers that hold the rows (drive/librarian.ts, api/drive.ts). */
export const depthIn = (folders: Array<Pick<FolderRow, 'id' | 'parent_id'>>, id: string | null): number => {
  const parent = new Map(folders.map((f) => [f.id, f.parent_id]));
  return depthOf((x) => parent.get(x), id);
};
