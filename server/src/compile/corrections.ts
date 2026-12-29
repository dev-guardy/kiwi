/**
 * A document that corrects another, read with every page written from the one it corrects.
 *
 * A correction notice is a document of its own ("소식 제1호의 3월 견인 건수를 바로잡습니다"),
 * and a confirmed 'corrects' relation says which document it corrects: only the correcting
 * document's own statement makes one (ingest/relation-decide.ts). The pages written from the
 * corrected document used to be told only that it had been corrected (a dirty reason) and were
 * written again from the same passages, stating the wrong figure as before. Now they are given
 * the correction's passages too, and the writer states the corrected value and that it was
 * corrected.
 *
 * Only to a page every reader of which may read the correction as well: a page is readable by
 * those who hold all the audiences of its sources (auth/acl.ts), and a correction readable by
 * fewer would narrow it, or show its readers what they may not see.
 */
import { ofSpace } from '../auth/acl.ts';
import { sql } from '../db.ts';

/** The most of a correcting document a page is given. A correction notice is short; a long one is read from its start. */
export const CORRECTION_TOKENS = 1500;

export interface CorrectionPassage {
  id: string;
  document_id: string;
  kind: string;
  label: string;
  path: string[];
  text: string;
  tokens: number;
  material: boolean;
  ordinal: number;
}

export interface Correction {
  /** The correcting document. */
  by: string;
  /** The document it corrects. */
  of: string;
  audience_id: string;
  level: number;
  /** Readable by everyone, signed in or not: no reader of any page lacks it. */
  open: boolean;
  passages: CorrectionPassage[];
}

/** The corrections of these documents by documents that are not among them, with their passages in order. */
export async function correctionsOf(documentIds: string[]): Promise<Correction[]> {
  if (documentIds.length === 0) return [];
  const rows = await sql<Array<Omit<Correction, 'passages'> & { version_id: string }>>`
    select r.from_document_id as by, r.to_document_id as of, readers_of(d.audience_id) as audience_id, d.level, d.current_version_id as version_id,
           ('all' = any(a.principals)) as open
    from document_relations r
    join documents d on d.id = r.from_document_id
    join audiences a on a.id = readers_of(d.audience_id)
    where r.kind = 'corrects' and r.status = 'confirmed' and r.to_document_id = any(${documentIds})
      and not (r.from_document_id = any(${documentIds})) and d.current_version_id is not null
    order by r.to_document_id, r.from_document_id`;
  if (rows.length === 0) return [];
  const passages = await sql<Array<CorrectionPassage & { version_id: string }>>`
    select vs.version_id, s.id, s.document_id, s.kind, vs.label, vs.path, s.text, s.tokens, s.material, vs.ordinal
    from version_segments vs join segments s on s.id = vs.segment_id
    where vs.version_id = any(${[...new Set(rows.map((r) => r.version_id))]}) and s.material
    order by vs.version_id, vs.ordinal`;
  return rows.map(({ version_id, ...r }) => {
    const own: CorrectionPassage[] = [];
    let used = 0;
    for (const { version_id: v, ...p } of passages) {
      if (v !== version_id || used >= CORRECTION_TOKENS) continue;
      own.push(p);
      used += p.tokens;
    }
    return { ...r, passages: own };
  });
}

/**
 * Every reader of a page with these required audiences and level may read the correction too. A page in a space rests
 * on what is in the space alone: what everybody may read outside is not there for its readers (auth/acl.ts, inSpace).
 */
export const readableWith = (
  c: Pick<Correction, 'audience_id' | 'level' | 'open'>,
  page: { required_audiences: string[]; level: number },
): boolean =>
  ((c.open && !page.required_audiences.some(ofSpace)) || page.required_audiences.includes(c.audience_id)) &&
  c.level <= page.level;
