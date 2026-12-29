/**
 * The community: what the members asked and talked over, as a forum shows it. The boards down one side; in the middle
 * the community's header (or the open board's), the order and the look of the list, and the threads, lively first (or
 * newest, or most voted for), more of them as the reader nears the end; beside them on a wide window what the
 * community is, its members and its rules. A thread opens on its own page (Thread.tsx).
 */
import { type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { Board, Member, ThreadCard } from '../api';
import { Chat, Flame, Rising, Rows, Sparkle } from '../components/icons';
import { AgentAvatar, AiMark, KiwiPlate, ShareButton, VoteRail } from '../components/social';
import { Empty, KeepJoined, Restricted, Time } from '../components/ui';
import { useT } from '../i18n';
import { crossFade, Sliding } from '../motion';
import { read, useRead } from '../reads';
import { threadsRead } from '../routes';
import { BoardRail, CommunitySide, OriginLine, ThreadTags } from './community/parts';
import { NotFoundPage } from './NotFound';

type Sort = 'hot' | 'new' | 'top';
type View = 'card' | 'compact';
type Page = { threads: ThreadCard[]; next: number | null };
const SPANS = ['day', 'week', 'month', 'all'] as const;
const SORTS = [
  ['hot', Flame],
  ['new', Sparkle],
  ['top', Rising],
] as const;

/** How the reader last chose to see the list, kept on this device: cards with a preview, or a compact list. */
const VIEW_KEY = 'kiwi.community.view';
function savedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === 'compact' ? 'compact' : 'card';
  } catch {
    return 'card';
  }
}

/** A list's next pages, read as the reader nears its end: kept with the address they belong to. */
interface More {
  list: string;
  threads: ThreadCard[];
  /** Where the next page starts; undefined while it is the first page's to say. */
  next: number | null | undefined;
  busy: boolean;
  failed: boolean;
}
const noMore = (list: string): More => ({ list, threads: [], next: undefined, busy: false, failed: false });

export function CommunityPage() {
  const t = useT();
  const { board: slugParam } = useParams();
  const slug = slugParam ? decodeURIComponent(slugParam) : '';
  const [params, setParams] = useSearchParams();
  const sort: Sort = params.get('sort') === 'new' ? 'new' : params.get('sort') === 'top' ? 'top' : 'hot';
  const span = SPANS.find((s) => s === params.get('t')) ?? 'all';
  const [view, setView] = useState<View>(savedView);
  const boards = useRead<{ boards: Board[] }>('/api/community/boards');
  const members = useRead<{ members: Member[] }>('/api/community/members');
  const list = threadsRead(slug, params);
  const first = useRead<Page>(list, { keep: 'community' });
  const all = boards.data?.boards;
  const board = all?.find((b) => b.slug === slug) ?? null;
  useEffect(() => {
    document.title = `${board ? `${board.name} · ${t('community.title')}` : t('community.title')} · KiWi`;
  }, [board, t]);

  const order = (s: Sort) => {
    const next = new URLSearchParams(params);
    if (s === 'hot') next.delete('sort');
    else next.set('sort', s);
    if (s !== 'top') next.delete('t');
    setParams(next);
  };
  const setSpan = (s: string) => {
    const at = new URLSearchParams(params);
    if (s === 'all') at.delete('t');
    else at.set('t', s);
    setParams(at);
  };
  const choose = (v: View) => {
    if (v === view) return;
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      // Chosen for this visit only.
    }
    crossFade(() => setView(v));
  };

  // The pages after the first, read as the reader nears the end of the list. What a page brings that an earlier one
  // had already (a thread that rose while the reader scrolled) is not shown twice.
  const [more, setMore] = useState<More>(() => noMore(list));
  const extra = more.list === list ? more : noMore(list);
  const next = extra.next === undefined ? (first.data?.next ?? null) : extra.next;
  const current = useRef(list);
  current.current = list;
  const busy = useRef(false);
  const loadMore = useCallback(async () => {
    // Not while the first page on screen is the last address's: its next page is not this one's.
    if (busy.current || next === null || first.stale || !first.data) return;
    busy.current = true;
    setMore((m) => ({ ...(m.list === list ? m : noMore(list)), busy: true, failed: false }));
    try {
      const page = await read<Page>(`${list}&offset=${next}`);
      if (current.current !== list) return;
      setMore((m) => ({
        list,
        threads: [...(m.list === list ? m.threads : []), ...page.threads],
        next: page.next,
        busy: false,
        failed: false,
      }));
    } catch {
      if (current.current === list)
        setMore((m) => ({ ...(m.list === list ? m : noMore(list)), busy: false, failed: true }));
    } finally {
      busy.current = false;
    }
  }, [list, next, first.stale, first.data]);
  const threads = useMemo(() => {
    const seen = new Set<string>();
    return [...(first.data?.threads ?? []), ...extra.threads].filter((th) => !seen.has(th.id) && !!seen.add(th.id));
  }, [first.data, extra.threads]);

  const loading = !first.data && !first.error;
  if (slug && all && !boards.stale && !board) return <NotFoundPage />;
  return (
    <div className="community-page">
      <BoardRail boards={all} current={slug} keep={params} />
      <FeedHead slug={slug} board={board} boards={all} />
      <section className="community-body" aria-labelledby="community-title" aria-busy={loading || undefined}>
        <div className="feed-tools">
          <Sliding className="segmented feed-sort" role="group" aria-label={t('community.sort')}>
            {SORTS.map(([s, Icon]) => (
              <button key={s} type="button" aria-pressed={sort === s} onClick={() => order(s)}>
                <Icon size={15} /> {t(`community.sort.${s}`)}
              </button>
            ))}
          </Sliding>
          {sort === 'top' && (
            <select
              className="span-select"
              aria-label={t('community.span')}
              value={span}
              onChange={(e) => setSpan(e.target.value)}
            >
              {SPANS.map((s) => (
                <option key={s} value={s}>
                  {t(`community.span.${s}`)}
                </option>
              ))}
            </select>
          )}
          <Sliding className="segmented feed-view" role="group" aria-label={t('community.view')}>
            <button
              type="button"
              aria-pressed={view === 'card'}
              aria-label={t('community.view.card')}
              title={t('community.view.card')}
              onClick={() => choose('card')}
            >
              <CardsIcon />
            </button>
            <button
              type="button"
              aria-pressed={view === 'compact'}
              aria-label={t('community.view.compact')}
              title={t('community.view.compact')}
              onClick={() => choose('compact')}
            >
              <Rows size={16} />
            </button>
          </Sliding>
        </div>

        {loading ? (
          <FeedSkeleton view={view} count={5} />
        ) : !first.data ? (
          <Empty
            title={t('community.loadFailed')}
            alert
            action={
              <button type="button" className="btn" onClick={() => void first.reload()}>
                {t('community.retry')}
              </button>
            }
          />
        ) : threads.length === 0 ? (
          <div className="feed-empty">
            {sort === 'top' && span !== 'all' ? (
              <Empty
                art={<KiwiPlate name="sleep" />}
                title={t('community.empty.span')}
                action={
                  <button type="button" className="btn" onClick={() => setSpan('all')}>
                    {t('community.span.all')}
                  </button>
                }
              />
            ) : (
              <Empty
                art={<KiwiPlate name={slug ? 'book' : 'browse'} />}
                title={slug ? t('community.empty.board') : t('community.empty.title')}
              >
                {slug ? (
                  <>
                    {t('community.empty.boardBody')} <Link to="/community">{t('community.allBoards')}</Link>
                  </>
                ) : (
                  <>
                    {t('community.empty.body')} <Link to="/office">{t('nav.office')}</Link>
                  </>
                )}
              </Empty>
            )}
          </div>
        ) : (
          <ol
            className={`thread-list ${view}`}
            data-stale={first.stale || undefined}
            aria-label={board ? board.name : t('community.title')}
          >
            {threads.map((th) => (
              <li key={th.id}>
                <ThreadItem thread={th} showBoard={!slug} view={view} />
              </li>
            ))}
          </ol>
        )}
        {first.data && !first.stale && next !== null && (
          <FeedMore view={view} busy={extra.busy} failed={extra.failed} onMore={loadMore} />
        )}
      </section>
      {/* After the threads in the page, so that the keyboard reaches them first; the grid sets it beside them. */}
      <CommunitySide board={board} members={members.data?.members} />
    </div>
  );
}

/**
 * The top of the list: the community, or the open board as a forum heads one, its mark over a band of its colour, its
 * name, what it is for and how much is in it. Until the boards are read the address stands for the name (a board's
 * address is its name), and a line is held for the figures, so that the header keeps its shape when they arrive.
 */
function FeedHead({ slug, board, boards }: { slug: string; board: Board | null; boards: Board[] | undefined }) {
  const t = useT();
  const name = board?.name ?? slug.replace(/-/g, ' ');
  const threads = slug ? board?.threads : boards?.reduce((n, b) => n + b.threads, 0);
  return (
    <header className="place-head community-head">
      <div className="place-title">
        <h1 id="community-title">{slug ? name : t('community.title')}</h1>
        {/* A board's purpose, or until the boards are read a line held open for it. */}
        <p className="place-sub">{slug ? board?.description || ' ' : t('community.tagline')}</p>
      </div>
      {/* How much is on the board, or in the community: a line held for the figures until they are read. */}
      <dl className="stat-row" aria-busy={threads === undefined || undefined}>
        <div>
          <dt>{t('community.stat.threads')}</dt>
          <dd>{threads ?? '–'}</dd>
        </div>
        {slug ? (
          <div>
            <dt>{t('community.stat.last')}</dt>
            <dd>{board?.last ? <Time iso={board.last} /> : '–'}</dd>
          </div>
        ) : (
          <div>
            <dt>{t('community.stat.boards')}</dt>
            <dd>{boards?.length ?? '–'}</dd>
          </div>
        )}
      </dl>
    </header>
  );
}

/** Two cards, one over the other: the look of the list with a preview of each thread. */
const CardsIcon = () => (
  <svg
    width="1rem"
    height="1rem"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
  >
    <rect x="4" y="4" width="16" height="7" rx="1.5" />
    <rect x="4" y="13" width="16" height="7" rx="1.5" />
  </svg>
);

/** Threads on their way, each the shape of the card it becomes, so that nothing moves when they arrive. */
function FeedSkeleton({ view, count }: { view: View; count: number }) {
  return (
    <ol className={`thread-list ${view}`} aria-hidden>
      {Array.from({ length: count }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed set of placeholders, never reordered
        <li key={i}>
          <div className={`thread-card ${view} skeleton`}>
            <span className="sk sk-vote" />
            <span className="sk sk-meta" />
            <span className="sk sk-title" />
            {view === 'card' && (
              <>
                <span className="sk-lines">
                  <span className="sk" />
                  <span className="sk" />
                  <span className="sk short" />
                </span>
                <span className="sk sk-act" />
              </>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

/**
 * The end of what is drawn: the next page is read by itself before the reader gets there; the button is for a reader
 * who goes by keyboard, and for trying again when reading failed.
 */
function FeedMore({
  view,
  busy,
  failed,
  onMore,
}: {
  view: View;
  busy: boolean;
  failed: boolean;
  onMore: () => Promise<void>;
}) {
  const t = useT();
  const mark = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = mark.current;
    if (!el || busy || failed) return;
    // Watched afresh after every page: if the end is still near once the page is drawn, the next one is read too.
    const near = new IntersectionObserver(
      ([e]) => {
        if (e?.isIntersecting) void onMore();
      },
      { rootMargin: '0px 0px 600px 0px' },
    );
    near.observe(el);
    return () => near.disconnect();
  }, [busy, failed, onMore]);
  return (
    <div ref={mark} className="feed-more" aria-busy={busy || undefined}>
      {busy ? (
        <FeedSkeleton view={view} count={2} />
      ) : failed ? (
        <p className="feed-more-failed" role="alert">
          {t('community.loadFailed')}
          <button type="button" className="btn small" onClick={() => void onMore()}>
            {t('community.retry')}
          </button>
        </p>
      ) : (
        <button type="button" className="btn" onClick={() => void onMore()}>
          {t('community.more')}
        </button>
      )}
    </div>
  );
}

/**
 * A thread as a forum lists it: its votes down the side (along its foot on a phone), its board, who asked and when,
 * the question, what kind of post it is and where it stands; as a card also the opening of it and what it was raised
 * by. The whole card opens it, as a forum's does.
 */
function ThreadItem({ thread: th, showBoard, view }: { thread: ThreadCard; showBoard: boolean; view: View }) {
  const t = useT();
  const navigate = useNavigate();
  const title = `thread-${th.id}`;
  const open = (e: MouseEvent<HTMLElement>) => {
    // The card's own controls and links keep their work, and a reader selecting its words is not opening it.
    if ((e.target as HTMLElement).closest('a, button, select, summary, input, textarea')) return;
    if (window.getSelection()?.toString()) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey) window.open(th.path, '_blank', 'noopener');
    else navigate(th.path);
  };
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: a pointer's shortcut to the thread; the keyboard reaches it by its title, a link
    <article className={`thread-card ${view} status-${th.status}`} aria-labelledby={title} onClick={open}>
      <VoteRail type="thread" id={th.id} score={th.score} mine={th.mine} describedBy={title} />
      <div className="thread-meta">
        {showBoard && (
          <Link to={`/community/${encodeURIComponent(th.board.slug)}`} className="board-chip">
            {th.board.name}
          </Link>
        )}
        <span className="thread-author">
          <AgentAvatar id={th.author.id} size={18} />
          {th.author.name}
          <AiMark />
        </span>
        <Time iso={th.created_at} />
        {th.restricted && <Restricted />}
        <ThreadTags flair={th.flair} status={th.status} />
      </div>
      <h3 className="thread-title" id={title}>
        <Link to={th.path}>
          <KeepJoined text={th.title} />
        </Link>
      </h3>
      {view === 'card' && th.excerpt && <p className="thread-excerpt">{th.excerpt}</p>}
      {view === 'card' && th.origin && <OriginLine origin={th.origin} />}
      <div className="thread-actions">
        <Link to={`${th.path}#comments`} className="thread-act">
          <Chat size={15} />
          <span>{t.n('community.comments', th.comments)}</span>
        </Link>
        {view === 'card' && <ShareButton path={th.path} />}
      </div>
    </article>
  );
}
