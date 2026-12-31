import { isKept, keptAudience } from '../auth/acl.ts';
import { recordAccessChange } from '../auth/audit.ts';
import { audienceFor } from '../auth/groups.ts';
import { sql, type Tx, withLock } from '../db.ts';
import { queueFiling } from '../drive/librarian.ts';
import { queueReconsider } from '../knowledge/upkeep.ts';
import { queuePeople } from '../people/task.ts';
import { queueRecords } from '../records/task.ts';
import { alignSegments } from '../segment/align.ts';
import type { DocumentHeader, SegmentDraft } from '../segment/segmenter.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND, collectionOf } from '../tasks/schedule.ts';
import { randomId } from '../util/ids.ts';
import { normName } from '../util/text.ts';
import { applyDisplay, followRename, type Retitled } from './identity.ts';
import { candidatesFor, type Judged, loadEdition, relateEdition } from './relate.ts';
import { joinsDocument } from './relation-decide.ts';
import { recordRelation } from './relations.ts';
import { recordSuccessors, setOutAnew } from './successors.ts';

/**
 * Decides which source an edition belongs to, where it sits in that source's history, and
 * what changed relative to the edition before it.
 *
 * A new file becomes another edition of a source only when the two are confirmed to be editions
 * of one document (relate.ts, relation-decide.ts): the same text, a statute's own amendment
 * history, or a model confident of it with no signal against it. Anything less, and the file
 * is a source of its own, with how it may stand to the other recorded for a person to decide.
 * A title alone never joins two files. No model is asked here: the verdicts were obtained when
 * the file was read (parse-task), and what is still open is judged after linking ('relate').
 *
 * An edition already linked keeps its source when it is read again: reading anew changes its
 * text, not which document it is. Only a person moves an edition between sources
 * (placement.ts), and an edition a person placed stays where it was put.
 */

interface VersionRow {
  id: string;
  document_id: string | null;
  collection_id: string;
  filename: string;
  title: string | null;
  meta: { header?: DocumentHeader; doc_type?: string };
  issued_date: string | null;
  effective_date: string | null;
  created_at: Date;
  /** Taken in again: the earlier version whose bytes these are (a web page that went back to them, upload.ts). */
  same_as: string | null;
  /** Where the file was put when it was handed in, and whose that placement is (upload.ts): the place of a source it starts. */
  folder_id: string | null;
  filed_by: 'agent' | 'person' | null;
  /** Security groups the source it starts is marked with (drive/security.ts). */
  security: string[];
  /** Whether the source it starts is shown, or only worked from (auth/acl.ts, keptAudience). */
  original_open: boolean;
  uploaded_by: string | null;
  /** Handed in by someone who may only hand files in (upload.ts, `hand_in`). */
  hand_in: boolean;
}

/** Authority prior by kind of rule: higher wins when sources disagree. */
function authorityFor(header: DocumentHeader | undefined, fallback: number): number {
  switch (header?.rule_type) {
    case '법률':
      return 95;
    case '대통령령':
      return 90;
    case '총리령':
    case '부령':
      return 85;
    case '훈령':
      return 75;
    case '예규':
      return 70;
    case '고시':
    case '지시':
      return 65;
    case '지침':
    case '규정':
    case '규칙':
      return 60;
    default:
      return fallback;
  }
}

const ruleNumber = (no: string | undefined) => (no?.match(/\d+/g) ?? []).map(Number);

function compareVersions(a: SortKey, b: SortKey): number {
  const da = a.date ?? '';
  const db = b.date ?? '';
  if (da && db && da !== db) return da < db ? -1 : 1;
  // Numbers order editions only when both carry one: an edition without a number is not an
  // early one, its place is unknown, and its arrival is the best guess left.
  if (a.rule.length && b.rule.length) {
    for (let i = 0; i < Math.max(a.rule.length, b.rule.length); i++) {
      const x = a.rule[i] ?? 0;
      const y = b.rule[i] ?? 0;
      if (x !== y) return x - y;
    }
  }
  return a.created - b.created;
}

interface SortKey {
  id: string;
  date: string | null;
  rule: number[];
  created: number;
}

/**
 * The candidates an edition may join. One handed in by someone who may only hand files in joins as a new edition
 * only a source of their own, every edition of it theirs: a source another person brought keeps saying what it says
 * until an administrator puts the edition there (placement.ts). The same text in another format joins any source, as
 * a rendition, which changes nothing the source says.
 */
async function joinable(tx: Tx, v: VersionRow, judged: Judged[]): Promise<Judged[]> {
  if (!v.hand_in) return judged;
  const editions = [
    ...new Set(judged.filter((j) => j.decision?.kind === 'revision_of').map((j) => j.candidate.documentId)),
  ];
  const own =
    editions.length && v.uploaded_by
      ? new Set(
          (
            await tx<{ document_id: string }[]>`
              select document_id from document_versions where document_id = any(${editions})
              group by document_id having bool_and(uploaded_by is not distinct from ${v.uploaded_by})`
          ).map((r) => r.document_id),
        )
      : new Set<string>();
  return judged.filter((j) => j.decision?.kind !== 'revision_of' || own.has(j.candidate.documentId));
}

/**
 * The source a new edition joins, if any: among the candidates confirmed to be editions of one
 * document with it, the strongest — a rule before a model, then the most text in common.
 */
function sourceToJoin(judged: Judged[]): Judged | undefined {
  return judged
    .filter((j) => joinsDocument(j.decision))
    .sort(
      (a, b) =>
        Number(b.decision!.by === 'rule') - Number(a.decision!.by === 'rule') || b.signals.shared - a.signals.shared,
    )[0];
}

/** Create or reuse segment rows for one version and record its lineage from `prevId`. */
async function materialize(
  tx: Tx,
  documentId: string,
  versionId: string,
  drafts: SegmentDraft[],
  prevId: string | undefined,
): Promise<void> {
  const prev = prevId
    ? await tx<{ id: string; key: string; kind: string; norm_hash: string; text: string }[]>`
        select s.id, vs.key, s.kind, s.norm_hash, s.text
        from version_segments vs join segments s on s.id = vs.segment_id
        where vs.version_id = ${prevId} order by vs.ordinal`
    : [];
  // An edition read before pictures were read has none on record. A picture missing there says nothing
  // about whether this edition added it, so it is not counted as an addition.
  const [before] = prevId
    ? await tx<
        { figures: boolean }[]
      >`select coalesce((meta->'reads'->>'figures')::boolean, false) as figures from document_versions where id = ${prevId}`
    : [];
  const unknownBefore = (d: SegmentDraft) => d.kind === 'figure' && !!prevId && !before?.figures;
  const alignment = alignSegments(
    prev,
    drafts.map((d) => ({ ordinal: d.ordinal, key: d.key, kind: d.kind, norm_hash: d.norm_hash, text: d.text })),
  );

  // Where this edition's reading until now put its passages, for those this reading cuts differently (successors.ts).
  const pagesBefore = new Map(
    (
      await tx<
        { segment_id: string; page_start: number | null; page_end: number | null }[]
      >`select segment_id, page_start, page_end from version_segments where version_id = ${versionId}`
    ).map((r) => [r.segment_id, r]),
  );
  await tx`delete from version_segments where version_id = ${versionId}`;
  await tx`delete from version_removed where version_id = ${versionId}`;
  // What each passage of this document was read as until now, to notice a reading that changed.
  const readBefore = new Map(
    (
      await tx<
        { norm_hash: string; text: string }[]
      >`select norm_hash, text from segments where document_id = ${documentId}`
    ).map((r) => [r.norm_hash, r.text]),
  );
  const reread: Array<{ id: string; type: 'figure_read' | 'table_read' | 'code_read' }> = [];
  for (const d of drafts) {
    const m = alignment.matches[d.ordinal]!;
    const [row] = await tx<{ id: string }[]>`
      insert into segments (id, document_id, norm_hash, kind, label, path, text, tokens, material, created_version_id, media_id)
      values (${randomId('seg')}, ${documentId}, ${d.norm_hash}, ${d.kind}, ${d.label}, ${d.path}, ${d.text}, ${d.tokens}, ${d.material}, ${versionId}, ${d.media?.hash ?? null})
      -- A segment is its words (norm_hash keeps letters and figures only). How they are set out (where a line
      -- breaks, a table's cells, a heading's spacing) is a reading of them and follows the latest reading, as a
      -- figure's words do of its picture. Only a figure's text much shorter than the one kept is not taken: that
      -- is the picture come back unread (no vision model this time), not a better reading.
      on conflict (document_id, norm_hash) do update set
        text = case when excluded.text <> segments.text and (segments.kind <> 'figure' or length(excluded.text) * 2 >= length(segments.text)) then excluded.text else segments.text end,
        tokens = case when excluded.text <> segments.text and (segments.kind <> 'figure' or length(excluded.text) * 2 >= length(segments.text)) then excluded.tokens else segments.tokens end,
        -- Whether a passage is told or only found (the rows of a register) is the latest reading's to say.
        kind = case when 'rows' in (segments.kind, excluded.kind) then excluded.kind else segments.kind end,
        material = case when 'rows' in (segments.kind, excluded.kind) then excluded.material
                        else segments.material or (segments.kind = 'figure' and excluded.material) end
      returning id`;
    const segmentId = row!.id;
    const was = readBefore.get(d.norm_hash);
    if (was !== undefined && was !== d.text) {
      if (d.kind !== 'figure') {
        const type = setOutAnew(was, d.text);
        if (type) reread.push({ id: segmentId, type });
      } else if (d.text.length * 2 >= was.length) reread.push({ id: segmentId, type: 'figure_read' });
    }
    await tx`
      insert into version_segments (version_id, ordinal, segment_id, key, label, path, page_start, page_end, prev_segment_id, change, similarity)
      values (${versionId}, ${d.ordinal}, ${segmentId}, ${d.key}, ${d.label}, ${d.path}, ${d.page_start ?? null}, ${d.page_end ?? null},
              ${m.change === 'same' || unknownBefore(d) ? null : (m.prev ?? null)}, ${!prevId ? 'added' : unknownBefore(d) ? 'same' : m.change}, ${m.similarity ?? null})`;
  }
  for (const id of alignment.removed) {
    await tx`insert into version_removed (version_id, segment_id) values (${versionId}, ${id}) on conflict do nothing`;
  }
  // What this edition's record now covers. Reading the file again starts from a clean record (the parse replaces meta).
  await tx`update document_versions set meta = meta || ${tx.json({ reads: { figures: true } } as never)} where id = ${versionId}`;
  // A picture read anew (a better model, a better way of reading) keeps its place and its id, and so does a passage
  // whose words now stand in a table: nothing downstream would notice. Pages written from it are told, each once.
  for (const { id, type } of reread) {
    await tx`
      update topics t set dirty = true, updated_at = now(), dirty_reasons = dirty_reasons || ${tx.json([{ type, to: id, version_id: versionId }] as never)}
      where t.status = 'active' and exists (select 1 from topic_evidence te where te.topic_id = t.id and te.segment_id = ${id})`;
  }
  // Passages of an earlier reading of this edition that this one cut differently: cited still, shown where they went.
  await recordSuccessors(tx, versionId, pagesBefore);
}

/** What parsing left for linking; for an edition already linked (a person moving it), its segments as linked. */
async function loadDrafts(tx: Tx, versionId: string): Promise<SegmentDraft[]> {
  const [d] = await tx<
    { segments: SegmentDraft[] }[]
  >`select segments from version_drafts where version_id = ${versionId}`;
  if (d) return d.segments;
  const linked = await linkedDrafts(tx, versionId);
  if (!linked.length) throw new Error('parse output is missing; run parse again');
  return linked;
}

async function linkedDrafts(tx: Tx, versionId: string): Promise<SegmentDraft[]> {
  const rows = await tx<Array<Omit<SegmentDraft, 'media'> & { media_id: string | null }>>`
    select vs.ordinal, s.kind, vs.key, vs.label, vs.path, s.text, s.tokens, s.norm_hash, vs.page_start, vs.page_end, s.material, s.media_id
    from version_segments vs join segments s on s.id = vs.segment_id where vs.version_id = ${versionId} order by vs.ordinal`;
  // A figure's segment is keyed by its picture; materialize needs only the picture's hash.
  return rows.map(({ media_id, ...d }) => ({
    ...d,
    ...(media_id ? { media: { hash: media_id } as SegmentDraft['media'] } : {}),
  }));
}

/** Order the linked editions of a source (by date, then rule number, then arrival) and number them. */
async function orderEditions(tx: Tx, documentId: string): Promise<string[]> {
  const rows = await tx<
    {
      id: string;
      issued_date: string | null;
      effective_date: string | null;
      rule_no: string | null;
      created_at: Date;
      same_as: string | null;
    }[]
  >`
    select id, issued_date, effective_date, meta->'header'->>'rule_no' as rule_no, created_at, intake->>'same_as' as same_as
    from document_versions where document_id = ${documentId} and status = 'linked'`;
  // Content that came back (A → B → A) carries the date and number of when it was first issued, but
  // it is what the source says since it came back: its place is its arrival.
  const ordered = rows
    .map<SortKey>((r) =>
      r.same_as
        ? { id: r.id, date: null, rule: [], created: r.created_at.getTime() }
        : {
            id: r.id,
            date: r.issued_date ?? r.effective_date,
            rule: ruleNumber(r.rule_no ?? undefined),
            created: r.created_at.getTime(),
          },
    )
    .sort(compareVersions);
  for (let i = 0; i < ordered.length; i++)
    await tx`update document_versions set version_seq = ${i + 1} where id = ${ordered[i]!.id}`;
  return ordered.map((o) => o.id);
}

/**
 * Where a person said an edition goes: into a source (`into`), or out of its source into one
 * of its own (`apart`). Given by placement.ts; absent for an edition found or read again.
 */
export interface Placement {
  into?: string;
  apart?: boolean;
  by: string;
}

export async function linkTask(payload: Record<string, unknown>): Promise<unknown> {
  const versionId = String(payload.versionId);
  const placement =
    typeof payload.by === 'string' && (typeof payload.into === 'string' || payload.apart === true)
      ? ({ into: payload.into as string | undefined, apart: payload.apart === true, by: payload.by } as Placement)
      : undefined;
  const [collection] = await sql<
    { collection_id: string }[]
  >`select collection_id from document_versions where id = ${versionId}`;
  if (!collection) return { skipped: 'version not found' };

  // One link at a time per collection: two editions of the same regulation uploaded together
  // must not both conclude "no such document yet".
  const result = await withLock(`link:${collection.collection_id}`, (tx) => linkInside(tx, versionId, placement));
  if (!result) return { skipped: 'version not found' };
  await followLink(result);
  const { renamed: _r, renamedBehind: _b, ...said } = result;
  return said;
}

/** What linking one edition did, for what follows once its transaction is committed (`followLink`). */
export interface Linked {
  documentId: string;
  /** The edition linked. */
  versionId?: string;
  created: boolean;
  becameCurrent: boolean;
  alternateOf?: string;
  prevId?: string | null;
  renamed: Retitled | undefined;
  renamedBehind: Retitled | undefined;
  relations: number;
  leftBehind: string | undefined;
}

/** A source that was shown is no longer: as an administrator would have it (drive/security.ts, setShown), said to be whoever handed the edition in. */
async function keepBack(tx: Tx, documentId: string, by: string | null): Promise<void> {
  const [d] = await tx<{ title: string; audience_id: string; space_id: string | null }[]>`
    select title, audience_id, space_id from documents where id = ${documentId}`;
  if (!d || d.space_id || isKept(d.audience_id)) return;
  const audience = await keptAudience(d.audience_id, by, tx);
  await tx`update documents set audience_id = ${audience}, kept_since = now() where id = ${documentId}`;
  // Any of its editions set apart as a source of its own later is not to be shown either.
  await tx`update document_versions set original_open = false where document_id = ${documentId}`;
  await tx`update events set required_audiences = ${[audience]} where subject_type = 'document' and subject_id = ${documentId}`;
  const [user] = await tx<{ id: string; login: string }[]>`select id, login from users where id = ${by}`;
  await recordAccessChange(
    tx,
    { userId: user?.id ?? '', login: user?.login ?? '' },
    { action: 'document.kept_back', subject: { type: 'document', id: documentId, name: d.title }, own: false },
  );
  await enqueue('unname', `from:${documentId}`, { documents: [documentId] }, { priority: BAND.correct }, tx);
}

/**
 * Link one edition inside the caller's transaction, which holds the collection's link lock.
 * `closeGap: false` is for a caller that empties the source the edition leaves (a merge,
 * placement.ts): putting that source's remaining editions in order again would be undone at once.
 */
export async function linkInside(
  tx: Tx,
  versionId: string,
  placement: Placement | undefined,
  o: { closeGap?: boolean } = {},
): Promise<Linked | undefined> {
  const [v] = await tx<VersionRow[]>`
    select id, document_id, collection_id, filename, title, meta, issued_date, effective_date, created_at, intake->>'same_as' as same_as,
           folder_id, filed_by, security, original_open, uploaded_by, coalesce(intake->>'hand_in' = 'true', false) as hand_in
    from document_versions where id = ${versionId}`;
  if (!v) return undefined;
  const header = v.meta.header ?? {};
  const drafts = await loadDrafts(tx, versionId);
  const [col] = await tx<{ audience_id: string; level: number; authority: number }[]>`
    select audience_id, level, authority from collections where id = ${v.collection_id}`;
  if (!col) throw new Error('collection not found');

  // Where it goes: where a person put it; else, read again, the source it is in; else a source it is confirmed to be an edition of.
  const leftBehind = placement && v.document_id && v.document_id !== placement.into ? v.document_id : undefined;
  let judged: Judged[] = [];
  let joined: Judged | undefined;
  let documentId = placement ? placement.into : (v.document_id ?? undefined);
  if (!placement && !documentId) {
    const edition = await loadEdition(versionId, tx, { passages: drafts });
    if (edition)
      judged = await relateEdition(edition, await candidatesFor(edition, { collection: v.collection_id }, tx), {}, tx);
    joined = sourceToJoin(await joinable(tx, v, judged));
    documentId = joined?.candidate.documentId;
  }
  const created = !documentId;
  if (!documentId) {
    documentId = randomId('doc');
    const title = v.title ?? v.filename.replace(/\.[^.]+$/, '');
    // A source lies where its first file was put; one handed in with no place waits to be filed (drive/librarian.ts).
    // A later edition joins its source where that lies.
    const filedBy = v.filed_by ?? 'none';
    // Read by its security groups' members when it is marked with any; else by its collection's readers.
    const readers = await audienceFor(
      tx,
      v.collection_id,
      v.security ?? [],
      v.original_open ? undefined : { by: v.uploaded_by },
    );
    await tx`
      insert into documents (id, collection_id, title, title_norm, doc_type, issuer, rule_no, authority, audience_id, level, meta, folder_id, filed_by, filed_at, security)
      values (${documentId}, ${v.collection_id}, ${title}, ${normName(title)}, ${v.meta.doc_type ?? 'document'}, ${header.issuer ?? null},
              ${header.rule_no ?? null}, ${authorityFor(header, col.authority)}, ${readers.audience}, ${readers.level},
              ${tx.json({ origin: header.origin ?? null, rule_type: header.rule_type ?? null } as never)},
              (select f.id from folders f where f.id = ${v.folder_id} and f.collection_id = ${v.collection_id}), ${filedBy},
              ${filedBy === 'none' ? null : sql`now()`}, ${readers.security})`;
  }
  if (placement)
    await tx`update document_versions set placed_by = ${placement.by}, placed_at = now() where id = ${versionId}`;

  // The same edition in another file format is kept as a rendition, not as an edition: the
  // same text, or the same issuing number of the same day.
  const sameText = joined?.decision?.kind === 'duplicate' ? joined.candidate.versionId : undefined;
  // Content that came back is not a rendition of the edition it repeats, though it has its number and date.
  const [twin] = sameText
    ? [{ id: sameText }]
    : header.rule_no && v.issued_date && !v.same_as
      ? await tx<{ id: string }[]>`
          select id from document_versions
          where document_id = ${documentId} and status = 'linked' and id <> ${versionId}
            and meta->'header'->>'rule_no' = ${header.rule_no} and issued_date = ${v.issued_date}
          limit 1`
      : [];
  if (twin && !placement) {
    await tx`update document_versions set document_id = ${documentId}, status = 'alternate',
               meta = meta || ${tx.json({ alternate_of: twin.id } as never)}, linked_at = now() where id = ${versionId}`;
    await tx`delete from version_drafts where version_id = ${versionId}`;
    return {
      documentId,
      created: false,
      alternateOf: twin.id,
      becameCurrent: false,
      renamed: undefined,
      renamedBehind: undefined,
      relations: 0,
      leftBehind: undefined,
    };
  }

  await tx`update document_versions set document_id = ${documentId}, status = 'linked', linked_at = now(), first_linked_at = coalesce(first_linked_at, now()) where id = ${versionId}`;

  const ordered = await orderEditions(tx, documentId);
  const at = ordered.indexOf(versionId);
  const prevId = ordered[at - 1];
  const nextId = ordered[at + 1];

  // An edition handed in to be worked from and not shown closes the source it joins: the two are read as one.
  if (!created && !v.original_open) await keepBack(tx, documentId, v.uploaded_by);
  await materialize(tx, documentId, versionId, drafts, prevId);
  if (nextId) {
    // Inserted before an existing edition: that edition now descends from this one.
    await materialize(tx, documentId, nextId, await linkedDrafts(tx, nextId), versionId);
  }
  await tx`delete from version_drafts where version_id = ${versionId}`;

  const becameCurrent = !nextId;
  let renamed: Retitled | undefined;
  if (becameCurrent) {
    await tx`
      update documents set current_version_id = ${versionId}, rule_no = ${header.rule_no ?? null},
        meta = meta || ${tx.json({ origin: header.origin ?? null, rule_type: header.rule_type ?? null } as never)}, updated_at = now()
      where id = ${documentId}`;
    // Its title, issuer and kind as this edition reads them, with what people set applied over them (identity.ts).
    renamed = await applyDisplay(documentId, tx);
  }
  const renamedBehind = leftBehind && o.closeGap !== false ? await closeGap(tx, leftBehind) : undefined;

  // How the edition's source stands to the other candidates: kept, whatever was settled.
  let relations = 0;
  for (const j of judged) {
    if (!j.decision || j.candidate.documentId === documentId) continue;
    const id = await recordRelation(tx, {
      thisDocumentId: documentId,
      thisVersionId: versionId,
      otherDocumentId: j.candidate.documentId,
      otherVersionId: j.candidate.versionId,
      decision: j.decision,
      evidence: { signals: j.signals, rule: j.decision.rule, ...(j.verdict ? { verdict: j.verdict } : {}) },
    });
    if (id) relations++;
  }

  // Said to the source's own readers: a source marked with security groups is read by their members only, and so is
  // the line that says it came in (the collection's readers would learn its title from it).
  const [readers] = await tx<
    { audience_id: string; level: number }[]
  >`select audience_id, level from documents where id = ${documentId}`;
  await tx`
    insert into events (kind, actor, subject_type, subject_id, title, data, required_audiences, level)
    values (${created ? 'document.added' : becameCurrent ? 'document.revised' : 'document.version_added'}, ${placement ? `user:${placement.by}` : 'system'}, 'document', ${documentId},
            ${v.title ?? v.filename},
            ${tx.json({ version_id: versionId, rule_no: header.rule_no ?? null, issued_date: v.issued_date, revision_kind: header.revision_kind ?? null, ...(joined?.decision ? { joined_by: joined.decision.rule } : {}), ...(leftBehind ? { moved_from: leftBehind } : {}) } as never)},
            ${[readers?.audience_id ?? col.audience_id]}, ${readers?.level ?? col.level})`;
  return {
    documentId,
    versionId,
    created,
    becameCurrent,
    prevId: prevId ?? null,
    renamed,
    renamedBehind,
    relations,
    leftBehind,
  };
}

/** Once a link is committed: renamed pages follow, and the source is indexed, planned and related. */
export async function followLink(result: Linked): Promise<void> {
  await followRename(result.renamed);
  await followRename(result.renamedBehind);
  if (result.alternateOf) return;
  const scope = await collectionOf(result.documentId);
  await enqueue(
    'index_document',
    result.documentId,
    { documentId: result.documentId },
    { priority: BAND.index, scope },
  );
  // A new edition of a source that already has pages makes those pages wrong until they are amended.
  if (result.becameCurrent)
    await enqueue(
      'plan',
      result.documentId,
      { documentId: result.documentId },
      { priority: result.created ? BAND.plan : BAND.correct, scope },
    );
  // A source that arrived with no place is filed with the others of its batch (drive/librarian.ts).
  if (result.created && scope) await queueFiling(scope).catch(() => undefined);
  // Relations with sources in other collections, and with candidates no verdict was kept for, are judged now that it is linked.
  await enqueue('relate', result.documentId, { documentId: result.documentId }, { priority: BAND.plan, scope });
  // The cases it reports, one by one (records/).
  if (result.becameCurrent) await queueRecords(result.documentId, scope);
  // Who works where and who does what, by it (people/).
  if (result.becameCurrent) await queuePeople(result.documentId, scope);
  // What it says anew, read against what the wiki, the blog and the community already state (knowledge/reconsider.ts).
  if (result.becameCurrent && result.versionId) await queueReconsider(result.versionId);
  if (result.leftBehind) await followBehind(result.leftBehind, scope);
}

/** What follows for a source an edition was taken out of: it says what the edition now latest says. */
export async function followBehind(documentId: string, scope: string | null): Promise<void> {
  await enqueue('index_document', documentId, { documentId }, { priority: BAND.index, scope });
  await enqueue('plan', documentId, { documentId }, { priority: BAND.correct, scope });
  await queueRecords(documentId, scope);
}

/**
 * A source an edition was taken out of: its remaining editions are ordered again, each
 * descends from the one now before it, and the latest is current. Its segments stay: pages
 * that cite them still point at text the source had.
 */
async function closeGap(tx: Tx, documentId: string): Promise<Retitled | undefined> {
  const ordered = await orderEditions(tx, documentId);
  for (let i = 0; i < ordered.length; i++)
    await materialize(tx, documentId, ordered[i]!, await linkedDrafts(tx, ordered[i]!), ordered[i - 1]);
  const latest = ordered[ordered.length - 1] ?? null;
  await tx`update documents set current_version_id = ${latest}, updated_at = now() where id = ${documentId}`;
  return latest ? applyDisplay(documentId, tx) : undefined;
}
