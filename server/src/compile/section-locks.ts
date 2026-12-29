/**
 * Sections of a page a person has locked against automatic editing.
 *
 * A page is otherwise rebuilt from its sources whenever they move, and a person who settled the
 * wording of one section would see it rewritten by the next pass. A lock keeps one section's text
 * word for word through every pass the agents make (writing anew, amending, carrying sections
 * over), while the rest of the page goes on being kept current. People's own edits are not held:
 * the lock is on the agents.
 *
 * A section is known by its key, the anchor of its heading (the address `#h-…` a reader can link
 * to): the heading's words, without citations, marks or emphasis. It follows the heading wherever
 * the section moves on the page; a heading with the same words twice on one page cannot be locked.
 *
 * When the writer would have changed a locked section (a source it cites was amended, new sources
 * speak of its subject, the writer dropped it), the section stays as it is and the change is put to
 * a person as a proposal (compile/proposals.ts): with the rest of the page published, against the
 * revision just published, so the proposal holds only the locked sections' change; when nothing
 * else changed, instead of a revision. A locked section whose passages have left the page cannot be
 * kept without changing who may read it: then nothing is published, and the whole draft is proposed.
 *
 * The kept text is restored after the writer's own gates (compile/claims.ts, run in build): it is not
 * gated again for contact details or untrusted figures. That is meant: it is the text a person let
 * stand, word for word, and it was gated (or written by a person) when it first came to the page.
 *
 * Nothing here calls a model.
 */
import { sql } from '../db.ts';
import { normName } from '../util/text.ts';
import { type HumanLine, type HumanRecord, keysOf, type StaleLine } from './human.ts';
import { citedIds, extractLinks, MARK, markIds } from './markup.ts';
import { propose } from './proposals.ts';
import type { RevisionDraft } from './write/publish.ts';

type Reason = Record<string, unknown>;

// ───────────────────────── sections of a text (pure) ─────────────────────────

/** A heading line of a page body: `## …` to `#### …`. */
const HEADING = /^(#{2,4})\s+(.+?)\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)/;

/** The words of a heading as a reader sees them: no citations, marks, link brackets or emphasis. */
export function headingText(raw: string): string {
  return raw
    .replace(MARK, '')
    .replace(/\[@[a-z0-9_]+\]/g, '')
    .replace(/\{\{원문:[a-z0-9_]+\}\}/g, '')
    .replace(/\[\[([^\]|]+?)(?:\|([^\]]+?))?\]\]/g, (_, target: string, display?: string) => (display ?? target).trim())
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(?<![\p{L}\p{N}])\*(?!\s)(.+?)\*/gu, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/~~/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The anchor of a heading, as the page gives it (web/src/util.ts slug): the key a lock is kept under. */
export function sectionKey(text: string): string {
  return (
    'h-' +
    text
      .replace(/\[@[a-z0-9_]+\]/g, '')
      .replace(/[*_`]/g, '')
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-|-$/g, '')
  );
}

export interface Section {
  key: string;
  /** The heading's words. */
  heading: string;
  level: number;
  /** Lines [start, end) of the body: the heading and everything under it, to the next heading of its level or above. */
  start: number;
  end: number;
  /** Another heading of the page has the same key: neither can be locked. */
  repeated: boolean;
}

/** The sections of a body, in order. Headings inside fenced code are text. */
export function sectionsOf(body: string): Section[] {
  const lines = body.split('\n');
  const found: Array<Omit<Section, 'end' | 'repeated'>> = [];
  let fenced = false;
  lines.forEach((line, i) => {
    if (FENCE.test(line)) fenced = !fenced;
    if (fenced) return;
    const m = HEADING.exec(line);
    if (!m) return;
    const heading = headingText(m[2]!);
    const key = sectionKey(heading);
    if (key === 'h-') return;
    found.push({ key, heading, level: m[1]!.length, start: i });
  });
  const count = new Map<string, number>();
  for (const s of found) count.set(s.key, (count.get(s.key) ?? 0) + 1);
  return found.map((s, i) => {
    const next = found.slice(i + 1).find((x) => x.level <= s.level);
    // A section ends where the next one of its level begins; the blank lines before that heading are between sections, not in it.
    let end = next ? next.start : lines.length;
    while (end > s.start + 1 && !lines[end - 1]!.trim()) end--;
    return { ...s, end, repeated: count.get(s.key)! > 1 };
  });
}

/** A locked section as the writer left it: `after` is null when it dropped the section. */
export interface SectionChange {
  key: string;
  heading: string;
  before: string;
  after: string | null;
}

/**
 * Keep the sections under `keys` as `prior` has them, in the text `next`. A section the writer
 * changed gets its earlier text back; one it dropped goes back after the section that came before
 * it (or before the first heading). Returns the text and what the writer would have changed.
 * Keys that are not a section of `prior` (or name a repeated heading) are passed over.
 */
export function keepSections(
  prior: string,
  next: string,
  keys: Set<string>,
): { body: string; changed: SectionChange[] } {
  const was = sectionsOf(prior).filter((s) => keys.has(s.key) && !s.repeated);
  // An outer locked section holds an inner one: the outer is kept whole.
  const outer = was.filter((s) => !was.some((o) => o !== s && o.start < s.start && o.end >= s.end));
  const priorLines = prior.split('\n');
  let lines = next.split('\n');
  const changed: SectionChange[] = [];
  for (const s of outer) {
    const before = priorLines.slice(s.start, s.end);
    const now = sectionsOf(lines.join('\n')).filter((x) => x.key === s.key);
    if (now.length === 1) {
      const n = now[0]!;
      const after = lines.slice(n.start, n.end);
      if (after.join('\n') === before.join('\n')) continue;
      lines = [...lines.slice(0, n.start), ...before, ...lines.slice(n.end)];
      changed.push({ key: s.key, heading: s.heading, before: before.join('\n'), after: after.join('\n') });
      continue;
    }
    // Dropped, or the writer wrote the heading twice: the section goes back where it stood, the writer's copies go.
    const after = now.length ? now.map((n) => lines.slice(n.start, n.end).join('\n')).join('\n\n') : null;
    for (const n of [...now].reverse()) lines = [...lines.slice(0, n.start), ...lines.slice(n.end)];
    const current = sectionsOf(lines.join('\n'));
    // Where it stood: after the nearest section before it (of its level or above) that the text still has,
    // or, under a section that holds it, after that section's own lines; else before the first heading.
    let at: number | undefined;
    for (const x of sectionsOf(prior)
      .filter((x) => x.start < s.start && (x.level <= s.level || x.end >= s.end))
      .reverse()) {
      const c = current.find((k) => k.key === x.key && !k.repeated);
      if (!c) continue;
      at = x.end >= s.end ? (current.find((k) => k.start > c.start && k.start < c.end)?.start ?? c.end) : c.end;
      break;
    }
    at ??= current[0]?.start ?? lines.length;
    const block = [...(at > 0 && lines[at - 1]?.trim() ? [''] : []), ...before, ...(lines[at]?.trim() ? [''] : [])];
    lines = [...lines.slice(0, at), ...block, ...lines.slice(at)];
    changed.push({ key: s.key, heading: s.heading, before: before.join('\n'), after });
  }
  return { body: tidyBlank(lines.join('\n')), changed };
}

/** Put the writer's words back into the locked sections of `body`: the text a person is asked about. */
export function putSections(body: string, changed: SectionChange[]): string {
  let lines = body.split('\n');
  for (const c of changed) {
    const now = sectionsOf(lines.join('\n')).find((s) => s.key === c.key && !s.repeated);
    if (!now) continue;
    lines = [...lines.slice(0, now.start), ...(c.after === null ? [] : c.after.split('\n')), ...lines.slice(now.end)];
  }
  return tidyBlank(lines.join('\n'));
}

const tidyBlank = (text: string) => text.replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '');

// ───────────────────────── the locks ─────────────────────────

export interface SectionLock {
  key: string;
  heading: string;
  reason: string;
  locked_by: string | null;
  locked_by_name: string | null;
  locked_at: Date;
}

export async function locksOf(articleId: string): Promise<SectionLock[]> {
  return sql<
    SectionLock[]
  >`select key, heading, reason, locked_by, locked_by_name, locked_at from section_locks where article_id = ${articleId} order by locked_at`;
}

/** Lock a section of the page's current text. Null when the text has no such section, or has its heading twice. */
export async function lockSection(
  articleId: string,
  key: string,
  reason: string,
  by: { id: string | null; name: string | null },
): Promise<SectionLock | null> {
  const [cur] = await sql<
    { body: string }[]
  >`select r.body from articles a join revisions r on r.id = a.current_revision_id where a.id = ${articleId}`;
  const s = cur ? sectionsOf(cur.body).find((x) => x.key === key) : undefined;
  if (!s || s.repeated) return null;
  const [row] = await sql<SectionLock[]>`
    insert into section_locks (article_id, key, heading, reason, locked_by, locked_by_name)
    values (${articleId}, ${key}, ${s.heading}, ${reason}, ${by.id}, ${by.name})
    on conflict (article_id, key) do update set reason = excluded.reason, heading = excluded.heading, locked_by = excluded.locked_by,
      locked_by_name = excluded.locked_by_name, locked_at = now()
    returning key, heading, reason, locked_by, locked_by_name, locked_at`;
  return row ?? null;
}

export async function unlockSection(articleId: string, key: string): Promise<boolean> {
  const rows = await sql`delete from section_locks where article_id = ${articleId} and key = ${key} returning key`;
  return rows.length > 0;
}

/**
 * A person saved a new text: a locked section whose heading they reworded keeps its lock under the
 * new heading. It is found by its text under the heading, which the person left as it was.
 */
export async function followLocks(articleId: string, before: string, after: string): Promise<void> {
  const locks = await locksOf(articleId);
  if (locks.length === 0) return;
  const now = sectionsOf(after);
  const keys = new Set(now.map((s) => s.key));
  const was = sectionsOf(before);
  const priorLines = before.split('\n');
  const nextLines = after.split('\n');
  const inside = (lines: string[], s: Section) =>
    lines
      .slice(s.start + 1, s.end)
      .join('\n')
      .trim();
  for (const l of locks) {
    if (keys.has(l.key)) continue;
    const old = was.find((s) => s.key === l.key && !s.repeated);
    if (!old) continue;
    const text = inside(priorLines, old);
    const moved = text ? now.filter((s) => !s.repeated && s.level === old.level && inside(nextLines, s) === text) : [];
    if (moved.length !== 1) continue;
    await sql`update section_locks set key = ${moved[0]!.key}, heading = ${moved[0]!.heading}
              where article_id = ${articleId} and key = ${l.key}
                and not exists (select 1 from section_locks x where x.article_id = ${articleId} and x.key = ${moved[0]!.key})`;
  }
}

// ───────────────────────── the writer's side ─────────────────────────

/** What keepLockedSections needs of the page as it stands. */
export interface PriorPage {
  article_id: string;
  revision_id: string | null;
  title: string;
  summary: string | null;
  body: string | null;
  meta: (HumanRecord & { amendments?: Array<{ id: string }> }) | null;
}

export interface LockOutcome {
  /** The writer would have changed a locked section. */
  asks: boolean;
  /** Nothing outside the locked sections changed (or they could not be kept): publish nothing, propose `asked(draft)`. */
  only: boolean;
  /** Why a person is asked: one reason per locked section the writer would have changed (the writer's own reasons go beside them). */
  reasons: Reason[];
  /** The draft with the writer's own words in the locked sections: what a proposal holds. */
  asked(draft: RevisionDraft): RevisionDraft;
  /** After the rest was published: propose the locked sections' change against that revision. Returns the proposal's id. */
  ask(draft: RevisionDraft, revisionId: string): Promise<string | null>;
}

const NONE: LockOutcome = { asks: false, only: false, reasons: [], asked: (d) => d, ask: async () => null };

/**
 * Keep the page's locked sections in the writer's draft (the draft is changed in place): their text
 * as the page has it, and with it what that text needs — the passages it cites, the records of its
 * amendment marks, its links, and the record of lines people wrote in it.
 * `why` is what the writer was answering, given to the person with the request.
 */
export async function keepLockedSections(
  prior: PriorPage | null,
  draft: RevisionDraft,
  why: Reason[] = [],
): Promise<LockOutcome> {
  if (!prior?.article_id || !prior.body) return NONE;
  const locks = await locksOf(prior.article_id);
  if (locks.length === 0) return NONE;
  const written = { body: draft.body, evidenceIds: draft.evidenceIds, documentIds: draft.documentIds };
  const kept = keepSections(prior.body, draft.body, new Set(locks.map((l) => l.key)));
  if (kept.changed.length === 0) return NONE;

  const keptText = kept.changed.map((c) => c.before).join('\n');
  // The passages the kept text cites: each must be of a document the page is written from, or the page's readers would change.
  const cited = citedIds(keptText).filter((id) => !draft.evidenceIds.includes(id));
  const docOf = new Map(
    (cited.length
      ? await sql<{ id: string; document_id: string }[]>`select id, document_id from segments where id = any(${cited})`
      : []
    ).map((s) => [s.id, s.document_id]),
  );
  const blocked = cited.some((id) => !docOf.has(id) || !draft.documentIds.includes(docOf.get(id)!));

  const reasons: Reason[] = kept.changed.map((c) => ({
    type: 'section_locked',
    key: c.key,
    name: locks.find((l) => l.key === c.key)?.heading ?? c.heading,
    dropped: c.after === null,
  }));
  const asked = (d: RevisionDraft): RevisionDraft => ({
    ...d,
    body: putSections(d.body, kept.changed),
    evidenceIds: [...new Set([...written.evidenceIds, ...d.evidenceIds])],
    documentIds: [...new Set([...written.documentIds, ...d.documentIds])],
  });

  if (blocked) {
    // Not kept: the draft stays the writer's, and a person decides on all of it.
    return { asks: true, only: true, reasons, asked: (d) => d, ask: async () => null };
  }

  draft.body = kept.body;
  draft.evidenceIds = [...new Set([...draft.evidenceIds, ...cited])];
  const meta = draft.meta as HumanRecord & { amendments?: Array<{ id: string }> } & Record<string, unknown>;
  // The marks of the kept text point to the amendments recorded with the page.
  const marks = new Set(markIds(keptText));
  const amendments = new Map(
    [...(meta.amendments ?? []), ...(prior.meta?.amendments ?? []).filter((m) => marks.has(m.id))].map((m) => [
      m.id,
      m,
    ]),
  );
  meta.amendments = [...amendments.values()];
  // People's lines in the kept text are still theirs.
  const keys = keysOf(keptText);
  const theirs = (prior.meta?.human?.lines ?? []).filter((l) => keys.has(l.h));
  if (theirs.length) {
    const lines = new Map<string, HumanLine>([...(meta.human?.lines ?? []), ...theirs].map((l) => [l.h, l]));
    meta.human = { ...(meta.human ?? {}), lines: [...lines.values()] };
    const stale = new Map<string, StaleLine>(
      [...(meta.human_stale ?? []), ...(prior.meta?.human_stale ?? []).filter((s) => keys.has(s.h))].map((s) => [
        s.h,
        s,
      ]),
    );
    if (stale.size) meta.human_stale = [...stale.values()];
  }
  // Links the kept text makes, resolved as the page resolves them now.
  const have = new Set(draft.links.map((l) => normName(l.target)));
  const wanted = extractLinks(keptText).filter((l) => !have.has(normName(l.target)));
  if (wanted.length) {
    const known = new Map(
      (
        await sql<
          { target_norm: string; to_topic_id: string | null }[]
        >`select target_norm, to_topic_id from links where from_article_id = ${prior.article_id} and not named`
      ).map((l) => [l.target_norm, l.to_topic_id]),
    );
    for (const l of wanted) draft.links.push({ target: l.target, topicId: known.get(normName(l.target)) ?? null });
  }

  const only =
    draft.body === prior.body && draft.summary.trim() === (prior.summary ?? '').trim() && draft.title === prior.title;
  return {
    asks: true,
    only,
    reasons,
    asked,
    ask: async (d, revisionId) => {
      const agent = (d.meta.agent ?? null) as { id?: string; version?: number } | null;
      const kept = await propose(
        { draft: asked(d), articleId: prior.article_id, baseRevisionId: revisionId, reasons: [...reasons, ...why] },
        {
          author: agent?.id && typeof agent.version === 'number' ? { id: agent.id, version: agent.version } : null,
          important: [],
        },
      );
      return kept.id;
    },
  };
}

/**
 * Keep the locked sections of a page through a change made without a model (compile/detail.ts:
 * the lines leading to other pages). Returns the body to store.
 */
export async function keepLocked(articleId: string, prior: string, next: string): Promise<string> {
  const locks = await locksOf(articleId);
  if (locks.length === 0) return next;
  return keepSections(prior, next, new Set(locks.map((l) => l.key))).body;
}

/** Of a body, the sections a person may lock: those with a heading of their own. */
export const lockable = (body: string) =>
  sectionsOf(body).map((s) => ({ key: s.key, heading: s.heading, level: s.level, lockable: !s.repeated }));
