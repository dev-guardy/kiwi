/**
 * The documents a comparison runs over, each edition as one text: what a reader may read, as KiWi
 * extracted it. Every arm starts from this text. The baseline cuts it itself (chunks.ts); questions
 * are written from stretches of it and their answers located in it, so that neither depends on how
 * KiWi cut it into passages.
 *
 * A document that was amended has several editions. KiWi knows which is in force and answers from
 * it; a plain pipeline has whatever files were put into it, the old beside the new. The baseline is
 * therefore given every edition, each named with its date so that a careful reader can tell them
 * apart, and the editions before the one in force are marked here as such.
 */
import { canSee, type Viewer } from '../../auth/acl.ts';
import { sql } from '../../db.ts';
import { sha256 } from '../../util/ids.ts';

/** A passage of KiWi as a stretch of its edition's text. */
export interface Part {
  segment_id: string;
  kind: string;
  start: number;
  end: number;
  page_start: number | null;
  page_end: number | null;
}

export interface SourceText {
  /** The document, and which edition of it this is. */
  id: string;
  version_id: string;
  /** The edition in force. */
  current: boolean;
  /** The edition's number in its document, from 1. */
  seq: number;
  title: string;
  /** The file's name as it was uploaded. */
  filename: string;
  issuer: string | null;
  issued: string | null;
  doc_type: string;
  text: string;
  parts: Part[];
}

/** What stands between two passages in a document's text. */
const BETWEEN = '\n\n';

/** The editions in force of what this reader may read; with `older`, the editions before them too, after them. */
export async function sourceTexts(viewer: Viewer, opts: { older?: boolean } = {}): Promise<SourceText[]> {
  const versions = await sql<
    {
      id: string;
      version_id: string;
      current: boolean;
      seq: number;
      title: string;
      filename: string;
      issuer: string | null;
      doc_type: string;
      audience_id: string;
      level: number;
      issued: string | null;
    }[]
  >`
    select d.id, v.id as version_id, v.id = d.current_version_id as current, d.title, v.filename, d.issuer, d.doc_type, d.audience_id, d.level,
           coalesce(v.issued_date, v.effective_date)::text as issued,
           (row_number() over (partition by d.id order by v.version_seq nulls last, v.created_at))::int as seq
    from documents d join document_versions v on v.document_id = d.id
    where d.current_version_id is not null and v.linked_at is not null
    order by (v.id = d.current_version_id) desc, d.id, v.version_seq nulls last, v.created_at`;
  const readable = versions.filter(
    (d) => (d.current || opts.older) && canSee(viewer, { required_audiences: [d.audience_id], level: d.level }),
  );
  const out: SourceText[] = [];
  for (const d of readable) {
    const segs = await sql<
      { id: string; kind: string; text: string; page_start: number | null; page_end: number | null }[]
    >`
      select s.id, s.kind, s.text, vs.page_start, vs.page_end
      from version_segments vs join segments s on s.id = vs.segment_id
      where vs.version_id = ${d.version_id} order by vs.ordinal`;
    let text = '';
    const parts: Part[] = [];
    for (const s of segs) {
      if (!s.text.trim()) continue;
      if (text) text += BETWEEN;
      parts.push({
        segment_id: s.id,
        kind: s.kind,
        start: text.length,
        end: text.length + s.text.length,
        page_start: s.page_start,
        page_end: s.page_end,
      });
      text += s.text;
    }
    if (text)
      out.push({
        id: d.id,
        version_id: d.version_id,
        current: d.current,
        seq: d.seq,
        title: d.title,
        filename: d.filename,
        issuer: d.issuer,
        issued: d.issued,
        doc_type: d.doc_type,
        text,
        parts,
      });
  }
  return out;
}

/**
 * An edition as a plain pipeline over a folder of files knows it: by its title and its file's name. The name is
 * what such a pipeline shows with every chunk, and it often says what the text of a chunk does not (which firm's
 * report, of what date, which edition of a rule). Shown without it, a chunk that held the answer to "what does
 * this firm forecast" could not be told from another firm's, and the model declined to answer from it. Editions
 * whose files share a name (or have none) are told apart by their dates.
 */
export function editionTitle(d: SourceText, all: SourceText[]): string {
  // A file named after its title says nothing the title does not.
  const adds = d.filename && d.filename.replace(/\.[^.]+$/, '').trim() !== d.title.trim();
  const named = adds ? `${d.title} (${d.filename})` : d.title;
  // Editions whose files share a name are told apart by their dates.
  const twin = all.some(
    (o) => o.id === d.id && o.version_id !== d.version_id && (o.filename ?? '') === (d.filename ?? ''),
  );
  return twin ? `${named} (${d.issued ?? `edition ${d.seq}`})` : named;
}

/** Who issued an edition and when, in one line: what the right context says of each of its pieces. */
export const editionSource = (d: SourceText): string => [d.issuer, d.issued].filter(Boolean).join(' · ');

/** The passages a stretch of an edition's text falls in. */
export const partsIn = (d: SourceText, start: number, end: number): Part[] =>
  d.parts.filter((p) => p.start < end && p.end > start);

/** The pages a stretch falls on, as "p. 3" or "pp. 3–5"; empty where the format has no pages. */
export function pagesOf(d: SourceText, start: number, end: number): string {
  const pages = partsIn(d, start, end).flatMap((p) => (p.page_start ? [p.page_start, p.page_end ?? p.page_start] : []));
  if (!pages.length) return '';
  const [from, to] = [Math.min(...pages), Math.max(...pages)];
  return from === to ? `p. ${from}` : `pp. ${from}–${to}`;
}

/** A name for the corpus as it stands: the same editions read the same way give the same name. */
export const corpusHash = (docs: SourceText[]): string =>
  sha256(docs.map((d) => `${d.version_id}\n${sha256(d.text)}`).join('\n')).slice(0, 16);
