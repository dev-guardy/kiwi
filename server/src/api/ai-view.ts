/**
 * The AI editors' work as one person may see it: what a page's mode is and why, what waits for
 * review, why the agents wrote (or would have written) something, and which editions they wrote
 * from. Shared by the page (views.ts), the review screen and the administrators' list (review.ts).
 *
 * Reasons are stored as the pipeline records them (topics.dirty_reasons): ids of passages,
 * editions and documents. They are turned here into what a person reads, and a document this
 * viewer may not read is never named: the reason says only that a restricted document changed.
 */
import { canSee, type Viewer } from '../auth/acl.ts';
import { type Control, effectiveMode, type PageMode } from '../compile/proposals.ts';
import { lockable, locksOf } from '../compile/section-locks.ts';
import { sql } from '../db.ts';
import { currentPause } from '../pause.ts';
import { type AiPublish, aiPublish, mayEdit } from '../settings.ts';
import { normName } from '../util/text.ts';

type Reason = Record<string, unknown>;

/** One reason, ready to be put in words by the app (its strings are keyed by `type`). */
export interface ReasonView {
  type: string;
  /** The document it is about, when this viewer may read it. */
  document: { id: string; title: string } | null;
  /** About a document this viewer may not read. */
  restricted: boolean;
  /** The passage, e.g. "Article 12", when there is one and the document may be read. */
  label: string | null;
  /** How many: mentions, searches. */
  count: number | null;
  /** A name: the concept merged into this one, the page folded into it, the section locked. A merged or folded one only for a viewer who may read a source that gives it. */
  name: string | null;
  /** What the patrol queued it for: 'review' (a doubted page) or 'refresh' (written under older instructions). */
  duty: string | null;
  /** The editorial decision behind it (api/editorial.ts), for an administrator who may read its source. */
  decision: string | null;
  /** An editorial extension that adds what later sources say, by date. */
  dated: boolean;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** The most reasons listed for one page; the rest are counted. */
export const REASONS_SHOWN = 12;

/** Reasons that carry the name of another page: a concept merged into this one, a page folded into it. */
const NAMING = new Set(['merged', 'folded']);

/**
 * Of the names merged or folded pages had, those this viewer may be told: `norm:<norm>` for a name,
 * `topic:<id>` for a folded page whose source may be read. A name alone
 * tells that a source exists: it is given to a viewer who may read a source it is a name in
 * (topic_names), or, for a folded page, the source it was a page of.
 */
async function namesShown(viewer: Viewer, reasons: Reason[]): Promise<Set<string>> {
  const named = reasons.filter((r) => NAMING.has(String(r.type)) && str(r.name));
  if (named.length === 0) return new Set();
  const norms = [...new Set(named.map((r) => normName(str(r.name)!)))];
  const folded = [
    ...new Set(
      named
        .filter((r) => r.type === 'folded')
        .map((r) => str(r.from))
        .filter((x): x is string => !!x),
    ),
  ];
  const readable = sql`d.audience_id = any(${viewer.audiences}::text[]) and d.level <= ${viewer.clearance}`;
  const rows = await sql<{ key: string }[]>`
    select distinct 'norm:' || n.norm as key from topic_names n join documents d on d.id = n.document_id where n.norm = any(${norms}) and ${readable}
    union select 'topic:' || t.id from topics t join documents d on d.id = t.document_id where t.id = any(${folded}) and ${readable}`;
  return new Set(rows.map((r) => r.key));
}

/** Reasons in a person's terms, without repeats, the first `max` of them and how many more there were. */
export async function reasonsFor(
  viewer: Viewer,
  reasons: Reason[],
  max = REASONS_SHOWN,
): Promise<{ items: ReasonView[]; more: number }> {
  const segIds = [...new Set(reasons.flatMap((r) => [str(r.to), str(r.from)]).filter((x): x is string => !!x))];
  const versionIds = [...new Set(reasons.map((r) => str(r.version_id)).filter((x): x is string => !!x))];
  const segs = new Map(
    (segIds.length
      ? await sql<
          { id: string; label: string; document_id: string }[]
        >`select id, label, document_id from segments where id = any(${segIds})`
      : []
    ).map((s) => [s.id, s]),
  );
  const versions = new Map(
    (versionIds.length
      ? await sql<
          { id: string; document_id: string | null }[]
        >`select id, document_id from document_versions where id = any(${versionIds})`
      : []
    ).map((v) => [v.id, v.document_id]),
  );
  const docOf = (r: Reason): string | null =>
    str(r.document_id) ??
    versions.get(str(r.version_id) ?? '') ??
    segs.get(str(r.to) ?? str(r.from) ?? '')?.document_id ??
    null;
  const docIds = [...new Set(reasons.map(docOf).filter((x): x is string => !!x))];
  const docs = new Map(
    (docIds.length
      ? await sql<
          { id: string; title: string; audience_id: string; level: number }[]
        >`select id, title, audience_id, level from documents where id = any(${docIds})`
      : []
    ).map((d) => [d.id, d]),
  );
  const names = await namesShown(viewer, reasons);
  const seen = new Set<string>();
  const items: ReasonView[] = [];
  for (const r of reasons) {
    const type = String(r.type ?? 'unknown');
    const name = str(r.name);
    const nameKept =
      NAMING.has(type) &&
      !!name &&
      !names.has(`norm:${normName(name)}`) &&
      !(type === 'folded' && names.has(`topic:${str(r.from)}`));
    const docId = docOf(r);
    const d = docId ? docs.get(docId) : undefined;
    const open = !!d && canSee(viewer, { required_audiences: [d.audience_id], level: d.level });
    const seg = segs.get(str(r.to) ?? str(r.from) ?? '');
    const view: ReasonView = {
      type,
      document: open ? { id: d!.id, title: d!.title } : null,
      // A document that is gone (removed since) is neither named nor said to be restricted.
      restricted: (!!d && !open) || nameKept,
      label: open && seg ? seg.label : null,
      count: typeof r.count === 'number' ? r.count : typeof r.searches === 'number' ? r.searches : null,
      // A locked section the writer would have changed is named by its heading (compile/section-locks.ts).
      name: (NAMING.has(type) && !nameKept) || type === 'section_locked' ? name : null,
      duty: str(r.duty),
      // Editorial decisions are listed to administrators only; one about a source they may not read is not pointed to.
      decision: type === 'editorial' && viewer.isAdmin && open ? str(r.decision_id) : null,
      dated: type === 'editorial' && r.dated === true,
    };
    const key = JSON.stringify([
      view.type,
      view.document?.id ?? null,
      view.restricted,
      view.label,
      view.name,
      view.duty,
      view.decision,
      view.dated,
    ]);
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(view);
  }
  return { items: items.slice(0, max), more: Math.max(0, items.length - max) };
}

/** An edition a proposal was written from, and whether it is still the one in force. */
export interface SourceView {
  document_id: string;
  title: string | null;
  restricted: boolean;
  version_id: string | null;
  version_seq: number | null;
  issued: string | null;
  /** Still the edition in force; false when a newer one arrived after the proposal was written. */
  current: boolean;
}

export async function sourcesFor(
  viewer: Viewer,
  sources: Array<{ document_id: string; version_id: string | null }>,
): Promise<SourceView[]> {
  if (sources.length === 0) return [];
  const rows = await sql<
    { id: string; title: string; audience_id: string; level: number; current_version_id: string | null }[]
  >`
    select id, title, audience_id, level, current_version_id from documents where id = any(${sources.map((s) => s.document_id)})`;
  const byId = new Map(rows.map((r) => [r.id, r]));
  const versionIds = sources.map((s) => s.version_id).filter((x): x is string => !!x);
  const versions = new Map(
    (versionIds.length
      ? await sql<{ id: string; version_seq: number | null; issued: string | null }[]>`
          select id, version_seq, coalesce(issued_date, effective_date)::text as issued from document_versions where id = any(${versionIds})`
      : []
    ).map((v) => [v.id, v]),
  );
  return sources.flatMap((s): SourceView[] => {
    const d = byId.get(s.document_id);
    if (!d) return [];
    const open = canSee(viewer, { required_audiences: [d.audience_id], level: d.level });
    const v = s.version_id ? versions.get(s.version_id) : undefined;
    return [
      {
        document_id: open ? d.id : '',
        title: open ? d.title : null,
        restricted: !open,
        version_id: open ? s.version_id : null,
        version_seq: open ? (v?.version_seq ?? null) : null,
        issued: open ? (v?.issued ?? null) : null,
        current: d.current_version_id === s.version_id,
      },
    ];
  });
}

/** What a page says about the agents: its mode and why, what waits, what was held back, whether they are paused, and what this viewer may do. */
export interface PageAi extends Control {
  /** The page's own mode, null when it follows its collections and the wiki. */
  page_mode: PageMode | null;
  mode_at: string | null;
  mode_by_name: string | null;
  /** The proposal waiting for review, when this viewer may see it. `stale`: the page changed since it was written. */
  pending: { id: string; created_at: string; stale: boolean } | null;
  /** Changes the agents did not apply because the page is locked. */
  held: number;
  paused: { at: string; reason: string } | null;
  can_review: boolean;
  can_set_mode: boolean;
  /**
   * For those who may edit the page (and so lock its sections): the sections of the current text,
   * and the locks on them. A lock whose heading the text no longer has is `found: false`.
   */
  sections: Array<{ key: string; heading: string; level: number; lockable: boolean }>;
  locks: Array<{ key: string; heading: string; reason: string; by_name: string | null; at: string; found: boolean }>;
}

export async function pageAi(viewer: Viewer, articleId: string): Promise<PageAi | null> {
  const [[a], publish, pause, editor] = await Promise.all([
    sql<
      {
        topic_id: string;
        variant_key: string;
        current_revision_id: string | null;
        ai_mode: PageMode | null;
        ai_mode_at: Date | null;
        mode_by_name: string | null;
        held: number;
        collections: Array<AiPublish | null> | null;
      }[]
    >`
    select a.topic_id, a.variant_key, a.current_revision_id, a.ai_mode, a.ai_mode_at, u.name as mode_by_name, jsonb_array_length(a.ai_held)::int as held,
           (select array_agg(distinct c.ai_publish) from revisions r join documents d on d.id = any(r.evidence_document_ids) join collections c on c.id = d.collection_id
            where r.id = a.current_revision_id) as collections
    from articles a left join users u on u.id = a.ai_mode_by where a.id = ${articleId}`,
    aiPublish(),
    currentPause(),
    mayEdit(viewer),
  ]);
  if (!a) return null;
  const control = effectiveMode(a.ai_mode, a.collections ?? [], publish);
  const [[p], [cur], locks] = await Promise.all([
    sql<
      { id: string; created_at: Date; base_revision_id: string | null; required_audiences: string[]; level: number }[]
    >`
    select id, created_at, base_revision_id, required_audiences, level from proposals
    where topic_id = ${a.topic_id} and variant_key = ${a.variant_key} and status = 'pending'`,
    // Sections are listed to editors only: a reader has no use for keys, and a lock's reason is an editor's note.
    editor && a.current_revision_id
      ? sql<{ body: string }[]>`select body from revisions where id = ${a.current_revision_id}`
      : [],
    editor ? locksOf(articleId) : [],
  ]);
  const sections = cur ? lockable(cur.body) : [];
  const keys = new Set(sections.map((x) => x.key));
  return {
    ...control,
    page_mode: a.ai_mode,
    mode_at: a.ai_mode_at?.toISOString() ?? null,
    // Who set the mode is told to those who may change things, as the history tells who edited.
    mode_by_name: viewer.guest ? null : a.mode_by_name,
    pending:
      p && canSee(viewer, p)
        ? {
            id: p.id,
            created_at: p.created_at.toISOString(),
            stale: (p.base_revision_id ?? null) !== a.current_revision_id,
          }
        : null,
    held: a.ai_mode === 'locked' ? a.held : 0,
    paused: pause ? { at: pause.at, reason: pause.reason } : null,
    can_review: editor,
    can_set_mode: viewer.isAdmin,
    sections,
    locks: locks.map((l) => ({
      key: l.key,
      heading: l.heading,
      reason: l.reason,
      by_name: l.locked_by_name,
      at: l.locked_at.toISOString(),
      found: keys.has(l.key),
    })),
  };
}
