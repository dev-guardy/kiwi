/**
 * People's say over the AI editors, over HTTP.
 *
 *   GET  /api/proposals/:id                 a proposal beside the page it would replace, why it was written,
 *                                           from which editions, and how its checks went
 *   POST /api/proposals/:id/approve         publish it (compile/approve.ts)
 *   POST /api/proposals/:id/reject          turn it down: { reason }
 *   POST /api/proposals/:id/hold            put it aside with a note: { note }; take it up again: { hold: false }
 *   POST /api/proposals/:id/redo            have it written again for the page as it is now
 *   PUT  /api/articles/:id/ai-mode          { mode: 'auto' | 'review' | 'locked' | null }
 *
 *   GET   /api/admin/ai/settings            publishing, the pause, the patrol's pace, where the agents may look
 *   PATCH /api/admin/ai/settings
 *   GET   /api/admin/ai/work                every page the agents have work on, and why
 *
 * Who may do what:
 *   - approve, reject, redo: whoever may edit pages by hand (settings: edit.by) and may read the
 *     proposal. Publishing a proposal is the same power as saving an edit, and no more.
 *   - a page's mode, and everything under /api/admin/ai: administrators. Locking a page
 *     decides for every editor of it, and the settings decide for the whole wiki.
 * Nobody is shown a proposal, a reason or a source they could not read in the page itself.
 */

import { Hono } from 'hono';
import { canSee, nameShown, type Viewer } from '../auth/acl.ts';
import type { Amendment } from '../compile/amend.ts';
import {
  approveProposal,
  holdProposal,
  isStale,
  loadProposal,
  pageNow,
  type Refusal,
  redoProposal,
  rejectProposal,
  setPageMode,
} from '../compile/approve.ts';
import { type Claim, claimChange, hunksOf } from '../compile/change.ts';
import {
  EXPLORE_KEY,
  exploreCollections,
  PATROL_MINUTES_KEY,
  PATROL_MINUTES_MAX,
  patrolMinutes,
  schedulePatrol,
} from '../compile/patrol.ts';
import { PAGE_MODES, type PageMode, REJECT_CODES, type RejectCode, type Rejection } from '../compile/proposals.ts';
import { withoutUnshown } from '../compile/unshown.ts';
import { config } from '../config.ts';
import { sql } from '../db.ts';
import { FILING_KEY, filing, queueFiling } from '../drive/librarian.ts';
import { TRASH_DAYS_KEY, trashDays } from '../drive/trash.ts';
import { WEEDING_KEY, weeding } from '../drive/weed.ts';
import { pauseState, setPause } from '../pause.ts';
import { reviewFor } from '../review/view.ts';
import {
  AI_APPROVAL_KEY,
  AI_PUBLISH_KEY,
  aiApproval,
  aiPublish,
  getSetting,
  IMPORTANT_PUBLISH_KEY,
  importantPublish,
  mayEdit,
  setSetting,
  UNSETTLED_PUBLISH_KEY,
  unsettledPublish,
} from '../settings.ts';
import { POST_HOURS, SOCIAL_KEYS, socialSettings, VISIT_MINUTES } from '../social/clock.ts';
import { errorMessage, log } from '../util/log.ts';
import { sourceAndPassage } from '../util/text.ts';
import { pageAi, reasonsFor, sourcesFor } from './ai-view.ts';
import { type Ctx, type Env, Refuse, refuse, refused } from './context.ts';
import { unshownIn } from './kept.ts';
import { documentVisible, segmentsByIds, shortTitle, visible } from './views.ts';

const MAX = { reason: 500, pauseReason: 300 };

async function body(c: Ctx): Promise<Record<string, unknown>> {
  const b: unknown = await c.req.json().catch(() => ({}));
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Refuse(400, 'error.badRequest');
  return b as Record<string, unknown>;
}

/** One line of plain text: what a person typed, without line breaks or control characters. */
const oneLine = (v: unknown): string =>
  typeof v === 'string'
    ? v
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    : '';

const REFUSAL: Record<Refusal, [400 | 404 | 409, Parameters<typeof refuse>[2]]> = {
  not_found: [404, 'review.missing'],
  decided: [409, 'review.decided'],
  stale: [409, 'review.stale'],
  locked: [409, 'review.locked'],
  nothing_taken: [400, 'review.nothingTaken'],
  evidence_changed: [409, 'review.evidenceChanged'],
};

/** The most pages listed under each heading of a change's reach; the rest are counted. */
const IMPACT_SHOWN = 8;

/** A page as a list of them shows it. */
type PageRef = { id: string; title: string; short_title: string; kind: string };

/**
 * Where else the change is felt: pages that link to this one, and pages that cite the passages
 * the changed claims rest on (they may say what this page no longer says). Only pages this viewer may read.
 */
async function impactOf(viewer: Viewer, topicId: string, segmentIds: string[]) {
  type Row = { id: string; title: string; kind: string; name: string; required_audiences: string[]; level: number };
  const visible = (rows: Row[]): PageRef[] =>
    rows
      .filter((r) => canSee(viewer, r))
      .map(({ id, title, kind, name }) => ({ id, title, short_title: shortTitle(title, kind, name), kind }));
  const linking = visible(
    await sql<Row[]>`
      select distinct a.id, a.title, t.kind, t.name, a.required_audiences, a.level, a.inlinks
      from links l join articles a on a.id = l.from_article_id join topics t on t.id = a.topic_id
      where l.to_topic_id = ${topicId} and a.status <> 'retired' and a.topic_id <> ${topicId}
      order by a.inlinks desc limit 200`,
  );
  const sharing = segmentIds.length
    ? visible(
        await sql<Row[]>`
          select a.id, a.title, t.kind, t.name, a.required_audiences, a.level
          from articles a join revisions r on r.id = a.current_revision_id join topics t on t.id = a.topic_id
          where r.evidence_segment_ids && ${segmentIds}::text[] and a.topic_id <> ${topicId} and a.status <> 'retired'
          order by a.inlinks desc limit 200`,
      )
    : [];
  return {
    linked_from: { pages: linking.slice(0, IMPACT_SHOWN), total: linking.length },
    shares_evidence: { pages: sharing.slice(0, IMPACT_SHOWN), total: sharing.length },
  };
}

/** A passage a claim cites, as this viewer may know it. */
type Cite =
  | {
      segment_id: string;
      restricted: false;
      label: string;
      document_id: string;
      document_title: string;
      current: boolean;
    }
  | { segment_id: string; restricted: true; label: null; document_id: null; document_title: null; current: boolean };
/** Passages by their ids, and the sources among theirs that this viewer may open. */
async function passagesOf(viewer: Viewer, ids: string[]) {
  const segs = new Map((await segmentsByIds([...new Set(ids)])).map((x) => [x.id, x]));
  const docIds = [...new Set([...segs.values()].map((x) => x.document_id))];
  const docs = docIds.length
    ? await sql<
        { id: string; audience_id: string; level: number }[]
      >`select id, audience_id, level from documents where id = any(${docIds})`
    : [];
  const open = new Set(
    docs.filter((d) => canSee(viewer, { required_audiences: [d.audience_id], level: d.level })).map((d) => d.id),
  );
  return { segs, open };
}

/** What the passages shown whole in these texts are, by their ids: a reviewer reads which passage stands there. */
async function quotedIn(viewer: Viewer, texts: string[]): Promise<Record<string, string>> {
  const ids = texts.flatMap((text) => [...text.matchAll(/\{\{원문:([a-z0-9_]+)\}\}/g)].map((m) => m[1]!));
  if (ids.length === 0) return {};
  const { segs, open } = await passagesOf(viewer, ids);
  return Object.fromEntries(
    [...segs]
      .filter(([, x]) => open.has(x.document_id))
      .map(([id, x]) => [id, sourceAndPassage(x.doc_title, x.label, ' · ')]),
  );
}

/**
 * Claims as the review screen shows them: each with the passages it cites, and whether a person
 * turned the same claim down before. A passage of a source this viewer may not open is counted,
 * not named; the words a person wrote when turning down a proposal this viewer may not read are
 * left out (the reason chosen from the list is kept: it names no source).
 */
async function claimsView(
  viewer: Viewer,
  topicId: string,
  variantKey: string,
  change: { added: Claim[]; removed: Claim[] },
) {
  const { segs, open } = await passagesOf(
    viewer,
    [...change.added, ...change.removed].flatMap((c) => c.cites),
  );
  const earlier = await sql<
    {
      id: string;
      decided_at: Date;
      decided_by_name: string | null;
      decision_note: string;
      rejected: Rejection;
      required_audiences: string[];
      level: number;
    }[]
  >`
    select id, decided_at, decided_by_name, decision_note, stats->'rejected' as rejected, required_audiences, level from proposals
    where topic_id = ${topicId} and variant_key = ${variantKey} and status = 'rejected' and stats ? 'rejected' order by decided_at desc limit 50`;
  const turnedDown = (side: 'added' | 'removed') => {
    const m = new Map<string, (typeof earlier)[number]>();
    for (const r of earlier) for (const c of r.rejected[side] ?? []) if (!m.has(c.key)) m.set(c.key, r);
    return m;
  };
  const view = (side: 'added' | 'removed') => {
    const before = turnedDown(side);
    return change[side].slice(0, 100).map((c) => {
      const r = before.get(c.key);
      return {
        text: c.text,
        cites: c.cites.flatMap((id): Cite[] => {
          const x = segs.get(id);
          if (!x) return [];
          if (!open.has(x.document_id))
            return [
              {
                segment_id: id,
                restricted: true,
                label: null,
                document_id: null,
                document_title: null,
                current: x.current,
              },
            ];
          return [
            {
              segment_id: id,
              ...(x.at !== id ? { at: x.at } : {}),
              restricted: false,
              label: x.label,
              document_id: x.document_id,
              document_title: x.doc_title,
              current: x.current,
            },
          ];
        }),
        rejected_before: r
          ? {
              proposal_id: r.id,
              at: r.decided_at,
              by_name: nameShown(viewer, r.decided_by_name),
              code: r.rejected.code,
              note: canSee(viewer, r) ? r.decision_note : null,
            }
          : null,
      };
    });
  };
  return {
    added: view('added'),
    removed: view('removed'),
    more: Math.max(0, change.added.length - 100) + Math.max(0, change.removed.length - 100),
  };
}
const refusal = (c: Ctx, why: Refusal) => refuse(c, REFUSAL[why][0], REFUSAL[why][1], {}, { why });

/** The proposal, if this viewer may see it: its sources, and the page it is for when there is one. */
async function visibleProposal(viewer: Viewer, id: string) {
  const p = await loadProposal(id);
  if (!p || !canSee(viewer, p)) return undefined;
  if (p.article_id) {
    const [a] = await sql<
      { required_audiences: string[]; level: number }[]
    >`select required_audiences, level from articles where id = ${p.article_id}`;
    if (a && !canSee(viewer, a)) return undefined;
  }
  return p;
}

/** Whoever may decide about proposals: signed in, and allowed to edit pages. */
async function reviewer(c: Ctx): Promise<Viewer | Response> {
  const viewer = c.get('viewer');
  if (viewer.guest || !viewer.userId) return refuse(c, 401, 'edit.signIn');
  if (!(await mayEdit(viewer))) return refuse(c, 403, 'edit.adminsOnly');
  return viewer;
}

const numbers = (s: Record<string, unknown>, k: string): number | null =>
  typeof s[k] === 'number' ? (s[k] as number) : null;

/** What the writer's own checks said about the text, as far as a reviewer needs it. */
function checksOf(stats: Record<string, unknown>, pageStatus: string) {
  const v = stats.verify as
    | { checked?: number; cite?: number; fix?: number; drop?: number; failed?: boolean }
    | undefined;
  const notes = Array.isArray(stats.verify_notes)
    ? (stats.verify_notes as Array<{ verdict: string; why: string; line: string }>)
    : [];
  return {
    // The writer doubted its own draft: many lines removed, or the check could not be completed.
    doubted: pageStatus === 'needs_review',
    verified: v
      ? { checked: v.checked ?? 0, cited: v.cite ?? 0, fixed: v.fix ?? 0, dropped: v.drop ?? 0, failed: !!v.failed }
      : null,
    coverage: numbers(stats, 'coverage'),
    evidence: numbers(stats, 'evidence'),
    dropped: { uncited: numbers(stats, 'dropped_uncited') ?? 0, numbers: numbers(stats, 'dropped_numbers') ?? 0 },
    amended: !!stats.amend,
    notes: notes.slice(0, 12).map((n) => ({ verdict: n.verdict, why: n.why, line: n.line })),
  };
}

export const review = new Hono<Env>();

review.onError((e, c) => {
  if (e instanceof Refuse) return refused(c, e);
  log.error('request failed', { path: c.req.path, error: errorMessage(e) });
  return refuse(c, 500, 'error.failed');
});

review.get('/proposals/:id', async (c) => {
  const viewer = c.get('viewer');
  const p = await visibleProposal(viewer, c.req.param('id'));
  if (!p) return refuse(c, 404, 'review.missing');
  const page = await pageNow(p.topic_id, p.variant_key);
  const [topic] = await sql<{ kind: string; name: string }[]>`select kind, name from topics where id = ${p.topic_id}`;
  const articleId = p.article_id ?? page.articleId;
  // The text it would replace: the page as it is now. A proposal decided long ago is shown against what it was written against.
  const against = p.status === 'pending' ? page.current : p.base_revision_id;
  const [cur] = against
    ? await sql<
        {
          seq: number;
          title: string;
          summary: string;
          body: string;
          author_type: string;
          author_name: string | null;
          created_at: Date;
          required_audiences: string[];
          level: number;
          meta: { amendments?: Amendment[] } | null;
        }[]
      >`
        select seq, title, summary, body, meta, author_type, author_name, created_at, required_audiences, level from revisions where id = ${against}`
    : [];
  const [base] = p.base_revision_id
    ? await sql<{ seq: number }[]>`select seq from revisions where id = ${p.base_revision_id}`
    : [];
  const [approved] = p.revision_id
    ? await sql<
        { seq: number; partial: { taken: number; of: number } | null }[]
      >`select seq, meta->'approved'->'partial' as partial from revisions where id = ${p.revision_id}`
    : [];
  const kind = topic?.kind ?? 'concept';
  // Compared only when the reviewer may read the page it would replace; otherwise only the proposal is shown.
  const shownCurrent = cur && canSee(viewer, cur) ? cur : null;
  const comparable = !against || !!shownCurrent;
  const change = comparable ? claimChange(shownCurrent, p) : null;
  // What cites a source this reviewer is not shown is not in either text (kept.ts). The changes keep their numbers, which
  // are those of the texts as stored; one that is only of such marks is nothing to choose.
  const unshown = await unshownIn(
    [p.summary, p.body, shownCurrent?.summary, shownCurrent?.body],
    [...((p.meta?.amendments as Amendment[] | undefined) ?? []), ...(shownCurrent?.meta?.amendments ?? [])],
  );
  const text = (stored: string) => withoutUnshown(stored, unshown);
  const changedSegments = change ? [...new Set([...change.added, ...change.removed].flatMap((x) => x.cites))] : [];
  return c.json({
    id: p.id,
    status: p.status,
    created_at: p.created_at,
    decided_at: p.decided_at,
    // People are named to those signed in (nameShown).
    decided_by_name: p.decided_by ? nameShown(viewer, p.decided_by_name) : p.decided_by_name,
    decision_note: p.decision_note,
    decision_code: (p.stats.rejected as Rejection | undefined)?.code ?? null,
    hold:
      p.status === 'pending'
        ? ((h) => (h ? { ...h, by_name: nameShown(viewer, h.by_name) } : null))(
            p.stats.hold as { by_name: string | null; at: string; note: string } | undefined,
          )
        : null,
    article_id: articleId,
    kind,
    title: p.title,
    short_title: shortTitle(p.title, kind, topic?.name),
    change_kind: p.change_kind,
    note: p.note,
    author_name: p.author_name,
    model: p.model,
    base_seq: base?.seq ?? null,
    approved_seq: approved?.seq ?? null,
    // Approved in part: how many of the changes were taken.
    approved_partial: approved?.partial ?? null,
    stale: p.status === 'pending' && isStale(p, page.current),
    // An older revision may rest on sources this viewer cannot read; then only the proposal is shown.
    current: shownCurrent
      ? {
          seq: shownCurrent.seq,
          title: shownCurrent.title,
          summary: text(shownCurrent.summary),
          body: text(shownCurrent.body),
          author_type: shownCurrent.author_type,
          author_name: nameShown(viewer, shownCurrent.author_name),
          created_at: shownCurrent.created_at,
        }
      : null,
    proposed: { title: p.title, summary: text(p.summary), body: text(p.body) },
    quoted: await quotedIn(viewer, [p.body, shownCurrent?.body ?? '']),
    // The text cut where it differs, numbered: approving in part names the hunks to take (compile/change.ts). Null when the page it would replace is not this viewer's to read.
    hunks: comparable
      ? hunksOf(shownCurrent, p).map((h) => {
          const [before, after] = [text(h.before), text(h.after)];
          return { ...h, before, after, kind: before === after ? ('same' as const) : h.kind };
        })
      : null,
    claims: change ? await claimsView(viewer, p.topic_id, p.variant_key, change) : null,
    impact: await impactOf(viewer, p.topic_id, changedSegments),
    // Structured reviews of the proposal by other perspectives (review/view.ts).
    review: await reviewFor(viewer, p.id),
    reasons: await reasonsFor(viewer, p.reasons),
    sources: await sourcesFor(viewer, p.sources),
    checks: checksOf(p.stats, p.page_status),
    ai: articleId ? await pageAi(viewer, articleId) : null,
    can_review: !viewer.guest && !!viewer.userId && (await mayEdit(viewer)),
  });
});

review.post('/proposals/:id/approve', async (c) => {
  const who = await reviewer(c);
  if (who instanceof Response) return who;
  const p = await visibleProposal(who, c.req.param('id'));
  if (!p) return refuse(c, 404, 'review.missing');
  // `take`: the numbers of the changed hunks to publish; without it, the whole proposal.
  const raw = (await body(c)).take;
  const take = Array.isArray(raw)
    ? [...new Set(raw.filter((x): x is number => Number.isInteger(x) && x >= 0))].slice(0, 5000)
    : undefined;
  if (raw !== undefined && !take) return refuse(c, 400, 'error.badRequest');
  const done = await approveProposal(p.id, { id: who.userId, name: who.name }, take);
  if (!done.ok) return refusal(c, done.why);
  return c.json({ ok: true, article_id: done.articleId, seq: done.seq, partial: done.partial });
});

review.post('/proposals/:id/reject', async (c) => {
  const who = await reviewer(c);
  if (who instanceof Response) return who;
  const p = await visibleProposal(who, c.req.param('id'));
  if (!p) return refuse(c, 404, 'review.missing');
  const b = await body(c);
  const reason = oneLine(b.reason);
  // One of the usual reasons, words of the reviewer's own, or both; 'other' needs the words.
  const code = (REJECT_CODES as readonly unknown[]).includes(b.code) ? (b.code as RejectCode) : null;
  if (b.code !== undefined && b.code !== null && !code) return refuse(c, 400, 'error.badRequest');
  if (!reason && (!code || code === 'other')) return refuse(c, 400, 'review.reasonNeeded');
  if (reason.length > MAX.reason) return refuse(c, 400, 'edit.tooLong', { label: 'field.reason', max: MAX.reason });
  const done = await rejectProposal(p.id, { id: who.userId, name: who.name }, reason, code);
  if (!done.ok) return refusal(c, done.why);
  return c.json({ ok: true });
});

review.post('/proposals/:id/hold', async (c) => {
  const who = await reviewer(c);
  if (who instanceof Response) return who;
  const p = await visibleProposal(who, c.req.param('id'));
  if (!p) return refuse(c, 404, 'review.missing');
  // { note }: put aside to decide later; { hold: false }: take it up again.
  const b = await body(c);
  const note = oneLine(b.note);
  if (note.length > MAX.reason) return refuse(c, 400, 'edit.tooLong', { label: 'field.reason', max: MAX.reason });
  const done = await holdProposal(p.id, { id: who.userId, name: who.name }, b.hold === false ? null : note);
  if (!done.ok) return refusal(c, done.why);
  return c.json({ ok: true });
});

review.post('/proposals/:id/redo', async (c) => {
  const who = await reviewer(c);
  if (who instanceof Response) return who;
  const p = await visibleProposal(who, c.req.param('id'));
  if (!p) return refuse(c, 404, 'review.missing');
  const done = await redoProposal(p.id);
  if (!done.ok) return refusal(c, done.why);
  return c.json({ ok: true });
});

review.put('/articles/:id/ai-mode', async (c) => {
  const viewer = c.get('viewer');
  if (!viewer.isAdmin) return refuse(c, 403, 'auth.adminsOnly');
  const [a] = await sql<
    { id: string; status: string; required_audiences: string[]; level: number }[]
  >`select id, status, required_audiences, level from articles where id = ${c.req.param('id')}`;
  if (!a || a.status === 'retired' || !canSee(viewer, a)) return refuse(c, 404, 'error.notFound');
  const b = await body(c);
  const mode = b.mode === null ? null : PAGE_MODES.includes(b.mode as PageMode) ? (b.mode as PageMode) : undefined;
  if (mode === undefined) return refuse(c, 400, 'review.badMode');
  const done = await setPageMode(a.id, mode, { id: viewer.userId, name: viewer.name });
  if (!done.ok) return refusal(c, done.why);
  return c.json({ ok: true, released: done.released, ai: await pageAi(viewer, a.id) });
});

// ───────────────────────── administrators ─────────────────────────

export const aiAdmin = new Hono<Env>();

aiAdmin.onError((e, c) => {
  if (e instanceof Refuse) return refused(c, e);
  log.error('request failed', { path: c.req.path, error: errorMessage(e) });
  return refuse(c, 500, 'error.failed');
});

aiAdmin.use('*', async (c, next) => {
  if (!c.get('viewer')?.isAdmin) return refuse(c, 403, 'auth.adminsOnly');
  return next();
});

async function aiSettings(viewer: Viewer) {
  const pause = await pauseState();
  const explore = await exploreCollections();
  const collections = await sql<
    {
      id: string;
      name: string;
      ai_publish: 'auto' | 'review' | null;
      audience_id: string;
      level: number;
      documents: number;
    }[]
  >`
    select c.id, c.name, c.ai_publish, c.audience_id, c.level, (select count(*)::int from documents d where d.collection_id = c.id) as documents
    from collections c where c.kind = 'shared' order by c.created_at`;
  return {
    publish: await aiPublish(),
    // Who may let an important change through, and who may approve what is held (settings.ts).
    important: await importantPublish(),
    approval: await aiApproval(),
    // What becomes of a change the agents could not settle between themselves (review/settle.ts).
    unsettled: await unsettledPublish(),
    // The drive (drive/): who files what arrives, and how long the trash keeps a source.
    filing: await filing(),
    // Whether the agents put in the trash what arrives saying nothing new (drive/weed.ts).
    weeding: await weeding(),
    trash_days: await trashDays(),
    // The blog's and the community's agents (social/clock.ts): whether they take turns, and how often each does.
    social: { ...(await socialSettings()), post_hours: POST_HOURS, visit_minutes: VISIT_MINUTES },
    // The last change to the pause, whichever way it went: who resumed, and when, is worth seeing too.
    pause: pause ? { paused: pause.paused, at: pause.at, by_name: pause.by_name, reason: pause.reason } : null,
    patrol_minutes: await patrolMinutes(),
    patrol_minutes_default: config.patrolMinutes,
    patrol_minutes_max: PATROL_MINUTES_MAX,
    explore,
    // An administrator is not shown a collection they cannot read, here as anywhere.
    collections: collections
      .filter((x) => canSee(viewer, { required_audiences: [x.audience_id], level: x.level }))
      .map((x) => ({ id: x.id, name: x.name, ai_publish: x.ai_publish, documents: x.documents })),
  };
}

aiAdmin.get('/settings', async (c) => c.json(await aiSettings(c.get('viewer'))));

aiAdmin.patch('/settings', async (c) => {
  const viewer = c.get('viewer');
  const b = await body(c);
  if (b.publish !== undefined) {
    if (b.publish !== 'auto' && b.publish !== 'review') throw new Refuse(400, 'error.badRequest');
    await setSetting(AI_PUBLISH_KEY, b.publish, viewer.userId);
    log.info('AI publishing changed', { publish: b.publish, by: viewer.login });
  }
  if (b.important !== undefined) {
    if (b.important !== 'self' && b.important !== 'other' && b.important !== 'person')
      throw new Refuse(400, 'error.badRequest');
    await setSetting(IMPORTANT_PUBLISH_KEY, b.important, viewer.userId);
    log.info('AI publishing of important changes changed', { important: b.important, by: viewer.login });
  }
  if (b.filing !== undefined) {
    if (b.filing !== 'agent' && b.filing !== 'person') throw new Refuse(400, 'error.badRequest');
    await setSetting(FILING_KEY, b.filing, viewer.userId);
    log.info('filing changed', { filing: b.filing, by: viewer.login });
    // Turned back on: what waited meanwhile is filed now.
    if (b.filing === 'agent') await queueFiling();
  }
  if (b.weeding !== undefined) {
    if (b.weeding !== 'trash' && b.weeding !== 'keep') throw new Refuse(400, 'error.badRequest');
    await setSetting(WEEDING_KEY, b.weeding, viewer.userId);
    log.info('weeding changed', { weeding: b.weeding, by: viewer.login });
  }
  if (b.social_on !== undefined) {
    if (typeof b.social_on !== 'boolean') throw new Refuse(400, 'error.badRequest');
    await setSetting(SOCIAL_KEYS.on, b.social_on, viewer.userId);
    log.info('the blog and the community switched', { on: b.social_on, by: viewer.login });
  }
  if (b.post_hours !== undefined) {
    const hours = Number(b.post_hours);
    if (!Number.isInteger(hours) || hours < POST_HOURS.min || hours > POST_HOURS.max)
      throw new Refuse(400, 'error.badRequest');
    await setSetting(SOCIAL_KEYS.postHours, hours, viewer.userId);
    log.info('hours between posts changed', { hours, by: viewer.login });
  }
  if (b.visit_minutes !== undefined) {
    const minutes = Number(b.visit_minutes);
    if (!Number.isInteger(minutes) || minutes < VISIT_MINUTES.min || minutes > VISIT_MINUTES.max)
      throw new Refuse(400, 'error.badRequest');
    await setSetting(SOCIAL_KEYS.visitMinutes, minutes, viewer.userId);
    log.info('minutes between visits changed', { minutes, by: viewer.login });
  }
  if (b.trash_days !== undefined) {
    const days = Number(b.trash_days);
    if (!Number.isInteger(days) || days < 1 || days > 365) throw new Refuse(400, 'error.badRequest');
    await setSetting(TRASH_DAYS_KEY, days, viewer.userId);
    log.info('trash days changed', { days, by: viewer.login });
  }
  if (b.unsettled !== undefined) {
    if (b.unsettled !== 'publish' && b.unsettled !== 'person') throw new Refuse(400, 'error.badRequest');
    await setSetting(UNSETTLED_PUBLISH_KEY, b.unsettled, viewer.userId);
    log.info('AI publishing of unsettled changes changed', { unsettled: b.unsettled, by: viewer.login });
  }
  if (b.approval !== undefined) {
    if (b.approval !== 'people' && b.approval !== 'other_perspective') throw new Refuse(400, 'error.badRequest');
    await setSetting(AI_APPROVAL_KEY, b.approval, viewer.userId);
    log.info('AI approval policy changed', { approval: b.approval, by: viewer.login });
  }
  if (b.pause !== undefined) {
    const raw = (b.pause ?? {}) as { paused?: unknown; reason?: unknown };
    if (typeof raw.paused !== 'boolean') throw new Refuse(400, 'error.badRequest');
    const reason = oneLine(raw.reason);
    if (raw.paused && !reason) throw new Refuse(400, 'review.pauseReason');
    if (reason.length > MAX.pauseReason)
      throw new Refuse(400, 'edit.tooLong', { label: 'field.reason', max: MAX.pauseReason });
    await setPause(raw.paused, { id: viewer.userId, name: viewer.name }, reason);
    // Everyone watching the agents is told now, not at the next change of theirs.
    await sql`select pg_notify('agents', 'pause')`;
    log.info(raw.paused ? 'AI editors paused' : 'AI editors resumed', { by: viewer.login });
  }
  if (b.patrol_minutes !== undefined) {
    // null: back to the configured number.
    const n = b.patrol_minutes === null ? null : Number(b.patrol_minutes);
    if (n !== null && (!Number.isInteger(n) || n < 0 || n > PATROL_MINUTES_MAX))
      throw new Refuse(400, 'error.badRequest');
    await setSetting(PATROL_MINUTES_KEY, n, viewer.userId);
    if ((await patrolMinutes()) === 0) await sql`delete from tasks where kind = 'patrol' and status = 'queued'`;
    // Brings a round queued for later forward to the new time, or queues one if there was none.
    else await schedulePatrol();
    log.info('patrol pace changed', { minutes: n, by: viewer.login });
  }
  if (b.explore !== undefined) {
    const list =
      b.explore === null
        ? null
        : Array.isArray(b.explore)
          ? [...new Set(b.explore.filter((x): x is string => typeof x === 'string'))].slice(0, 500)
          : undefined;
    if (list === undefined) throw new Refuse(400, 'error.badRequest');
    // Collections this administrator cannot read stay as they were: they are not theirs to see, nor to take out.
    const hidden = (await getSetting<unknown>(EXPLORE_KEY, null)) && list ? await hiddenExplored(viewer) : [];
    await setSetting(EXPLORE_KEY, list ? [...new Set([...list, ...hidden])] : null, viewer.userId);
    log.info('AI exploring changed', { collections: list?.length ?? 'all', by: viewer.login });
  }
  if (b.collection !== undefined) {
    const raw = (b.collection ?? {}) as { id?: unknown; ai_publish?: unknown };
    const value =
      raw.ai_publish === null
        ? null
        : raw.ai_publish === 'auto' || raw.ai_publish === 'review'
          ? raw.ai_publish
          : undefined;
    if (typeof raw.id !== 'string' || value === undefined) throw new Refuse(400, 'error.badRequest');
    const [col] = await sql<
      { audience_id: string; level: number }[]
    >`select audience_id, level from collections where id = ${raw.id}`;
    if (!col || !canSee(viewer, { required_audiences: [col.audience_id], level: col.level }))
      throw new Refuse(404, 'error.notFound');
    await sql`update collections set ai_publish = ${value} where id = ${raw.id}`;
    log.info('collection AI publishing changed', { collection: raw.id, ai_publish: value, by: viewer.login });
  }
  return c.json(await aiSettings(viewer));
});

/** Collections in the explore list this administrator cannot read. */
async function hiddenExplored(viewer: Viewer): Promise<string[]> {
  const ids = (await exploreCollections()) ?? [];
  if (ids.length === 0) return [];
  const rows = await sql<
    { id: string; audience_id: string; level: number }[]
  >`select id, audience_id, level from collections where id = any(${ids})`;
  return rows.filter((x) => !canSee(viewer, { required_audiences: [x.audience_id], level: x.level })).map((x) => x.id);
}

/** What the list can show: everything, or one state. */
const WORK_SHOWS = ['all', 'proposed', 'running', 'queued', 'locked', 'rejected'] as const;
type WorkShow = (typeof WORK_SHOWS)[number];
const WORK_PER_PAGE = 40;

type WorkState = Exclude<WorkShow, 'all'>;
interface WorkRow {
  state: WorkState;
  topic_id: string;
  variant_key: string | null;
  article_id: string | null;
  title: string;
  kind: string;
  topic_name: string;
  required_audiences: string[] | null;
  level: number | null;
  reasons: Array<Record<string, unknown>>;
  at: Date;
  proposal_id: string | null;
  stale: boolean | null;
  note: string | null;
  change_kind: string | null;
  decided_by_name: string | null;
  decision_note: string | null;
  held: number | null;
  agent_name: string | null;
  ordered: boolean;
  patrol: string | null;
  forced: boolean;
  stats: Record<string, unknown> | null;
  page_status: string | null;
  task_id: string | null;
  priority: number | null;
  attempts: number | null;
  max_attempts: number | null;
  page_locked: boolean | null;
}

/** The states of the list, in the order of urgency: what waits for a person first. */
const WORK_STATES: readonly WorkState[] = ['proposed', 'running', 'queued', 'locked', 'rejected'];

/**
 * A page that does not exist yet, as SQL on the topic `t`: readable by those who may read every
 * source it is written from (its evidence, and the source it is a page of). None: nobody.
 */
const unbornReadable = (viewer: Viewer) => sql`coalesce((
  select bool_and(${documentVisible(viewer)})
  from (select te.document_id from topic_evidence te where te.topic_id = t.id union select t.document_id) x join documents d on d.id = x.document_id), false)`;

/**
 * Everything the agents have to do with pages: proposals waiting, pages being written and queued,
 * pages locked, proposals turned down in the last month. One row per page and state, for the pages
 * this viewer may read: to an administrator, work on a page they may not read does not exist.
 */
function workQuery(state: WorkState, viewer: Viewer) {
  if (state === 'proposed' || state === 'rejected')
    return sql`
      select ${state}::text as state, x.topic_id, x.variant_key, a.id as article_id, x.title, t.kind, t.name as topic_name, x.required_audiences, x.level,
             x.reasons, ${state === 'proposed' ? sql`x.created_at` : sql`x.decided_at`} as at, x.id as proposal_id,
             (x.base_revision_id is distinct from a.current_revision_id) as stale, x.note, x.change_kind, x.decided_by_name, x.decision_note,
             null::int as held, x.author_name as agent_name, false as ordered, null::text as patrol, false as forced, x.stats, x.page_status,
             null::text as task_id, null::int as priority, null::int as attempts, null::int as max_attempts, null::boolean as page_locked
      from proposals x join topics t on t.id = x.topic_id
      left join articles a on a.topic_id = x.topic_id and a.variant_key = x.variant_key
      where ${state === 'proposed' ? sql`x.status = 'pending'` : sql`x.status = 'rejected' and x.decided_at > now() - interval '30 days'`} and ${visible(viewer, 'x')}`;
  if (state === 'locked')
    return sql`
      select 'locked'::text as state, a.topic_id, a.variant_key, a.id as article_id, a.title, t.kind, t.name as topic_name, a.required_audiences, a.level,
             a.ai_held as reasons, coalesce(a.ai_mode_at, a.updated_at) as at, null::text as proposal_id, null::boolean as stale, null::text as note, null::text as change_kind,
             u.name as decided_by_name, null::text as decision_note, jsonb_array_length(a.ai_held)::int as held, null::text as agent_name, false as ordered, null::text as patrol, false as forced,
             null::jsonb as stats, null::text as page_status,
             null::text as task_id, null::int as priority, null::int as attempts, null::int as max_attempts, (a.ai_mode = 'locked') as page_locked
      from articles a join topics t on t.id = a.topic_id left join users u on u.id = a.ai_mode_by
      -- A page locked whole, or with sections locked (compile/section-locks.ts).
      where (a.ai_mode = 'locked' or exists (select 1 from section_locks sl where sl.article_id = a.id)) and a.status <> 'retired' and ${visible(viewer, 'a')}`;
  // A topic being written or waiting to be: one row for each of its pages, or one for the page it will become.
  return sql`
    select ${state}::text as state, t.id as topic_id, a.variant_key, a.id as article_id, coalesce(a.title, t.name) as title, t.kind, t.name as topic_name, a.required_audiences, a.level,
           t.dirty_reasons as reasons, ${state === 'running' ? sql`coalesce(k.locked_at, k.created_at)` : sql`k.created_at`} as at, null::text as proposal_id, null::boolean as stale,
           null::text as note, null::text as change_kind, null::text as decided_by_name, null::text as decision_note, null::int as held,
           (select g.name from agents g where g.task_id = k.id and g.state <> 'idle' limit 1) as agent_name,
           (k.ordered_by is not null) as ordered, k.payload->>'patrol' as patrol, coalesce((k.payload->>'force')::boolean, false) as forced,
           null::jsonb as stats, null::text as page_status,
           k.id::text as task_id, k.priority, k.attempts, k.max_attempts, null::boolean as page_locked
    from tasks k join topics t on t.id = k.key
    left join articles a on a.topic_id = t.id and a.status <> 'retired'
    where k.kind = 'write' and k.status = ${state === 'running' ? 'running' : 'queued'}
      and (case when a.id is not null then ${visible(viewer, 'a')} else ${unbornReadable(viewer)} end)`;
}

aiAdmin.get('/work', async (c) => {
  const viewer = c.get('viewer');
  const show = (WORK_SHOWS as readonly string[]).includes(c.req.query('show') ?? '')
    ? (c.req.query('show') as WorkShow)
    : 'all';
  const page = Math.max(1, Math.floor(Number(c.req.query('page')) || 1));
  const states: WorkState[] = show === 'all' ? [...WORK_STATES] : [show];
  const union = (of: readonly WorkState[]) => {
    const parts = of.map((s) => workQuery(s, viewer));
    return parts.slice(1).reduce((q, p) => sql`${q} union all ${p}`, parts[0]!);
  };
  // How many of each, for the filter, of the work listed: proposals, tasks and locked pages, each once
  // however many of its pages are listed. Work on pages this administrator may not read is not counted.
  const counted = await sql<{ state: WorkState; n: number }[]>`
    select w.state, count(distinct coalesce(w.proposal_id, w.task_id, w.article_id))::int as n from (${union(WORK_STATES)}) w group by w.state`;
  const counts = Object.fromEntries(WORK_STATES.map((s) => [s, counted.find((c) => c.state === s)?.n ?? 0])) as Record<
    WorkState,
    number
  >;
  const rows = await sql<WorkRow[]>`
    select * from (${union(states)}) w
    order by array_position(${[...WORK_STATES]}::text[], w.state), w.at desc, w.topic_id
    limit ${WORK_PER_PAGE + 1} offset ${(page - 1) * WORK_PER_PAGE}`;
  // A page that does not exist yet is known to those who may read every document it is written from.
  const unborn = [...new Set(rows.filter((r) => !r.required_audiences).map((r) => r.topic_id))];
  const docGuards = new Map<string, Array<{ required_audiences: string[]; level: number }>>();
  if (unborn.length) {
    const docs = await sql<{ topic_id: string; audience_id: string; level: number }[]>`
      select distinct x.topic_id, d.audience_id, d.level
      from (select te.topic_id, te.document_id from topic_evidence te where te.topic_id = any(${unborn})
            union select t.id, t.document_id from topics t where t.id = any(${unborn}) and t.document_id is not null) x
      join documents d on d.id = x.document_id`;
    for (const d of docs)
      docGuards.set(d.topic_id, [
        ...(docGuards.get(d.topic_id) ?? []),
        { required_audiences: [d.audience_id], level: d.level },
      ]);
  }
  // The sections locked on the pages listed as locked: which, why, by whom.
  const lockedIds = rows.filter((r) => r.state === 'locked' && r.article_id).map((r) => r.article_id!);
  const sectionLocks = new Map<
    string,
    Array<{ key: string; heading: string; reason: string; by_name: string | null; at: Date }>
  >();
  if (lockedIds.length)
    for (const l of await sql<
      { article_id: string; key: string; heading: string; reason: string; by_name: string | null; at: Date }[]
    >`
      select article_id, key, heading, reason, locked_by_name as by_name, locked_at as at from section_locks where article_id = any(${lockedIds}) order by locked_at`)
      sectionLocks.set(l.article_id, [
        ...(sectionLocks.get(l.article_id) ?? []),
        { key: l.key, heading: l.heading, reason: l.reason, by_name: l.by_name, at: l.at },
      ]);
  const items = await Promise.all(
    rows.slice(0, WORK_PER_PAGE).map(async (r) => {
      const guards = r.required_audiences
        ? [{ required_audiences: r.required_audiences, level: r.level ?? 0 }]
        : (docGuards.get(r.topic_id) ?? []);
      const open = guards.length > 0 && guards.every((g) => canSee(viewer, g));
      const reasons = open ? await reasonsFor(viewer, r.reasons ?? []) : { items: [], more: 0 };
      return {
        state: r.state,
        key: `${r.state}:${r.proposal_id ?? `${r.topic_id}:${r.variant_key ?? ''}`}`,
        restricted: !open,
        article_id: open ? r.article_id : null,
        title: open ? r.title : null,
        short_title: open ? shortTitle(r.title, r.kind, r.topic_name) : null,
        kind: r.kind,
        at: r.at,
        reasons: reasons.items,
        more_reasons: reasons.more,
        ordered: r.ordered,
        patrol: r.patrol,
        forced: r.forced,
        agent_name: r.agent_name,
        proposal:
          r.proposal_id && open
            ? {
                id: r.proposal_id,
                stale: r.state === 'proposed' && !!r.stale,
                change_kind: r.change_kind,
                note: r.note,
                checks: checksOf(r.stats ?? {}, r.page_status ?? 'published'),
              }
            : null,
        decided_by_name: open ? r.decided_by_name : null,
        decision_note: open ? r.decision_note : null,
        decision_code: open ? ((r.stats?.rejected as Rejection | undefined)?.code ?? null) : null,
        hold:
          open && r.state === 'proposed'
            ? ((r.stats?.hold as { by_name: string | null; at: string; note: string } | undefined) ?? null)
            : null,
        held: r.held,
        // A page whose whole text is locked, and the sections locked on it (whole or not).
        page_locked: r.state === 'locked' && r.page_locked === true,
        sections: open && r.state === 'locked' && r.article_id ? (sectionLocks.get(r.article_id) ?? []) : [],
        // The task behind a row being written or waiting: its id, its place in the queue (lower goes first), its tries.
        task: r.task_id
          ? { id: r.task_id, priority: r.priority, attempts: r.attempts, max_attempts: r.max_attempts }
          : null,
      };
    }),
  );
  const pause = await pauseState();
  return c.json({
    show,
    page,
    more: rows.length > WORK_PER_PAGE,
    counts,
    paused: pause?.paused ? { at: pause.at, by_name: pause.by_name, reason: pause.reason } : null,
    publish: await aiPublish(),
    items,
  });
});
