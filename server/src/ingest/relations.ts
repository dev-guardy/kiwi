/**
 * Relations between sources, as kept (document_relations): reading them, recording them, a
 * person's decisions about them, and what follows from them.
 *
 * One row per pair of sources, the most specific relation found. A row a person decided is
 * never changed by the machine again: reading the sources anew, a better model or new signals
 * leave it as the person left it, and linking (ingest/link-task.ts) follows it.
 *
 * What a relation changes:
 *   - corrects, retracts and supersedes make the pages that cite the corrected source due for
 *     rewriting, with the reason, so the correction reaches them;
 *   - duplicates, translations and editions of one source are not independent evidence of
 *     anything: independentSources() counts them once.
 * Nothing else follows automatically. A newer report on the same subject, or the next one in a
 * series, does not replace an earlier one: both stay sources of their own, each the opinion or
 * record of its time.
 */

import type { Viewer } from '../auth/acl.ts';
import { sql, type Tx } from '../db.ts';
import { randomId } from '../util/ids.ts';
import {
  type Decision,
  DIRECTED,
  RELATION_KINDS,
  type RelationKind,
  type RelationStatus,
  type Verdict,
} from './relation-decide.ts';
import type { Signals } from './relation-signals.ts';

export { RELATION_KINDS, type RelationKind, type RelationStatus };

/** What a relation was decided from. */
export interface RelationEvidence {
  signals?: Signals;
  /** The rule that settled it, or what kept a model's verdict uncertain. */
  rule?: string;
  verdict?: Verdict & { model?: string | null };
  /** Earlier decisions this one replaced, newest last. */
  history?: Array<{
    kind: RelationKind;
    status: RelationStatus;
    decided_by: string;
    decided_by_user: string | null;
    at: string;
  }>;
}

export interface RelationEnd {
  document_id: string;
  version_id: string | null;
  title: string;
  collection_id: string;
}

export interface Relation {
  id: string;
  kind: RelationKind;
  status: RelationStatus;
  /** The side the relation is said of: the later edition, the next in a series, the correcting or replacing source, the translation. For duplicate and same_subject the order means nothing. */
  from: RelationEnd;
  to: RelationEnd;
  directed: boolean;
  confidence: number | null;
  decided_by: 'rule' | 'model' | 'person';
  decided_by_user: string | null;
  note: string;
  evidence: RelationEvidence;
  created_at: Date;
  updated_at: Date;
}

interface RelationRow {
  id: string;
  kind: RelationKind;
  status: RelationStatus;
  from_document_id: string;
  to_document_id: string;
  from_version_id: string | null;
  to_version_id: string | null;
  from_title: string;
  to_title: string;
  from_collection: string;
  to_collection: string;
  confidence: number | null;
  decided_by: Relation['decided_by'];
  decided_by_user: string | null;
  note: string;
  evidence: RelationEvidence;
  created_at: Date;
  updated_at: Date;
}

const toRelation = (r: RelationRow): Relation => ({
  id: r.id,
  kind: r.kind,
  status: r.status,
  from: {
    document_id: r.from_document_id,
    version_id: r.from_version_id,
    title: r.from_title,
    collection_id: r.from_collection,
  },
  to: { document_id: r.to_document_id, version_id: r.to_version_id, title: r.to_title, collection_id: r.to_collection },
  directed: DIRECTED.has(r.kind),
  confidence: r.confidence,
  decided_by: r.decided_by,
  decided_by_user: r.decided_by_user,
  note: r.note,
  evidence: r.evidence ?? {},
  created_at: r.created_at,
  updated_at: r.updated_at,
});

const SELECT = sql`
  select r.id, r.kind, r.status, r.from_document_id, r.to_document_id, r.from_version_id, r.to_version_id,
         f.title as from_title, t.title as to_title, f.collection_id as from_collection, t.collection_id as to_collection,
         r.confidence, r.decided_by, r.decided_by_user, r.note, r.evidence, r.created_at, r.updated_at
  from document_relations r join documents f on f.id = r.from_document_id join documents t on t.id = r.to_document_id`;

/** Whether a viewer may know of a source: the same rule as reading it. */
const visibleTo = (viewer: Viewer, alias: 'f' | 't') =>
  sql`${sql(alias)}.audience_id = any(${viewer.audiences}::text[]) and ${sql(alias)}.level <= ${viewer.clearance}`;

/**
 * The relations of a source, both ways. With a viewer, only relations whose other source the
 * viewer may read: a relation would otherwise tell of a source they cannot see.
 */
export async function documentRelations(
  documentId: string,
  o: { viewer?: Viewer; statuses?: RelationStatus[] } = {},
): Promise<Relation[]> {
  const statuses = o.statuses ?? ['confirmed', 'uncertain'];
  const rows = await sql<RelationRow[]>`
    ${SELECT}
    where (r.from_document_id = ${documentId} or r.to_document_id = ${documentId}) and r.status = any(${statuses})
      ${o.viewer ? sql`and ${visibleTo(o.viewer, 'f')} and ${visibleTo(o.viewer, 't')}` : sql``}
    order by r.status, r.updated_at desc`;
  return rows.map(toRelation);
}

export async function relationById(id: string, tx: Tx | typeof sql = sql): Promise<Relation | undefined> {
  const [r] = await tx<RelationRow[]>`${SELECT} where r.id = ${id}`;
  return r ? toRelation(r) : undefined;
}

/** The relation kept for a pair of sources, whichever way it points. */
export async function relationBetween(a: string, b: string, tx: Tx | typeof sql = sql): Promise<Relation | undefined> {
  const [r] = await tx<RelationRow[]>`
    ${SELECT} where least(r.from_document_id, r.to_document_id) = ${a < b ? a : b} and greatest(r.from_document_id, r.to_document_id) = ${a < b ? b : a}`;
  return r ? toRelation(r) : undefined;
}

/** Relations still waiting for a person (or of another status), newest first, between sources a viewer may read. */
export async function uncertainRelations(
  o: { viewer?: Viewer; limit?: number; status?: RelationStatus } = {},
): Promise<Relation[]> {
  const rows = await sql<RelationRow[]>`
    ${SELECT}
    where r.status = ${o.status ?? 'uncertain'} ${o.viewer ? sql`and ${visibleTo(o.viewer, 'f')} and ${visibleTo(o.viewer, 't')}` : sql``}
    order by r.updated_at desc limit ${Math.min(500, o.limit ?? 100)}`;
  return rows.map(toRelation);
}

/**
 * Groups of the given sources that are one source for evidence: duplicates, translations and
 * editions of one another (confirmed relations only). A sentence three duplicates support is
 * supported by one source. Each group lists the given ids it collapsed, in the order given.
 */
export async function independentSources(documentIds: string[], tx: Tx | typeof sql = sql): Promise<string[][]> {
  const ids = [...new Set(documentIds)];
  if (ids.length < 2) return ids.map((id) => [id]);
  const edges = await tx<{ a: string; b: string }[]>`
    select from_document_id as a, to_document_id as b from document_relations
    where status = 'confirmed' and kind in ('duplicate', 'translation_of', 'revision_of')
      and from_document_id = any(${ids}) and to_document_id = any(${ids})`;
  const parent = new Map(ids.map((id) => [id, id]));
  const root = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  for (const e of edges) parent.set(root(e.a), root(e.b));
  const groups = new Map<string, string[]>();
  for (const id of ids) groups.set(root(id), [...(groups.get(root(id)) ?? []), id]);
  return [...groups.values()];
}

export async function independentSourceCount(documentIds: string[], tx: Tx | typeof sql = sql): Promise<number> {
  return (await independentSources(documentIds, tx)).length;
}

/** Dirty reasons a relation gives the pages citing the source it acts on (tasks/schedule.ts treats them as corrections). */
const EFFECT: Partial<Record<RelationKind, 'corrected' | 'retracted' | 'superseded'>> = {
  corrects: 'corrected',
  retracts: 'retracted',
  supersedes: 'superseded',
};

/**
 * The pages that cite a source a relation acts on are due for rewriting, told why: the source
 * was corrected, withdrawn or replaced (or, when a person takes such a relation back, that it
 * no longer is).
 */
async function markCiting(
  tx: Tx,
  r: { id: string; kind: RelationKind; from: string; to: string },
  withdrawn: boolean,
): Promise<number> {
  const type = EFFECT[r.kind];
  if (!type) return 0;
  const reason = withdrawn
    ? { type: 'relation_withdrawn', relation: r.kind, document_id: r.to, by_document_id: r.from, relation_id: r.id }
    : { type, document_id: r.to, by_document_id: r.from, relation_id: r.id };
  const rows = await tx`
    update topics t set dirty = true, updated_at = now(), dirty_reasons = dirty_reasons || ${tx.json([reason] as never)}
    where t.status = 'active' and exists (select 1 from topic_evidence te where te.topic_id = t.id and te.document_id = ${r.to})
    returning t.id`;
  return rows.length;
}

/**
 * What a change of a relation does to pages: a correction, withdrawal or replacement that now
 * holds reaches the pages citing the source it acts on, and one that no longer holds does too.
 */
async function followChange(
  tx: Tx,
  before: Relation | undefined,
  after: { id: string; kind: RelationKind; status: RelationStatus; from: string; to: string },
): Promise<void> {
  const wasActing = before?.status === 'confirmed' && !!EFFECT[before.kind];
  const nowActing = after.status === 'confirmed' && !!EFFECT[after.kind];
  const unchanged = !!before && before.kind === after.kind && before.from.document_id === after.from;
  if (nowActing && !(wasActing && unchanged)) await markCiting(tx, after, false);
  if (wasActing && !(nowActing && unchanged))
    await markCiting(
      tx,
      { id: before!.id, kind: before!.kind, from: before!.from.document_id, to: before!.to.document_id },
      true,
    );
}

export interface RecordInput {
  /** The side the decision calls "this". */
  thisDocumentId: string;
  thisVersionId: string | null;
  otherDocumentId: string;
  otherVersionId: string | null;
  decision: Decision;
  evidence: RelationEvidence;
}

/**
 * Keep what was decided about a pair. A person's decision stands: the machine's is not
 * recorded over it. A pair already confirmed by a rule is not lowered to a model's uncertain
 * reading either. Returns the relation's id, or undefined when nothing was recorded.
 */
export async function recordRelation(tx: Tx, x: RecordInput): Promise<string | undefined> {
  if (x.thisDocumentId === x.otherDocumentId) return undefined;
  const d = x.decision;
  const thisIsFrom = d.from !== 'other';
  const from = thisIsFrom
    ? { doc: x.thisDocumentId, ver: x.thisVersionId }
    : { doc: x.otherDocumentId, ver: x.otherVersionId };
  const to = thisIsFrom
    ? { doc: x.otherDocumentId, ver: x.otherVersionId }
    : { doc: x.thisDocumentId, ver: x.thisVersionId };
  const before = await relationBetween(from.doc, to.doc, tx);
  if (before?.decided_by === 'person') return undefined;
  if (before && before.status === 'confirmed' && before.decided_by === 'rule' && d.status !== 'confirmed')
    return undefined;

  const id = before?.id ?? randomId('rel');
  const evidence: RelationEvidence = {
    ...x.evidence,
    history: before
      ? [
          ...(before.evidence.history ?? []),
          {
            kind: before.kind,
            status: before.status,
            decided_by: before.decided_by,
            decided_by_user: before.decided_by_user,
            at: before.updated_at.toISOString(),
          },
        ].slice(-10)
      : [],
  };
  await tx`
    insert into document_relations (id, from_document_id, to_document_id, from_version_id, to_version_id, kind, status, confidence, evidence, decided_by)
    values (${id}, ${from.doc}, ${to.doc}, ${from.ver}, ${to.ver}, ${d.kind}, ${d.status}, ${d.confidence}, ${tx.json(evidence as never)}, ${d.by})
    on conflict (least(from_document_id, to_document_id), greatest(from_document_id, to_document_id)) do update set
      from_document_id = excluded.from_document_id, to_document_id = excluded.to_document_id,
      from_version_id = excluded.from_version_id, to_version_id = excluded.to_version_id,
      kind = excluded.kind, status = excluded.status, confidence = excluded.confidence,
      evidence = excluded.evidence, decided_by = excluded.decided_by, decided_by_user = null, updated_at = now()`;
  await followChange(tx, before, { id, kind: d.kind, status: d.status, from: from.doc, to: to.doc });
  return id;
}

/**
 * A model's relation that a newer reading of the pair no longer finds (the model now answers
 * none, or the signals no longer bear it out) is marked rejected, by the model, with the earlier
 * decision in its history and the reason. A person's or a rule's decision is left as it is.
 */
export async function withdrawRelation(tx: Tx, a: string, b: string, why: string): Promise<boolean> {
  const before = await relationBetween(a, b, tx);
  if (before?.decided_by !== 'model' || before.status === 'rejected') return false;
  const evidence: RelationEvidence = {
    ...before.evidence,
    rule: why,
    history: [
      ...(before.evidence.history ?? []),
      {
        kind: before.kind,
        status: before.status,
        decided_by: before.decided_by,
        decided_by_user: before.decided_by_user,
        at: before.updated_at.toISOString(),
      },
    ].slice(-10),
  };
  await tx`update document_relations set status = 'rejected', evidence = ${tx.json(evidence as never)}, updated_at = now() where id = ${before.id}`;
  await followChange(tx, before, {
    id: before.id,
    kind: before.kind,
    status: 'rejected',
    from: before.from.document_id,
    to: before.to.document_id,
  });
  return true;
}

export interface PersonDecision {
  status: RelationStatus;
  /** A different kind than the one recorded. */
  kind?: RelationKind;
  /** The source the relation is said of, when the person turns it round (directed kinds only). */
  fromDocumentId?: string;
  note?: string;
}

/**
 * A person's decision about a relation: confirm it, reject it, or say it is another kind or
 * points the other way. Kept with who decided and when; the earlier decision goes into the
 * history. A person who says two sources are editions of one, or that an edition is a source
 * of its own, also needs the sources merged or split: that is ingest/placement.ts.
 */
export async function decideRelation(id: string, p: PersonDecision, userId: string): Promise<Relation | undefined> {
  return sql.begin(async (tx) => {
    const before = await relationById(id, tx);
    if (!before) return undefined;
    const kind = p.kind ?? before.kind;
    let from = before.from;
    let to = before.to;
    if (p.fromDocumentId && p.fromDocumentId === before.to.document_id) [from, to] = [to, from];
    const evidence: RelationEvidence = {
      ...before.evidence,
      history: [
        ...(before.evidence.history ?? []),
        {
          kind: before.kind,
          status: before.status,
          decided_by: before.decided_by,
          decided_by_user: before.decided_by_user,
          at: before.updated_at.toISOString(),
        },
      ].slice(-10),
    };
    await tx`
      update document_relations set kind = ${kind}, status = ${p.status}, from_document_id = ${from.document_id}, to_document_id = ${to.document_id},
        from_version_id = ${from.version_id}, to_version_id = ${to.version_id}, decided_by = 'person', decided_by_user = ${userId},
        note = ${p.note ?? before.note}, evidence = ${tx.json(evidence as never)}, updated_at = now()
      where id = ${id}`;
    await followChange(tx, before, { id, kind, status: p.status, from: from.document_id, to: to.document_id });
    return relationById(id, tx);
  });
}

/**
 * A person's word on a pair that has no relation row yet (or has one), recorded the same way:
 * used when a person splits or merges sources.
 */
export async function recordPersonRelation(
  tx: Tx,
  o: {
    fromDocumentId: string;
    toDocumentId: string;
    kind: RelationKind;
    status: RelationStatus;
    userId: string;
    note?: string;
  },
): Promise<string> {
  const before = await relationBetween(o.fromDocumentId, o.toDocumentId, tx);
  const id = before?.id ?? randomId('rel');
  const history = before
    ? [
        ...(before.evidence.history ?? []),
        {
          kind: before.kind,
          status: before.status,
          decided_by: before.decided_by,
          decided_by_user: before.decided_by_user,
          at: before.updated_at.toISOString(),
        },
      ].slice(-10)
    : [];
  await tx`
    insert into document_relations (id, from_document_id, to_document_id, kind, status, confidence, evidence, decided_by, decided_by_user, note)
    values (${id}, ${o.fromDocumentId}, ${o.toDocumentId}, ${o.kind}, ${o.status}, null, ${tx.json({ ...(before?.evidence ?? {}), history } as never)}, 'person', ${o.userId}, ${o.note ?? ''})
    on conflict (least(from_document_id, to_document_id), greatest(from_document_id, to_document_id)) do update set
      from_document_id = excluded.from_document_id, to_document_id = excluded.to_document_id, kind = excluded.kind, status = excluded.status,
      evidence = excluded.evidence, decided_by = 'person', decided_by_user = excluded.decided_by_user, note = excluded.note, updated_at = now()`;
  return id;
}

/**
 * Whether a person has said two sources are not editions of one source: a relation they
 * decided that is anything but a confirmed revision_of or duplicate. Linking never joins such
 * a pair, however alike they look.
 */
export async function keptApartByPerson(a: string, b: string, tx: Tx | typeof sql = sql): Promise<boolean> {
  const r = await relationBetween(a, b, tx);
  return (
    !!r &&
    r.decided_by === 'person' &&
    !(r.status === 'confirmed' && (r.kind === 'revision_of' || r.kind === 'duplicate'))
  );
}
