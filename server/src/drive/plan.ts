/**
 * The folder tree of a collection, kept in order by code.
 *
 * Where a source belongs is a judgement, and an agent makes it (drive/librarian.ts): it reads what
 * arrived and says which folder each source goes in, or states the tree as it should be when the
 * one there no longer fits what the collection holds. What it says is not carried out as said. This
 * module turns it into the changes that are allowed, whatever the collection is about:
 *
 *   - What a person made or placed stays. A folder a person made or locked keeps its name and its
 *     place, and a source a person put somewhere stays there; the agents file into such folders and
 *     build under them.
 *   - A folder keeps its identity through a reorganisation. The agent says which folder each folder
 *     of its new tree continues (`was`), and one it gives the name and place of a folder that is
 *     there continues that one, so a rename is a rename and not a new folder with the old one's
 *     sources moved, and whatever points at the folder still does.
 *   - No folder for one source where nothing is divided yet. A level that already has folders may
 *     get another for a source that fits none of them (a new owner, a new field beside the others);
 *     a flat level is divided only where two or more sources share the new folder.
 *   - A folder of what fits nowhere ("Other", "기타 …") divides nothing: what it would hold stays at its
 *     parent's level, where a person sees it as not placed yet. The model is told so, and does not always
 *     keep to it; one of the agents' own that is there already is emptied the next time its level is drawn.
 *   - Names are one line and unlike their siblings', the tree is no deeper than FOLDER_DEPTH_MAX,
 *     nothing moves under itself, and a folder the agents made is taken away once nothing is in it.
 *
 * Everything here is pure: `planFiling` for sources that arrived, `planReorganise` for a tree stated
 * anew. The ops they return name new folders by key; whoever applies them makes the folders first.
 */
import { normName } from '../util/text.ts';

export const FOLDER_NAME_MAX = 60;
/** Levels of folders under a collection. Deeper than this and nobody opens them. */
export const FOLDER_DEPTH_MAX = 4;

/** A folder's name as it is kept: one line, trimmed. Null when nothing is left of it or it is too long to be a name. */
/**
 * Names that gather what fits nowhere: a word for "the rest" at the start, or a name that says only that it holds
 * material. In the two content languages; in another the model's own rule is all there is.
 */
const REST_FIRST = /^(?:기타|그\s*외|미분류|other|others|misc|miscellaneous|unsorted|uncategori[sz]ed)(?=$|[\s·,/&(])/i;
const ONLY_MATERIAL = /^(?:일반|자료|문서|파일|일반\s*자료|general|documents|files|sources|various)$/i;
export const catchAll = (name: string): boolean => {
  const n = name.normalize('NFC').trim();
  return REST_FIRST.test(n) || ONLY_MATERIAL.test(n);
};

export function folderName(raw: string): string | null {
  const name = raw
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!name || name.length > FOLDER_NAME_MAX || !normName(name)) return null;
  return name;
}

export interface FolderNode {
  id: string;
  parent: string | null;
  name: string;
  about: string;
  /** A person made it or locked it: the agents file into it and build under it, and change nothing of it. */
  fixed: boolean;
}

export interface FileNode {
  id: string;
  folder: string | null;
  /** A person put it where it is: the agents leave it there. */
  fixed: boolean;
}

/** How deep a folder lies: 1 directly under the collection, 0 for the collection itself. A broken chain ends where it breaks. */
export function depthOf(parentOf: (id: string) => string | null | undefined, id: string | null): number {
  let depth = 0;
  const seen = new Set<string>();
  for (let at = id; at && !seen.has(at); at = parentOf(at) ?? null) {
    seen.add(at);
    depth++;
  }
  return depth;
}

// ───────────────────────── filing what arrived ─────────────────────────

/** What the agent said of one source that arrived. */
export interface Filing {
  file: string;
  /** An existing folder. Null with no `create`: directly under the collection. */
  folder: string | null;
  /** A folder to make for it, under an existing folder or the collection. */
  create: { parent: string | null; name: string; about: string } | null;
  confidence: number;
  reason: string;
}

/** Why a source was not put where the agent said. */
export type FilingNote = 'unsure' | 'unknown_folder' | 'bad_name' | 'too_deep' | 'alone' | 'catch_all';

export interface FilingPlan {
  /** Folders to make, each under an existing folder (its id) or the collection (null). */
  create: Array<{ key: string; parent: string | null; name: string; about: string }>;
  /** Where each source goes: an existing folder's id, a key of `create`, or null for the collection itself. */
  place: Array<{ file: string; folder: string | null; reason: string; note?: FilingNote }>;
}

/**
 * Where the sources that arrived go. One the agent is not sure of is put directly under the
 * collection, where a person sees it, and not into a folder on a guess.
 */
export function planFiling(tree: FolderNode[], said: Filing[], minConfidence: number): FilingPlan {
  const byId = new Map(tree.map((f) => [f.id, f]));
  const parentOf = (id: string) => byId.get(id)?.parent;
  const childNamed = (parent: string | null, norm: string) =>
    tree.find((f) => f.parent === parent && normName(f.name) === norm)?.id;
  const place: FilingPlan['place'] = [];
  const wanted = new Map<string, { parent: string | null; name: string; about: string; files: Filing[] }>();
  const seen = new Set<string>();
  for (const d of said) {
    if (seen.has(d.file)) continue;
    seen.add(d.file);
    if (!(d.confidence >= minConfidence)) {
      place.push({ file: d.file, folder: null, reason: d.reason, note: 'unsure' });
      continue;
    }
    if (d.create) {
      const parent = d.create.parent !== null && byId.has(d.create.parent) ? d.create.parent : null;
      const name = folderName(d.create.name);
      if (!name || catchAll(name)) {
        place.push({ file: d.file, folder: parent, reason: d.reason, note: name ? 'catch_all' : 'bad_name' });
        continue;
      }
      // A folder of that name is there already: that is the folder meant.
      const there = childNamed(parent, normName(name));
      if (there) {
        place.push({ file: d.file, folder: there, reason: d.reason });
        continue;
      }
      if (depthOf(parentOf, parent) + 1 > FOLDER_DEPTH_MAX) {
        place.push({ file: d.file, folder: parent, reason: d.reason, note: 'too_deep' });
        continue;
      }
      const key = `${parent ?? ''}|${normName(name)}`;
      const w = wanted.get(key) ?? { parent, name, about: '', files: [] };
      w.about ||= d.create.about.replace(/\s+/g, ' ').trim();
      w.files.push(d);
      wanted.set(key, w);
      continue;
    }
    if (d.folder !== null && !byId.has(d.folder)) {
      place.push({ file: d.file, folder: null, reason: d.reason, note: 'unknown_folder' });
      continue;
    }
    place.push({ file: d.file, folder: d.folder, reason: d.reason });
  }
  // A level is divided when it has folders already, or gets one in this round that several sources share.
  const divided = new Set<string | null>(tree.map((f) => f.parent));
  for (const w of wanted.values()) if (w.files.length >= 2) divided.add(w.parent);
  const create: FilingPlan['create'] = [];
  for (const w of wanted.values()) {
    if (w.files.length < 2 && !divided.has(w.parent)) {
      for (const d of w.files) place.push({ file: d.file, folder: w.parent, reason: d.reason, note: 'alone' });
      continue;
    }
    const key = `new_${create.length + 1}`;
    create.push({ key, parent: w.parent, name: w.name, about: w.about });
    for (const d of w.files) place.push({ file: d.file, folder: key, reason: d.reason });
  }
  return { create, place };
}

// ───────────────────────── a tree stated anew ─────────────────────────

/** A folder of the tree the agent would have. `parent` is another folder's key; `was`, the existing folder it continues. */
export interface DesiredFolder {
  key: string;
  parent: string | null;
  name: string;
  about: string;
  was: string | null;
}

export interface Desired {
  folders: DesiredFolder[];
  /** Where each source goes, by folder key (null: directly under the collection). A source not named stays where it is. */
  files: Array<{ file: string; folder: string | null }>;
}

/** A folder as the model states it: its own tag, its parent's tag, and the number of the folder there is it continues. */
export interface StatedFolder {
  key: string;
  parent: string | null;
  name: string;
  about: string;
  was: number | null;
}

/** "F7", "f 7", "F-7" are one tag; any other is read as written, trimmed. */
const tagOf = (raw: string): string => {
  const t = raw.trim();
  const n = /^f\s*-?\s*(\d+)$/i.exec(t);
  return n ? `F${Number(n[1])}` : t;
};

/**
 * The tree a model stated, its tags read. `existing` are the folders it was shown, F1 first.
 *
 * A folder goes by the tag the model gave it and, when it is a folder there is, by that folder's number as
 * well ("F7", "7"): sources and children name it either way. It is that folder when the model says so
 * (`was`, or the tag "F7") or when it bears that folder's name. A model that tags its folders "1", "2", …
 * in an order of its own puts two folders under one name, "7" being its seventh folder and F7 at once; one
 * that tags a folder "F7" and gives it the name of F1 says two things of one folder. Such a tree is not
 * carried out (undefined) where a source or a folder is placed by such a name, or where a folder is
 * contradicted: read the wrong way, a source lands in a folder no one meant for it.
 */
export function readArrangement(
  folders: StatedFolder[],
  files: Array<{ file: number; folder: string | null }>,
  existing: Array<{ id: string; name: string }>,
): { folders: DesiredFolder[]; files: Array<{ file: number; folder: string | null }> } | undefined {
  const numbered = (n: number | null) => (n !== null && n >= 1 && n <= existing.length ? n : null);
  const byName = new Map<string, number[]>();
  for (const [i, e] of existing.entries())
    byName.set(normName(e.name), [...(byName.get(normName(e.name)) ?? []), i + 1]);
  let unclear = false;
  const stated = folders.map((f, i) => {
    const tag = tagOf(f.key);
    const tagged = /^F(\d+)$/.exec(tag);
    const said = numbered(f.was);
    const byTag = tagged ? numbered(Number(tagged[1])) : null;
    // Two folders of one name are told apart by their place, which a name alone does not give.
    const same = byName.get(normName(f.name)) ?? [];
    const named = same.length === 1 ? same[0]! : null;
    if (said !== null && byTag !== null && said !== byTag) unclear = true;
    const was = said ?? byTag;
    if (was !== null && named !== null && named !== was) unclear = true;
    return { at: `s${i}`, tag, was, is: [...new Set([was, named].filter((n): n is number => n !== null))], f };
  });
  // Every name a folder goes by, and the folders it names: more than one, and the name cannot be read.
  const names = new Map<string, Set<string>>();
  const call = (name: string, at: string) => names.set(name, new Set([...(names.get(name) ?? []), at]));
  for (const s of stated) {
    call(s.tag, s.at);
    for (const n of s.is) {
      call(`F${n}`, s.at);
      call(String(n), s.at);
    }
  }
  const resolve = (raw: string | null): string | null => {
    if (raw === null) return null;
    const ats = names.get(tagOf(raw));
    if (!ats) return `?${raw}`;
    if (ats.size > 1) unclear = true;
    return [...ats][0]!;
  };
  const out = {
    folders: stated.map((s) => ({
      key: s.at,
      parent: resolve(s.f.parent),
      name: s.f.name,
      about: s.f.about,
      was: s.was === null ? null : existing[s.was - 1]!.id,
    })),
    files: files.map((x) => ({ file: x.file, folder: resolve(x.folder) })),
  };
  return unclear ? undefined : out;
}

/**
 * One change to the tree. `parent` and `folder` are an existing folder's id or the key of a
 * `create` earlier in the list; null is the collection itself.
 */
export type Op =
  | { op: 'create'; key: string; parent: string | null; name: string; about: string }
  | { op: 'rename'; folder: string; name: string }
  | { op: 'describe'; folder: string; about: string }
  | { op: 'move_folder'; folder: string; parent: string | null }
  | { op: 'move_file'; file: string; folder: string | null }
  | { op: 'remove'; folder: string };

/**
 * The changes that take the tree there is to the tree the agent stated, as far as they are allowed.
 * In the order they can be carried out: folders made (parents first), renamed and described, moved,
 * sources moved, emptied folders taken away (deepest first).
 *
 * The tree may be one folder's own (its folders and sources, with that folder standing where the
 * collection would): `levels` is then how many levels of folders may lie below it.
 */
export function planReorganise(
  tree: FolderNode[],
  files: FileNode[],
  desired: Desired,
  levels = FOLDER_DEPTH_MAX,
): Op[] {
  const existing = new Map(tree.map((f) => [f.id, f]));
  const fileById = new Map(files.map((f) => [f.id, f]));

  // 1. The stated folders, cleaned: a name that is one, a parent that is among them, no loops, one entry a key.
  const stated = new Map<string, DesiredFolder>();
  for (const f of desired.folders) {
    const name = folderName(f.name);
    if (!name || !f.key || stated.has(f.key)) continue;
    stated.set(f.key, { ...f, name, about: f.about.replace(/\s+/g, ' ').trim() });
  }
  for (const f of stated.values()) if (f.parent !== null && !stated.has(f.parent)) f.parent = null;
  for (const f of stated.values()) {
    const seen = new Set<string>([f.key]);
    for (let at = f.parent; at !== null; at = stated.get(at)!.parent) {
      if (seen.has(at)) {
        f.parent = null;
        break;
      }
      seen.add(at);
    }
  }
  const statedDepth = (key: string | null) => depthOf((k) => stated.get(k)?.parent, key);
  // Parents before children, and otherwise as stated.
  const order = [...stated.values()].sort((a, b) => statedDepth(a.key) - statedDepth(b.key));

  // 2. What each stated folder is: an existing folder continued (its id), a new one (its key), or, where it may
  // not be, the folder its sources go to instead (`into`).
  type Target = string | null;
  const target = new Map<string, Target>(); // stated key → existing id, own key (new), or where it folded into
  const fresh = new Map<string, { key: string; parent: Target; name: string; about: string }>();
  const continued = new Map<string, DesiredFolder>(); // existing id → the stated folder that continues it
  const finalParent = new Map<string, Target>(tree.map((f) => [f.id, f.parent]));
  const finalName = new Map<string, string>(tree.map((f) => [f.id, f.name]));
  const parentOfTarget = (t: string): Target | undefined =>
    finalParent.has(t) ? finalParent.get(t) : fresh.get(t)?.parent;
  const targetDepth = (t: Target) => depthOf(parentOfTarget, t);
  const siblingNamed = (parent: Target, norm: string, but?: string): string | undefined => {
    for (const [id, p] of finalParent)
      if (id !== but && p === parent && normName(finalName.get(id)!) === norm) return id;
    for (const n of fresh.values()) if (n.key !== but && n.parent === parent && normName(n.name) === norm) return n.key;
    return undefined;
  };
  /** Whether `under` is `id` or lies below it, as the tree stands now. */
  const below = (id: string, under: Target): boolean => {
    const seen = new Set<string>();
    for (let at = under; at !== null && at !== undefined && !seen.has(at); at = parentOfTarget(at) ?? null) {
      if (at === id) return true;
      seen.add(at);
    }
    return false;
  };
  /** The levels of folders below a folder, itself counted: 1 for one with no folders in it. */
  const height = (id: string): number => {
    let h = 1;
    for (const [child, p] of finalParent) if (p === id) h = Math.max(h, 1 + height(child));
    for (const n of fresh.values()) if (n.parent === id) h = Math.max(h, 1 + height(n.key));
    return h;
  };

  for (const f of order) {
    const parent: Target = f.parent === null ? null : (target.get(f.parent) ?? null);
    const norm = normName(f.name);
    // The existing folder it continues: the one it names, or one of its name already at its place.
    let was = f.was !== null && existing.has(f.was) && !continued.has(f.was) ? f.was : null;
    if (!was) {
      const same = siblingNamed(parent, norm);
      if (same && existing.has(same) && !continued.has(same)) was = same;
    }
    // A folder of what fits nowhere is no folder: what it would hold stays at its parent's level. A person's keeps.
    if (catchAll(f.name) && !(was && existing.get(was)!.fixed)) {
      target.set(f.key, parent);
      continue;
    }
    if (was) {
      const e = existing.get(was)!;
      continued.set(was, f);
      target.set(f.key, was);
      if (e.fixed) continue;
      // Moved, where that neither puts it under itself nor makes the tree too deep; renamed, where no sibling has the
      // name. Both where both can be, else the one that can.
      const at = finalParent.get(was)!;
      const movable = parent !== at && !below(was, parent) && targetDepth(parent) + height(was) <= levels;
      const to = movable ? parent : at;
      if (!siblingNamed(to, norm, was)) {
        finalParent.set(was, to);
        finalName.set(was, f.name);
      } else if (to !== at && !siblingNamed(to, normName(finalName.get(was)!), was)) finalParent.set(was, to);
      else if (!siblingNamed(at, norm, was)) finalName.set(was, f.name);
      continue;
    }
    // A new folder: one of its name stated twice at one place is one folder, and one too deep is its parent.
    const twin = siblingNamed(parent, norm);
    if (twin) {
      target.set(f.key, twin);
      continue;
    }
    if (targetDepth(parent) + 1 > levels) {
      target.set(f.key, parent);
      continue;
    }
    fresh.set(f.key, { key: f.key, parent, name: f.name, about: f.about });
    target.set(f.key, f.key);
  }

  // 3. Where the sources go. Named once each; a person's placement stands; an unknown folder moves nothing.
  const finalFolder = new Map<string, Target>(files.map((f) => [f.id, f.folder]));
  const moved = new Set<string>();
  for (const s of desired.files) {
    const file = fileById.get(s.file);
    if (!file || file.fixed || moved.has(s.file)) continue;
    if (s.folder !== null && !target.has(s.folder)) continue;
    moved.add(s.file);
    finalFolder.set(s.file, s.folder === null ? null : target.get(s.folder)!);
  }

  // 3b. A folder of the agents' own named for what fits nowhere is emptied into its parent, whether or not the tree
  // stated it: a model that keeps such a folder tends to leave its sources unnamed, "staying where they are".
  for (const e of tree) {
    if (e.fixed || !finalParent.has(e.id) || !catchAll(finalName.get(e.id) ?? e.name)) continue;
    const up = finalParent.get(e.id) ?? null;
    for (const [file, at] of finalFolder) if (at === e.id && !fileById.get(file)?.fixed) finalFolder.set(file, up);
  }

  // 4. New folders that hold nothing are not made, and one that would hold a single source at a level it alone
  // divides is not made either: the source goes to its parent. Deepest first, so a parent is judged by what is left.
  const holds = (t: string) => [...finalFolder.values()].filter((x) => x === t).length;
  const foldersIn = (t: Target) =>
    [...finalParent].filter(([, p]) => p === t).length + [...fresh.values()].filter((n) => n.parent === t).length;
  /** Whether a level is divided without this folder: a folder that is there, or a new one more than one source shares. */
  const dividedWithout = (parent: Target, but: string) =>
    [...finalParent.values()].some((p) => p === parent) ||
    [...fresh.values()].some(
      (n) => n.key !== but && n.parent === parent && (holds(n.key) >= 2 || foldersIn(n.key) > 0),
    );
  for (const n of [...fresh.values()].sort((a, b) => targetDepth(b.key) - targetDepth(a.key))) {
    const sources = holds(n.key);
    const inside = foldersIn(n.key);
    const alone = sources === 1 && inside === 0 && !dividedWithout(n.parent, n.key);
    if (sources + inside > 0 && !alone) continue;
    for (const [file, t] of finalFolder) if (t === n.key) finalFolder.set(file, n.parent);
    fresh.delete(n.key);
  }

  // 5. Folders the agents made that end with nothing in them are taken away, deepest first.
  const removed: string[] = [];
  for (;;) {
    const empty = tree.find(
      (f) => !f.fixed && finalParent.has(f.id) && holds(f.id) === 0 && foldersIn(f.id) === 0 && !removed.includes(f.id),
    );
    if (!empty) break;
    removed.push(empty.id);
    finalParent.delete(empty.id);
  }

  // 6. The changes, in an order that can be carried out.
  const ops: Op[] = [];
  for (const n of [...fresh.values()].sort((a, b) => targetDepth(a.key) - targetDepth(b.key)))
    ops.push({ op: 'create', key: n.key, parent: n.parent, name: n.name, about: n.about });
  for (const f of tree) {
    if (!finalParent.has(f.id)) continue;
    if (finalName.get(f.id) !== f.name) ops.push({ op: 'rename', folder: f.id, name: finalName.get(f.id)! });
    const about = continued.get(f.id)?.about;
    if (!f.fixed && about && about !== f.about) ops.push({ op: 'describe', folder: f.id, about });
  }
  // A folder is moved after the folder it goes under: that one may itself be moving out from below it.
  const movers = tree.filter((f) => finalParent.has(f.id) && finalParent.get(f.id) !== f.parent);
  for (const f of movers.sort((a, b) => targetDepth(a.id) - targetDepth(b.id)))
    ops.push({ op: 'move_folder', folder: f.id, parent: finalParent.get(f.id)! });
  for (const f of files)
    if (finalFolder.get(f.id) !== f.folder) ops.push({ op: 'move_file', file: f.id, folder: finalFolder.get(f.id)! });
  for (const id of removed) ops.push({ op: 'remove', folder: id });
  return ops;
}

/** How many of each kind of change: what a round's record and the feed say of it. */
export function countOps(ops: Op[]): {
  created: number;
  renamed: number;
  moved_folders: number;
  moved_files: number;
  removed: number;
} {
  const n = (op: Op['op']) => ops.filter((o) => o.op === op).length;
  return {
    created: n('create'),
    renamed: n('rename'),
    moved_folders: n('move_folder'),
    moved_files: n('move_file'),
    removed: n('remove'),
  };
}
