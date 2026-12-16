import { useEffect, useId, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { articlePath } from '../address';
import { useAgentLink } from '../agentLink';
import { type EventRow, get } from '../api';
import { Book, Chevron, Clock, Doc } from '../components/icons';
import { Badge, Empty, Steady, Time } from '../components/ui';
import { Rich, type Translate, useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { Reveal, Sliding } from '../motion';
import { useRead } from '../reads';
import { fmtDate, fmtDay, fmtDelta } from '../util';
import { noteBesides, REVISION_KIND } from './revisions';

/** What changed: anything, pages, or sources. */
type What = 'all' | 'pages' | 'sources';
/** Who changed it: anyone, people, or the AI. */
type Who = 'all' | 'people' | 'ai';
const WHATS: Array<[What, Key]> = [
  ['all', 'recent.filter.what.all'],
  ['pages', 'recent.filter.what.pages'],
  ['sources', 'recent.filter.what.sources'],
];
const WHOS: Array<[Who, Key]> = [
  ['all', 'recent.filter.who.all'],
  ['people', 'recent.filter.who.people'],
  ['ai', 'recent.filter.who.ai'],
];
const PAGE = 100;

/**
 * The view an address asks for: `show` says what (`pages`, `documents`) and `by` who (`people`, `ai`, as a page's
 * history has it). Older addresses said `show=people` for what people did and `show=all` for everything.
 */
function viewOf(params: URLSearchParams): [What, Who] {
  const show = params.get('show');
  const by = params.get('by');
  return [
    show === 'pages' ? 'pages' : show === 'documents' ? 'sources' : 'all',
    by === 'people' || by === 'ai' ? by : show === 'people' ? 'people' : 'all',
  ];
}

/** A view's search parameters: only what differs from everything, by anyone. */
function paramsOf(what: What, who: Who): Record<string, string> {
  return {
    ...(what === 'all' ? {} : { show: what === 'pages' ? 'pages' : 'documents' }),
    ...(who === 'all' ? {} : { by: who }),
  };
}

function addressOf(what: What, who: Who): string {
  const query = new URLSearchParams(paramsOf(what, who)).toString();
  return query ? `/recent?${query}` : '/recent';
}

/**
 * What the list asks the server for. Everything is the changes to pages and sources; the first drafts and the
 * maintenance runs' rewrites of the same stretch come beside them (`drafts`, `runs`: server api/app.ts), so that an
 * import of a thousand pages is one line here and not every change a request brings.
 */
function feedOf(what: What, who: Who, before?: string): string {
  const show = what === 'pages' ? 'pages' : what === 'sources' ? 'documents' : 'changes';
  return `/api/events?show=${show}${who === 'all' ? '' : `&by=${who}`}&limit=${PAGE}${before ? `&before=${before}` : ''}`;
}

interface Feed {
  events: EventRow[];
  drafts?: EventRow[];
  runs?: EventRow[];
}
/**
 * What "more" fetched below the first hundred, per view, kept for as long as the window lives: going back to a
 * place far down the list finds the list that long.
 */
const OLDER = new Map<string, Feed & { more: boolean }>();

const byPerson = (e: EventRow): boolean => e.actor.startsWith('user:');

/**
 * Whether a change belongs in a view. The server's answer for the view does already; this narrows the list of the
 * view before at once, while the answer is on its way.
 */
function inView(e: EventRow, what: What, who: Who): boolean {
  if (what !== 'all' && (e.subject_type === 'document') !== (what === 'sources')) return false;
  return who === 'all' || (who === 'people' ? byPerson(e) : e.subject_type === 'article' && !byPerson(e));
}

interface Author {
  name: string;
  ai: boolean;
  named: boolean;
  /** The name an agent wrote under, when it has been renamed since. */
  then: string | null;
  /** An agent's profile, whose card its name opens. */
  id: string | null;
}

/**
 * Who made a page's change, as the list names them: a person by name; an agent by its profile's name as it is now;
 * "AI" for the system's own passes (links tied again and the like) and for changes made before agents had profiles.
 * The seat that ran it is not named.
 */
function authorOf(t: Translate, e: EventRow): Author {
  if (e.author_type === 'user')
    return { name: e.author_name ?? t('people.editor'), ai: false, named: true, then: null, id: null };
  const name = e.author_type === 'system' ? null : (e.agent_name ?? e.agent_then);
  return {
    name: name ?? t('edit.ai'),
    ai: true,
    named: !!name,
    then: e.agent_then && name && e.agent_then !== name ? e.agent_then : null,
    id: e.author_type === 'system' ? null : (e.agent_id ?? null),
  };
}

/**
 * Who made a line's changes: people first, then agents by name, the first named and the others counted. The
 * system's own passes are named "AI" only when no agent took part: beside an agent they would read as a second
 * author where there is none. A source has no one here: it was taken in, not written.
 */
function Authors({ events }: { events: EventRow[] }) {
  const t = useT();
  const agentLink = useAgentLink();
  const all = [
    ...new Map(
      events
        .filter((e) => e.subject_type === 'article')
        .map((e) => {
          const a = authorOf(t, e);
          return [a.name, a] as const;
        }),
    ).values(),
  ];
  if (!all.length) return <span className="rc-who" />;
  const shown = (all.some((a) => a.ai && a.named) ? all.filter((a) => !a.ai || a.named) : all).sort(
    (a, b) => Number(a.ai) - Number(b.ai),
  );
  const first = shown[0]!;
  return (
    <span
      className="rc-who"
      title={
        shown.length > 1
          ? shown.map((a) => a.name).join(', ')
          : first.then
            ? t('history.agentThen', { name: first.then })
            : undefined
      }
    >
      <span className="rc-name">
        {/* The first named, an agent's name opening its card where the list is (app.tsx, AgentSheetHost). */}
        <Rich
          text={
            shown.length > 1 ? t('recent.group.authors', { name: '<who></who>', n: shown.length - 1 }) : '<who></who>'
          }
          parts={{
            who: () =>
              first.id ? (
                <Link className="agent-name" to={agentLink(first.id)}>
                  {first.name}
                </Link>
              ) : (
                first.name
              ),
          }}
        />
      </span>
      {shown.every((a) => a.ai) && first.named && <Badge className="hist-ai">{t('edit.ai')}</Badge>}
    </span>
  );
}

const DOCUMENT_WHAT: Record<string, Key> = {
  'document.added': 'recent.what.document.added',
  'document.revised': 'recent.what.document.revised',
  'document.version_added': 'recent.what.document.version_added',
  'document.corrected': 'recent.what.document.corrected',
  'document.correction_cleared': 'recent.what.document.correction_cleared',
  'document.merged': 'recent.what.document.merged',
};

/**
 * What a change did, in a few words. A page's change says it with the note it was saved with, when the note says
 * more than the kind of change, and with the kind otherwise; a new page is just that. A source's says what happened
 * to it, with the edition's number, date and kind of amendment, or the source merged into it.
 */
function changeOf(t: Translate, e: EventRow): string {
  if (e.subject_type === 'document') {
    const data = e.data as EventRow['data'] & { from_title?: string };
    const what = t(DOCUMENT_WHAT[e.kind] ?? 'recent.what.document.other');
    // The kind of amendment where it says more than the line already does ("전부개정", not "개정" after "자료 개정").
    const kind = data.revision_kind && !what.includes(data.revision_kind) ? data.revision_kind : '';
    const facts =
      e.kind === 'document.merged'
        ? [data.from_title]
        : [data.rule_no, data.issued_date ? fmtDate(data.issued_date) : '', kind];
    return [what, ...facts].filter(Boolean).join(' · ');
  }
  if (e.kind === 'article.created') return t('recent.what.article.created');
  const kind = t((REVISION_KIND[e.data.change_kind ?? ''] ?? REVISION_KIND.update!)[0]);
  const note = (e.data.note ?? '').trim();
  return noteBesides(note, kind) ? note : kind;
}

/** A page or a source by name: a section by its own, with the source it is part of after it. */
function Subject({ e }: { e: EventRow }) {
  const isDoc = e.subject_type === 'document';
  // A section's own name and its source, as the server gives them apart: a source's title may have slashes of its
  // own, so the stored "<source>/<name>" is never cut at one.
  const name = isDoc ? e.title : (e.name ?? e.title);
  const parent = isDoc ? '' : (e.parent ?? '');
  return (
    <span className="rc-title" title={parent ? `${name} · ${parent}` : name}>
      <Link to={isDoc ? `/d/${e.subject_id}` : articlePath(e.subject_id, e.title)}>{name}</Link>
      {parent && <span className="rc-parent">{parent}</span>}
    </span>
  );
}

/**
 * The one thing to do with a line: compare the page or source with the version before the change, or open what is
 * new. One page's several changes are compared together, from before the first to after the last; how much longer or
 * shorter that made the text, in characters, is the link's title.
 */
function Action({ events }: { events: EventRow[] }) {
  const t = useT();
  const newest = events[0]!;
  const oldest = events[events.length - 1]!;
  if (newest.subject_type === 'document') {
    const id = newest.subject_id;
    const version = newest.data.version_id;
    const amended = newest.kind === 'document.revised' && version;
    const to = amended
      ? `/d/${id}/compare/${version}`
      : newest.kind === 'document.version_added' && version
        ? `/d/${id}?version=${version}`
        : `/d/${id}`;
    return (
      <span className="rc-act">
        <Link to={to}>{t(amended ? 'history.compare' : 'recent.open')}</Link>
      </span>
    );
  }
  if (!newest.seq || !oldest.prev_seq)
    return (
      <span className="rc-act">
        <Link to={articlePath(newest.subject_id, newest.title)}>{t('recent.open')}</Link>
      </span>
    );
  const sized = events.every((e) => typeof e.delta === 'number');
  const delta = events.reduce((sum, e) => sum + (e.delta ?? 0), 0);
  return (
    <span className="rc-act">
      <Link
        to={`/a/${newest.subject_id}/diff?from=${oldest.prev_seq}&to=${newest.seq}`}
        title={sized ? t('recent.size', { delta: fmtDelta(delta) }) : undefined}
      >
        {t('history.compare')}
      </Link>
    </span>
  );
}

/**
 * One change, or one page's changes one after another, as a line: when, the page and what the change did, who made
 * it, and where to look closer. Several changes say how many, which leads to the page's history.
 */
function ChangeRow({ events }: { events: EventRow[] }) {
  const t = useT();
  const newest = events[0]!;
  const what = changeOf(t, newest);
  return (
    <li className="rc-row">
      <Time iso={newest.at} mode="time" className="rc-time" />
      <Subject e={newest} />
      <span className="rc-change" title={what}>
        {events.length > 1 && (
          <>
            <Link className="rc-count" to={`/a/${newest.subject_id}/history`}>
              {t.n('recent.group.changes', events.length)}
            </Link>
            {' · '}
          </>
        )}
        {what}
      </span>
      <Authors events={events} />
      <Action events={events} />
    </li>
  );
}

/** A line of many changes, in words: how many pages or sources, and what happened to them. */
function runTitle(t: Translate, run: string, events: EventRow[]): string {
  const n = new Set(events.map((e) => e.subject_id)).size;
  if (run.startsWith('upkeep:')) {
    const kind = run.slice('upkeep:'.length);
    return t.n(`recent.run.${kind === 'refresh' || kind === 'review' ? kind : 'other'}`, n);
  }
  if (run !== 'write') return t.n(`recent.run.${run}`, n);
  const fresh = new Set(events.filter((e) => e.kind === 'article.created').map((e) => e.subject_id)).size;
  if (fresh === 0) return t.n('recent.run.updated', n);
  if (fresh === n) return t.n('recent.run.new', n);
  return `${t.n('recent.run.updated', n - fresh)} · ${t.n('recent.run.new', fresh)}`;
}

/** How many names a line of many lists in its title, at most. */
const NAMED = 30;

/**
 * Many changes made at once, as one line: how many, the first of the pages or sources by name, and who made them. It
 * opens onto each change, with its own comparison.
 */
function RunRow({ run, events }: { run: string; events: EventRow[] }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const listId = useId();
  const title = runTitle(t, run, events);
  const names = [...new Set(events.map((e) => (e.subject_type === 'document' ? e.title : (e.name ?? e.title))))];
  const listed = names.length > NAMED ? `${names.slice(0, NAMED).join(', ')}, …` : names.join(', ');
  return (
    <li>
      <div className="rc-row">
        <Time iso={events[0]!.at} mode="time" className="rc-time" />
        <span className="rc-title">
          <button
            type="button"
            className="rc-toggle"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen((o) => !o)}
          >
            <span>{title}</span>
            <Chevron size={14} />
          </button>
        </span>
        <span className="rc-change" title={listed}>
          {listed}
        </span>
        <Authors events={events} />
        <span className="rc-act" />
      </div>
      <Reveal open={open}>
        <ol className="rc-sub" id={listId} aria-label={title}>
          {events.map((e) => (
            <ChangeRow key={e.id} events={[e]} />
          ))}
        </ol>
      </Reveal>
    </li>
  );
}

/** Up to this long between two of its changes, the AI's work on many pages is one pass. */
const PASS_MS = 30 * 60_000;
/** Sources taken in by one person within this long of each other were one upload (as on the home page: server views.ts). */
const UPLOAD_MS = 12 * 3600_000;
/** Changes to this many pages or sources at once are one line. */
const MANY = 3;

/**
 * The kind of many-at-once a change can be part of: the AI writing pages, its pass over their links, one upload,
 * sources amended together. A person's edit is never part of one: each stands on its own line.
 */
function batchOf(e: EventRow): string | null {
  if (e.subject_type === 'document')
    return e.kind === 'document.added' ? `sources:${e.actor}` : e.kind === 'document.revised' ? 'amended' : null;
  if (byPerson(e)) return null;
  return e.data.change_kind === 'links' ? 'links' : 'write';
}

const timeOf = (e: EventRow): number => new Date(e.at).getTime();

/** A line of the list: one change, one page's changes in a row (`run` null), or many changes at once. */
interface Line {
  run: string | null;
  events: EventRow[];
}

/**
 * A day's changes as the list's lines, newest first. Changes of one kind made one after another (the AI's pass over
 * sixteen pages, forty sources uploaded together) are one line once they touch three pages or sources; one page's
 * changes in a row are one line; a maintenance run's rewrites of the day are one line, where the newest of them fell.
 */
function linesOf(day: EventRow[]): Line[] {
  const lines: Line[] = [];
  const upkeep = new Map<string, EventRow[]>();
  const rest: EventRow[] = [];
  for (const e of day) {
    const same = e.run ? upkeep.get(e.run) : undefined;
    if (!e.run) rest.push(e);
    else if (same) same.push(e);
    else {
      const list = [e];
      upkeep.set(e.run, list);
      lines.push({ run: `upkeep:${e.run}`, events: list });
    }
  }
  for (let i = 0; i < rest.length; ) {
    const e = rest[i]!;
    const batch = batchOf(e);
    if (batch) {
      const gap = batch.startsWith('sources:') ? UPLOAD_MS : PASS_MS;
      let end = i + 1;
      while (end < rest.length && batchOf(rest[end]!) === batch && timeOf(rest[end - 1]!) - timeOf(rest[end]!) <= gap)
        end++;
      const stretch = rest.slice(i, end);
      if (new Set(stretch.map((x) => x.subject_id)).size >= MANY) {
        lines.push({ run: batch.split(':')[0]!, events: stretch });
        i = end;
        continue;
      }
    }
    let end = i + 1;
    if (e.subject_type === 'article')
      while (end < rest.length && rest[end]!.subject_type === 'article' && rest[end]!.subject_id === e.subject_id)
        end++;
    lines.push({ run: null, events: rest.slice(i, end) });
    i = end;
  }
  return lines.sort((a, b) => Number(BigInt(b.events[0]!.id) - BigInt(a.events[0]!.id)));
}

const pad = (n: number): string => String(n).padStart(2, '0');
/** The day a moment fell on where the reader is, as YYYY-MM-DD. */
function dayOf(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function emptyOf(what: What, who: Who): Key {
  if (who !== 'all') return who === 'people' ? 'recent.empty.people' : 'recent.empty.ai';
  return what === 'pages' ? 'recent.empty.pages' : what === 'sources' ? 'recent.empty.documents' : 'recent.empty';
}

/** The list on its way: a day's heading and rows laid out as the rows they become. */
function Waiting() {
  const t = useT();
  return (
    <div className="rc-day" role="progressbar" aria-busy="true" aria-label={t('common.loadingLabel')}>
      <div className="skeleton rc-wait-day" />
      <ol className="rc-list">
        {Array.from({ length: 10 }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: placeholders, as many as asked for; they are never reordered and hold nothing
          <li className="rc-row rc-wait" key={i}>
            <span className="skeleton rc-time" />
            <span className="skeleton rc-title" style={{ width: `${68 - ((i * 7) % 30)}%` }} />
            <span className="skeleton rc-change" style={{ width: `${82 - ((i * 11) % 40)}%` }} />
            <span className="skeleton rc-who" style={{ width: `${56 - ((i * 5) % 24)}%` }} />
            <span className="rc-act" />
          </li>
        ))}
      </ol>
    </div>
  );
}

/**
 * Everything that changed, newest first, for everyone who may read it, a day at a time: what changed (pages,
 * sources) and who changed it (people, the AI) are chosen apart. Each line says when, what and what the change did,
 * who made it, and offers one thing to do; what was done many at once is one line that opens.
 */
export function RecentPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const [what, who] = viewOf(params);
  const path = feedOf(what, who);
  // The newest hundred are kept like any other read (drawn at once on the way back); the list of the view before
  // stays, narrowed to this one, until this one's arrives.
  const first = useRead<Feed>(path, { keep: true });
  const [, setFetched] = useState(0);
  const [asking, setAsking] = useState('');
  const [failedAt, setFailedAt] = useState('');
  const older = first.stale ? undefined : OLDER.get(path);
  useEffect(() => {
    document.title = `${t('recent.title')} · KiWi`;
  }, [t]);

  const feed = useMemo(() => {
    if (!first.data) return null;
    const byId = new Map<string, EventRow>();
    for (const part of older ? [first.data, older] : [first.data])
      for (const e of [...part.events, ...(part.drafts ?? []), ...(part.runs ?? [])]) byId.set(e.id, e);
    return [...byId.values()].filter((e) => inView(e, what, who)).sort((a, b) => Number(BigInt(b.id) - BigInt(a.id)));
  }, [first.data, older, what, who]);
  const days = useMemo(() => {
    const byDay = new Map<string, EventRow[]>();
    for (const e of feed ?? []) {
      const day = dayOf(e.at);
      const list = byDay.get(day);
      if (list) list.push(e);
      else byDay.set(day, [e]);
    }
    return [...byDay].map(([day, list]) => ({ day, at: list[0]!.at, lines: linesOf(list) }));
  }, [feed]);

  // "More" goes on below the last change of the list itself; what came beside it belongs to the same stretch.
  const last = first.data && !first.stale ? (older?.events.at(-1) ?? first.data.events.at(-1)) : undefined;
  const more = !!first.data && !first.stale && (older ? older.more : first.data.events.length === PAGE);
  const failed = !!first.error && !first.data;
  const waiting = !failed && (!feed || (first.stale && feed.length === 0));
  const loadMore = (before: string) => {
    const at = path;
    setAsking(at);
    setFailedAt('');
    get<Feed>(feedOf(what, who, before))
      .then((r) => {
        const had = OLDER.get(at);
        OLDER.set(at, {
          events: [...(had?.events ?? []), ...r.events],
          drafts: [...(had?.drafts ?? []), ...(r.drafts ?? [])],
          runs: [...(had?.runs ?? []), ...(r.runs ?? [])],
          more: r.events.length === PAGE,
        });
        setFetched((n) => n + 1);
      })
      .catch(() => setFailedAt(at))
      .finally(() => setAsking((now) => (now === at ? '' : now)));
  };

  return (
    <div className={`page wide rc-page${first.stale ? ' is-stale' : ''}`} aria-busy={!failed && (first.stale || !feed)}>
      {/* Headed like the other places of the app (the wiki, the blog, the community): the name, what it holds. */}
      <header className="place-head page-head">
        <div className="place-title">
          <h1>{t('recent.title')}</h1>
          <p className="place-sub">{t('recent.tagline')}</p>
        </div>
      </header>
      <div className="rc-bar">
        <Sliding className="tabs" role="navigation" aria-label={t('recent.filter.what')}>
          {WHATS.map(([id, key]) => (
            <Link
              key={id}
              to={addressOf(id, who)}
              replace
              className={id === what ? 'active' : undefined}
              aria-current={id === what ? 'page' : undefined}
            >
              {id === 'all' ? <Clock /> : id === 'pages' ? <Book /> : <Doc />}
              <Steady text={t(key)} />
            </Link>
          ))}
        </Sliding>
        <Sliding className="segmented" role="group" aria-label={t('recent.filter.who')}>
          {WHOS.map(([id, key]) => (
            <button
              key={id}
              type="button"
              aria-pressed={id === who}
              onClick={() => {
                if (id !== who) setParams(paramsOf(what, id), { replace: true });
              }}
            >
              {t(key)}
            </button>
          ))}
        </Sliding>
      </div>
      {days.map(({ day, at, lines }) => (
        <section key={day} className="rc-day" inert={first.stale || undefined} aria-labelledby={`rc-day-${day}`}>
          <h2 id={`rc-day-${day}`}>
            <time dateTime={day}>{fmtDay(new Date(at))}</time>
          </h2>
          <ol className="rc-list">
            {lines.map((line) =>
              line.run ? (
                <RunRow key={line.events[0]!.id} run={line.run} events={line.events} />
              ) : (
                <ChangeRow key={line.events[0]!.id} events={line.events} />
              ),
            )}
          </ol>
        </section>
      ))}
      {waiting && <Waiting />}
      {failed && (
        <Empty
          alert
          title={t('error.request')}
          action={
            <button type="button" className="btn" onClick={() => void first.reload()}>
              {t('common.retry')}
            </button>
          }
        />
      )}
      {feed && !first.stale && days.length === 0 && <Empty title={t(emptyOf(what, who))} />}
      {more && last && (
        <div className="rc-more">
          <button type="button" className="btn" disabled={asking === path} onClick={() => loadMore(last.id)}>
            {asking === path && <span className="spinner" />}
            {t('recent.more')}
          </button>
          {failedAt === path && (
            <span className="rc-more-failed" role="alert">
              {t('error.request')}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
