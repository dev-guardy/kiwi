/**
 * The AI editors' discovery as administrators see it: the rounds they looked in, what they
 * decided about each candidate and why, the merges waiting for a person, and the knobs of
 * discovery (compile/discover.ts, compile/editorial.ts, compile/discovery-params.ts).
 *
 * What a decision is about is shown only as far as this administrator may read it. A source
 * they may not open is counted, not named; a page they may not open is said to exist, not
 * titled; and the editors' title, subject and reasons, which may repeat what a source says, are
 * shown only when every source of the decision may be read. The words people searched for are
 * never shown: a decision raised by searches says how many searches and people, nothing more.
 */
import { Hono } from 'hono';
import { canSee, fullest, type Viewer } from '../auth/acl.ts';
import { cleanParams, DEFAULT_PARAMS, DISCOVERY_KEY, discoveryParams } from '../compile/discovery-params.ts';
import { decideMerge } from '../compile/editorial.ts';
import { decideFold } from '../compile/fold.ts';
import { sql } from '../db.ts';
import type { Key, Translate } from '../i18n/index.ts';
import { setSetting } from '../settings.ts';
import { enqueueWrite } from '../tasks/schedule.ts';
import { errorMessage, log } from '../util/log.ts';
import { type Env, Refuse, refuse, refused } from './context.ts';
import { plainReason } from './decision-text.ts';
import { shortTitles } from './views.ts';

export const editorialAdmin = new Hono<Env>();

editorialAdmin.onError((e, c) => {
  if (e instanceof Refuse) return refused(c, e);
  log.error('request failed', { path: c.req.path, error: errorMessage(e) });
  return refuse(c, 500, 'error.failed');
});

editorialAdmin.use('*', async (c, next) => {
  if (!c.get('viewer')?.isAdmin) return refuse(c, 403, 'auth.adminsOnly');
  return next();
});

const SHOWS = ['all', 'proposed', 'applied', 'held', 'refused'] as const;
type Show = (typeof SHOWS)[number];
const PER_PAGE = 30;
const ROUNDS_SHOWN = 5;

interface DecisionRow {
  id: string;
  round_id: string | null;
  created_at: Date;
  raised: Array<Record<string, unknown>>;
  params: { assertiveness?: number; minSources?: number };
  documents: string[];
  pages: string[];
  action: string;
  page_kind: string | null;
  title: string | null;
  subject: string;
  reason: string;
  answers: { proposed?: string; confidence?: number; converted?: boolean; why?: string };
  targets: string[];
  /** The documents a new or extended page was written from; empty when nothing was written. */
  chosen_documents: string[];
  independent_sources: number;
  status: string;
  refusal: string | null;
  topic_id: string | null;
  decided_name: string | null;
  decided_at: Date | null;
}

/** The fullest page of each topic this viewer may open (article id and title). */
async function openPages(viewer: Viewer, topicIds: string[]): Promise<Map<string, { id: string; title: string }>> {
  if (topicIds.length === 0) return new Map();
  const rows = await sql<
    { topic_id: string; id: string; title: string; required_audiences: string[]; level: number }[]
  >`
    select distinct on (x.topic_id) x.topic_id, x.id, x.title, x.required_audiences, x.level
    from articles x where x.topic_id = any(${topicIds}) and x.status <> 'retired' and x.current_revision_id is not null and ${fullest(viewer, 'x')}
    order by x.topic_id, cardinality(x.required_audiences) desc, x.level desc`;
  return new Map(rows.filter((r) => canSee(viewer, r)).map((r) => [r.topic_id, { id: r.id, title: r.title }]));
}

/** Topics that exist (whatever their state), to tell a page not written yet from one removed. */
async function existingTopics(topicIds: string[]): Promise<Set<string>> {
  if (topicIds.length === 0) return new Set();
  return new Set((await sql<{ id: string }[]>`select id from topics where id = any(${topicIds})`).map((r) => r.id));
}

/** One decision as this administrator may read it, with its reasons in their language. */
function present(
  t: Translate,
  d: DecisionRow,
  sources: Map<string, { title: string; open: boolean }>,
  pages: Map<string, { id: string; title: string }>,
  topics: Set<string>,
  linksIn: Map<string, number> = new Map(),
) {
  const open = d.documents.every((id) => sources.get(id)?.open);
  const sourceName = (id: string) => {
    const s = sources.get(id);
    return !s ? t('editorial.removed') : s.open ? s.title : t('editorial.restrictedSource');
  };
  const pageName = (id: string) =>
    pages.get(id)?.title ??
    (!topics.has(id)
      ? t('editorial.removed')
      : id === d.topic_id && open && d.title
        ? d.title
        : t('editorial.restrictedPage'));
  const pageRef = (id: string, i = -1) => {
    const p = pages.get(id);
    if (p) return { article_id: p.id, title: p.title, restricted: false };
    // A page folded into its overview is withdrawn, not hidden: named by the title it had, to whoever may open its source.
    if (d.action === 'fold' && i === 0 && d.status === 'accepted' && open && d.title)
      return { article_id: null, title: d.title, restricted: false };
    return { article_id: null, title: null, restricted: topics.has(id) && !(id === d.topic_id && open) };
  };

  const why = [
    ...new Set(
      d.raised.map((r) => {
        const start = String(r.start);
        const key = `editorial.start.${start}`;
        if (!t.has(key)) return start;
        if (start === 'search_gap')
          return t(key, { searches: Number(r.searches) || 0, searchers: Number(r.searchers) || 0 });
        const what =
          typeof r.document_id === 'string'
            ? sourceName(r.document_id)
            : typeof r.topic_id === 'string'
              ? pageName(r.topic_id)
              : '';
        return t(key, { what });
      }),
    ),
  ];

  const needed = Math.max(2, d.params.minSources ?? DEFAULT_PARAMS.minSources);
  const percent = (x: number) => new Intl.NumberFormat(t.locale, { maximumFractionDigits: 2 }).format(x);
  const [from = '', into = ''] = d.targets;
  let outcome: string;
  if (d.status === 'applied') {
    const key =
      d.action === 'extend' && d.answers.converted ? 'editorial.done.converted' : `editorial.done.${d.action}`;
    outcome = t.has(key) ? t(key, { n: d.independent_sources }) : t('editorial.refusal.unknown');
  } else if (d.action === 'merge' && ['proposed', 'accepted', 'dismissed'].includes(d.status)) {
    outcome = t(`editorial.${d.status}` as Key, {
      from: pageName(from),
      into: pageName(into),
      name: d.decided_name ?? '',
    });
  } else if (d.action === 'fold' && ['proposed', 'accepted', 'dismissed'].includes(d.status)) {
    // A folded page is withdrawn: named by the title it had, to whoever may open its source.
    const folded = pages.get(from)?.title ?? (open && d.title ? d.title : pageName(from));
    const rule = `editorial.fold.why.${d.answers.why ?? ''}`;
    outcome = t(`editorial.fold.${d.status}` as Key, {
      from: folded,
      into: pageName(into),
      reason: t.has(rule) ? t(rule as Key) : '',
      name: d.decided_name ?? '',
    });
  } else if (d.refusal === 'below_assertiveness') {
    outcome = t('editorial.refusal.below_assertiveness', {
      confidence: percent(d.answers.confidence ?? 0),
      needed: percent(d.params.assertiveness ?? DEFAULT_PARAMS.assertiveness),
    });
  } else if (d.refusal) {
    const key = `editorial.refusal.${d.refusal}`;
    outcome = t.has(key) ? t(key, { n: d.independent_sources, needed }) : t('editorial.refusal.unknown');
  } else outcome = t('editorial.held');

  // The model wrote its reason in the numbers it was shown (D1, S3, P2): said again in names, with one sentence on why.
  const words =
    open && d.reason
      ? plainReason(d.reason, {
          document: (n) => (d.documents[n - 1] ? sourceName(d.documents[n - 1]!) : null),
          page: (n) => (d.pages[n - 1] ? pageName(d.pages[n - 1]!) : null),
        })
      : null;
  // The sources a page was written from when it was; the ones looked at when nothing was.
  const listed = d.chosen_documents?.length ? d.chosen_documents : d.documents;
  const shownSources = listed
    .filter((id) => sources.get(id)?.open)
    .map((id) => ({ id, title: sources.get(id)!.title }));
  // Where the decision started, for a decision that names no page of its own (a hold): a source or a page this viewer may open.
  const start = d.raised.find((r) =>
    typeof r.document_id === 'string'
      ? !!sources.get(r.document_id)?.open
      : typeof r.topic_id === 'string' && pages.has(r.topic_id),
  );
  const startPage = typeof start?.topic_id === 'string' ? pages.get(start.topic_id) : undefined;
  const origin =
    !open || !start
      ? null
      : typeof start.document_id === 'string'
        ? { source: { id: start.document_id, title: sources.get(start.document_id)!.title } }
        : startPage
          ? { page: { article_id: startPage.id, title: startPage.title } }
          : null;
  return {
    id: d.id,
    at: d.created_at,
    round_id: d.round_id,
    action: d.action,
    proposed_action: d.answers.proposed ?? d.action,
    status: d.status,
    refusal: d.refusal,
    page_kind: d.page_kind,
    restricted: !open,
    title: open ? d.title : null,
    subject: open ? d.subject : null,
    reason: words ? words.full : null,
    brief: words?.brief || null,
    confidence: d.answers.confidence ?? null,
    why,
    outcome,
    independent_sources: d.independent_sources,
    sources: shownSources,
    restricted_sources: listed.length - shownSources.length,
    origin,
    pages: d.pages.map(pageRef),
    targets: d.targets.map(pageRef),
    page: d.topic_id ? pageRef(d.topic_id) : null,
    decided_by_name: d.decided_name,
    decided_at: d.decided_at,
    // For a fold: how many pages link to the page folded in; they will lead to the overview.
    ...(d.action === 'fold' ? { links_in: linksIn.get(from) ?? 0 } : {}),
  };
}

/** For each topic, how many pages that are not withdrawn link to it. */
async function pagesLinkingTo(topicIds: string[]): Promise<Map<string, number>> {
  if (topicIds.length === 0) return new Map();
  const rows = await sql<{ topic_id: string; n: number }[]>`
    select l.to_topic_id as topic_id, count(distinct a.id)::int as n from links l join articles a on a.id = l.from_article_id
    where l.to_topic_id = any(${topicIds}) and a.status <> 'retired' group by 1`;
  return new Map(rows.map((r) => [r.topic_id, r.n]));
}

editorialAdmin.get('/', async (c) => {
  const viewer = c.get('viewer');
  const t = c.get('t');
  const show: Show = (SHOWS as readonly string[]).includes(c.req.query('show') ?? '')
    ? (c.req.query('show') as Show)
    : 'all';
  const page = Math.max(1, Math.floor(Number(c.req.query('page')) || 1));
  const rows = await sql<DecisionRow[]>`
    select e.id, e.round_id, e.created_at, e.raised, e.params, e.documents, e.pages, e.action, e.page_kind, e.title, e.subject, e.reason, e.answers,
           e.targets, e.chosen_documents, e.independent_sources, e.status, e.refusal, e.topic_id, u.name as decided_name, e.decided_at
    from editorial_decisions e left join users u on u.id = e.decided_by
    where ${show === 'all' ? sql`true` : show === 'refused' ? sql`e.status in ('refused', 'dismissed')` : show === 'applied' ? sql`e.status in ('applied', 'accepted')` : sql`e.status = ${show}`}
      -- Folds waiting are listed by source (GET /folds), not one by one here.
      and not (e.action = 'fold' and e.status = 'proposed')
    order by (e.status = 'proposed') desc, e.created_at desc, e.id
    limit ${PER_PAGE + 1} offset ${(page - 1) * PER_PAGE}`;
  const shown = rows.slice(0, PER_PAGE);

  const docIds = [
    ...new Set(
      shown.flatMap((d) => [
        ...d.documents,
        ...d.raised.map((r) => r.document_id).filter((x): x is string => typeof x === 'string'),
      ]),
    ),
  ];
  const docs = docIds.length
    ? await sql<
        { id: string; title: string; audience_id: string; level: number }[]
      >`select id, title, audience_id, level from documents where id = any(${docIds})`
    : [];
  const sources = new Map(
    docs.map((d) => [
      d.id,
      { title: d.title, open: canSee(viewer, { required_audiences: [d.audience_id], level: d.level }) },
    ]),
  );
  const topicIds = [
    ...new Set(
      shown.flatMap((d) => [
        ...d.pages,
        ...d.targets,
        ...(d.topic_id ? [d.topic_id] : []),
        ...d.raised.map((r) => r.topic_id).filter((x): x is string => typeof x === 'string'),
      ]),
    ),
  ];
  const pages = await openPages(viewer, topicIds);
  const topics = await existingTopics(topicIds);
  const linksIn = await pagesLinkingTo(
    shown.filter((d) => d.action === 'fold' && d.targets[0]).map((d) => d.targets[0]!),
  );

  const [counts] = await sql<Record<string, number>[]>`
    select count(*) filter (where status = 'proposed')::int as proposed,
           count(*) filter (where status = 'proposed' and action = 'fold')::int as folds,
           count(*) filter (where status in ('applied', 'accepted'))::int as applied,
           count(*) filter (where status = 'held')::int as held,
           count(*) filter (where status in ('refused', 'dismissed'))::int as refused
    from editorial_decisions`;
  const rounds = await sql`
    select r.id, r.started_at, r.ended_at, r.seed, r.looked, r.candidates, r.asked, r.outcome,
           coalesce((select sum(l.cost_usd)::float8 from llm_calls l where l.task_id = r.task_id), 0) as cost_usd
    from discovery_rounds r order by r.started_at desc limit ${ROUNDS_SHOWN}`;

  return c.json({
    show,
    page,
    more: rows.length > PER_PAGE,
    counts,
    params: await discoveryParams(),
    defaults: DEFAULT_PARAMS,
    rounds,
    items: shown.map((d) => present(t, d, sources, pages, topics, linksIn)),
  });
});

/** The knobs of discovery for the whole wiki. Values out of range are brought into it; unknown keys are ignored. */
editorialAdmin.patch('/params', async (c) => {
  const b: unknown = await c.req.json().catch(() => null);
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Refuse(400, 'error.badRequest');
  const params = cleanParams(b, await discoveryParams());
  await setSetting(DISCOVERY_KEY, params, c.get('viewer').userId);
  return c.json({ params });
});

/**
 * An administrator's answer to a proposed fold (compile/fold.ts): { accept: true } folds the
 * section page into its document's overview, { accept: false } dismisses it.
 */
editorialAdmin.post('/:id/fold', async (c) => {
  const b = (await c.req.json().catch(() => null)) as { accept?: unknown } | null;
  if (!b || typeof b.accept !== 'boolean') throw new Refuse(400, 'error.badRequest');
  // Folded by someone who can read both pages; to anyone else the proposal is not there.
  const [d] = await sql<
    { targets: string[] }[]
  >`select targets from editorial_decisions where id = ${c.req.param('id')} and action = 'fold'`;
  if (!d || (await openPages(c.get('viewer'), d.targets)).size !== new Set(d.targets).size)
    return refuse(c, 404, 'editorial.missing');
  const answer = await decideFold(c.req.param('id'), b.accept, c.get('viewer').userId);
  if (answer === 'missing') return refuse(c, 404, 'editorial.missing');
  if (answer === 'decided') return refuse(c, 409, 'editorial.decided');
  return c.json({ status: answer === 'gone' ? 'refused' : answer });
});

/**
 * The folds waiting, by source: for each, the section pages its overview would take in, so that a
 * source's pages can be answered together. Only proposals this administrator could answer one by
 * one (both pages open to them); the others are counted.
 */
editorialAdmin.get('/folds', async (c) => {
  const viewer = c.get('viewer');
  const t = c.get('t');
  const rows = await sql<
    { id: string; documents: string[]; targets: string[]; reason: string; answers: { why?: string } }[]
  >`
    select id, documents, targets, reason, answers from editorial_decisions where action = 'fold' and status = 'proposed' order by created_at, id`;
  const pages = await openPages(viewer, [...new Set(rows.flatMap((r) => r.targets))]);
  const linksIn = await pagesLinkingTo(rows.map((r) => r.targets[0]).filter((x): x is string => !!x));
  const docIds = [...new Set(rows.map((r) => r.documents[0]).filter((x): x is string => !!x))];
  const titles = new Map(
    docIds.length
      ? (await sql<{ id: string; title: string }[]>`select id, title from documents where id = any(${docIds})`).map(
          (d) => [d.id, d.title],
        )
      : [],
  );
  type Group = {
    document_id: string;
    title: string;
    overview: { article_id: string; title: string };
    items: Array<{ id: string; article_id: string; title: string; why: string; reason: string; links_in: number }>;
  };
  const groups = new Map<string, Group>();
  let hidden = 0;
  for (const r of rows) {
    const [from, into] = r.targets;
    const page = from ? pages.get(from) : undefined;
    const overview = into ? pages.get(into) : undefined;
    const doc = r.documents[0];
    if (!page || !overview || !doc) {
      hidden++;
      continue;
    }
    const group = groups.get(doc) ?? {
      document_id: doc,
      title: titles.get(doc) ?? overview.title,
      overview: { article_id: overview.id, title: overview.title },
      items: [],
    };
    const rule = `editorial.fold.why.${r.answers.why ?? ''}`;
    group.items.push({
      id: r.id,
      article_id: page.id,
      title: page.title,
      why: t.has(rule) ? t(rule as Key) : '',
      reason: r.reason,
      links_in: linksIn.get(from!) ?? 0,
    });
    groups.set(doc, group);
  }
  // Listed under their source, the pages go by their names inside it ("업무분장", not "가람시 행정업무 운영 규정/업무분장").
  const shorts = await shortTitles([...groups.values()].flatMap((g) => g.items.map((i) => i.article_id)));
  for (const g of groups.values()) for (const i of g.items) i.title = shorts.get(i.article_id) ?? i.title;
  // The sources with most to fold first; then by name.
  const list = [...groups.values()].sort(
    (a, b) => b.items.length - a.items.length || a.title.localeCompare(b.title, t.locale),
  );
  return c.json({ groups: list, hidden });
});

/**
 * Every fold waiting for one source answered at once: { accept: true } folds them all into the
 * overview, which is then written again once; { accept: false } dismisses them. `ids`, when given,
 * limits it to those proposals. Only proposals this administrator could answer one by one.
 */
editorialAdmin.post('/folds/:document', async (c) => {
  const b = (await c.req.json().catch(() => null)) as { accept?: unknown; ids?: unknown } | null;
  if (
    !b ||
    typeof b.accept !== 'boolean' ||
    (b.ids !== undefined && (!Array.isArray(b.ids) || !b.ids.every((x) => typeof x === 'string')))
  )
    throw new Refuse(400, 'error.badRequest');
  const viewer = c.get('viewer');
  const only = b.ids as string[] | undefined;
  const rows = await sql<{ id: string; targets: string[] }[]>`
    select id, targets from editorial_decisions
    where action = 'fold' and status = 'proposed' and documents[1] = ${c.req.param('document')} ${only ? sql`and id = any(${only})` : sql``}
    order by created_at, id`;
  const pages = await openPages(viewer, [...new Set(rows.flatMap((r) => r.targets))]);
  const mine = rows.filter((r) => r.targets.length > 0 && r.targets.every((id) => pages.has(id)));
  if (mine.length === 0) return refuse(c, 404, 'editorial.missing');
  const tally = { accepted: 0, dismissed: 0, refused: 0, decided: 0 };
  const into = new Set<string>();
  for (const r of mine) {
    const answer = await decideFold(r.id, b.accept, viewer.userId, { write: false });
    if (answer === 'accepted') {
      tally.accepted++;
      into.add(r.targets[1]!);
    } else if (answer === 'dismissed') tally.dismissed++;
    else if (answer === 'gone') tally.refused++;
    else tally.decided++;
  }
  for (const topic of into) await enqueueWrite(topic);
  return c.json(tally);
});

/** An administrator's answer to a proposed merge: { accept: true } joins the two pages, { accept: false } dismisses it. */
editorialAdmin.post('/:id/merge', async (c) => {
  const b = (await c.req.json().catch(() => null)) as { accept?: unknown } | null;
  if (!b || typeof b.accept !== 'boolean') throw new Refuse(400, 'error.badRequest');
  // Two pages are joined by someone who can read both; to anyone else the proposal is not there.
  const [d] = await sql<
    { targets: string[] }[]
  >`select targets from editorial_decisions where id = ${c.req.param('id')} and action = 'merge'`;
  if (!d || (await openPages(c.get('viewer'), d.targets)).size !== new Set(d.targets).size)
    return refuse(c, 404, 'editorial.missing');
  const answer = await decideMerge(c.req.param('id'), b.accept, c.get('viewer').userId);
  if (answer === 'missing') return refuse(c, 404, 'editorial.missing');
  if (answer === 'decided') return refuse(c, 409, 'editorial.decided');
  return c.json({ status: answer === 'gone' ? 'refused' : answer });
});
