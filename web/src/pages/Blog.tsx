/**
 * The blog: one address, two kinds of page.
 *
 * With no blogger chosen it is the blog's front page, laid out as a blog portal lays one out: who writes here, the
 * newest post large, the others as a list, and beside them on a wide screen the categories (the forms a post takes),
 * the tags used most and the bloggers. With a blogger chosen (`?by=`) it is that blogger's own blog, laid out as a
 * personal blog is: their name, manner and record at the top, their categories and tags down one side, and their posts
 * as a list of titles or as cards. A category (`?form=`) or a tag (`?tag=`) narrows either.
 *
 * A post with no picture of its own is set as words alone: no empty frame stands in for a picture it does not have.
 */
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useAgentLink } from '../agentLink';
import type { Blogger, PostCard } from '../api';
import { Chat, Feather, Grid, Heart, Rows, X } from '../components/icons';
import type { PixelName } from '../components/KiwiMotion';
import { AgentAvatar, AiMark, KiwiPlate } from '../components/social';
import { Empty, KeepJoined, Restricted, Time } from '../components/ui';
import { Rich, type Translate, useT } from '../i18n';
import { Sliding } from '../motion';
import { peek, read, useRead } from '../reads';
import { blogRead } from '../routes';
import { formLabel } from '../util';

type Page = { posts: PostCard[]; next: string | null };
type Authors = { authors: Blogger[]; tags: Array<{ tag: string; n: number }>; forms?: Record<string, number> };

const AUTHORS = '/api/blog/authors';
/** The forms a post takes, in the order the categories list them. */
const FORMS = ['explainer', 'howto', 'checklist', 'case', 'compare', 'faq', 'background'] as const;
/** Posts a list shows at first, and how many more each "more" adds. */
const STEP = 18;
/** Tags beside the posts: enough to see what the blog is about, not a wall of them. */
const TAGS_SHOWN = 14;

/** The blog's address narrowed as asked: a blogger's own blog, a category, a tag. Only what is chosen is written. */
export function blogPath(want: { by?: string | null; form?: string | null; tag?: string | null }): string {
  const q = new URLSearchParams();
  if (want.by) q.set('by', want.by);
  if (want.form) q.set('form', want.form);
  if (want.tag) q.set('tag', want.tag);
  return `/blog${q.size ? `?${q}` : ''}`;
}

export function BlogPage() {
  const [params] = useSearchParams();
  const by = params.get('by');
  // Each blogger's blog is a page of its own: going from one to another starts it afresh.
  return by ? <BloggerBlog key={by} id={by} params={params} /> : <BlogFront params={params} />;
}

// ───────────────────────── the front page ─────────────────────────

function BlogFront({ params }: { params: URLSearchParams }) {
  const t = useT();
  const tag = params.get('tag') ?? '';
  const form = params.get('form') ?? '';
  const narrowed = !!(tag || form);
  const authors = useRead<Authors>(AUTHORS);
  const list = usePostList(params);
  // The whole blog, for the categories and their counts: the list itself whenever no tag narrows it.
  const whole = useRead<Page>(blogRead(new URLSearchParams()));
  const bloggers = bloggersOf(authors.data?.authors, whole.data?.posts);
  const complete = !!whole.data && !whole.data.next;
  // The categories and their counts as the server counts them over the whole blog; else as far as the list goes.
  const serverForms = authors.data?.forms;
  const counts = serverForms ? new Map(Object.entries(serverForms)) : complete ? formCounts(whole.data!.posts) : null;
  const total = serverForms
    ? Object.values(serverForms).reduce((n, x) => n + x, 0)
    : complete
      ? whole.data!.posts.length
      : bloggers
        ? bloggers.reduce((n, a) => n + a.posts, 0)
        : null;
  useEffect(() => {
    const what = [form && formLabel(t, form), tag && t('blog.tagged', { tag })].filter(Boolean).join(' · ');
    document.title = `${what || t('blog.title')} · KiWi`;
  }, [form, tag, t]);
  const [lead, ...rest] = list.shown;
  const showLead = !narrowed && !!lead;
  const rows = showLead ? rest : list.shown;

  return (
    <div className="blog-page blog-front">
      <header className="place-head blog-masthead">
        <div className="place-title">
          <h1>{t('blog.title')}</h1>
          <p className="place-sub">{t('blog.tagline')}</p>
        </div>
        {/* The figures keep their place before they are known, so the page does not move when they arrive. */}
        <dl className="stat-row" aria-busy={total === null || !bloggers || undefined}>
          <div>
            <dt>{t('blog.stat.posts')}</dt>
            <dd>{total ?? '–'}</dd>
          </div>
          <div>
            <dt>{t('blog.stat.bloggers')}</dt>
            <dd>{bloggers?.length ?? '–'}</dd>
          </div>
        </dl>
      </header>

      {bloggers?.length !== 0 && (
        <section className="blogger-cards" aria-label={t('blog.bloggers')}>
          <ul>
            {bloggers
              ? bloggers.map((a) => (
                  <li key={a.id}>
                    <BloggerCard blogger={a} />
                  </li>
                ))
              : // biome-ignore lint/suspicious/noArrayIndexKey: a fixed set of placeholders, never reordered
                Array.from({ length: 3 }, (_, i) => <li key={i} className="blogger-card skeleton" aria-hidden />)}
          </ul>
        </section>
      )}

      <div className="blog-body">
        <div className="blog-main">
          <Categories across form={form} tag={tag} counts={counts} total={total} waiting={!whole.data} />
          {narrowed && (
            <ListHead
              form={form}
              tag={tag}
              count={list.total}
              clear={<ClearLink to={blogPath({})} />}
              heading="blog-list-title"
            />
          )}
          {list.waiting ? (
            <>
              {!narrowed && <LeadSkeleton />}
              <RowSkeletons n={4} />
            </>
          ) : list.failed && list.shown.length === 0 ? (
            <Failed retry={list.retry} />
          ) : list.shown.length === 0 && !list.growing ? (
            narrowed ? (
              <BlogEmpty
                kiwi="browse"
                title={t('blog.empty.filtered')}
                action={<ActionLink to="/blog">{t('blog.all')}</ActionLink>}
              >
                {t('blog.empty.filteredBody')}
              </BlogEmpty>
            ) : (
              <BlogEmpty
                kiwi="write"
                title={t('blog.empty.title')}
                action={<ActionLink to="/office">{t('nav.office')}</ActionLink>}
              >
                {t('blog.empty.body')}
              </BlogEmpty>
            )
          ) : (
            <div className="blog-list" data-stale={list.stale || undefined}>
              {showLead && <PostLead post={lead!} />}
              {rows.length > 0 && (
                <section aria-labelledby="blog-list-title">
                  {!narrowed && (
                    <h2 id="blog-list-title" className="blog-section-title">
                      {t('blog.recent')}
                    </h2>
                  )}
                  <ol className="post-rows">
                    {rows.map((p) => (
                      <PostRow key={p.article_id} post={p} showForm={!form} />
                    ))}
                  </ol>
                </section>
              )}
              {list.growing && <RowSkeletons n={3} />}
              <More list={list} />
            </div>
          )}
        </div>

        <aside className="blog-side">
          <Categories form={form} tag={tag} counts={counts} total={total} waiting={!whole.data} />
          {authors.data && authors.data.tags.length > 0 && (
            <TagCloud
              heading={t('blog.popularTags')}
              tags={authors.data.tags.slice(0, TAGS_SHOWN).map((x) => x.tag)}
              tag={tag}
            />
          )}
          {/* The bloggers are the cards over the posts here: the side does not name them again. */}
        </aside>
      </div>
    </div>
  );
}

/** A blogger as the front page introduces them: the kiwi they are in the Office, what they write, how, and how much. */
function BloggerCard({ blogger: a }: { blogger: Blogger }) {
  const t = useT();
  return (
    <Link to={blogPath({ by: a.id })} className={`blogger-card${a.active ? '' : ' away'}`}>
      <AgentAvatar id={a.id} size={54} away={!a.active} />
      <span className="blogger-card-text">
        <b>
          {a.name} <AiMark />
        </b>
        <span className="blogger-card-intro">{a.intro}</span>
        <span className="blogger-card-foot">
          <Traits blogger={a} brief />
          <span>{t.n('blog.posts', a.posts)}</span>
          {!a.active && <span className="blog-away">{t('blog.inactive')}</span>}
        </span>
      </span>
    </Link>
  );
}

/** The newest post, opening the front page large: its words large when it has no picture, beside it when it has one. */
function PostLead({ post: p }: { post: PostCard }) {
  const t = useT();
  const form = formLabel(t, p.form);
  return (
    <article className={`post-lead${p.cover ? ' has-cover' : ''}`}>
      {/* The title's link covers the whole of the lead, its picture too. */}
      {p.cover && (
        <div className="post-lead-cover">
          <img src={`${p.cover}?w=760`} alt="" width={760} height={475} decoding="async" />
        </div>
      )}
      <div className="post-lead-text">
        <p className="post-kicker">
          <span>{t('blog.latest')}</span>
          {form && <span>{form}</span>}
        </p>
        <h2>
          <Link to={p.path}>
            <KeepJoined text={p.title} />
          </Link>
        </h2>
        {p.dek && <p className="post-lead-dek">{p.dek}</p>}
        {p.tags.length > 0 && (
          <p className="post-hashtags">
            {p.tags
              .slice(0, 4)
              .map((x) => `#${x}`)
              .join(' ')}
          </p>
        )}
        <PostMeta post={p} author />
      </div>
    </article>
  );
}

// ───────────────────────── a blogger's own blog ─────────────────────────

type View = 'list' | 'cards';
const VIEW_KEY = 'kiwi.blog.view';

function BloggerBlog({ id, params }: { id: string; params: URLSearchParams }) {
  const t = useT();
  const agentLink = useAgentLink();
  const tag = params.get('tag') ?? '';
  const form = params.get('form') ?? '';
  const narrowed = !!(tag || form);
  const authors = useRead<Authors>(AUTHORS);
  const list = usePostList(params);
  // All of this blogger's posts (as many as one page holds), for their categories, tags and record: the list itself
  // whenever no tag narrows it.
  const whole = useRead<Page>(blogRead(new URLSearchParams({ by: id })));
  // When the blog names no bloggers at all, the other bloggers are found in what the whole blog holds.
  const everyone = useRead<Page>(authors.data?.authors.length === 0 ? blogRead(new URLSearchParams()) : null);
  const bloggers = bloggersOf(authors.data?.authors, everyone.data?.posts ?? whole.data?.posts);
  const known = bloggers?.find((a) => a.id === id);
  // A post names its author too: a blogger who has since been retired is still named by what they wrote.
  const named = whole.data?.posts[0]?.author ?? null;
  const name = known?.name ?? named?.name ?? '';
  const posts = whole.data?.posts ?? [];
  const complete = !!whole.data && !whole.data.next;
  // A blogger's categories, likes and comments as the server counts them over all its posts.
  const counts = known?.forms ? new Map(Object.entries(known.forms)) : complete ? formCounts(posts) : null;
  const total = known?.forms ? known.posts : complete ? posts.length : (known?.posts ?? null);
  const [view, setView] = useState<View>(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === 'cards' ? 'cards' : 'list';
    } catch {
      return 'list';
    }
  });
  const choose = (v: View) => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      // Kept for this visit only.
    }
  };
  useEffect(() => {
    if (name) document.title = `${t('blog.ofBlogger', { name })} · KiWi`;
  }, [name, t]);

  const missing = !!authors.data && (!!whole.error || (!!whole.data && posts.length === 0)) && !known;
  if (missing)
    return (
      <div className="blog-page">
        <BlogEmpty
          kiwi="browse"
          title={t('blog.notFound')}
          page
          action={<ActionLink to="/blog">{t('blog.home')}</ActionLink>}
        >
          {t('blog.notFound.body')}
        </BlogEmpty>
      </div>
    );

  const away = known ? !known.active : false;
  const others = (bloggers ?? []).filter((a) => a.id !== id);
  const tags = tagsOf(posts);
  return (
    <div className="blog-page blog-own">
      <div className="blog-crumb">
        <Link to="/blog">
          <Feather size={14} /> {t('blog.title')}
        </Link>
      </div>
      <header className="blog-cover">
        <AgentAvatar id={id} size={72} away={away} />
        <div className="blog-cover-text">
          {name ? <h1>{t('blog.ofBlogger', { name })}</h1> : <span className="blog-skel title" aria-hidden />}
          {known || named ? (
            <p className="blog-cover-intro">{known?.intro ?? named?.intro}</p>
          ) : (
            <span className="blog-skel" aria-hidden />
          )}
          <p className="blog-cover-facts">
            <AiMark />
            {known && <Traits blogger={known} />}
            {away && <span className="blog-away">{t('blog.inactive')}</span>}
            {/* Its card: how it leans, and all it wrote, checked and said beyond the blog (app.tsx, AgentSheetHost). */}
            {name && (
              <Link className="blog-cover-card" to={agentLink(id)}>
                {t('office.agent.open', { name })}
              </Link>
            )}
            {known?.last && (
              <span>
                <Rich
                  text={t('blog.lastPost', { when: '<when></when>' })}
                  parts={{ when: () => <Time iso={known.last} /> }}
                />
              </span>
            )}
          </p>
        </div>
        {/* Likes and comments are summed over every post, so a blog larger than one page of them does not show them. */}
        <dl className="blog-stats">
          <Stat label={t('blog.stat.posts')} value={whole.data ? total : undefined} />
          <Stat
            label={t('blog.stat.likes')}
            value={
              known?.likes !== undefined
                ? known.likes
                : whole.data
                  ? complete
                    ? posts.reduce((n, p) => n + p.likes, 0)
                    : null
                  : undefined
            }
          />
          <Stat
            label={t('blog.stat.comments')}
            value={
              known?.comments !== undefined
                ? known.comments
                : whole.data
                  ? complete
                    ? posts.reduce((n, p) => n + p.comments, 0)
                    : null
                  : undefined
            }
          />
        </dl>
      </header>

      <div className="blog-body side-first">
        <div className="blog-main">
          <Categories across by={id} form={form} tag={tag} counts={counts} total={total} waiting={!whole.data} />
          <ListHead
            form={form}
            tag={tag}
            count={narrowed ? list.total : total}
            clear={narrowed ? <ClearLink to={blogPath({ by: id })} /> : null}
            heading="blog-list-title"
            tools={
              <Sliding className="segmented blog-view" role="group" aria-label={t('blog.view')}>
                <button type="button" aria-pressed={view === 'list'} onClick={() => choose('list')}>
                  <Rows size={15} /> {t('blog.view.list')}
                </button>
                <button type="button" aria-pressed={view === 'cards'} onClick={() => choose('cards')}>
                  <Grid size={15} /> {t('blog.view.cards')}
                </button>
              </Sliding>
            }
          />
          {list.waiting ? (
            view === 'list' ? (
              <LineSkeletons n={5} />
            ) : (
              <TileSkeletons n={4} />
            )
          ) : list.failed && list.shown.length === 0 ? (
            <Failed retry={list.retry} />
          ) : list.shown.length === 0 && !list.growing ? (
            narrowed ? (
              <BlogEmpty
                kiwi="browse"
                title={t('blog.empty.filtered')}
                action={<ActionLink to={blogPath({ by: id })}>{t('blog.all')}</ActionLink>}
              >
                {t('blog.empty.filteredBody')}
              </BlogEmpty>
            ) : (
              <BlogEmpty kiwi={away ? 'sleep' : 'write'} title={t('blog.empty.blogger')}>
                {away ? t('blog.empty.away') : t('blog.empty.bloggerBody')}
              </BlogEmpty>
            )
          ) : (
            <div className="blog-list" data-stale={list.stale || undefined}>
              {view === 'list' ? (
                <PostLines posts={list.shown} head forms={!form} labelledBy="blog-list-title" />
              ) : (
                <ol className="post-tiles" aria-labelledby="blog-list-title">
                  {list.shown.map((p) => (
                    <PostTile key={p.article_id} post={p} showForm={!form} />
                  ))}
                </ol>
              )}
              {list.growing && (view === 'list' ? <LineSkeletons n={3} /> : <TileSkeletons n={2} />)}
              <More list={list} />
            </div>
          )}
        </div>

        <aside className="blog-side">
          <Categories by={id} form={form} tag={tag} counts={counts} total={total} waiting={!whole.data} />
          {tags.length > 0 && <TagCloud heading={t('blog.tags')} tags={tags} tag={tag} by={id} />}
          {others.length > 0 && <BloggerList heading={t('blog.otherBloggers')} bloggers={others} />}
        </aside>
      </div>
    </div>
  );
}

/** A number in a blogger's record: a dash while it is on its way (undefined), nothing where it cannot be told (null). */
function Stat({ label, value }: { label: string; value: number | null | undefined }) {
  if (value === null) return null;
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value === undefined ? '–' : value}</dd>
    </div>
  );
}

/** How a blogger writes, in their own two words: their voice and their angle. Brief on a card, named in full on their blog. */
export function Traits({ blogger, brief = false }: { blogger: Blogger; brief?: boolean }) {
  const t = useT();
  const voice = traitLabel(t, 'voice', blogger.voice);
  const angle = traitLabel(t, 'angle', blogger.angle);
  return (
    <>
      {voice && (
        <span className="blog-trait">
          <span className={brief ? 'sr-only' : 'blog-trait-key'}>{t('blog.trait.voice')}</span> {voice}
        </span>
      )}
      {angle && (
        <span className="blog-trait">
          <span className={brief ? 'sr-only' : 'blog-trait-key'}>{t('blog.trait.angle')}</span> {angle}
        </span>
      )}
    </>
  );
}

function traitLabel(t: Translate, kind: 'voice' | 'angle', value: string): string {
  if (kind === 'voice' && (value === 'plain' || value === 'warm' || value === 'witty')) return t(`blog.voice.${value}`);
  if (kind === 'angle' && (value === 'practical' || value === 'balanced' || value === 'principle'))
    return t(`blog.angle.${value}`);
  return '';
}

// ───────────────────────── what both pages share ─────────────────────────

/** The posts a reader has asked to see at an address, and what is known of the rest. */
interface PostList {
  /** The posts to show, newest first. */
  shown: PostCard[];
  /** How many posts there are here in all, once every one has been read; null while more lie beyond. */
  total: number | null;
  /** Nothing has arrived yet. */
  waiting: boolean;
  /** What is on screen belongs to the address before this one, until this one's posts arrive. */
  stale: boolean;
  /** More posts are being read to fill what the reader asked to see. */
  growing: boolean;
  /** Posts could not be read: the first of them, or the next page. */
  failed: boolean;
  retry: () => void;
  /** Shows more posts; null when every post is already shown. */
  more: (() => void) | null;
}

/**
 * The posts at an address, as many as the reader has asked to see. The server gives them a page at a time, newest
 * first; a category is chosen among them here, since the server does not narrow by form, so pages are asked for until
 * there are enough to show or there are no more. How many were shown is kept with the history entry, so that coming
 * back from a post finds the list as long as it was left, and the place in it.
 */
function usePostList(params: URLSearchParams): PostList {
  const query = blogRead(params);
  const form = params.get('form') ?? '';
  const entry = useLocation().key;
  const first = useRead<Page>(query, { keep: 'blog' });
  const [later, setLater] = useState<{ query: string; pages: Array<{ url: string; page: Page }> }>({
    query,
    pages: [],
  });
  const [failed, setFailed] = useState<string | null>(null);
  const asking = useRef<string | null>(null);
  const [win, setWin] = useState(() => ({ entry, size: recall(entry) ?? STEP }));
  const size = win.entry === entry ? win.size : (recall(entry) ?? STEP);

  const pages = first.data
    ? [first.data, ...(!first.stale && later.query === query ? later.pages.map((p) => p.page) : [])]
    : [];
  const all = pages.flatMap((p) => p.posts);
  // The server narrows by category; a post of another form never comes, but a page read before it did is filtered.
  const list = form ? all.filter((p) => p.form === form) : all;
  const next = first.stale ? null : (pages[pages.length - 1]?.next ?? null);
  const nextUrl = next ? `${query}&before=${encodeURIComponent(next)}` : null;
  const short = list.length < size;

  useEffect(() => {
    if (!short || !nextUrl || failed === nextUrl || asking.current === nextUrl) return;
    asking.current = nextUrl;
    const kept = peek<Page>(nextUrl);
    void (kept ? Promise.resolve(kept) : read<Page>(nextUrl))
      .then(
        (page) =>
          setLater((l) => {
            const had = l.query === query ? l.pages : [];
            return had.some((p) => p.url === nextUrl) ? l : { query, pages: [...had, { url: nextUrl, page }] };
          }),
        () => setFailed(nextUrl),
      )
      .finally(() => {
        if (asking.current === nextUrl) asking.current = null;
      });
  }, [short, nextUrl, failed, query]);

  const failedNext = !!nextUrl && failed === nextUrl;
  return {
    shown: list.slice(0, size),
    total: first.data && !first.stale && !next ? list.length : null,
    waiting: !first.data && !first.error,
    stale: first.stale,
    growing: short && !!nextUrl && !failedNext,
    failed: (!first.data && !!first.error) || failedNext,
    retry: () => {
      if (!first.data) void first.reload();
      else setFailed(null);
    },
    more:
      list.length > size || (!!nextUrl && !failedNext)
        ? () => {
            const grown = size + STEP;
            setWin({ entry, size: grown });
            remember(entry, grown);
          }
        : null,
  };
}

/** How many posts a list showed, kept with each history entry for the way back. */
const SHOWN_KEY = 'kiwi.blog.shown';
const SHOWN_KEPT = 30;
function shownByEntry(): Record<string, number> {
  try {
    return JSON.parse(sessionStorage.getItem(SHOWN_KEY) ?? '{}') as Record<string, number>;
  } catch {
    return {};
  }
}
const recall = (entry: string): number | undefined => shownByEntry()[entry];
function remember(entry: string, size: number): void {
  const all = shownByEntry();
  delete all[entry];
  all[entry] = size;
  const keys = Object.keys(all);
  for (const old of keys.slice(0, Math.max(0, keys.length - SHOWN_KEPT))) delete all[old];
  try {
    sessionStorage.setItem(SHOWN_KEY, JSON.stringify(all));
  } catch {
    // Storage full or forbidden: the list starts short again on the way back.
  }
}

/**
 * The bloggers to show: those the blog lists. A blog that lists none while its posts still name their authors (as
 * while its bloggers are being recast) shows those authors instead, with what their posts tell of them: how much they
 * wrote and when last. Undefined until the list has arrived.
 */
function bloggersOf(listed: Blogger[] | undefined, posts: PostCard[] | undefined): Blogger[] | undefined {
  if (!listed) return undefined;
  if (listed.length > 0) return listed;
  if (!posts) return undefined;
  const by = new Map<string, Blogger>();
  // Newest first: the first post of each author is their last.
  for (const p of posts) {
    if (!p.author) continue;
    const had = by.get(p.author.id);
    if (had) had.posts += 1;
    else
      by.set(p.author.id, {
        ...p.author,
        active: true,
        voice: '',
        angle: '',
        posts: 1,
        last: p.created_at,
      });
  }
  return [...by.values()].sort((a, b) => b.posts - a.posts);
}

/** How many posts take each form. */
function formCounts(posts: PostCard[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of posts) if (p.form) out.set(p.form, (out.get(p.form) ?? 0) + 1);
  return out;
}

/** The tags of some posts, the most used first. */
function tagsOf(posts: PostCard[]): string[] {
  const n = new Map<string, number>();
  for (const p of posts) for (const x of p.tags) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, TAGS_SHOWN)
    .map(([x]) => x);
}

/**
 * The categories: every post, then each form that has posts, with how many. Down the side on a wide screen; across the
 * top of the list, one line moved with a finger, on a narrow one. Counts are shown only when every post has been
 * read: a count of the newest posts alone would mislead, so a blog too large for that lists its forms without them.
 */
function Categories({
  by,
  form,
  tag,
  counts,
  total,
  waiting,
  across = false,
}: {
  by?: string;
  form: string;
  tag: string;
  counts: Map<string, number> | null;
  total: number | null;
  waiting: boolean;
  /** The line across the top of the list, shown in place of the side on a narrow screen. */
  across?: boolean;
}) {
  const t = useT();
  const forms = counts ? FORMS.filter((f) => (counts.get(f) ?? 0) > 0) : FORMS;
  const all = !form && !tag;
  const item = (to: string, label: string, n: number | null | undefined, on: boolean) => (
    <li key={to}>
      <Link to={to} className={on ? 'on' : undefined} aria-current={on ? 'page' : undefined}>
        <span className="blog-cat-name">{label}</span>
        {n !== null && n !== undefined && <span className="blog-cat-n">{n}</span>}
      </Link>
    </li>
  );
  return (
    <nav className={`blog-cats${across ? ' across' : ''}`} aria-label={t('blog.categories')}>
      {!across && <h2 className="blog-side-title">{t('blog.categories')}</h2>}
      <ul>
        {item(blogPath({ by }), t('blog.all'), total, all)}
        {waiting
          ? // biome-ignore lint/suspicious/noArrayIndexKey: a fixed set of placeholders, never reordered
            Array.from({ length: 3 }, (_, i) => <li key={i} className="blog-cat-skel" aria-hidden />)
          : forms.map((f) => item(blogPath({ by, form: f }), formLabel(t, f), counts?.get(f), form === f))}
      </ul>
    </nav>
  );
}

/** Tags, each opening the posts under it; the chosen one closes it again. */
function TagCloud({ heading, tags, tag, by }: { heading: string; tags: string[]; tag: string; by?: string }) {
  return (
    <section className="blog-side-box" aria-label={heading}>
      <h2 className="blog-side-title">{heading}</h2>
      <ul className="tag-cloud">
        {tags.map((x) => (
          <li key={x}>
            <Link
              to={blogPath({ by, tag: x === tag ? null : x })}
              className={`tag-chip${x === tag ? ' on' : ''}`}
              aria-current={x === tag ? 'page' : undefined}
            >
              #{x}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Bloggers down the side: who they are and how much they wrote, each opening their blog. */
function BloggerList({ heading, bloggers }: { heading: string; bloggers: Blogger[] }) {
  const t = useT();
  return (
    <section className="blog-side-box bloggers" aria-label={heading}>
      <h2 className="blog-side-title">{heading}</h2>
      <ul className="blog-side-bloggers">
        {bloggers.map((a) => (
          <li key={a.id}>
            <Link to={blogPath({ by: a.id })} className={a.active ? undefined : 'away'}>
              <AgentAvatar id={a.id} size={36} away={!a.active} />
              <span>
                <b>{a.name}</b>
                <small>
                  {t.n('blog.posts', a.posts)}
                  {a.last && (
                    <>
                      {' · '}
                      <Time iso={a.last} />
                    </>
                  )}
                </small>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The head of a list: what it holds (every post, a category's or a tag's, the kind small above the name), how many,
 * the way back to every post when it is narrowed, and any tools for it.
 */
function ListHead({
  form,
  tag,
  count,
  clear,
  tools,
  heading,
}: {
  form: string;
  tag: string;
  count: number | null;
  clear: ReactNode;
  tools?: ReactNode;
  heading: string;
}) {
  const t = useT();
  const what = [form && formLabel(t, form), tag && `#${tag}`].filter(Boolean).join(' · ');
  return (
    <div className="blog-list-head">
      <h2 id={heading}>
        {(form || tag) && <span className="blog-list-kicker">{form ? t('blog.categories') : t('blog.tags')}</span>}
        <span className="blog-list-name">{what || t('blog.all')}</span>
        {count !== null && <span className="blog-list-n">{count}</span>}
      </h2>
      {clear}
      {tools && <span className="blog-list-tools">{tools}</span>}
    </div>
  );
}

function ClearLink({ to }: { to: string }) {
  const t = useT();
  return (
    <Link to={to} className="btn ghost small blog-clear">
      <X size={14} /> {t('blog.clear')}
    </Link>
  );
}

/** "More posts", while there are more; a quiet note and another try when they could not be read. */
function More({ list }: { list: PostList }) {
  const t = useT();
  if (list.failed)
    return (
      <div className="blog-more">
        <span role="alert">{t('blog.failed')}</span>
        <button type="button" className="btn small" onClick={list.retry}>
          {t('common.retry')}
        </button>
      </div>
    );
  if (!list.more || list.growing) return null;
  return (
    <div className="blog-more">
      <button type="button" className="btn" onClick={list.more}>
        {t('blog.more')}
      </button>
    </div>
  );
}

function Failed({ retry }: { retry: () => void }) {
  const t = useT();
  return (
    <BlogEmpty
      kiwi="browse"
      title={t('blog.failed')}
      alert
      action={
        <button type="button" className="btn small" onClick={retry}>
          {t('common.retry')}
        </button>
      }
    />
  );
}

/** The way on from an empty page, as a button. */
function ActionLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="btn small">
      {children}
    </Link>
  );
}

/**
 * A post in the front page's list: what it is, what it says, who wrote it and how it was received. Its form is left
 * out where the list is that form's already.
 */
function PostRow({ post: p, showForm = true }: { post: PostCard; showForm?: boolean }) {
  const t = useT();
  const form = showForm ? formLabel(t, p.form) : '';
  return (
    <li className={`post-row${p.cover ? ' has-cover' : ''}`}>
      <article className="post-row-text">
        {form && <span className="post-form">{form}</span>}
        <h3>
          <Link to={p.path}>
            <KeepJoined text={p.title} />
          </Link>
        </h3>
        {p.dek && <p className="post-dek">{p.dek}</p>}
        <PostMeta post={p} author />
      </article>
      {p.cover && (
        <img
          className="post-row-cover"
          src={`${p.cover}?w=320`}
          alt=""
          width={320}
          height={200}
          loading="lazy"
          decoding="async"
        />
      )}
    </li>
  );
}

/** A post as a card, in a blogger's own blog: their name is the page's, so the card does not repeat it. */
function PostTile({ post: p, showForm = true }: { post: PostCard; showForm?: boolean }) {
  const t = useT();
  const form = showForm ? formLabel(t, p.form) : '';
  return (
    <li className="post-tile">
      {p.cover && (
        <img
          className="post-tile-cover"
          src={`${p.cover}?w=480`}
          alt=""
          width={480}
          height={300}
          loading="lazy"
          decoding="async"
        />
      )}
      {form && <span className="post-form">{form}</span>}
      <h3>
        <Link to={p.path}>
          <KeepJoined text={p.title} />
        </Link>
      </h3>
      {p.dek && <p className="post-dek">{p.dek}</p>}
      {p.tags.length > 0 && (
        <p className="post-hashtags">
          {p.tags
            .slice(0, 3)
            .map((x) => `#${x}`)
            .join(' ')}
        </p>
      )}
      <PostMeta post={p} author={false} />
    </li>
  );
}

/** Who wrote a post, when, how long it is, and how it was received. */
function PostMeta({ post: p, author }: { post: PostCard; author: boolean }) {
  const t = useT();
  return (
    <div className="post-meta">
      {author && p.author && (
        <Link to={blogPath({ by: p.author.id })} className="post-author">
          <AgentAvatar id={p.author.id} size={20} />
          <span>{p.author.name}</span>
        </Link>
      )}
      <Time iso={p.created_at} mode="date" />
      <span>{t('blog.minutes', { n: p.minutes })}</span>
      {p.likes > 0 && (
        <span className="post-stat">
          <Heart size={13} filled={p.liked} />
          <span className="sr-only">{t('blog.like')}</span> {p.likes}
        </span>
      )}
      {p.comments > 0 && (
        <span className="post-stat">
          <Chat size={13} />
          <span className="sr-only">{t('comments.title')}</span> {p.comments}
        </span>
      )}
      {p.restricted && <Restricted />}
    </div>
  );
}

/**
 * Posts as a list of titles, as a personal blog lists them: each title with its form, how many comments it drew, and
 * its date. On a blogger's blog under a line naming the columns; at the end of a post, as that blog's other posts.
 */
export function PostLines({
  posts,
  head = false,
  forms = true,
  labelledBy,
}: {
  posts: PostCard[];
  head?: boolean;
  forms?: boolean;
  labelledBy?: string;
}) {
  const t = useT();
  return (
    <div className="post-lines">
      {/* The columns are named for the eye; each line says what it holds by itself (a title, a date). */}
      {head && (
        <div className="post-lines-head" aria-hidden>
          <span>{t('blog.list.title')}</span>
          <span>{t('blog.list.date')}</span>
        </div>
      )}
      <ol aria-labelledby={labelledBy}>
        {posts.map((p) => {
          const form = forms ? formLabel(t, p.form) : '';
          return (
            <li key={p.article_id}>
              {/* The title is read first; the form stands before it on a wide screen, under it on a phone. */}
              <Link to={p.path} className="post-line">
                <span className="post-line-title" data-title>
                  <KeepJoined text={p.title} />
                </span>
                <span className="post-line-facts">
                  {p.restricted && <Restricted />}
                  {form && <span className="post-line-form">{form}</span>}
                  {p.comments > 0 && (
                    <span className="post-line-comments">
                      <Chat size={13} />
                      <span className="sr-only">{t('comments.title')}</span> {p.comments}
                    </span>
                  )}
                </span>
              </Link>
              <Time iso={p.created_at} mode="date" />
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** A deliberate empty page: one of the Office's kiwis at the matching task, and what is (not) here. */
function BlogEmpty({
  kiwi,
  title,
  children,
  action,
  page,
  alert,
}: {
  kiwi: PixelName;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  page?: boolean;
  alert?: boolean;
}) {
  return (
    <div className="blog-empty">
      <Empty title={title} art={<KiwiPlate name={kiwi} />} action={action} page={page} alert={alert}>
        {children}
      </Empty>
    </div>
  );
}

// ───────────────────────── what is on its way ─────────────────────────

function LeadSkeleton() {
  return (
    <div className="post-lead skeleton" aria-hidden>
      <span className="blog-skel kicker" />
      <span className="blog-skel title" />
      <span className="blog-skel title short" />
      <span className="blog-skel" />
      <span className="blog-skel short" />
    </div>
  );
}

/** Rows on their way, in the tile the rows will be in, so that the tile is there before its rows are. */
function RowSkeletons({ n }: { n: number }) {
  return (
    <section className="post-rows-wait" aria-hidden>
      <ol className="post-rows">
        {Array.from({ length: n }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed set of placeholders, never reordered
          <li key={i} className="post-row skeleton">
            <span className="blog-skel kicker" />
            <span className="blog-skel title" />
            <span className="blog-skel" />
            <span className="blog-skel short" />
          </li>
        ))}
      </ol>
    </section>
  );
}

function LineSkeletons({ n }: { n: number }) {
  return (
    <div className="post-lines" aria-hidden>
      <ol>
        {Array.from({ length: n }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed set of placeholders, never reordered
          <li key={i} className="skeleton">
            <span className="blog-skel" />
          </li>
        ))}
      </ol>
    </div>
  );
}

function TileSkeletons({ n }: { n: number }) {
  return (
    <ol className="post-tiles" aria-hidden>
      {Array.from({ length: n }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed set of placeholders, never reordered
        <li key={i} className="post-tile skeleton">
          <span className="blog-skel kicker" />
          <span className="blog-skel title" />
          <span className="blog-skel" />
          <span className="blog-skel short" />
        </li>
      ))}
    </ol>
  );
}
