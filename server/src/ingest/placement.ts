/**
 * A person correcting how files were joined into sources: an edition taken out of a source it
 * was wrongly joined to, or two sources that are editions of one document made one.
 *
 * Both are recorded so that later processing follows them. The edition carries who placed it
 * (document_versions.placed_by), and linking leaves a placed edition where it is when the file
 * is read again (link-task.ts); the pair of sources carries the person's relation
 * (relations.ts), which the machine never overwrites.
 *
 * Nothing written is lost on the way. Taking an edition out leaves its passages with the source
 * it was in (pages cite them), and the new source gets passages of its own. Making two sources
 * one is done only while nothing has been written from the source that would go: otherwise
 * the person's word is recorded (the two count as one source for evidence) and the reason is
 * given, so the pages written from each are not cut off from what they cite. When it is done,
 * everything kept about the source that goes moves to the one that stays (`mergeSources`).
 */
import { sql, type Tx, withLock } from '../db.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND } from '../tasks/schedule.ts';
import { applyDisplay, followRename } from './identity.ts';
import { followBehind, followLink, type Linked, linkInside, linkTask } from './link-task.ts';
import type { RelationKind } from './relation-decide.ts';
import { recordPersonRelation } from './relations.ts';
import { retryExtraction } from './retry.ts';

export class Refused extends Error {
  constructor(
    public readonly reason:
      | 'not_found'
      | 'only_edition'
      | 'not_linked'
      | 'same_source'
      | 'other_collection'
      | 'has_pages',
    public readonly details: Record<string, unknown> = {},
  ) {
    super(reason);
  }
}

/**
 * Take an edition out of its source into a source of its own. The person may say what it is to
 * the source it leaves (the next in a series, a source on the same subject); without that, the
 * two are recorded as not editions of one document, and are never joined again by the machine.
 */
export async function splitEdition(
  versionId: string,
  userId: string,
  o: { kind?: RelationKind; note?: string } = {},
): Promise<{ documentId: string; from: string }> {
  const [v] = await sql<{ document_id: string | null; status: string; editions: number }[]>`
    select v.document_id, v.status,
           (select count(*)::int from document_versions x where x.document_id = v.document_id and x.status = 'linked') as editions
    from document_versions v where v.id = ${versionId}`;
  if (!v) throw new Refused('not_found');
  if (v.status !== 'linked' || !v.document_id) throw new Refused('not_linked', { status: v.status });
  if (v.editions < 2) throw new Refused('only_edition');
  const from = v.document_id;
  const r = (await linkTask({ versionId, apart: true, by: userId })) as { documentId: string };
  const kept = o.kind && o.kind !== 'revision_of' && o.kind !== 'duplicate';
  await sql.begin((tx) =>
    recordPersonRelation(tx, {
      fromDocumentId: r.documentId,
      toDocumentId: from,
      kind: kept ? o.kind! : 'revision_of',
      status: kept ? 'confirmed' : 'rejected',
      userId,
      note: o.note,
    }),
  );
  return { documentId: r.documentId, from };
}

/**
 * An edition out of its source, to go to the trash by itself (drive/trash.ts `trashFile`). Its source goes on with the
 * others, the one before it in force again where it was the latest; nothing is read or written from the one taken out.
 * Files kept as renditions of it (the same text in another format) stay behind and are read again: with it gone, one of
 * them is the edition.
 */
export async function takeOutEdition(versionId: string, userId: string): Promise<string | undefined> {
  const [v] = await sql<{ collection_id: string; document_id: string | null; status: string }[]>`
    select collection_id, document_id, status from document_versions where id = ${versionId}`;
  if (!v?.document_id || v.status !== 'linked') return undefined;
  const from = v.document_id;
  const taken = await withLock(`link:${v.collection_id}`, (tx) =>
    linkInside(tx, versionId, { apart: true, by: userId }),
  );
  if (!taken) return undefined;
  await followRename(taken.renamedBehind);
  const renditions = await sql<{ id: string }[]>`
    select id from document_versions where document_id = ${from} and meta->>'alternate_of' = ${versionId}`;
  await retryExtraction(renditions.map((r) => r.id));
  await followBehind(from, v.collection_id);
  return taken.documentId;
}

export interface Merged {
  merged: boolean;
  documentId: string;
  editions: number;
}

/** Which of two relations about the same pair stands when two sources become one: a person's, then a rule's, then a model's. */
const DECIDER_RANK: Record<string, number> = { person: 3, rule: 2, model: 1 };

interface RelationRow {
  id: string;
  from_document_id: string;
  to_document_id: string;
  kind: string;
  status: string;
  decided_by: string;
  decided_by_user: string | null;
  note: string;
  evidence: { history?: unknown[] } & Record<string, unknown>;
  updated_at: Date;
}

/** A relation as it goes into a history: what was decided, by whom and when. */
const decisionOf = (r: RelationRow, merged_from: string) => ({
  kind: r.kind,
  status: r.status,
  decided_by: r.decided_by,
  decided_by_user: r.decided_by_user,
  note: r.note,
  at: r.updated_at.toISOString(),
  merged_from,
});
type Decision = ReturnType<typeof decisionOf>;

/**
 * Make `fromId` editions of `intoId`: every edition of the one becomes an edition of the
 * other, ordered by date among them. Refused across collections (their readers differ). When
 * pages have been written from `fromId` or cite it, the two are recorded as editions of one
 * document by the person, and the reason comes back with how many pages stand in the way.
 *
 * Nothing kept about `fromId` is lost. In one transaction, its passages, editions, memos, plan
 * decisions, relations, corrections and the names it gave concepts move to `intoId`; what cannot
 * stand beside what `intoId` already has (a relation to the same source, a correction of the same
 * field) is kept in the history of what stays and in the merge's event; the pages it had planned
 * and not written are retired under `intoId`. Its record goes last, and only when nothing refers
 * to it any more: the database would otherwise delete, along with it, whatever was left behind.
 */
export async function mergeSources(fromId: string, intoId: string, userId: string, note = ''): Promise<Merged> {
  if (fromId === intoId) throw new Refused('same_source');
  const docs = await sql<
    { id: string; collection_id: string }[]
  >`select id, collection_id from documents where id = any(${[fromId, intoId]})`;
  if (docs.length < 2) throw new Refused('not_found');
  if (docs[0]!.collection_id !== docs[1]!.collection_id) throw new Refused('other_collection');

  // The collection's link lock: no edition is linked into either source while they are being made one.
  const done = await withLock(`link:${docs[0]!.collection_id}`, async (tx) => {
    const [from] = await tx<{ title: string }[]>`select title from documents where id = ${fromId} for update`;
    const [into] = await tx<{ title: string }[]>`select title from documents where id = ${intoId} for update`;
    if (!from || !into) return { refused: new Refused('not_found') };
    await recordPersonRelation(tx, {
      fromDocumentId: fromId,
      toDocumentId: intoId,
      kind: 'revision_of',
      status: 'confirmed',
      userId,
      note,
    });
    const [use] = await tx<{ pages: number; citing: number }[]>`
      select (select count(*)::int from articles a join topics t on t.id = a.topic_id where t.document_id = ${fromId}) as pages,
             (select count(distinct r.article_id)::int from revisions r where r.evidence_document_ids @> ${[fromId]}::text[])
               + (select count(*)::int from proposals p where p.evidence_document_ids @> ${[fromId]}::text[]) as citing`;
    // The person's word is kept (committed with this transaction); the sources stay two.
    if ((use?.pages ?? 0) > 0 || (use?.citing ?? 0) > 0)
      return { refused: new Refused('has_pages', { pages: use!.pages, citing: use!.citing, recorded: true }) };

    const passages = await movePassages(tx, fromId, intoId);
    const relations = await moveRelations(tx, fromId, intoId);
    const corrections = await moveCorrections(tx, fromId, intoId);
    await tx`update document_memos set document_id = ${intoId} where document_id = ${fromId}`;
    await tx`update plan_decisions set document_id = ${intoId} where document_id = ${fromId}`;
    // What was measured of the source that goes is of a source no more; the one it joins has more passages now and
    // is measured again (compile/coverage.ts).
    await tx`delete from document_coverage where document_id = ${fromId}`;
    await tx`
      insert into document_coverage (document_id) values (${intoId})
      on conflict (document_id) do update set stale = true, marks = document_coverage.marks + 1`;
    // The names it gave concepts stay names those concepts were given, now by the source they joined.
    await tx`
      insert into topic_names (topic_id, name, norm, document_id)
      select topic_id, name, norm, ${intoId} from topic_names where document_id = ${fromId}
      on conflict do nothing`;
    await tx`delete from topic_names where document_id = ${fromId}`;
    // Pages it had planned and nothing was written from are retired with their evidence, under the source
    // that planning now starts from. Concepts it spoke of are planned again from that source.
    await tx`
      update topics t set dirty = true, updated_at = now(), dirty_reasons = dirty_reasons || ${tx.json([{ type: 'source_merged', document_id: fromId, into: intoId }] as never)}
      where t.status = 'active' and t.document_id is distinct from ${fromId} and exists (select 1 from topic_evidence te where te.topic_id = t.id and te.document_id = ${fromId})`;
    const retired = await tx`
      update topics set document_id = ${intoId}, status = 'retired', dirty = false, updated_at = now(),
        dirty_reasons = dirty_reasons || ${tx.json([{ type: 'source_merged', document_id: fromId, into: intoId }] as never)}
      where document_id = ${fromId} returning id`;
    await tx`update topic_evidence set document_id = ${intoId} where document_id = ${fromId}`;

    // Each edition takes its place among the other's, its passages found again by their text.
    const editions = await tx<
      { id: string }[]
    >`select id from document_versions where document_id = ${fromId} and status = 'linked' order by created_at`;
    const linked: Linked[] = [];
    for (const e of editions) {
      const r = await linkInside(tx, e.id, { into: intoId, by: userId }, { closeGap: false });
      if (r) linked.push(r);
    }
    // Renditions, failed and waiting uploads follow their source.
    await tx`update document_versions set document_id = ${intoId} where document_id = ${fromId}`;
    const renamed = await applyDisplay(intoId, tx);
    // Counts taken every few minutes (usage.ts): taken again from what the source now is.
    await tx`delete from document_usage where document_id = ${fromId}`;

    await tx`
      insert into events (kind, actor, subject_type, subject_id, title, data, required_audiences, level)
      select 'document.merged', ${`user:${userId}`}, 'document', d.id, d.title,
             ${tx.json({ from: fromId, from_title: from.title, editions: editions.length, note, passages, relations, corrections, retired_topics: retired.length } as never)},
             array[d.audience_id], d.level
      from documents d where d.id = ${intoId}`;
    await mustBeUnreferenced(tx, fromId);
    await tx`delete from documents where id = ${fromId}`;
    return { editions: editions.length, linked, renamed };
  });
  if ('refused' in done) throw done.refused;

  for (const r of done.linked) await followLink({ ...r, leftBehind: undefined });
  await followRename(done.renamed);
  // Its passages leave the search index under its id; they are found again under the source they joined.
  await enqueue(
    'index_document',
    fromId,
    { documentId: fromId },
    { priority: BAND.index, scope: docs[0]!.collection_id },
  );
  return { merged: true, documentId: intoId, editions: done.editions };
}

/**
 * Passages are kept by their text inside a source. A passage of `fromId` whose text `intoId` has
 * too becomes that one: whatever pointed at it (an edition's place, a planned page's evidence,
 * a citation, a verifier's quote, a judged mention) points at the other. The rest move as they
 * are, ids and all, so nothing that points at them changes.
 */
async function movePassages(tx: Tx, fromId: string, intoId: string): Promise<{ moved: number; joined: number }> {
  const twins = await tx<{ f: string; t: string }[]>`
    select f.id as f, t.id as t from segments f join segments t on t.document_id = ${intoId} and t.norm_hash = f.norm_hash where f.document_id = ${fromId}`;
  if (twins.length) {
    const f = twins.map((x) => x.f);
    const t = twins.map((x) => x.t);
    const map = tx`(select unnest(${f}::text[]) as f, unnest(${t}::text[]) as t)`;
    await tx`update version_segments vs set segment_id = m.t from ${map} m where vs.segment_id = m.f`;
    await tx`update version_segments vs set prev_segment_id = m.t from ${map} m where vs.prev_segment_id = m.f`;
    await tx`insert into version_removed (version_id, segment_id) select x.version_id, m.t from version_removed x join ${map} m on m.f = x.segment_id on conflict do nothing`;
    await tx`
      insert into topic_evidence (topic_id, segment_id, document_id, origin, created_at)
      select x.topic_id, m.t, ${intoId}, x.origin, x.created_at from topic_evidence x join ${map} m on m.f = x.segment_id on conflict do nothing`;
    await tx`insert into citations (revision_id, segment_id, uses) select x.revision_id, m.t, x.uses from citations x join ${map} m on m.f = x.segment_id on conflict do nothing`;
    await tx`
      insert into claim_support (claim_key, segment_id, quotes, kind, verdict, model, prompt_version, created_at)
      select x.claim_key, m.t, x.quotes, x.kind, x.verdict, x.model, x.prompt_version, x.created_at from claim_support x join ${map} m on m.f = x.segment_id on conflict do nothing`;
    await tx`
      insert into mention_judgements (topic_id, segment_id, input_hash, about, why, model, created_at)
      select x.topic_id, m.t, x.input_hash, x.about, x.why, x.model, x.created_at from mention_judgements x join ${map} m on m.f = x.segment_id on conflict do nothing`;
    await tx`update plan_decisions p set segments = (select array_agg(coalesce(m.t, s) order by n) from unnest(p.segments) with ordinality u(s, n) left join ${map} m on m.f = u.s) where p.segments && ${f}::text[]`;
    await tx`update agent_memory a set segment_ids = (select array_agg(coalesce(m.t, s) order by n) from unnest(a.segment_ids) with ordinality u(s, n) left join ${map} m on m.f = u.s) where a.segment_ids && ${f}::text[]`;
    // Each of these now has its copy under the other's passage; the rows still under the twin go with it.
    for (const table of [
      'version_removed',
      'topic_evidence',
      'citations',
      'claim_support',
      'mention_judgements',
    ] as const)
      await tx`delete from ${tx(table)} where segment_id = any(${f})`;
    await tx`delete from segments where id = any(${f})`;
  }
  const moved = await tx`update segments set document_id = ${intoId} where document_id = ${fromId} returning id`;
  return { moved: moved.length, joined: twins.length };
}

/**
 * The relations of `fromId` become relations of `intoId`. Its relation with `intoId` itself (the
 * person's word that they are editions of one source) has nothing left to relate and goes into the
 * merge's event. Where `intoId` already stands in a relation with the same source, the stronger
 * decision stays and the other is added to its history.
 */
async function moveRelations(
  tx: Tx,
  fromId: string,
  intoId: string,
): Promise<{ moved: number; folded: number; between: Decision | null }> {
  const rows = await tx<RelationRow[]>`
    select id, from_document_id, to_document_id, kind, status, decided_by, decided_by_user, note, evidence, updated_at
    from document_relations where from_document_id = ${fromId} or to_document_id = ${fromId} for update`;
  let between: Decision | null = null;
  let moved = 0;
  let folded = 0;
  for (const r of rows) {
    const other = r.from_document_id === fromId ? r.to_document_id : r.from_document_id;
    if (other === intoId) {
      between = decisionOf(r, fromId);
      await tx`delete from document_relations where id = ${r.id}`;
      continue;
    }
    const [kept] = await tx<RelationRow[]>`
      select id, from_document_id, to_document_id, kind, status, decided_by, decided_by_user, note, evidence, updated_at
      from document_relations where least(from_document_id, to_document_id) = least(${intoId}::text, ${other}::text)
        and greatest(from_document_id, to_document_id) = greatest(${intoId}::text, ${other}::text) for update`;
    if (!kept) {
      await tx`
        update document_relations set from_document_id = case when from_document_id = ${fromId} then ${intoId} else from_document_id end,
          to_document_id = case when to_document_id = ${fromId} then ${intoId} else to_document_id end, updated_at = now()
        where id = ${r.id}`;
      moved++;
      continue;
    }
    // Two decisions about one pair: the stronger stands, with the other in its history.
    const theirs = (DECIDER_RANK[r.decided_by] ?? 0) > (DECIDER_RANK[kept.decided_by] ?? 0);
    const [stays, goes] = theirs ? [r, kept] : [kept, r];
    const history = [...(stays.evidence.history ?? []), decisionOf(goes, fromId)].slice(-10);
    await tx`delete from document_relations where id = ${goes.id}`;
    await tx`
      update document_relations set evidence = ${tx.json({ ...stays.evidence, history } as never)},
        from_document_id = case when from_document_id = ${fromId} then ${intoId} else from_document_id end,
        to_document_id = case when to_document_id = ${fromId} then ${intoId} else to_document_id end, updated_at = now()
      where id = ${stays.id}`;
    folded++;
  }
  return { moved, folded, between };
}

/**
 * What a person set about `fromId` (its title, issuer, dates…) holds for `intoId` where nobody set
 * that field of `intoId`. Where somebody did, theirs stands, and the other is kept in the merge's
 * event, with who set it and when.
 */
async function moveCorrections(
  tx: Tx,
  fromId: string,
  intoId: string,
): Promise<{ moved: string[]; set_aside: Array<Record<string, unknown>> }> {
  const aside = await tx<{ field: string; value: unknown; set_by: string | null; note: string; set_at: Date }[]>`
    select f.field, f.value, f.set_by, f.note, f.set_at from document_overrides f
    where f.document_id = ${fromId} and exists (select 1 from document_overrides t where t.document_id = ${intoId} and t.field = f.field)`;
  await tx`delete from document_overrides where document_id = ${fromId} and field = any(${aside.map((a) => a.field)})`;
  const moved = await tx<
    { field: string }[]
  >`update document_overrides set document_id = ${intoId} where document_id = ${fromId} returning field`;
  return { moved: moved.map((m) => m.field), set_aside: aside.map((a) => ({ ...a, set_at: a.set_at.toISOString() })) };
}

/**
 * Refuse to remove a source's record while anything still refers to it. Every table that refers to
 * `documents` is asked, as the database lists them, so a table added later is asked too: whatever
 * a merge does not move would otherwise be deleted with the record, without a word.
 */
async function mustBeUnreferenced(tx: Tx, documentId: string): Promise<void> {
  const refs = await tx<{ schema: string; table: string; column: string }[]>`
    select n.nspname as schema, c.relname as table, a.attname as column
    from pg_constraint k
    join pg_class c on c.oid = k.conrelid join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = k.conrelid and a.attnum = any(k.conkey)
    where k.contype = 'f' and k.confrelid = 'documents'::regclass`;
  for (const r of refs) {
    const [left] =
      await tx`select 1 from ${tx(`${r.schema}.${r.table}`)} where ${tx(r.column)} = ${documentId} limit 1`;
    if (left) throw new Error(`merge left ${r.table}.${r.column} referring to ${documentId}; nothing was changed`);
  }
}
