/**
 * The drive as the app reads it (server/src/api/drive.ts): each collection's folders with what they
 * hold, what was done to them, the trash and the security groups; and the changes an administrator
 * can ask for.
 *
 * A collection has two areas. Files are handed in to the first ("unsorted"): loose, or into a folder
 * an administrator made to mark what is dropped in it with security groups. The agents read them and
 * file them into the second, the folders they keep ("AI filed"), where the marks go with them.
 *
 * Where the drive is showing is all in the address (`/docs?collection=…&place=…&folder=…`), so a place
 * can be shared and returned to, and the back button walks back through folders like a desktop's.
 */
import { del, patch, post } from '../../api';

/** The colours a security group is told apart by: the tags of web/src/styles.css (`--tag-*`). */
export const GROUP_COLORS = ['pine', 'blue', 'violet', 'rose', 'amber', 'teal', 'brown', 'slate'] as const;
export type GroupColor = (typeof GROUP_COLORS)[number];

export interface DriveGroup {
  id: string;
  name: string;
  color: GroupColor;
  /** People in it; whether the viewer is one (what is marked only with groups they are not in, they do not see). */
  members: number;
  mine: boolean;
  /** Sources the viewer sees that carry it. */
  sources: number;
}

/** Where a folder lies: among the folders the agents keep, or where files are handed in. */
export type Area = 'tree' | 'inbox';

export interface DriveFolder {
  id: string;
  parent_id: string | null;
  name: string;
  about: string;
  /** Whose it is: the agents may rename, move or take away theirs; a person's stays as it is. */
  made_by: 'person' | 'agent';
  area: Area;
  /** For a folder where files are handed in: the groups what is dropped in it is marked with. */
  security: string[];
  /** Sources lying in it directly, and in it and every folder below. */
  sources: number;
  total: number;
}

export interface DriveCollection {
  id: string;
  name: string;
  everyone: boolean;
  /**
   * Sources filed somewhere, sources directly under the collection, sources not filed yet (`loose`: of those, the
   * ones outside any folder), sources in its trash.
   */
  sources: number;
  top: number;
  waiting: number;
  loose: number;
  trash: number;
  folders: DriveFolder[];
}

export interface DriveTree {
  collections: DriveCollection[];
  /** Whether this reader may change folders and places (may upload). */
  can_change: boolean;
  groups: DriveGroup[];
  /** Who files what arrives: the agents, or people alone. */
  filing: 'agent' | 'person';
  /** Why what waits is not being filed now though the agents file: no model to file with, the agents paused, the budget spent. */
  filing_waits: 'model' | 'paused' | 'budget' | null;
  trash_days: number;
  /** Levels of folders a collection may have. */
  levels: number;
  /** How many spaces people keep of their own: said to administrators alone. */
  spaces?: number;
}

export interface ActivityItem {
  kind: ActivityKind;
  title: string;
  document_id: string | null;
  folder_id: string | null;
  from: { id: string; name: string | null } | null;
  to: { id: string; name: string | null } | null;
  reason: string;
  undone: boolean;
}

export type ActivityKind =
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

export interface Batch {
  id: string;
  at: string;
  /** The oldest change shown of it: where the next page of the record starts. */
  oldest: string;
  actor: { type: 'person' | 'agent' | 'system'; name: string | null };
  reason: string;
  items: ActivityItem[];
  undoable: boolean;
  undone: boolean;
}

/**
 * What the same hand did over and over on one day (one source after another into the trash) reads as one entry. Only
 * what is not taken back from here: a round that can be undone stays an entry of its own, with its own undo.
 */
export function together(batches: readonly Batch[]): Batch[] {
  const out: Batch[] = [];
  const day = (b: Batch) => new Date(b.at).toDateString();
  const only = (b: Batch) => (new Set(b.items.map((i) => i.kind)).size === 1 ? b.items[0]!.kind : null);
  for (const b of batches) {
    const last = out.at(-1);
    const same =
      last &&
      !last.undoable &&
      !b.undoable &&
      last.undone === b.undone &&
      last.reason === b.reason &&
      last.actor.type === b.actor.type &&
      last.actor.name === b.actor.name &&
      only(b) !== null &&
      only(last) === only(b) &&
      day(last) === day(b);
    if (same) out[out.length - 1] = { ...last, oldest: b.oldest, items: [...last.items, ...b.items] };
    else out.push(b);
  }
  return out;
}

export interface Activity {
  batches: Batch[];
  more: boolean;
}

export interface TrashItem {
  id: string;
  collection_id: string;
  title: string;
  doc_type: string;
  issuer: string | null;
  folder_path: string[];
  pages: number;
  rewritten: number;
  trashed_at: string;
  by: string | null;
  files: number;
  bytes: number;
  expires_at: string;
}

export interface Trash {
  days: number;
  items: TrashItem[];
}

/** Folders and sources of a selection, as the server takes them. */
export function split(keys: Iterable<string>): { folders: string[]; documents: string[] } {
  const folders: string[] = [];
  const documents: string[] = [];
  for (const k of keys) (k.startsWith('f:') ? folders : documents).push(k.slice(2));
  return { folders, documents };
}

const byName = (a: DriveFolder, b: DriveFolder) => a.name.localeCompare(b.name, undefined, { numeric: true });

/** The folders directly inside a folder (null: at the top of the area), by name. */
export const childrenOf = (col: DriveCollection, parent: string | null, area: Area = 'tree') =>
  col.folders.filter((f) => f.parent_id === parent && (parent !== null || f.area === area)).sort(byName);

/** The groups of these ids, in the drive's order; ids of groups not there are left out. */
export const groupsOf = (tree: DriveTree | undefined, ids: readonly string[] | undefined): DriveGroup[] =>
  tree && ids?.length ? tree.groups.filter((g) => ids.includes(g.id)) : [];

/** Whether the viewer will still see what is marked with these groups: with none, or with one they are in. */
export const seenWith = (tree: DriveTree | undefined, ids: readonly string[]) =>
  ids.length === 0 || groupsOf(tree, ids).some((g) => g.mine);

/** The folders from the collection down to `id`, that one last. Empty for the collection itself or a folder not there. */
export function pathTo(col: DriveCollection, id: string | null): DriveFolder[] {
  const by = new Map(col.folders.map((f) => [f.id, f]));
  const out: DriveFolder[] = [];
  const seen = new Set<string>();
  for (
    let at = id ? by.get(id) : undefined;
    at && !seen.has(at.id);
    at = at.parent_id ? by.get(at.parent_id) : undefined
  ) {
    seen.add(at.id);
    out.unshift(at);
  }
  return out;
}

/** Whether `under` is the folder `id` or lies below it: where `id` may not be moved. */
export const within = (col: DriveCollection, id: string, under: string | null) =>
  !!under && pathTo(col, under).some((f) => f.id === id);

/** The levels of folders at and below a folder: 1 for one with no folders in it. */
export function heightOf(col: DriveCollection, id: string): number {
  const below = col.folders.filter((f) => f.parent_id === id);
  return 1 + (below.length ? Math.max(...below.map((f) => heightOf(col, f.id))) : 0);
}

/**
 * Whether these folders can go into `to` (null: the top of `area`) without one going inside itself, the tree going
 * too deep, or a folder leaving its area: the folders where files are handed in and those the agents keep stay apart.
 */
export function canMoveFolders(
  tree: DriveTree,
  col: DriveCollection,
  folders: string[],
  to: string | null,
  area: Area = 'tree',
): boolean {
  const depth = pathTo(col, to).length;
  const into = to ? (col.folders.find((f) => f.id === to)?.area ?? 'tree') : area;
  return folders.every(
    (id) =>
      !within(col, id, to) &&
      depth + heightOf(col, id) <= tree.levels &&
      col.folders.find((f) => f.id === id)?.area === into,
  );
}

// ───────────────────────── changes ─────────────────────────

const base = (collection: string) => `/api/drive/${encodeURIComponent(collection)}`;

/** A folder of the agents' tree; with `security`, a folder where files are handed in and marked with those groups. */
export const makeFolder = (collection: string, parent: string | null, name: string, security?: string[]) =>
  post<{ folder: DriveFolder }>(
    `${base(collection)}/folders`,
    security ? { parent, name, area: 'inbox', security } : { parent, name },
  );

export const changeFolder = (
  collection: string,
  id: string,
  change: { name?: string; about?: string; security?: string[] },
) => patch<{ folder: DriveFolder }>(`${base(collection)}/folders/${encodeURIComponent(id)}`, change);

/** Into a folder (null: the top of the agents' tree), or back among the files handed in (`'inbox'`). */
export const moveTo = (collection: string, keys: Iterable<string>, to: string | null | 'inbox') =>
  post<{ batch: string; moved: number }>(`${base(collection)}/move`, { ...split(keys), to });

/** Sources marked with these security groups (none: read by their collection's readers again). */
export const secure = (documents: string[], security: string[]) =>
  post<{ changed: number; articles: number }>('/api/drive/security', { documents, security });

/** Sources shown to whoever may read what is written from them, or worked from and shown to nobody. */
export const show = (documents: string[], shown: boolean) =>
  post<{ changed: number; articles: number }>('/api/drive/shown', { documents, shown });

/** Groups are made and named in the console's place for them (Admin → Groups), where their members are kept. */
export const makeGroup = (name: string, color: GroupColor) =>
  post<{ id: string }>('/api/admin/groups', { name, color });

export const changeGroup = (id: string, change: { name?: string; color?: GroupColor }) =>
  patch<unknown>(`/api/admin/groups/${encodeURIComponent(id)}`, change);

/** Sources to another collection: a change of readers, for administrators. */
export const moveToCollection = (keys: Iterable<string>, to: string, folder: string | null) =>
  post<{ moved: number; articles: number; skipped: Array<{ id: string; title: string; why: 'same' | 'duplicate' }> }>(
    '/api/drive/move-collection',
    { documents: split(keys).documents, to, folder },
  );

export const keep = (collection: string, keys: Iterable<string>, keeper: 'person' | 'agent') =>
  post<{ changed: number }>(`${base(collection)}/keep`, { ...split(keys), keeper });

export const toTrash = (collection: string, keys: Iterable<string>) =>
  post<{ trashed: number; pages: number; rewritten: number; folders: number }>(
    `${base(collection)}/trash`,
    split(keys),
  );

export const fileNow = (collection: string, arrange = false) =>
  post<{ queued: boolean }>(`${base(collection)}/file`, arrange ? { arrange } : {});

export const undo = (batch: string) =>
  post<{ undone: number; left: number }>(`/api/drive/batches/${encodeURIComponent(batch)}/undo`);

export const restore = (id: string) =>
  post<{ restored: { title: string; files: number; already: number; lost: number } }>(
    `/api/drive/trash/${encodeURIComponent(id)}/restore`,
  );

export const purge = (id: string) => del<{ purged: boolean }>(`/api/drive/trash/${encodeURIComponent(id)}`);
/** A file handed in that could not be read: read again from the original kept, or taken back. */
export const rereadUpload = (version: string) =>
  post<{ ok: boolean }>(`/api/versions/${encodeURIComponent(version)}/reparse`);
export const dropUpload = (version: string) =>
  del<{ removed: unknown }>(`/api/versions/${encodeURIComponent(version)}`);

export const activityRead = (collection: string, before?: string) =>
  `${base(collection)}/activity${before ? `?before=${encodeURIComponent(before)}` : ''}`;

/** One source's own record: where it was put, by whom, and why. */
export const placingRead = (collection: string, document: string) =>
  `${base(collection)}/activity?document=${encodeURIComponent(document)}&limit=3`;
