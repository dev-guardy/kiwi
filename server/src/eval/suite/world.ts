/**
 * The state of the demo database the checks read: each corpus file and the version and
 * document it became, the segments with their pages, and the pages with their history and
 * citations. Loaded once; every check works from this snapshot.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from '../../db.ts';
import { type DemoRun, readRun } from '../../demo/record.ts';
import { detectFormat } from '../../parse/index.ts';
import type { Extraction } from '../../parse/types.ts';
import { sha256 } from '../../util/ids.ts';
import { errorMessage } from '../../util/log.ts';
import type { Expectations, FileExpect } from './expect.ts';

export interface VersionRow {
  id: string;
  document_id: string | null;
  collection_id: string;
  filename: string;
  format: string;
  status: string;
  error: string | null;
  meta: { warnings?: string[]; header?: Record<string, unknown> } | null;
  issued_date: string | null;
  effective_date: string | null;
  version_seq: number | null;
  page_count: number | null;
  extraction: Extraction | null;
  created_at: Date;
}

export interface FileState {
  name: string;
  expect: FileExpect;
  sha256: string;
  version?: VersionRow;
  /** Why the server would not take the file in, when it was not. */
  refused?: string;
}

export interface Placed {
  segment_id: string;
  version_id: string;
  label: string;
  page_start: number | null;
  page_end: number | null;
  change: string | null;
  prev_segment_id: string | null;
}

export interface Segment {
  id: string;
  document_id: string;
  kind: string;
  label: string;
  text: string;
}

export interface Page {
  id: string;
  topic_id: string;
  kind: string;
  topic_document_id: string | null;
  title: string;
  title_norm: string;
  status: string;
  required_audiences: string[];
  level: number;
  ai_mode: string | null;
  current_revision_id: string | null;
}

export interface Revision {
  id: string;
  article_id: string;
  seq: number;
  summary: string;
  body: string;
  meta: Record<string, unknown>;
  evidence_document_ids: string[];
  input_hash: string | null;
  change_kind: string;
  author_type: string;
  created_at: Date;
  /** Segment ids from the citations table. */
  cites: string[];
}

export interface World {
  expect: Expectations;
  files: Map<string, FileState>;
  documents: Map<
    string,
    {
      id: string;
      title: string;
      collection_id: string;
      current_version_id: string | null;
      doc_type: string | null;
      issuer: string | null;
    }
  >;
  versionsOf: Map<string, VersionRow[]>;
  /** version id → the segments placed in it, in order. */
  placed: Map<string, Placed[]>;
  segments: Map<string, Segment>;
  pages: Map<string, Page>;
  /** article id → its revisions, oldest first. */
  history: Map<string, Revision[]>;
  run?: DemoRun;
  vision: boolean;
}

export async function loadWorld(expect: Expectations, filesDir: string, runFile?: string): Promise<World> {
  const versions = await sql<VersionRow[]>`
    select id, document_id, collection_id, filename, format, status, error, meta, issued_date::text, effective_date::text,
           version_seq, page_count, extraction, created_at
    from document_versions`;
  const bySha = new Map<string, VersionRow>();
  for (const v of await sql<(VersionRow & { sha256: string })[]>`select id, sha256 from document_versions`)
    bySha.set(v.sha256, versions.find((x) => x.id === v.id)!);

  const files = new Map<string, FileState>();
  for (const [name, fx] of Object.entries(expect.files)) {
    const data = new Uint8Array(await readFile(join(filesDir, name)));
    const hash = sha256(data);
    const state: FileState = { name, expect: fx, sha256: hash, version: bySha.get(hash) };
    if (!state.version) {
      try {
        detectFormat(data, name);
      } catch (e) {
        state.refused = errorMessage(e);
      }
    }
    files.set(name, state);
  }

  const documents = new Map(
    (
      await sql<
        {
          id: string;
          title: string;
          collection_id: string;
          current_version_id: string | null;
          doc_type: string | null;
          issuer: string | null;
        }[]
      >`
    select id, title, collection_id, current_version_id, doc_type, issuer from documents`
    ).map((d) => [d.id, d]),
  );
  const versionsOf = new Map<string, VersionRow[]>();
  for (const v of [...versions].sort((a, b) => (a.version_seq ?? 0) - (b.version_seq ?? 0))) {
    if (!v.document_id) continue;
    versionsOf.set(v.document_id, [...(versionsOf.get(v.document_id) ?? []), v]);
  }
  const placed = new Map<string, Placed[]>();
  for (const p of await sql<Placed[]>`
    select segment_id, version_id, label, page_start, page_end, change, prev_segment_id from version_segments order by version_id, ordinal`) {
    placed.set(p.version_id, [...(placed.get(p.version_id) ?? []), p]);
  }
  const segments = new Map(
    (await sql<Segment[]>`select id, document_id, kind, label, text from segments`).map((s) => [s.id, s]),
  );
  const pages = new Map(
    (
      await sql<Page[]>`
    select a.id, a.topic_id, t.kind, t.document_id as topic_document_id, a.title, a.title_norm, a.status, a.required_audiences, a.level, a.ai_mode, a.current_revision_id
    from articles a join topics t on t.id = a.topic_id`
    ).map((p) => [p.id, p]),
  );
  const cites = new Map<string, string[]>();
  for (const c of await sql<
    { revision_id: string; segment_id: string }[]
  >`select revision_id, segment_id from citations`) {
    cites.set(c.revision_id, [...(cites.get(c.revision_id) ?? []), c.segment_id]);
  }
  const history = new Map<string, Revision[]>();
  for (const r of await sql<Omit<Revision, 'cites'>[]>`
    select id, article_id, seq, summary, body, meta, evidence_document_ids, input_hash, change_kind, author_type, created_at from revisions order by article_id, seq`) {
    history.set(r.article_id, [...(history.get(r.article_id) ?? []), { ...r, cites: cites.get(r.id) ?? [] }]);
  }
  const run = await readRun(runFile);
  return {
    expect,
    files,
    documents,
    versionsOf,
    placed,
    segments,
    pages,
    history,
    run,
    vision: run ? run.models.vision : !!process.env.VISION_MODEL,
  };
}

// ───────────────────────── lookups the checks share ─────────────────────────

export const documentOf = (w: World, file: string): string | undefined =>
  w.files.get(file)?.version?.document_id ?? undefined;

/** The file a document came from (the first corpus file that became it). */
export function fileOfDocument(w: World, documentId: string): string | undefined {
  for (const f of w.files.values()) if (f.version?.document_id === documentId) return f.name;
  return undefined;
}

/**
 * The corpus files a passage is in: the files whose version places it. A passage two editions
 * share is in both; one only the later edition has is in that one alone.
 */
export function filesOfSegment(w: World, segmentId: string, documentId: string): string[] {
  const out: string[] = [];
  for (const f of w.files.values()) {
    if (f.version?.document_id !== documentId || out.includes(f.name)) continue;
    if ((w.placed.get(f.version.id) ?? []).some((p) => p.segment_id === segmentId)) out.push(f.name);
  }
  return out;
}

/** The current revision of a page, or undefined for a page with none. */
export function current(w: World, p: Page): Revision | undefined {
  return (w.history.get(p.id) ?? []).find((r) => r.id === p.current_revision_id);
}

/** Pages a reader can open: published or published with a warning. */
export const readable = (w: World): Page[] =>
  [...w.pages.values()].filter((p) => p.status !== 'retired' && p.current_revision_id);

/** Pages a document's segment appears on: the pages of every version it is placed in. */
export function pagesOfSegment(
  w: World,
  segmentId: string,
  documentId?: string,
): Array<[number | null, number | null]> {
  const out: Array<[number | null, number | null]> = [];
  const doc = documentId ?? w.segments.get(segmentId)?.document_id;
  for (const v of (doc && w.versionsOf.get(doc)) || [])
    for (const p of w.placed.get(v.id) ?? []) if (p.segment_id === segmentId) out.push([p.page_start, p.page_end]);
  return out;
}

export const onPage = (ranges: Array<[number | null, number | null]>, page: number): boolean =>
  ranges.some(([a, b]) => a !== null && page >= a && page <= (b ?? a));

export const short = (s: string, n = 160): string => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
