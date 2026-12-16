/**
 * Relations between documents: the pairs of the corpus with the relation a careful reader
 * would record (a new edition, a duplicate, the next issue, a correction, a translation, two
 * independent sources on one subject), compared with what the system recorded.
 *
 * What is recorded is read by relation readers. The built-in one reads what the system has
 * always recorded: the same bytes stored once (duplicate), and two files filed as versions of
 * one document (revision_of). A second reads the document_relations table when the server has
 * one. Another reader can be added to `relationReaders` without touching the checks.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from '../../db.ts';
import type { Relation } from './expect.ts';
import { type CheckResult, type Evidence, result } from './types.ts';
import { documentOf, type FileState, type World } from './world.ts';

export interface Recorded {
  relation: Relation | string;
  /** Read "a relation b" (a is the subject). Symmetric relations are recorded both ways. */
  direction: 'a-b' | 'b-a' | 'both';
  status?: string;
  by: string;
}

export interface RelationReader {
  name: string;
  /** False when the system has no such record at all; the relations it would hold are then not implemented. */
  available(w: World): Promise<boolean>;
  read(w: World, a: FileState, b: FileState): Promise<Recorded[]>;
}

const versions: RelationReader = {
  name: 'document versions',
  available: async () => true,
  async read(_w, a, b) {
    const va = a.version;
    const vb = b.version;
    if (!va || !vb) return [];
    if (va.id === vb.id) return [{ relation: 'duplicate', direction: 'both', by: 'one stored version for both files' }];
    if (va.document_id && va.document_id === vb.document_id) {
      const newer = (va.version_seq ?? 0) > (vb.version_seq ?? 0);
      return [
        {
          relation: 'revision_of',
          direction: newer ? 'a-b' : 'b-a',
          by: `versions ${va.version_seq} and ${vb.version_seq} of one document`,
        },
      ];
    }
    return [];
  },
};

/** Kinds in document_relations whose name differs from the corpus vocabulary. */
const KIND: Record<string, Relation | string> = { same_subject: 'same_subject_independent' };
const SYMMETRIC = new Set(['duplicate', 'same_subject']);

let tablePresent: boolean | undefined;
const table: RelationReader = {
  name: 'document_relations',
  async available() {
    if (tablePresent === undefined) {
      const [r] = await sql<{ t: string | null }[]>`select to_regclass('public.document_relations')::text as t`;
      tablePresent = !!r?.t;
    }
    return tablePresent;
  },
  async read(w, a, b) {
    if (!(await this.available(w))) return [];
    const da = a.version?.document_id;
    const db = b.version?.document_id;
    if (!da || !db || da === db) return [];
    const rows = await sql<
      { from_document_id: string; to_document_id: string; kind: string; status: string; decided_by: string | null }[]
    >`
      select from_document_id, to_document_id, kind, status, decided_by from document_relations
      where (from_document_id = ${da} and to_document_id = ${db}) or (from_document_id = ${db} and to_document_id = ${da})`;
    return rows.map((r) => ({
      relation: KIND[r.kind] ?? r.kind,
      direction: SYMMETRIC.has(r.kind) ? 'both' : r.from_document_id === da ? 'a-b' : 'b-a',
      status: r.status,
      by: `document_relations (${r.status}${r.decided_by ? `, by ${r.decided_by}` : ''})`,
    }));
  },
};

export const relationReaders: RelationReader[] = [versions, table];

/** What the system holds between two files, from every reader, rejected relations left out. */
async function recorded(w: World, a: FileState, b: FileState): Promise<Recorded[]> {
  const all = (await Promise.all(relationReaders.map((r) => r.read(w, a, b)))).flat();
  return all.filter((r) => r.status !== 'rejected');
}

const MERGED = new Set(['duplicate', 'revision_of']);
const describeAll = (rs: Recorded[]) =>
  rs.length
    ? rs
        .map(
          (r) =>
            `${r.relation} (${r.direction === 'both' ? 'either way' : r.direction === 'a-b' ? 'a→b' : 'b→a'}; ${r.by})`,
        )
        .join(', ')
    : 'nothing recorded';

/** The module that decides relations between documents and records them (P2's ingest/relate.ts or ingest/relations.ts). */
const decider = () =>
  ['relate.ts', 'relations.ts'].find((f) => existsSync(join(import.meta.dirname, '../../ingest', f)));

/**
 * Relations a model has to see (the next issue of a series, a correction, a translation, two
 * independent sources): the stub model sees none of them, so they mean something only with a real one.
 */
const READ_BY_MODEL = new Set<string>([
  'series_next',
  'corrects',
  'translation_of',
  'same_subject_independent',
  'supersedes',
  'retracts',
]);

export async function checkRelations(w: World): Promise<CheckResult[]> {
  // Relations beyond versions and duplicates live only in a relations table, written by a
  // module that decides them; until both are there those relations are not implemented.
  const richer = (await table.available(w)) && !!decider();
  const byKind = new Map<Relation, Array<Evidence & { state: 'pass' | 'fail' | 'not_implemented' }>>();
  for (const p of w.expect.pairs) {
    const a = w.files.get(p.a)!;
    const b = w.files.get(p.b)!;
    const label = `${p.a} ${p.relation} ${p.b}`;
    const list = byKind.get(p.relation) ?? [];
    byKind.set(p.relation, list);
    if (!a.version || !b.version) {
      list.push({
        label,
        detail: `not both taken in (${a.version ? '' : p.a}${b.version ? '' : ` ${p.b}`})`,
        ok: false,
        state: 'fail',
      });
      continue;
    }
    const rs = await recorded(w, a, b);
    const right = rs.find((r) => r.relation === p.relation && (r.direction === 'both' || r.direction === 'a-b'));
    let state: 'pass' | 'fail' | 'not_implemented';
    if (p.relation === 'unrelated') state = rs.some((r) => r.status !== 'uncertain') ? 'fail' : 'pass';
    else if (right) state = 'pass';
    // Filed as one document, or as copies, when they are two: the wrong relation, and a harmful one.
    else if (rs.some((r) => MERGED.has(r.relation)) || MERGED.has(p.relation) || richer) state = 'fail';
    else state = 'not_implemented';
    list.push({
      label,
      detail: `${describeAll(rs)}${p.why ? `; expected because ${p.why}` : ''}`,
      ok: state === 'not_implemented' ? undefined : state === 'pass',
      state,
    });
  }

  const out: CheckResult[] = [];
  for (const [kind, list] of byKind) {
    const fails = list.filter((e) => e.state === 'fail').length;
    const missing = list.filter((e) => e.state === 'not_implemented').length;
    out.push(
      result({
        area: 'relations',
        id: `relations.${kind}`,
        title: `Pairs that are ${kind.replace(/_/g, ' ')}`,
        status: fails ? 'fail' : missing ? 'not_implemented' : 'pass',
        summary: fails
          ? `${fails}/${list.length} pairs wrong`
          : missing
            ? `no record of this relation (${missing} pair${missing > 1 ? 's' : ''}); the documents are kept apart${decider() ? '' : '; no module decides relations yet'}`
            : `${list.length}/${list.length} recorded`,
        evidence: list.map(({ state: _s, ...e }) => e),
        meaning: READ_BY_MODEL.has(kind) ? 'model' : 'deterministic',
      }),
    );
  }

  // Documents that must stay two: one document for both would put one source's rules or
  // forecasts under the other's name.
  const apart: Evidence[] = w.expect.must_not_merge.map(([a, b]) => {
    const da = documentOf(w, a);
    const db = documentOf(w, b);
    return {
      label: `${a} / ${b}`,
      detail:
        !da || !db ? 'not both filed as documents' : da === db ? `merged into one document ${da}` : 'two documents',
      ok: !!da && !!db && da !== db,
    };
  });
  const bad = apart.filter((e) => !e.ok).length;
  out.push(
    result({
      area: 'relations',
      id: 'relations.kept_apart',
      title: 'Sources that must not be merged',
      status: bad ? 'fail' : 'pass',
      summary: `${apart.length - bad}/${apart.length} kept apart`,
      evidence: apart,
      meaning: 'deterministic',
    }),
  );
  return out;
}
