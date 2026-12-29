/**
 * Keeping a collection's sources in folders, by an agent (task kind 'file', one round a collection).
 *
 * A source that arrives with no place waits (documents.filed_by = 'none'). A round files what
 * waits: the model is shown the folders there are and what was read of each source (what it is,
 * who issued it, what it applies to, its subjects: ingest/profile.ts, and what its memo says it is
 * about once it has one), and says where each goes. When a collection has no folders yet and
 * several sources wait, or when filing shows that the division no longer fits (another body's
 * material arrives in a tree divided by subject, a folder fills up), the model is shown every
 * source of the collection and states the tree anew.
 *
 * The model is trusted with judgement and with nothing else. It sees numbers, never ids; what it
 * says becomes changes only through drive/plan.ts, which keeps what people made and placed, keeps
 * a folder's identity through a rename, and makes no folder for one source at a level nothing
 * divides; and every change is recorded with its reason and can be taken back as one batch
 * (drive/store.ts). A collection is rearranged at most once an hour, and only after several
 * sources have been filed since the last time: a tree that moves under its readers is worse than
 * one that is a little off.
 *
 * First, a round weighs what waits (drive/weed.ts): a source that says nothing new, every word of it said already
 * by a source here before it or nothing in it a reader would look up, goes to the trash with its reason instead of
 * into a folder.
 *
 * Nothing here moves a source between collections, so nothing here changes who may read it.
 *
 * Only a source every reader of its collection reads is shown to the model, weighed or filed. A folder's name is shown
 * to whoever reads a source in it (api/views.ts, folder_path), and the titles in a folder are shown to the model with
 * it; what the model makes of a source marked with security groups (drive/security.ts) is not for the collection's
 * other readers. Such a source stays where it was handed in, for a person to place.
 */
import { z } from 'zod';
import { logDone, report } from '../agents/activity.ts';
import { workingAs } from '../agents/current.ts';
import { factsOf } from '../compile/document-facts.ts';
import { config } from '../config.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { profilesOf } from '../ingest/profile.ts';
import { chatJson, writerSet } from '../llm/client.ts';
import { currentPause, stopIfPaused } from '../pause.ts';
import { getSetting } from '../settings.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND, budgetState } from '../tasks/schedule.ts';
import { readState, writeState } from '../tasks/state.ts';
import { errorMessage, log } from '../util/log.ts';
import { truncate } from '../util/text.ts';
import { namedReason } from './named.ts';
import {
  type Desired,
  type FileNode,
  type Filing,
  FOLDER_DEPTH_MAX,
  type FolderNode,
  type Op,
  planFiling,
  planReorganise,
  readArrangement,
} from './plan.ts';
import { type Actor, type Applied, applyOps, depthIn, type FolderRow, foldersOf } from './store.ts';
import { weed } from './weed.ts';

/** Who keeps the sources in folders: the agents (the default), or people alone. */
export type FilingBy = 'agent' | 'person';
export const FILING_KEY = 'drive.filing';
export async function filing(): Promise<FilingBy> {
  return (await getSetting<FilingBy>(FILING_KEY, 'agent')) === 'person' ? 'person' : 'agent';
}

/** Sources shown to the model at once when it files what arrived. */
export const FILE_BATCH = 20;
/** Sources shown at once when a tree is stated anew. A larger collection is rearranged a folder at a time. */
export const ARRANGE_MAX = 150;
/**
 * This many sources waiting, where the agents have drawn no folders yet or what waits is half as much again as
 * what is filed (a collection handed in at once, a large delivery), and the tree is drawn from all of them at once
 * and not from whichever batch comes first.
 */
export const DESIGN_MIN = 6;
/** A folder, or the collection itself, holding more than this many sources directly is looked at again. */
export const CROWDED = 12;
/** Below this the model's own doubt keeps a source directly under the collection, where a person sees it. */
export const MIN_CONFIDENCE = 0.5;
/** A collection is rearranged at most this often, and only once this many sources have been filed since. */
const ARRANGE_REST_MS = 60 * 60_000;
const ARRANGE_AFTER = 5;
/** A batch of uploads is filed together: the round waits this long after the last source arrived, this long at most. */
const SETTLE_MS = 20_000;
const SETTLE_MAX_MS = 3 * 60_000;

const TITLES_SHOWN = 3;

interface SourceRow {
  id: string;
  title: string;
  folder_id: string | null;
  filed_by: 'none' | 'agent' | 'person';
}

interface Card {
  title: string;
  line: string;
  applies: string;
  subjects: string[];
  series: string;
  about: string;
}

/** The agents' tree: the folders where files are handed in are a person's, and not the librarian's to file into. */
const treeOf = async (collectionId: string) => (await foldersOf(collectionId)).filter((f) => f.area === 'tree');

/** The collection's sources its every reader reads: none marked with security groups. */
const sourcesOf = (collectionId: string) => sql<SourceRow[]>`
  select id, title, folder_id, filed_by from documents
  where collection_id = ${collectionId} and current_version_id is not null and cardinality(security) = 0
  order by created_at, id`;

/** What was read of each source, as far as it was: enough to tell whose it is, what it is about and what kind it is. */
async function cardsOf(sources: SourceRow[]): Promise<Map<string, Card>> {
  const ids = sources.map((s) => s.id);
  if (ids.length === 0) return new Map();
  const [facts, profiles, memos] = await Promise.all([
    factsOf(ids),
    profilesOf(ids),
    sql<{ id: string; about: string | null }[]>`
      select d.id, m.memo->'about'->0->>'text' as about
      from documents d join document_memos m on m.version_id = d.current_version_id and m.status = 'done'
      where d.id = any(${ids})`,
  ]);
  const about = new Map(memos.map((m) => [m.id, m.about ?? '']));
  return new Map(
    sources.map((s) => {
      const p = profiles.get(s.id);
      const series = p?.identifiers.series?.value;
      return [
        s.id,
        {
          title: truncate(s.title, 120),
          line: truncate(facts.get(s.id)?.line ?? '', 240),
          applies: truncate(p?.applies_to?.value.text ?? '', 160),
          subjects: (p?.subjects?.value ?? []).slice(0, 6).map((x) => truncate(x, 40)),
          series: series?.name ? truncate(series.name, 80) : '',
          about: truncate(about.get(s.id) ?? '', 240),
        },
      ];
    }),
  );
}

/** Folders in the order they are shown: each under its parent, by name. */
function inOrder(folders: FolderRow[], root: string | null = null): FolderRow[] {
  const out: FolderRow[] = [];
  const walk = (parent: string | null) => {
    for (const f of folders.filter((x) => x.parent_id === parent)) {
      out.push(f);
      walk(f.id);
    }
  };
  walk(root);
  return out;
}

function folderLines(listed: FolderRow[], all: FolderRow[], sources: SourceRow[], root: string | null): string {
  if (listed.length === 0) return prompts.drive.noFolders;
  const base = depthIn(all, root);
  return listed
    .map((f, i) => {
      const inside = sources.filter((s) => s.folder_id === f.id);
      return prompts.drive.folder(
        i + 1,
        depthIn(all, f.id) - base - 1,
        f.name,
        truncate(f.about, 160),
        inside.length,
        inside.slice(0, TITLES_SHOWN).map((s) => truncate(s.title, 60)),
        f.made_by === 'person',
      );
    })
    .join('\n');
}

const num = z.number().int();
const FileReply = z.object({
  files: z
    .array(
      z.object({
        file: num,
        folder: num.nullable().catch(null),
        new: z
          .object({ parent: num.nullable().catch(null), name: z.string(), about: z.string().catch('') })
          .nullable()
          .catch(null),
        confidence: z.number().catch(0),
        reason: z.string().catch(''),
      }),
    )
    .catch([]),
  strained: z.boolean().catch(false),
  why: z.string().catch(''),
});

const key = z.union([z.string(), z.number()]).transform(String);
const ArrangeReply = z.object({
  keep: z.boolean().catch(false),
  axes: z.string().catch(''),
  folders: z
    .array(
      z.object({
        key,
        parent: key.nullable().catch(null),
        name: z.string(),
        about: z.string().catch(''),
        was: num.nullable().catch(null),
      }),
    )
    .catch([]),
  files: z.array(z.object({ file: num, folder: key.nullable().catch(null) })).catch([]),
  reason: z.string().catch(''),
});

interface Round {
  /** Sources put in the trash for saying nothing new. */
  trashed: number;
  filed: number;
  moved: number;
  folders: number;
  removed: number;
  batches: string[];
}
const add = (r: Round, a: Applied) => {
  r.filed += a.filed;
  r.moved += a.moved + a.moved_folders;
  r.folders += a.created;
  r.removed += a.removed;
  if (a.batch) r.batches.push(a.batch);
};

/** File one batch of waiting sources against the tree as it is. Returns whether the model found the division strained. */
async function fileBatch(
  collectionId: string,
  waiting: SourceRow[],
  actor: Actor,
  round: Round,
): Promise<{ strained: boolean; why: string }> {
  const [folders, sources] = [await treeOf(collectionId), await sourcesOf(collectionId)];
  const listed = inOrder(folders);
  const cards = await cardsOf(waiting);
  const lines = waiting.map((s, i) => prompts.drive.source(i + 1, cards.get(s.id)!));
  await stopIfPaused();
  const reply = await chatJson(
    {
      purpose: 'drive.file',
      taskId: actor.taskId ?? undefined,
      maxTokens: 3000,
      system: prompts.drive.file.system(prompts.drive.axes, FOLDER_DEPTH_MAX),
      user: prompts.drive.file.user(folderLines(listed, folders, sources, null), lines.join('\n\n')),
    },
    FileReply,
  );
  const folderAt = (n: number | null) => (n === null ? null : (listed[n - 1]?.id ?? `missing:${n}`));
  const shown = { folders: listed.map((f) => f.name), sources: waiting.map((s) => cards.get(s.id)!.title) };
  const said: Filing[] = reply.files.flatMap((f) => {
    const s = waiting[f.file - 1];
    if (!s) return [];
    return [
      {
        file: s.id,
        folder: f.new ? null : folderAt(f.folder),
        create: f.new ? { parent: folderAt(f.new.parent), name: f.new.name, about: f.new.about } : null,
        confidence: f.confidence,
        reason: namedReason(f.reason, shown),
      },
    ];
  });
  const tree: FolderNode[] = folders.map((f) => ({
    id: f.id,
    parent: f.parent_id,
    name: f.name,
    about: f.about,
    fixed: f.made_by === 'person',
  }));
  const plan = planFiling(tree, said, MIN_CONFIDENCE);
  // A source the reply left out waits for the next round; the rest are placed, the collection itself being a place.
  const ops: Op[] = [
    ...plan.create.map((c) => ({ op: 'create' as const, ...c })),
    ...plan.place.map((p) => ({ op: 'move_file' as const, file: p.file, folder: p.folder })),
  ];
  const reasons = new Map(plan.place.map((p) => [p.file, p.reason]));
  add(round, await applyOps(collectionId, ops, actor, { files: reasons }));
  return { strained: reply.strained, why: reply.why.trim() };
}

/**
 * State the tree of a collection, or of one folder of it, anew, and carry out what that comes to.
 * `root`: the folder whose own tree it is (null: the collection). Returns false when the model
 * keeps the tree as it is.
 */
async function arrange(collectionId: string, root: string | null, actor: Actor, round: Round): Promise<boolean> {
  const [folders, all] = [await treeOf(collectionId), await sourcesOf(collectionId)];
  const listed = inOrder(folders, root);
  const inside = new Set<string | null>([root, ...listed.map((f) => f.id)]);
  // Those that wait are shown first: a collection too large to show whole is at least filed.
  const sources = all
    .filter((s) => (s.filed_by === 'none' && root === null) || (s.filed_by !== 'none' && inside.has(s.folder_id)))
    .sort((a, b) => Number(b.filed_by === 'none') - Number(a.filed_by === 'none'))
    .slice(0, ARRANGE_MAX);
  if (sources.length === 0) return false;
  const cards = await cardsOf(sources);
  const number = new Map(listed.map((f, i) => [f.id, i + 1]));
  const lines = sources.map((s, i) => {
    const c = cards.get(s.id)!;
    const place =
      s.filed_by === 'none'
        ? prompts.drive.place.waiting
        : s.folder_id === root
          ? prompts.drive.place.top
          : prompts.drive.place.folder(number.get(s.folder_id!)!);
    // Whose it is and what it is about decide the tree; what it says at length does not, and 150 of them would not fit.
    return prompts.drive.source(i + 1, { ...c, about: '', place, fixed: s.filed_by === 'person' });
  });
  const levels = FOLDER_DEPTH_MAX - depthIn(folders, root);
  await stopIfPaused();
  const reply = await chatJson(
    {
      purpose: 'drive.arrange',
      taskId: actor.taskId ?? undefined,
      maxTokens: 6000,
      system: prompts.drive.arrange.system(prompts.drive.axes, levels),
      user: prompts.drive.arrange.user(folderLines(listed, folders, all, root), lines.join('\n')),
    },
    ArrangeReply,
  );
  if (reply.keep || (reply.folders.length === 0 && reply.files.length === 0)) return false;
  const read = readArrangement(
    reply.folders,
    reply.files,
    listed.map((f) => ({ id: f.id, name: f.name })),
  );
  if (!read) {
    // Carried out, some of it would go where no one meant: the tree is stated again another round.
    log.warn('a folder tree named a folder two ways, or said two things of one; nothing was changed', {
      collection: collectionId,
      root,
    });
    return false;
  }
  const desired: Desired = {
    folders: read.folders,
    files: read.files.flatMap((f) => {
      const s = sources[f.file - 1];
      return s ? [{ file: s.id, folder: f.folder }] : [];
    }),
  };
  // The folder's own tree, with the folder standing where the collection would.
  const tree: FolderNode[] = listed.map((f) => ({
    id: f.id,
    parent: f.parent_id === root ? null : f.parent_id,
    name: f.name,
    about: f.about,
    fixed: f.made_by === 'person',
  }));
  const files: FileNode[] = sources.map((s) => ({
    id: s.id,
    folder: s.folder_id === root ? null : s.folder_id,
    fixed: s.filed_by === 'person',
  }));
  const planned = planReorganise(tree, files, desired, levels);
  // A source that waited and was given the level itself as its place moves nowhere, yet it has been filed.
  const moving = new Set(planned.flatMap((o) => (o.op === 'move_file' ? [o.file] : [])));
  const stay: Op[] = desired.files
    .filter(
      (f) => f.folder === null && !moving.has(f.file) && sources.find((s) => s.id === f.file)?.filed_by === 'none',
    )
    .map((f) => ({ op: 'move_file' as const, file: f.file, folder: null }));
  // Null in the plan is the level it was made for.
  const ops: Op[] = [...planned, ...stay].map((o) =>
    o.op === 'create' || o.op === 'move_folder'
      ? { ...o, parent: o.parent ?? root }
      : o.op === 'move_file'
        ? { ...o, folder: o.folder ?? root }
        : o,
  );
  const applied = await applyOps(collectionId, ops, actor, {
    reason: truncate(
      namedReason(reply.reason.trim() || reply.axes, {
        // A folder the new tree goes on with is said by the name it has there.
        folders: listed.map((f) => read.folders.find((d) => d.was === f.id)?.name ?? f.name),
        sources: sources.map((s) => cards.get(s.id)!.title),
      }),
      400,
    ),
  });
  add(round, applied);
  log.info('a folder tree was stated anew', {
    collection: collectionId,
    root,
    sources: sources.length,
    axes: reply.axes.slice(0, 200),
    created: applied.created,
    moved: applied.moved + applied.filed,
  });
  return applied.batch !== null;
}

interface ArrangeState {
  at: number;
  /** Sources filed since the tree was last stated anew. */
  filed: number;
}

/** The folder that most needs dividing: the collection itself or the folder holding the most sources directly, when that is too many. */
function crowded(folders: FolderRow[], sources: SourceRow[]): string | null | undefined {
  const count = new Map<string | null, number>();
  for (const s of sources) if (s.filed_by === 'agent') count.set(s.folder_id, (count.get(s.folder_id) ?? 0) + 1);
  const [worst] = [...count].sort((a, b) => b[1] - a[1]);
  if (!worst || worst[1] <= CROWDED) return undefined;
  // A person's folder that is full is theirs to divide.
  return worst[0] !== null && folders.find((f) => f.id === worst[0])?.made_by === 'person' ? undefined : worst[0];
}

/** One round for one collection. */
export async function fileTask(payload: Record<string, unknown>, task: { id: string; key: string }): Promise<unknown> {
  const collectionId = String(payload.collectionId ?? task.key);
  if ((await filing()) !== 'agent') return { skipped: 'people file' };
  if (!config.llm.model) return { skipped: 'no model' };
  const [col] = await sql<{ id: string; name: string }[]>`select id, name from collections where id = ${collectionId}`;
  if (!col) return { skipped: 'no such collection' };
  const agent = await workingAs();
  const actor: Actor = { type: 'agent', id: agent.id, taskId: task.id };
  const round: Round = { trashed: 0, filed: 0, moved: 0, folders: 0, removed: 0, batches: [] };
  report('filing', { subject: null });

  // What says nothing new goes before anything is filed: it should not shape the tree.
  const arrived = (await sourcesOf(collectionId)).filter((s) => s.filed_by === 'none');
  if (arrived.length) {
    const facts = await factsOf(arrived.map((s) => s.id));
    const lines = new Map(arrived.map((s) => [s.id, truncate(facts.get(s.id)?.line ?? '', 240)]));
    round.trashed = (
      await weed(
        collectionId,
        arrived.map((s) => s.id),
        lines,
        actor,
      )
    ).length;
  }

  const stateKey = `drive.arranged.${collectionId}`;
  const state = (await readState<ArrangeState>(stateKey)) ?? { at: 0, filed: 0 };
  let strained = '';
  let arranged = false;

  // No folders yet and several sources waiting: the tree is drawn from all of them, not from whichever came first. An
  // administrator may order the tree drawn anew whatever its state.
  const start = await sourcesOf(collectionId);
  const waiting = start.filter((s) => s.filed_by === 'none').length;
  const theirs = (await treeOf(collectionId)).filter((f) => f.made_by === 'agent').length;
  if (payload.arrange === true || (waiting >= DESIGN_MIN && (theirs === 0 || waiting * 2 >= start.length - waiting)))
    arranged = await arrange(collectionId, null, actor, round);

  for (;;) {
    const waiting = (await sourcesOf(collectionId)).filter((s) => s.filed_by === 'none').slice(0, FILE_BATCH);
    if (waiting.length === 0) break;
    const before = round.filed;
    const said = await fileBatch(collectionId, waiting, actor, round);
    if (said.strained) strained ||= said.why || 'strained';
    // Nothing of a batch placed (a reply that named none of them): the rest waits for the next round, not for this loop.
    if (round.filed === before) break;
  }
  state.filed += round.filed;

  // What the round left empty, and what was empty before it.
  const [folders, sources] = [await treeOf(collectionId), await sourcesOf(collectionId)];
  const tidy = planReorganise(
    folders.map((f) => ({
      id: f.id,
      parent: f.parent_id,
      name: f.name,
      about: f.about,
      fixed: f.made_by === 'person',
    })),
    sources.map((s) => ({ id: s.id, folder: s.folder_id, fixed: s.filed_by === 'person' })),
    { folders: [], files: [] },
  );
  add(round, await applyOps(collectionId, tidy, actor, { reason: prompts.drive.tidied }));

  // The division no longer fits, or a folder has filled up: the tree is stated anew, not too often.
  const full = crowded(folders, sources);
  const due =
    !arranged &&
    (strained || full !== undefined) &&
    state.filed >= ARRANGE_AFTER &&
    Date.now() - state.at >= ARRANGE_REST_MS;
  if (due) {
    const whole = sources.length <= ARRANGE_MAX;
    try {
      arranged = await arrange(collectionId, whole ? null : (full ?? null), actor, round);
    } catch (e) {
      // What was filed stands; the tree is looked at again next time.
      log.warn('a folder tree could not be stated anew', { collection: collectionId, error: errorMessage(e) });
    }
  }
  if (arranged || due) await writeState(stateKey, { at: Date.now(), filed: 0 } satisfies ArrangeState);
  else await writeState(stateKey, state);

  const result = { collection: col.name, ...round, arranged, ...(strained ? { strained } : {}) };
  if (round.trashed + round.filed + round.moved + round.folders + round.removed > 0)
    logDone('filed', {
      subject: null,
      facts: [
        ...(round.trashed ? ([['trashed', round.trashed]] as const) : []),
        ...(round.filed ? ([['filed', round.filed]] as const) : []),
        ...(round.moved ? ([['moved', round.moved]] as const) : []),
        ...(round.folders ? ([['folders', round.folders]] as const) : []),
      ].map(([n, c]) => [n, c]),
    });
  return result;
}

/** Why what waits is not being filed though the agents file here, or null: it is on its way. */
export async function filingWaits(): Promise<'model' | 'paused' | 'budget' | null> {
  if (!writerSet()) return 'model';
  if (await currentPause()) return 'paused';
  return (await budgetState()).open === 'all' ? null : 'budget';
}

/**
 * Queue a round for every collection where a source waits to be filed (or for one). Called when a
 * source is linked, and by the patrol for what was missed while the agents were paused or the
 * budget was spent. A space's files stay where its members put them (spaces/store.ts).
 */
export async function queueFiling(collectionId?: string): Promise<{ queued: number; why?: string }> {
  if ((await filing()) !== 'agent') return { queued: 0, why: 'off' };
  const why = await filingWaits();
  if (why) return { queued: 0, why };
  const waiting = await sql<{ collection_id: string }[]>`
    select distinct collection_id from documents
    where filed_by = 'none' and current_version_id is not null and space_id is null and cardinality(security) = 0 ${collectionId ? sql`and collection_id = ${collectionId}` : sql``}`;
  for (const c of waiting)
    await enqueue(
      'file',
      c.collection_id,
      { collectionId: c.collection_id },
      { priority: BAND.plan, maxAttempts: 2, scope: c.collection_id, settleMs: SETTLE_MS, settleMaxMs: SETTLE_MAX_MS },
    );
  return { queued: waiting.length };
}
