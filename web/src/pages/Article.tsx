import {
  type CSSProperties,
  forwardRef,
  type MouseEvent,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useLocation, useNavigate, useNavigationType, useParams, useSearchParams } from 'react-router-dom';
import { articleId, articlePath, postPath } from '../address';
import {
  type Article,
  type Blogger,
  type CommentView,
  type DocumentView,
  type PostCard,
  post,
  type Segment,
  type SourceDoc,
} from '../api';
import { useSession } from '../app';
import { copyText } from '../clipboard';
import { ArticleBody, type CiteApi, citationOrder, Inline } from '../components/ArticleBody';
import { AiLine, AiSection } from '../components/ai';
import { KiwiMark } from '../components/brand';
import { Comments } from '../components/Comments';
import {
  Alert,
  Chat,
  Check,
  Chevron,
  Contents,
  Diff,
  Doc,
  History,
  KindIcon,
  Link2,
  Lock,
  Pencil,
  Quote as QuoteIcon,
  Refresh,
} from '../components/icons';
import { KiwiMotion, PixelMotion } from '../components/KiwiMotion';
import { ClaimsPanel, KnowledgeState } from '../components/knowledge';
import {
  ContentsBox,
  FoldContext,
  inFolded,
  type OutlineItem,
  OutlineLinks,
  outlineOf,
  useFolds,
} from '../components/Outline';
import { SectionLockProvider, useLocks } from '../components/SectionLocks';
import { Sheet } from '../components/Sheet';
import {
  CitePopover,
  Footnotes,
  type PopHandle,
  type Quote,
  SourceInfobox,
  SourceList,
} from '../components/SourcePanel';
import { SourceRef } from '../components/SourceRef';
import { AgentAvatar, AiMark, LikeButton } from '../components/social';
import { Badge, KeepJoined, Time } from '../components/ui';
import { Rich, type Translate, useT } from '../i18n';
import { duration, useIndicator, usePresence } from '../motion';
import { shownDots, unitOfFormat } from '../passage';
import { useArriving, useRead } from '../reads';
import { blogRead } from '../routes';
import { reportSeen } from '../seen';
import { keepDots } from '../typeset';
import {
  fmtDate,
  fmtDateTime,
  formLabel,
  kindLabel,
  normName,
  pageKindLabel,
  relTime,
  slug,
  stripMarkup,
} from '../util';
import { blogPath, PostLines, Traits } from './Blog';
import { keepPlace, useReaderMode, useRevisionWatch } from './reading';
import { kindName } from './source/words';

/** A post's headings, as its text draws them (unnumbered: a wiki page's are numbered, components/Outline.tsx). */
const headingsOf = (body: string): OutlineItem[] =>
  [...body.matchAll(/^(#{2,3})\s+(.+)$/gm)].map((m) => {
    const text = stripMarkup(m[2]!).replace(/[*_`]/g, '').trim();
    return { id: slug(text), text, depth: m[1]!.length - 1, number: '' };
  });

/**
 * The id of the heading the reader is currently under: the last one that has passed below the
 * header. Worked out at most once a frame, from the headings found once, so that scrolling a
 * long page costs a handful of reads and no layout.
 */
function useActiveHeading(ids: string[]): string | null {
  const [active, setActive] = useState<string | null>(null);
  const key = ids.join('|');
  // biome-ignore lint/correctness/useExhaustiveDependencies: key is the ids as text: ids is a new array each render, and the headings are looked up again only when they change
  useEffect(() => {
    if (ids.length === 0) return setActive(null);
    const marks = ids.map((id) => document.getElementById(id)).filter((el): el is HTMLElement => !!el);
    let frame = 0;
    const look = () => {
      frame = 0;
      // Not drawn yet (the page the server wrote is still in front): nothing can be measured. Look again shortly.
      if (marks[0] && marks[0].offsetParent === null) {
        frame = requestAnimationFrame(look);
        return;
      }
      // Below the sticky header, with a line's worth of margin.
      const line = (document.querySelector('.header')?.getBoundingClientRect().bottom ?? 0) + 48;
      let current: string | null = null;
      for (const el of marks) {
        // A heading inside a folded section is out of sight, and its place is not where it would stand.
        if (inFolded(el)) continue;
        if (el.getBoundingClientRect().top > line) break;
        current = el.id;
      }
      setActive(current);
    };
    const onScroll = () => {
      frame ||= requestAnimationFrame(look);
    };
    look();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [key]);
  return active;
}

/**
 * Scrolls the citations list (the panel beside the text, or the sheet) so that a citation just
 * opened starts near its top, once it is drawn; the page itself does not move.
 */
function bringIntoList(sid: string) {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const item = document.getElementById(`src-${sid}`);
      const box = item?.closest<HTMLElement>('.panel-body, .sheet-body');
      if (!item || !box) return;
      const top = item.getBoundingClientRect().top - box.getBoundingClientRect().top;
      if (top >= 0 && top < box.clientHeight / 4) return;
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      box.scrollTo({ top: box.scrollTop + top - 8, behavior: still ? 'auto' : 'smooth' });
    }),
  );
}

/**
 * Runs `then` in the next frame once the page the server wrote has given way to the app
 * (handover.ts scrolls to "#…" itself when it does, and would undo an earlier scroll).
 */
function afterHandover(then: () => void): () => void {
  const root = document.documentElement;
  let frame = 0;
  const run = () => {
    frame = requestAnimationFrame(then);
  };
  if (!root.classList.contains('ssr-first')) {
    run();
    return () => cancelAnimationFrame(frame);
  }
  const watch = new MutationObserver(() => {
    if (root.classList.contains('ssr-first')) return;
    watch.disconnect();
    run();
  });
  watch.observe(root, { attributes: true, attributeFilter: ['class'] });
  return () => {
    watch.disconnect();
    cancelAnimationFrame(frame);
  };
}

/** Puts focus on a heading the reader was taken to, so that Tab continues from there, without scrolling. */
function focusQuietly(el: HTMLElement) {
  if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
  el.focus({ preventScroll: true });
}

/**
 * The card shown while a citation of a post is hovered (a wiki page's is CitePopover, components/SourcePanel.tsx).
 * Kept out of the page's state so hovering never re-renders the article.
 */
const HoverCard = forwardRef<PopHandle>(function HoverCard(_props, ref) {
  const t = useT();
  const [state, setState] = useState<{
    seg: Segment;
    n: number;
    x: number;
    y: number;
    above: boolean;
  } | null>(null);
  const waiting = useRef(0);
  const hide = useCallback(() => {
    window.clearTimeout(waiting.current);
    setState(null);
  }, []);
  useEffect(() => {
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    };
    window.addEventListener('scroll', hide, { capture: true, passive: true });
    window.addEventListener('keydown', onEscape);
    window.addEventListener('resize', hide);
    return () => {
      window.clearTimeout(waiting.current);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('keydown', onEscape);
      window.removeEventListener('resize', hide);
    };
  }, [hide]);
  useImperativeHandle(ref, () => ({
    show(seg, n, el) {
      hide();
      if (!seg || !el || !n || el.classList.contains('on')) return;
      // Passing over a citation on the way to a different control should not obscure the text.
      const show = () => {
        if (!el.isConnected || el.classList.contains('on')) return;
        const r = el.getBoundingClientRect();
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
        const above = r.bottom + 14 * rem > window.innerHeight && r.top > window.innerHeight / 2;
        setState({
          seg,
          n,
          x: Math.max(12, Math.min(r.left - 20, window.innerWidth - 23.75 * rem - 12)),
          y: above ? r.top - 8 : r.bottom + 8,
          above,
        });
      };
      if (el.matches(':focus-visible')) show();
      else waiting.current = window.setTimeout(show, duration(2));
    },
  }));
  // What was shown last stays for the length of its exit.
  const last = useRef(state);
  if (state) last.current = state;
  const { shown, leaving } = usePresence(!!state);
  const card = state ?? last.current;
  if (!shown || !card) return null;
  const { seg } = card;
  const lines = seg.text.split('\n');
  const body = (lines.length > 1 ? lines.slice(1) : lines).join('\n').replace(/\|\s/g, '').slice(0, 420);
  return (
    <div
      className={`pop${card.above ? ' above' : ''}`}
      role="tooltip"
      data-leaving={leaving || undefined}
      style={{
        left: card.x,
        top: card.y,
        transform: card.above ? 'translateY(-100%)' : undefined,
      }}
    >
      <div className="src">
        <span className="cite on">{card.n}</span>
        <SourceRef source={seg.doc_title} s={seg} unit={unitOfFormat(seg.doc_format)} />
        {!seg.current && <Badge tone="warn">{t('article.panel.before')}</Badge>}
      </div>
      <div className="txt">{body}</div>
    </div>
  );
});

export function ArticlePage() {
  // "/a/<id>-<title>": the title is for people reading the address.
  const { id: ref = '' } = useParams();
  const id = articleId(ref);
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const seq = params.get('seq');
  const { user, canEdit } = useSession();
  const t = useT();
  const { data: arrived, error, reload: load } = useRead<Article>(`/api/articles/${id}${seq ? `?seq=${seq}` : ''}`);
  const article = useArriving(arrived);
  // Sections an editor may lock against automatic editing, on the page as it is now (SectionLocks.tsx).
  const locks = useLocks(article?.id ?? '', article?.revision.is_current ? article.ai : null, () => void load());
  // An overview page lists the document's other pages with a line about each. That line is only
  // in the document's own answer, so it is a second read; it fills the foot of the page.
  const family = useRead<DocumentView>(
    article?.kind === 'doc' && article.document ? `/api/documents/${article.document.id}?passages=0` : null,
  ).data;
  const children = useMemo(
    () => (article && family ? family.articles.filter((x) => x.id !== article.id) : []),
    [article, family],
  );
  const [active, setActive] = useState<string | null>(null);
  // Which of the open citation's marks in the text the reader came from (its supporting words are shown first).
  const [activeMarks, setActiveMarks] = useState<number[]>([]);
  const [panelOpen, setPanelOpen] = useState(false);
  // The claims of the page and what new material did to them (components/knowledge.tsx), opened from its state.
  const [claimsOpen, setClaimsOpen] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  // The text reads as it stands now; what an amendment took out or put in is shown on request
  // (the banner above says the page was amended and offers it), not struck through by default.
  const [showAmendments, setShowAmendments] = useState(() => {
    try {
      return localStorage.getItem('kiwi.amendments') === 'on';
    } catch {
      return false;
    }
  });
  const pop = useRef<PopHandle>(null);
  // Wide: contents, text and citations side by side. Narrower: the text alone, the rest in sheets.
  const mode = useReaderMode();
  const how = useNavigationType();
  // Only a successful edit pushes this marker. Back, Forward and reload should not replay it.
  const [saved, setSaved] = useState(() => (how === 'PUSH' && location.state?.saved === id ? id : null));
  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(null), 3200);
    return () => window.clearTimeout(timer);
  }, [saved]);
  const confirmation = usePresence(saved === id, 2);

  const reader = useRef<HTMLDivElement>(null);
  // A page of the wiki is set as an encyclopedia's: numbered sections the reader may fold, a box of
  // contents, footnotes at its end (a post is read straight through: Blog.tsx).
  const wiki = !!article && pageStyleOf(article) === 'wiki';
  const folds = useFolds(article?.id ?? id);
  const { revealAround } = folds;
  // What was said under the page, as the comments at its end read it (components/Comments.tsx): its count asks nothing more.
  const discussion = useRead<{ comments: CommentView[] }>(
    wiki && article?.revision.is_current ? `/api/comments?page=${encodeURIComponent(article.topic_id)}` : null,
  );
  // Until they are read, the page's own count stands for them, so that the count is there with the page.
  const said = discussion.data?.comments.filter((c) => !c.removed).length ?? article?.comments;

  // biome-ignore lint/correctness/useExhaustiveDependencies: id and seq are the trigger: another page or revision starts with nothing open
  useEffect(() => {
    setActive(null);
    setActiveMarks([]);
    setPanelOpen(false);
    setTocOpen(false);
  }, [id, seq]);
  const shortTitle = article?.short_title;
  // A part of a source is titled with the source's name after its own, as the server titles it (api/seo.ts): "당직근무자의
  // 신고 · 국방부 당직 및 비상근무 예규", not a name that could be any source's part.
  const ofSource =
    article && (article.kind === 'section' || article.kind === 'changes') ? article.document?.title : null;
  useEffect(() => {
    if (shortTitle) document.title = `${shortTitle}${ofSource ? ` · ${ofSource}` : ''} · KiWi`;
  }, [shortTitle, ofSource]);

  // One address per page: a bare id, the title the page had before it was renamed, or the
  // address of a page that was joined into this one (moved_from) becomes the current one
  // without a new entry in the browser's history.
  // A post's is the blog's address, not the wiki's: the one it was opened at, shared by its link-copy button.
  const canonical =
    article && (article.id === id || article.moved_from === id)
      ? (article.kind === 'post' ? postPath : articlePath)(article.id, article.title)
      : null;
  // The address of a topic folded into this page lands on its section here, where the page has one.
  const landing = article && article.moved_from === id && article.moved_anchor ? `#${article.moved_anchor}` : '';
  useEffect(() => {
    if (canonical && decodeURIComponent(location.pathname) !== canonical)
      navigate(`${canonical}${location.search}${location.hash || landing}`, { replace: true });
  }, [canonical, landing, location.pathname, location.search, location.hash, navigate]);

  // Reading the page as it stands counts; studying an old revision does not.
  const readId = article && !seq ? article.id : null;
  useEffect(() => (readId ? reportSeen('article', readId) : undefined), [readId]);

  // A revision published while the page is open is announced, never swapped in: the words the
  // reader is reading stay until they ask for the new ones (reading.ts). Only the page as it
  // stands is watched, not an old revision opened from its history.
  // While the agents are paused a page waiting to be written is not about to change: it is looked at as often as any.
  const watch = useRevisionWatch(
    readId,
    readId ? article!.revision.seq : null,
    !!article?.updating && !article.ai?.paused,
  );
  const [newerLater, setNewerLater] = useState<number | null>(null);
  const showNewer = useCallback(() => void keepPlace(() => load()), [load]);

  const order = useMemo(() => (article ? citationOrder(article.summary, article.body) : []), [article]);
  const segById = useMemo(() => new Map((article?.segments ?? []).map((s) => [s.id, s])), [article]);
  const numberOf = useMemo(() => new Map(order.map((sid, i) => [sid, i + 1])), [order]);
  // The cited passages in the order the text first cites them: kept between draws, so that the
  // footnotes at the end of the page are not drawn again when a citation is opened.
  const citedList = useMemo(
    () => order.map((sid) => segById.get(sid)).filter((s): s is Segment => !!s),
    [order, segById],
  );
  const headings = useMemo(
    () => (article ? (pageStyleOf(article) === 'wiki' ? outlineOf(article.body) : headingsOf(article.body)) : []),
    [article],
  );
  // The most recent edition whose changes show in this article.
  const latestAmendment = useMemo(() => {
    const dated = (article?.amendments ?? []).filter((a) => a.why === 'revision' && a.date);
    const date = dated
      .map((a) => a.date!)
      .sort()
      .pop();
    if (!date) return null;
    const items = dated.filter((a) => a.date === date);
    const titles = [...new Set(items.map((a) => a.document_title).filter(Boolean))];
    // On a page drawn from several documents, say which one was amended.
    const of =
      (article?.sources.length ?? 0) > 1 && titles.length
        ? titles.length > 1
          ? t('article.amended.ofMany', { title: titles[0]!, n: titles.length - 1 })
          : titles[0]!
        : null;
    return {
      date,
      of,
      rule_no: items[0]!.rule_no,
      items,
      page: items.find((a) => a.changes_article_id)?.changes_article_id ?? null,
    };
  }, [article, t]);
  const activeHeading = useActiveHeading(headings.map((h) => h.id));
  const toc = useIndicator<HTMLUListElement>('a.on', article?.id);
  // The contents list is its own scroller when it is longer than the window: keep the current line in view there.
  // biome-ignore lint/correctness/useExhaustiveDependencies: activeHeading is the trigger: the contents line marked current moves with it
  useEffect(() => {
    const link = toc.current?.querySelector<HTMLElement>('a.on');
    const rail = toc.current?.closest<HTMLElement>('.rail');
    if (!link || !rail || rail.scrollHeight <= rail.clientHeight) return;
    const r = link.getBoundingClientRect();
    const box = rail.getBoundingClientRect();
    if (r.top < box.top + 8) rail.scrollBy({ top: r.top - box.top - 8 });
    else if (r.bottom > box.bottom - 8) rail.scrollBy({ top: r.bottom - box.bottom + 8 });
  }, [activeHeading, toc]);

  // The citation that is open is marked wherever it appears in the text. Done on the elements,
  // not through the article's props: opening a source must not draw the whole article again.
  useEffect(() => {
    if (!active || !article) return;
    const marks = reader.current?.querySelectorAll<HTMLElement>(`article [data-cite="${active}"]`) ?? [];
    for (const el of marks) el.classList.add('on');
    return () => {
      for (const el of marks) el.classList.remove('on');
    };
  }, [active, article]);

  // Opening a citation scrolls the citations list, never the page: the reader stays where they were in the text.
  const open = useCallback((sid: string, marks: number[] = []) => {
    const card = pop.current;
    if (card?.hide) card.hide();
    else card?.show(undefined, undefined, null);
    setActive(sid);
    setActiveMarks(marks);
    setPanelOpen(true);
    bringIntoList(sid);
  }, []);
  const toggle = useCallback(
    (sid: string) => {
      setActiveMarks([]);
      if (active === sid) return setActive(null);
      setActive(sid);
      bringIntoList(sid);
    },
    [active],
  );
  const closePanel = useCallback(() => {
    setPanelOpen(false);
    setActive(null);
    setActiveMarks([]);
  }, []);

  // The supporting words of each citation, and what kind of claim each mark stands behind.
  const quotes = useMemo(() => {
    const by = new Map<string, Quote[]>();
    for (const q of article?.quotes ?? []) by.set(q.segment_id, [...(by.get(q.segment_id) ?? []), q]);
    return by;
  }, [article]);
  const claimOf = useMemo(() => new Map((article?.claims ?? []).map((c) => [c.mark, c.kind])), [article]);
  const docById = useMemo(() => new Map((article?.sources ?? []).map((d) => [d.id, d])), [article]);

  const api: CiteApi = useMemo(
    () => ({
      numberOf: (sid) => numberOf.get(sid),
      segment: (sid) => segById.get(sid),
      onHover: (sid, el, marks) =>
        pop.current?.show(sid ? segById.get(sid) : undefined, sid ? numberOf.get(sid) : undefined, el, marks),
      onOpen: open,
      // On a page of the wiki a finger opens a citation's card first, as a footnote opens; the card leads on to the list.
      onTap: wiki
        ? (sid, marks, el) => {
            const seg = segById.get(sid);
            const n = numberOf.get(sid);
            if (seg && n && pop.current?.pin) pop.current.pin(seg, n, el, marks);
            else open(sid, marks);
          }
        : undefined,
      // A forecast or a view is said with whose it is and when, beside its citation; a comparison
      // the AI drew across sources says so. Plain facts carry nothing: a date only where it matters.
      attribution: (sid, marks) => {
        const kinds = new Set(marks.map((m) => claimOf.get(m)));
        if (kinds.has('synthesis')) {
          return (
            <span className="claim-by" title={t('article.claim.synthesis.hint')}>
              {t('article.claim.synthesis')}
            </span>
          );
        }
        const kind = kinds.has('forecast') ? 'forecast' : kinds.has('opinion') ? 'opinion' : null;
        if (!kind) return null;
        const doc = docById.get(segById.get(sid)?.document_id ?? '');
        const who = [doc?.issuer, doc?.issued ? fmtDate(doc.issued) : ''].filter(Boolean).join(', ');
        return who ? <span className="claim-by">{t(`article.claim.${kind}`, { who })}</span> : null;
      },
    }),
    [numberOf, segById, open, claimOf, docById, t, wiki],
  );

  // An address with "#src-<passage>" opens the page with that citation open, at the place in the
  // text that first cites it. "#<heading>" from another page is scrolled to here (the router does
  // not); one followed inside the page, or Back, is the browser's own, unless the place is in a
  // section the reader folded. Either way the sections around the place open first.
  const hash = location.hash;
  const ready = !!article;
  // biome-ignore lint/correctness/useExhaustiveDependencies: acts on the address (its hash, a new visit) once the page is there; numberOf, open and the folds change with each newer revision or fold, which must not take the reader back to the hash
  useEffect(() => {
    if (!ready || !hash) return;
    const target = decodeURIComponent(hash.slice(1));
    const cited = target.startsWith('src-') ? target.slice(4) : null;
    if (cited && !numberOf.has(cited)) return;
    if (cited) open(cited);
    const find = () =>
      cited
        ? reader.current?.querySelector<HTMLElement>(`article [data-cite="${CSS.escape(cited)}"]`)
        : document.getElementById(target);
    const first = how !== 'POP' || location.key === 'default';
    if (!first) {
      const el = find();
      if (el && inFolded(el)) {
        revealAround(el);
        el.scrollIntoView({ block: cited ? 'center' : 'start' });
      }
      return;
    }
    return afterHandover(() => {
      const el = find();
      if (!el) return;
      revealAround(el);
      el.scrollIntoView({ block: cited ? 'center' : 'start' });
      if (!cited && el.matches('h2, h3, h4')) focusQuietly(el);
    });
  }, [ready, hash, location.key]);

  // A heading chosen in the contents (the box, or the list beside the text): its section and those
  // around it open, and the page goes there as an address of its own, so that Back returns.
  const goTo = useCallback(
    (hid: string, e: MouseEvent<HTMLAnchorElement>) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      revealAround(document.getElementById(hid));
      navigate(`${location.pathname}${location.search}#${hid}`);
    },
    [revealAround, navigate, location.pathname, location.search],
  );
  // A footnote's number: back to where the text first cites it, which is pointed out a moment.
  const backToText = useCallback(
    (sid: string) => {
      const el = reader.current?.querySelector<HTMLElement>(`article [data-cite="${CSS.escape(sid)}"]`);
      if (!el) return;
      revealAround(el);
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
      el.focus({ preventScroll: true });
      el.classList.remove('flash');
      void el.offsetWidth;
      el.classList.add('flash');
      el.addEventListener('animationend', () => el.classList.remove('flash'), { once: true });
    },
    [revealAround],
  );

  // Choosing a heading in the contents sheet: the sheet closes, then the page goes there.
  const goingTo = useRef<string | null>(null);
  const chooseHeading = useCallback((hid: string) => {
    goingTo.current = hid;
    setTocOpen(false);
  }, []);
  const afterContents = useCallback(() => {
    const hid = goingTo.current;
    goingTo.current = null;
    if (!hid) return;
    revealAround(document.getElementById(hid));
    navigate(`${location.pathname}${location.search}#${hid}`);
  }, [navigate, location.pathname, location.search, revealAround]);

  if (error && !article) {
    return (
      <div className="page page-narrow center-note">
        <h1>{t('article.missing.title')}</h1>
        <p>{t('article.missing.body')}</p>
      </div>
    );
  }
  if (!article) return <ArticleSkeleton />;

  const multiDoc = article.sources.length > 1;
  const cited = citedList;
  const uncited = article.segments.filter((s) => !numberOf.has(s.id));
  const superseded = cited.filter((s) => !s.current).length;
  const latest = article.sources
    .map((s) => s.issued)
    .filter(Boolean)
    .sort()
    .pop();
  // As of when the page's content is (the server's answer, else its sources' latest date), and
  // the revision that last changed what it says: a rewrite of its links alone does not count.
  const asOf = article.as_of ?? latest;
  const content = article.content_revision ?? {
    ...article.revision,
    prev_seq: article.revision.seq > 1 ? article.revision.seq - 1 : null,
    change_kind: '',
  };
  // What that change was, when its note says more than "written again".
  // A page across sources says whose views it sets side by side, and from when to when.
  const voices = article.kind === 'synthesis' ? voicesOf(t, article.sources) : '';
  const stats = article.revision.stats as {
    coverage?: number;
    verify?: { checked?: number; fix?: number; cite?: number; drop?: number };
  };
  const staleLines = (article.human ?? []).filter((h) => h.stale).length;
  const siblings = article.family.filter((f) => f.kind !== 'changes');
  // Other names only: the page's own title is not one of them. A name that is another page's title leads there.
  const own = new Set([normName(article.title), normName(article.short_title)]);
  const aliases = article.aliases.filter((a) => !own.has(normName(a))).slice(0, 8);
  // Which document was amended and under what number, for the line under the title.
  const amendedWhat = latestAmendment
    ? [
        latestAmendment.of ? t('article.amended.title', { title: latestAmendment.of }) : '',
        latestAmendment.rule_no ?? '',
      ]
        .filter(Boolean)
        .join(' ')
    : '';
  const changes = article.family.filter((f) => f.kind === 'changes');

  const wide = mode === 'wide';
  const hasContents = headings.length > 1 || siblings.length > 1 || changes.length > 0;
  // What kind of writing the page is, and so how it is laid out: an entry of the wiki (on a source, a concept),
  // a blog post (written across sources), or a research report (written from the wiki and the blog).
  const style = pageStyleOf(article);
  const minutes = readingMinutes(`${article.summary}\n${article.body}`);
  // A blog post opens on a picture of its subject: the one its blogger chose, else the first figure it cites.
  // Only a picture with its size is a cover: a passage of text chosen as one (an older post's) is passed over.
  const isPicture = (x: Segment | undefined): x is Segment => x?.kind === 'figure' && !!x.media;
  const chosenCover = segById.get(article.post?.cover ?? '');
  const cover =
    style === 'blog'
      ? isPicture(chosenCover)
        ? chosenCover
        : order.map((sid) => segById.get(sid)).find(isPicture)
      : undefined;
  const writer =
    article.revision.author_type === 'user'
      ? t('edit.byline', { name: article.revision.author_name ?? t('people.editor') })
      : (article.revision.author_name ?? t('article.byAI'));
  // The page's contents and the pages beside it: in the rail when there is room, else in a sheet,
  // where choosing a heading closes the sheet first and then goes there.
  const contents = (inSheet: boolean) => (
    <>
      {headings.length > 1 && (
        // In the rail from the first moment, where the window has room for one: the box of contents in the text is
        // then for narrower windows only (styles.css, .wiki-top > .toc-box), and every page of the wiki has the same
        // three columns, its contents and its source's pages at the left.
        <div className="rail-contents">
          {!inSheet && <h2>{t('article.toc')}</h2>}
          <OutlineLinks
            items={headings}
            active={activeHeading}
            listRef={toc}
            onGo={
              inSheet
                ? (hid, e) => {
                    e.preventDefault();
                    chooseHeading(hid);
                  }
                : wiki
                  ? goTo
                  : undefined
            }
          />
        </div>
      )}
      {siblings.length > 1 && (
        <>
          <h2>{t('article.rail.family')}</h2>
          <ul>
            {siblings.map((f) => (
              <li key={f.id}>
                <Link to={`/a/${f.id}`} className={f.id === article.id ? 'on' : ''}>
                  {f.kind === 'doc' ? t('article.rail.overview') : f.short_title}
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
      {changes.length > 0 && (
        <>
          <h2>{t('kind.changes')}</h2>
          <ul>
            {changes.map((f) => (
              <li key={f.id}>
                <Link to={`/a/${f.id}`} className={f.id === article.id ? 'on' : ''}>
                  {f.short_title}
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
  const sources = (
    <SourceList
      article={article}
      cited={cited}
      uncited={uncited}
      active={active}
      activeMarks={activeMarks}
      quotes={quotes}
      api={api}
      onToggle={toggle}
    />
  );
  const newer = watch.newer !== null && watch.newer !== newerLater ? watch.newer : null;

  return (
    <div
      className="reader"
      ref={reader}
      data-mode={mode}
      data-style={style}
      data-panel={(mode === 'medium' && panelOpen) || undefined}
    >
      {/* A blog post is read straight through, in one column: its contents are in the dock, not in a rail. */}
      {wide && style !== 'blog' && (
        <aside className="rail" aria-label={t('article.toc')}>
          {contents(false)}
        </aside>
      )}

      <article>
        <header className="article-head">
          {style === 'wiki' ? (
            <WikiHead
              article={article}
              cited={cited.length}
              asOf={asOf}
              voices={voices}
              aliases={aliases}
              updated={content.created_at}
              canEdit={canEdit}
              said={said}
              onClaims={() => setClaimsOpen(true)}
            />
          ) : (
            <>
              <div className="crumb">
                <KindIcon kind={article.kind} />
                {style === 'blog' ? (
                  <Link to="/blog">{t('blog.title')}</Link>
                ) : (
                  <span>{kindLabel(t, article.kind)}</span>
                )}
                {(style === 'blog' ? formLabel(t, article.post?.form) : pageKindLabel(t, article.page_kind)) && (
                  <>
                    <span aria-hidden>·</span>
                    {/* A post's form is a category of its blogger's blog, as a blog names one above a post's title. */}
                    {style === 'blog' ? (
                      <Link to={blogPath({ by: article.post?.by?.id, form: article.post?.form })}>
                        {formLabel(t, article.post?.form)}
                      </Link>
                    ) : (
                      <span>{pageKindLabel(t, article.page_kind)}</span>
                    )}
                  </>
                )}
                {article.document && article.kind !== 'doc' && (
                  <>
                    <Chevron size={12} />
                    <Link
                      to={`/a/${article.overview?.id ?? article.family.find((f) => f.kind === 'doc')?.id ?? article.id}`}
                      title={article.overview?.summary || undefined}
                    >
                      {article.document.title}
                    </Link>
                  </>
                )}
                {article.restricted && (
                  <span
                    className="chip"
                    title={t('article.restricted.hint', {
                      sources:
                        article.sources
                          .filter((s) => s.restricted)
                          .map((s) => s.title)
                          .join(', ') || t('article.restricted.byClearance'),
                    })}
                  >
                    <Lock size={11} /> {t('doc.restricted')}
                  </span>
                )}
              </div>
              <h1>
                <KeepJoined text={article.short_title} />
              </h1>
              {style === 'blog' && article.summary && (
                <p className="dek">
                  <Inline text={article.summary} article={article} api={api} />
                </p>
              )}
              {style === 'blog' && article.post?.by && (
                <div className="post-byline">
                  <Link to={blogPath({ by: article.post.by.id })} className="post-byline-who">
                    <AgentAvatar id={article.post.by.id} size={36} away={!article.post.by.active} />
                    <span>
                      <b>
                        {article.post.by.name} <AiMark />
                      </b>
                      <small>
                        <Time iso={article.created_at ?? content.created_at} mode="date" />
                        {' · '}
                        {t('blog.minutes', { n: article.post.minutes || minutes })}
                        {content.seq > 1 && (
                          <>
                            {' · '}
                            <Rich
                              text={t('article.updated', { when: '<when></when>' })}
                              parts={{ when: () => <Time iso={content.created_at} /> }}
                            />
                          </>
                        )}
                      </small>
                    </span>
                  </Link>
                  <CopyLink small />
                </div>
              )}
              {aliases.length > 0 && (
                <div className="aka">
                  <Rich
                    text={t('article.aka', { names: '<names></names>' })}
                    parts={{
                      names: () =>
                        aliases.map((a, i) => {
                          const page = article.links[normName(a)];
                          return (
                            <span key={a}>
                              {i > 0 && ' · '}
                              {page && page.id !== article.id ? <Link to={`/a/${page.id}`}>{a}</Link> : a}
                            </span>
                          );
                        }),
                    }}
                  />
                </div>
              )}
              {(article.see_also?.length ?? 0) > 0 && (
                <div className="aka">
                  <Rich
                    text={t('article.seeAlso', { names: '<names></names>' })}
                    parts={{
                      names: () =>
                        article.see_also!.map((p, i) => (
                          <span key={p.id}>
                            {i > 0 && ' · '}
                            <Link to={articlePath(p.id, p.title)}>{p.short_title ?? p.title}</Link>
                          </span>
                        )),
                    }}
                  />
                </div>
              )}
              <div className={`byline${style === 'blog' ? ' quiet' : ''}`}>
                <span className="facts">
                  {article.revision.author_type === 'user' ? (
                    <span className="item">
                      <Pencil size={14} />{' '}
                      {t('edit.byline', { name: article.revision.author_name ?? t('people.editor') })}
                    </span>
                  ) : (
                    <span className="item writer" title={article.revision.model ?? ''}>
                      <span className="writer-mark" aria-hidden>
                        <KiwiMark size={18} />
                      </span>
                      {writer}
                    </span>
                  )}
                  {/* Two facts when the page draws on more than one source, each with the row's own dot before it. */}
                  <span className="item">{t.n('article.sources', cited.length)}</span>
                  {multiDoc && <span className="item">{t.n('article.documents', article.sources.length)}</span>}
                  {voices ? (
                    <span className="item">{voices}</span>
                  ) : (
                    asOf && <span className="item">{t('article.asOf', { date: fmtDate(asOf) })}</span>
                  )}
                  {/* A post says when it was written and changed in its byline, above. */}
                  {style !== 'blog' && (
                    <span className="item">
                      <Rich
                        text={t(content.seq > 1 ? 'article.updated' : 'article.written', { when: '<when></when>' })}
                        parts={{ when: () => <Time iso={content.created_at} /> }}
                      />
                    </span>
                  )}
                  {article.revision.is_current && (
                    <KnowledgeState status={article.knowledge} onOpen={() => setClaimsOpen(true)} />
                  )}
                </span>
                <span className="actions">
                  {canEdit && article.revision.is_current && (
                    <Link className="btn small" to={`/a/${article.id}/edit`}>
                      <Pencil size={14} /> {t('edit.action')}
                    </Link>
                  )}
                  <Link className="btn ghost small" to={`/a/${article.id}/history`}>
                    <History size={14} />{' '}
                    {article.revision.count > 1
                      ? t('article.historyCount', { n: article.revision.count })
                      : t('article.history')}
                  </Link>
                  {article.document && (
                    <Link className="btn ghost small" to={`/d/${article.document.id}`}>
                      <Doc size={14} /> {t('kind.source')}
                    </Link>
                  )}
                  {article.kind === 'changes' && article.document && article.version_id && (
                    <Link className="btn ghost small" to={`/d/${article.document.id}/compare/${article.version_id}`}>
                      <Diff size={14} /> {t('compare.title')}
                    </Link>
                  )}
                </span>
              </div>
            </>
          )}
          {latestAmendment && (
            <div className="amend-line">
              <Diff size={14} />
              <span>
                <b>
                  {amendedWhat
                    ? t('article.amended.of', { date: fmtDate(latestAmendment.date), what: amendedWhat })
                    : t('article.amended', { date: fmtDate(latestAmendment.date) })}
                </b>
                {' · '}
                {(['modified', 'added', 'removed'] as const)
                  .map((k) => [k, latestAmendment.items.filter((a) => a.kind === k).length] as const)
                  .filter(([, n]) => n > 0)
                  .map(([k, n]) => t(`article.amended.${k}`, { n }))
                  .join(' · ')}
              </span>
              {latestAmendment.page && <Link to={`/a/${latestAmendment.page}`}>{t('kind.changes')}</Link>}
              <button
                type="button"
                className="btn ghost small"
                aria-pressed={showAmendments}
                onClick={() => {
                  try {
                    localStorage.setItem('kiwi.amendments', showAmendments ? 'off' : 'on');
                  } catch {
                    // Use the in-memory setting until navigation.
                  }
                  setShowAmendments(!showAmendments);
                }}
              >
                {showAmendments ? t('article.marks.hide') : t('article.marks.show')}
              </button>
            </div>
          )}
          {article.fuller_id && (
            <div className="banner info">
              <Lock size={15} />
              <span>
                <Rich
                  text={t('article.banner.fuller')}
                  parts={{ a: (s) => <Link to={`/a/${article.fuller_id}`}>{s}</Link> }}
                />
              </span>
            </div>
          )}
          {!article.revision.is_current && (
            <div className="banner">
              <Alert size={16} />
              <span>
                <Rich
                  text={t('article.banner.old')}
                  vars={{ seq: article.revision.seq, date: fmtDateTime(article.revision.created_at) }}
                  parts={{ a: (s) => <Link to={`/a/${article.id}`}>{s}</Link> }}
                />
              </span>
            </div>
          )}
          {watch.updating && !newer && !article.ai?.paused && (
            <div className={`banner info${wiki ? ' rewriting' : ''}`}>
              {wiki ? <PixelMotion name="write" /> : <span className="spinner" />}
              <span>{t('article.banner.rewriting')}</span>
            </div>
          )}
          <AiLine article={article} />
          {superseded > 0 && !watch.updating && article.kind !== 'changes' && article.revision.is_current && (
            <div className="banner">
              <Alert size={16} />
              <span>{t.n('article.banner.superseded', superseded)}</span>
            </div>
          )}
          {article.revision.is_current && (article.conflicts?.length ?? 0) > 0 && (
            <details className="disagree">
              <summary>
                <Alert size={15} /> {t.n('article.conflicts', article.conflicts.length)}
                <span className="hint">{t('article.conflicts.hint')}</span>
              </summary>
              <ul>
                {article.conflicts.map((c) => (
                  <li key={c.key}>
                    <b>{c.topic}</b>
                    {c.review && (
                      <span className={`verdict ${c.review.status}`}>
                        {t(
                          c.review.status === 'resolved'
                            ? 'admin.dis.status.resolved'
                            : 'admin.dis.status.acknowledged',
                        )}
                        {c.review.note ? ` · ${c.review.note}` : ''}
                        <span className="by">
                          {`${c.review.by ?? t('people.editor')} · `}
                          {fmtDate(c.review.at)}
                        </span>
                      </span>
                    )}
                    {c.sides.map((side) => (
                      <button
                        key={side.segment_id}
                        type="button"
                        className="side"
                        onClick={() => open(side.segment_id)}
                      >
                        <span className="q">“{side.quote}”</span>
                        <span className="src">{keepDots(`${side.document_title} · ${side.label}`)}</span>
                      </button>
                    ))}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {article.revision.is_current && article.human_hold && (
            <div className="banner">
              <Alert size={16} />
              <span>{t('edit.hold_banner')}</span>
            </div>
          )}
          {article.revision.is_current && staleLines > 0 && (
            <div className="banner">
              <Alert size={16} />
              <span>{t.n('edit.stale_banner', staleLines)}</span>
            </div>
          )}
          {article.status === 'needs_review' && (
            <div className="banner">
              <Alert size={16} />
              <span>{t('article.banner.weak')}</span>
            </div>
          )}
        </header>

        {style === 'blog' && cover && (
          <figure className="post-cover">
            <img
              src={`/api/media/${cover.id}?w=760`}
              alt={cover.label || article.short_title}
              width={cover.media!.width}
              height={cover.media!.height}
              decoding="async"
            />
            {cover.label && <figcaption>{cover.label}</figcaption>}
          </figure>
        )}
        {style === 'wiki' && (
          <>
            {article.summary.trim() && (
              <p className="lead">
                <Inline text={article.summary} article={article} api={api} />
              </p>
            )}
            {/* The facts of a source beside its overview, and the box of contents: where the text starts. */}
            {(headings.length > 1 || (article.kind === 'doc' && article.document)) && (
              <div className="wiki-top">
                {article.kind === 'doc' && article.document && (
                  <SourceInfobox doc={article.document} view={family} asOf={asOf} />
                )}
                {headings.length > 1 && (
                  <ContentsBox items={headings} closed={folds.closed} onGo={goTo} onOpenAll={folds.openAll} />
                )}
              </div>
            )}
          </>
        )}
        <SectionLockProvider value={locks.api}>
          <FoldContext.Provider value={wiki ? folds : null}>
            <ArticleBody article={article} api={api} showAmendments={showAmendments} sections={wiki} />
          </FoldContext.Provider>
        </SectionLockProvider>
        {locks.dialog}
        {wiki && (
          <Footnotes
            sources={article.sources}
            cited={cited}
            numberOf={api.numberOf}
            onOpen={open}
            onBack={backToText}
          />
        )}
        {style === 'blog' && article.post && <PostFoot article={article} />}

        {article.kind === 'doc' && children.length > 0 && (
          <section className="wiki-children">
            <div className="prose">
              <h2 id="h-sub">
                {t('article.children')} <span className="count">{children.length}</span>
              </h2>
            </div>
            <ul className="child-list">
              {children.map((c) => (
                <li key={c.id}>
                  <Link to={`/a/${c.id}`}>
                    <b>{c.short_title}</b>
                    <span>{c.summary}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        <footer className="article-foot">
          {article.other_mentions && article.other_mentions.documents.length > 0 && (
            <section>
              <h2 className="section-label">{t('article.mentions')}</h2>
              <ul className="mention-list">
                {article.other_mentions.documents.map((d) => (
                  <li key={d.id}>
                    <Link to={`/d/${d.id}`}>{d.title}</Link>
                    <span className="n">{t.n('article.mentions.passages', d.passages)}</span>
                  </li>
                ))}
              </ul>
              {article.other_mentions.total > article.other_mentions.documents.length && (
                <p className="mention-more">
                  {t.n('article.mentions.more', article.other_mentions.total - article.other_mentions.documents.length)}
                </p>
              )}
            </section>
          )}
          {article.questions.length > 0 && (
            <section>
              <h2>{t('article.questions')}</h2>
              <ul className="q-list">
                {article.questions.map((q) => (
                  <li key={q}>
                    <Link to={`/search?q=${encodeURIComponent(q)}`}>{q}</Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {article.backlinks.length > 0 && (
            <section>
              <h2>{t('article.backlinks')}</h2>
              <div className="chip-cloud">
                {article.backlinks.map((b) => (
                  <Link key={b.id} className="chip" to={`/a/${b.id}`}>
                    {b.short_title ?? b.title}
                  </Link>
                ))}
              </div>
            </section>
          )}
          {/* A page of the wiki says what it is filed under at its head (WikiHead), as an encyclopedia does. */}
          {article.categories.length > 0 && !wiki && (
            <section>
              <h2>{t('article.categories')}</h2>
              <div className="chip-cloud">
                {article.categories.map((c) => (
                  <Link key={c} className="chip" to={`/search?q=${encodeURIComponent(c)}`}>
                    {c}
                  </Link>
                ))}
              </div>
            </section>
          )}
          <Notes article={article} onChange={load} admin={!!user?.is_admin} signedIn={!!user} />
          <AiSection article={article} onChange={load} />
          <section>
            <h2>{t('article.info')}</h2>
            <div>
              r{article.revision.seq} · {fmtDateTime(article.revision.created_at)}
              {article.revision.note ? ` · ${article.revision.note}` : ''}
              {stats.verify?.checked
                ? ` · ${t('article.info.verified', { n: stats.verify.checked, cite: stats.verify.cite ?? 0, fix: stats.verify.fix ?? 0, drop: stats.verify.drop ?? 0 })}`
                : ''}
              {typeof stats.coverage === 'number'
                ? ` · ${t('article.info.coverage', { pct: Math.round(stats.coverage * 100) })}`
                : ''}
            </div>
          </section>
        </footer>
        {article.revision.is_current && (
          <Comments target={{ type: 'page', id: article.topic_id }} kind={style === 'blog' ? 'post' : 'wiki'} />
        )}
      </article>
      {article.revision.is_current && article.knowledge?.state && (
        <ClaimsPanel
          type={article.kind === 'post' ? 'post' : 'page'}
          id={article.id}
          status={article.knowledge}
          open={claimsOpen}
          onClose={() => setClaimsOpen(false)}
        />
      )}

      {wide && (
        <aside className="panel" aria-labelledby="panel-title">
          <div className="panel-head">
            <QuoteIcon size={17} />
            <h2 id="panel-title" className="panel-title">
              {t('article.panel.title')} <span className="count">{cited.length}</span>
            </h2>
            {active && (
              <button type="button" className="btn ghost small panel-hide" onClick={closePanel}>
                {t('article.panel.hide')}
              </button>
            )}
          </div>
          <div className="panel-body">
            {cited.length > 0 || uncited.length > 0 ? (
              sources
            ) : (
              <p className="panel-empty">{t('article.panel.none')}</p>
            )}
          </div>
        </aside>
      )}
      {!wide && (
        <>
          {/* The tools a narrow window has instead of the rails: the contents and the citations, each in a sheet. */}
          <nav className="reader-dock" aria-label={t('article.bar.label')}>
            {hasContents && (
              <button
                type="button"
                className="dock-btn"
                aria-haspopup="dialog"
                aria-expanded={tocOpen}
                onClick={() => setTocOpen(true)}
              >
                <Contents size={16} />
                <span>{t('article.bar.top')}</span>
              </button>
            )}
            {cited.length > 0 && (
              <button
                type="button"
                className="dock-btn"
                aria-haspopup="dialog"
                aria-expanded={panelOpen}
                onClick={() => (panelOpen ? closePanel() : setPanelOpen(true))}
              >
                <QuoteIcon size={16} />
                <span>{t('article.bar.citations', { n: cited.length })}</span>
              </button>
            )}
          </nav>
          <Sheet
            open={tocOpen && hasContents}
            onClose={() => setTocOpen(false)}
            onClosed={afterContents}
            side={mode === 'small' ? 'bottom' : 'left'}
            modal
            label={t('article.toc')}
            className="sheet-contents"
            initialFocus={() =>
              document.querySelector<HTMLElement>('.sheet-contents a.on') ??
              document.querySelector<HTMLElement>('.sheet-contents .sheet-body a')
            }
          >
            <div className="rail">{contents(true)}</div>
          </Sheet>
          <Sheet
            open={panelOpen}
            onClose={closePanel}
            side={mode === 'small' ? 'bottom' : 'right'}
            // Beside the text on a tablet, so that the next citation can be chosen with this one open; over it on a phone.
            modal={mode === 'small'}
            label={t('article.panel.title')}
            title={
              <>
                {t('article.panel.title')} <span className="count">{cited.length}</span>
              </>
            }
            className="sheet-sources"
            initialFocus={() =>
              active ? document.getElementById(`src-${active}`)?.querySelector<HTMLElement>('.src-toggle') : null
            }
          >
            {sources}
          </Sheet>
        </>
      )}
      {/* Always in the page, so that the notice is announced when it appears in it. */}
      <div className="newer-slot" role="status">
        {newer !== null && (
          <div className="newer-note">
            <Refresh size={15} />
            <span>{t('article.newer', { seq: newer })}</span>
            <button type="button" className="btn small" onClick={showNewer}>
              {t('article.newer.show')}
            </button>
            <button type="button" className="btn ghost small" onClick={() => setNewerLater(newer)}>
              {t('article.newer.later')}
            </button>
          </div>
        )}
      </div>
      {confirmation.shown && (
        <div className="edit-saved" data-leaving={confirmation.leaving || undefined} role="status">
          <KiwiMotion name="saved" /> {t('edit.saved')}
        </div>
      )}
      {wiki ? <CitePopover ref={pop} docs={docById} quotes={quotes} onMore={open} /> : <HoverCard ref={pop} />}
    </div>
  );
}

function Notes({
  article,
  onChange,
  admin,
  signedIn,
}: {
  article: Article;
  onChange: () => void;
  admin: boolean;
  signedIn: boolean;
}) {
  const [text, setText] = useState('');
  const [kind, setKind] = useState<'note' | 'instruction'>('note');
  const [busy, setBusy] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const confirm = useRef<HTMLDialogElement>(null);
  const t = useT();
  // Lines a person wrote do not survive a rewrite, so the administrator is asked first.
  const humanLines = (article.human?.length ?? 0) + (article.human_summary ? 1 : 0);
  const rebuild = (discard: boolean) => {
    confirm.current?.close();
    setRebuilding(true);
    void post(`/api/articles/${article.id}/rebuild`, discard ? { discard_human: true } : {})
      .then(onChange)
      .catch(() => setRebuilding(false));
  };
  const submit = async () => {
    setBusy(true);
    try {
      await post(`/api/articles/${article.id}/notes`, { kind, body: text });
      setText('');
      onChange();
    } finally {
      setBusy(false);
    }
  };
  // People speak through comments now (components/Comments.tsx); notes are the administrators' word to readers and
  // instructions to the writer. Notes already left are still read by everyone.
  if (!admin && article.notes.length === 0) return null;
  return (
    <section>
      <h2>{t('article.notes.title')}</h2>
      {article.notes.map((n) => (
        <p key={n.id} className="note">
          <Badge tone={n.kind === 'instruction' ? 'accent' : ''}>
            {n.kind === 'instruction' ? t('article.notes.instruction') : t('article.notes.note')}
          </Badge>{' '}
          {n.body}{' '}
          <span className="note-meta">
            — {n.author ?? t('people.editor')}, {relTime(n.created_at)}
          </span>
        </p>
      ))}
      {signedIn && admin && (
        <>
          <label className="field notes-field">
            <textarea
              rows={2}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={t('article.notes.placeholder')}
            />
          </label>
          <div className="notes-actions">
            {admin && (
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as 'note' | 'instruction')}
                className="btn small"
                aria-label={t('article.notes.kind')}
              >
                <option value="note">{t('article.notes.kind.note')}</option>
                <option value="instruction">{t('article.notes.kind.instruction')}</option>
              </select>
            )}
            <button type="button" className="btn small" disabled={!text.trim() || busy} onClick={() => void submit()}>
              {t('article.notes.submit')}
            </button>
            {admin && (
              <button
                type="button"
                className="btn ghost small notes-rewrite"
                disabled={rebuilding}
                onClick={() => (humanLines > 0 ? confirm.current?.showModal() : rebuild(false))}
              >
                <Refresh size={13} /> {t('edit.rewrite')}
              </button>
            )}
          </div>
          <dialog ref={confirm} className="confirm">
            <h2>{t('edit.rewrite_title')}</h2>
            <p>{t.n('edit.rewrite_body', humanLines)}</p>
            <div className="actions">
              <button
                type="button"
                className="btn"
                onClick={() => confirm.current?.close()}
                // biome-ignore lint/a11y/noAutofocus: the dialog the person has just opened starts on its harmless choice
                autoFocus
              >
                {t('edit.cancel')}
              </button>
              <button type="button" className="btn danger-solid" onClick={() => rebuild(true)}>
                {t('edit.rewrite_confirm')}
              </button>
            </div>
          </dialog>
        </>
      )}
    </section>
  );
}

/**
 * Whose views a page across sources sets side by side, and the span of their dates: the issuers
 * of its sources as the reader may see them, oldest to newest. Empty when no source names one.
 */
function voicesOf(t: Translate, sources: SourceDoc[]): string {
  const issuers = [...new Set(sources.map((s) => s.issuer?.trim()).filter((x): x is string => !!x))];
  if (issuers.length === 0) return '';
  const who =
    issuers.length > 4
      ? t('article.voicesMore', { names: issuers.slice(0, 3).join(', '), n: issuers.length - 3 })
      : issuers.join(', ');
  const dates = sources
    .map((s) => s.issued)
    .filter((d): d is string => !!d)
    .sort();
  if (dates.length === 0) return t('article.voicesUndated', { who });
  const [from, to] = [dates[0]!, dates[dates.length - 1]!];
  return from === to
    ? t('article.voicesOn', { who, date: fmtDate(from) })
    : t('article.voices', { who, from: fmtDate(from), to: fmtDate(to) });
}

/**
 * The head of a page of the wiki, set as an encyclopedia sets one: the title, and at its right the
 * page's tools (edit for those who may, its history, what was said under it, its sources, its file);
 * under it who wrote it, what it cites and as of when, with the time it last changed; then what it is
 * filed under: its kind, the source it is part of with who issued that and when, and its categories.
 */
function WikiHead({
  article,
  cited,
  asOf,
  voices,
  aliases,
  updated,
  canEdit,
  said,
  onClaims,
}: {
  article: Article;
  cited: number;
  asOf: string | null | undefined;
  voices: string;
  aliases: string[];
  updated: string;
  canEdit: boolean;
  said: number | undefined;
  onClaims: () => void;
}) {
  const t = useT();
  const doc = article.document;
  const current = article.revision.is_current;
  const pageKind = pageKindLabel(t, article.page_kind);
  // A page on one source is filed under that source: its overview page where the reader may open it, else its file.
  const parent = article.overview?.id ?? article.family.find((f) => f.kind === 'doc')?.id ?? null;
  const docFacts = doc
    ? [kindName(t, doc.kind ?? doc.doc_type), doc.issuer, doc.issued ? fmtDate(doc.issued) : '', doc.rule_no]
        .filter(Boolean)
        .join(' · ')
    : '';
  return (
    <>
      <div className="wiki-title" style={{ '--title-em': titleEms(article.short_title) } as CSSProperties}>
        <h1>
          <KeepJoined text={article.short_title} />
        </h1>
        <nav className="wiki-tools" aria-label={t('article.tools')}>
          {canEdit && current && (
            <Link className="wiki-tool" to={`/a/${article.id}/edit`}>
              <Pencil size={15} />
              <span className="t">{t('edit.action')}</span>
            </Link>
          )}
          <Link className="wiki-tool" to={`/a/${article.id}/history`}>
            <History size={15} />
            <span className="t">{t('article.history')}</span>
            {article.revision.count > 1 && <span className="n">{article.revision.count}</span>}
          </Link>
          {current && (
            <a className="wiki-tool" href={`#comments-${article.topic_id}`}>
              <Chat size={15} />
              <span className="t">{t('comments.title')}</span>
              {/* The count where there are comments; its place kept only while the count is on its way, so that the
                  strip does not widen when it comes (the page's own read has it: server and app draw the same). */}
              {said ? <span className="n">{said}</span> : said === undefined ? <span className="n count-slot" /> : null}
            </a>
          )}
          {cited > 0 && (
            <a className="wiki-tool sources" href="#footnotes">
              <QuoteIcon size={15} />
              <span className="t">{t('article.panel.title')}</span>
              <span className="n">{cited}</span>
            </a>
          )}
          {doc && (
            <Link className="wiki-tool" to={`/d/${doc.id}`}>
              <Doc size={15} />
              <span className="t">{t('article.tools.original')}</span>
            </Link>
          )}
          {article.kind === 'changes' && doc && article.version_id && (
            <Link className="wiki-tool" to={`/d/${doc.id}/compare/${article.version_id}`}>
              <Diff size={15} />
              <span className="t">{t('compare.title')}</span>
            </Link>
          )}
        </nav>
      </div>
      {aliases.length > 0 && (
        <div className="aka">
          <Rich
            text={t('article.aka', { names: '<names></names>' })}
            parts={{
              names: () =>
                aliases.map((a, i) => {
                  const page = article.links[normName(a)];
                  return (
                    <span key={a}>
                      {i > 0 && ' · '}
                      {page && page.id !== article.id ? <Link to={`/a/${page.id}`}>{a}</Link> : a}
                    </span>
                  );
                }),
            }}
          />
        </div>
      )}
      <div className="wiki-meta">
        <span className="wiki-facts">
          {article.revision.author_type === 'user' ? (
            <span className="item">
              <Pencil size={13} /> {t('edit.byline', { name: article.revision.author_name ?? t('people.editor') })}
            </span>
          ) : (
            <span className="item" title={article.revision.model ?? ''}>
              <KiwiMark size={14} /> {t('article.byAI')}
            </span>
          )}
          <span className="item">
            {article.sources.length > 1
              ? `${t.n('article.sources', cited)} · ${t.n('article.documents', article.sources.length)}`
              : t.n('article.sources', cited)}
          </span>
          {voices ? (
            <span className="item">{voices}</span>
          ) : (
            asOf && <span className="item">{t('article.asOf', { date: fmtDate(asOf) })}</span>
          )}
          {current && <KnowledgeState status={article.knowledge} onOpen={onClaims} />}
        </span>
        <span className="wiki-stamp">
          <Rich
            text={t('article.stamp', { when: '<when></when>' })}
            parts={{ when: () => <Time iso={updated} mode="datetime" /> }}
          />
        </span>
      </div>
      <p className="classify">
        <span className="classify-label">{t('article.classify')}</span>
        <span className="classify-list">
          <span className="classify-item classify-kind">
            <KindIcon kind={article.kind} />
            {kindLabel(t, article.kind)}
            {pageKind && <span className="classify-quiet"> · {pageKind}</span>}
          </span>
          {doc && article.kind !== 'doc' && (
            <span className="classify-item">
              <Link to={parent ? `/a/${parent}` : `/d/${doc.id}`} title={article.overview?.summary || undefined}>
                {shownDots(doc.title)}
              </Link>
              {docFacts && <span className="classify-quiet">{docFacts}</span>}
            </span>
          )}
          {article.restricted && (
            <span
              className="classify-item"
              title={t('article.restricted.hint', {
                sources:
                  article.sources
                    .filter((s) => s.restricted)
                    .map((s) => s.title)
                    .join(', ') || t('article.restricted.byClearance'),
              })}
            >
              <Lock size={12} /> {t('doc.restricted')}
            </span>
          )}
          {article.categories.map((c) => (
            <Link key={c} className="classify-item" to={`/search?q=${encodeURIComponent(c)}`}>
              {c}
            </Link>
          ))}
        </span>
      </p>
      {(article.see_also?.length ?? 0) > 0 && (
        <p className="wiki-related">
          <Rich
            text={t('article.seeAlso', { names: '<names></names>' })}
            parts={{
              names: () =>
                article.see_also!.map((p, i) => (
                  <span key={p.id}>
                    {i > 0 && ' · '}
                    <Link to={articlePath(p.id, p.title)}>{p.short_title ?? p.title}</Link>
                  </span>
                )),
            }}
          />
        </p>
      )}
    </>
  );
}

/**
 * About how wide a title is set, in ems of its own size: a Hangul or Han letter a little under an
 * em, another letter about half, a space a quarter. The title row lets a title that will not sit
 * beside the page's tools take the whole line, and the tools go under it, rather than squeeze it
 * into a narrow column of three lines.
 */
function titleEms(title: string): number {
  let em = 0;
  for (const ch of title) em += /[ᄀ-ᇿ㄰-㆏가-힣一-鿿]/.test(ch) ? 0.95 : /\s/.test(ch) ? 0.28 : 0.56;
  return Math.ceil(em);
}

/** How a page is laid out: an entry of the wiki, or a post of the blog. */
type PageStyle = 'wiki' | 'blog';
function pageStyleOf(a: Pick<Article, 'kind'>): PageStyle {
  return a.kind === 'post' ? 'blog' : 'wiki';
}

/** Minutes a page takes to read: Korean at about 500 characters a minute, other words at about 230. */
function readingMinutes(text: string): number {
  const plain = stripMarkup(text.replace(/\[@[^\]]+\]/g, ''));
  const hangul = (plain.match(/[\uac00-\ud7a3]/g) ?? []).length;
  const words = (plain.replace(/[\uac00-\ud7a3]/g, ' ').match(/[A-Za-z0-9]+/g) ?? []).length;
  return Math.max(1, Math.round(hangul / 500 + words / 230));
}

/**
 * The end of a post, as a blog ends one: its tags; a bar to like it, to go to what was said under it and to copy its
 * address; the blog it belongs to (its blogger, the kiwi it is in the Office, and that blog's other posts); and the
 * posts written there just before and after it.
 */
function PostFoot({ article }: { article: Article }) {
  const t = useT();
  const post = article.post!;
  const by = post.by;
  // The blogger's blog as its own page reads it (pages/Blog.tsx): going there from here, or back, asks nothing again.
  const blog = useRead<{ posts: PostCard[]; next: string | null }>(
    by ? blogRead(new URLSearchParams({ by: by.id })) : null,
  );
  const bloggers = useRead<{ authors: Blogger[] }>(by ? '/api/blog/authors' : null);
  // What was said under the post, as the comments below read it (components/Comments.tsx): its count asks nothing more.
  const said = useRead<{ comments: CommentView[] }>(
    article.revision.is_current ? `/api/comments?page=${encodeURIComponent(article.topic_id)}` : null,
  );
  const posts = blog.data?.posts ?? [];
  const at = posts.findIndex((p) => p.article_id === article.id);
  // The posts written just before and after it come with the post (server: api/views.ts, postAround); where they do
  // not, from the blog's list: newest first, the one above this was written after it, the one below before it.
  const known = post.prev !== undefined || post.next !== undefined;
  const newer = known ? (post.next ?? undefined) : at > 0 ? posts[at - 1] : undefined;
  const nearOlder = known ? (post.prev ?? undefined) : at >= 0 ? posts[at + 1] : undefined;
  // Further back than the blog's first page, the post before this one is asked for by date.
  const farOlder = useRead<{ posts: PostCard[] }>(
    !known && by && blog.data?.next && !nearOlder
      ? `/api/blog?by=${encodeURIComponent(by.id)}&before=${encodeURIComponent(article.created_at)}&size=1`
      : null,
  );
  const older = nearOlder ?? farOlder.data?.posts[0];
  const others = posts.filter((p) => p.article_id !== article.id).slice(0, 5);
  const blogger = bloggers.data?.authors.find((a) => a.id === by?.id);
  const comments = post.comments ?? said.data?.comments.filter((c) => !c.removed).length;
  // The comments stand at the end of the same article (components/Comments.tsx draws them as section.comments).
  const toComments = (from: HTMLElement) => {
    const section = from.closest('article')?.querySelector<HTMLElement>('section.comments');
    if (!section) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Below the sticky header, with a line's worth of room.
    const header = document.querySelector('.header')?.getBoundingClientRect().bottom ?? 0;
    window.scrollTo({
      top: window.scrollY + section.getBoundingClientRect().top - header - 24,
      behavior: still ? 'auto' : 'smooth',
    });
    // Straight to writing one where a keyboard is at hand (or to signing in, for a guest); on a phone the keyboard
    // that would rise would cover what was said.
    const next = section.querySelector<HTMLElement>('textarea, button');
    if (next && window.matchMedia('(pointer: fine)').matches) next.focus({ preventScroll: true });
  };
  return (
    <footer className="post-foot">
      {post.tags.length > 0 && (
        <ul className="post-tags" aria-label={t('blog.tags')}>
          {post.tags.map((tag) => (
            <li key={tag}>
              <Link to={blogPath({ tag })} className="tag-chip">
                #{tag}
              </Link>
            </li>
          ))}
        </ul>
      )}
      <div className="post-actions">
        <LikeButton topicId={article.topic_id} likes={post.likes} liked={post.liked} size="large" />
        {article.revision.is_current && (
          <button type="button" className="post-action" onClick={(e) => toComments(e.currentTarget)}>
            <Chat size={18} />
            <span>{t('comments.title')}</span>
            {comments !== undefined && <span className="post-action-n">{comments}</span>}
          </button>
        )}
        <CopyLink />
      </div>
      {by && (
        <section className="post-blog" aria-labelledby="post-blog-name">
          <div className="post-blog-who">
            <AgentAvatar id={by.id} size={72} away={!by.active} />
            <div className="post-blog-text">
              <h2 id="post-blog-name">
                <Link to={blogPath({ by: by.id })}>{t('blog.ofBlogger', { name: by.name })}</Link>
              </h2>
              <p>{by.intro}</p>
              <p className="post-blog-facts">
                <AiMark />
                {blogger && (
                  <>
                    <Traits blogger={blogger} />
                    <span>{t.n('blog.posts', blogger.posts)}</span>
                  </>
                )}
                {!by.active && <span>{t('blog.inactive')}</span>}
              </p>
            </div>
            <Link className="btn small post-blog-visit" to={blogPath({ by: by.id })}>
              {t('blog.visit')}
              <Chevron size={14} />
            </Link>
          </div>
          {others.length > 0 && (
            <div className="post-blog-others">
              <h3 id="post-others">{t('blog.others')}</h3>
              <PostLines posts={others} labelledBy="post-others" />
            </div>
          )}
        </section>
      )}
      {(older || newer) && (
        <nav className="post-near" aria-label={t('blog.near')}>
          {older && (
            <Link to={older.path} className="post-near-link older" rel="prev">
              <span className="post-near-dir">
                <Chevron size={14} /> {t('blog.prev')}
              </span>
              <span className="post-near-title">{older.title}</span>
            </Link>
          )}
          {newer && (
            <Link to={newer.path} className="post-near-link newer" rel="next">
              <span className="post-near-dir">
                {t('blog.next')} <Chevron size={14} />
              </span>
              <span className="post-near-title">{newer.title}</span>
            </Link>
          )}
        </nav>
      )}
    </footer>
  );
}

/** Copies the post's address (without what follows it: a revision asked for, a place in it), and says so a moment. */
function CopyLink({ small = false }: { small?: boolean }) {
  const t = useT();
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = window.setTimeout(() => setState('idle'), 1800);
    return () => window.clearTimeout(timer);
  }, [state]);
  const said = state === 'copied' ? t('blog.copied') : state === 'failed' ? t('blog.copyFailed') : '';
  return (
    <>
      <button
        type="button"
        className={`btn ghost copy-link${small ? ' small' : ''}${state === 'copied' ? ' done' : ''}`}
        onClick={() => {
          copyText(`${window.location.origin}${window.location.pathname}`).then(
            () => setState('copied'),
            () => setState('failed'),
          );
        }}
      >
        {state === 'copied' ? <Check size={small ? 14 : 16} /> : <Link2 size={small ? 14 : 16} />}
        <span>{said || t('blog.share')}</span>
      </button>
      <span className="sr-only" role="status">
        {said}
      </span>
    </>
  );
}

function ArticleSkeleton() {
  // Where the text will stand: beside an empty rail when there is room for one; a post's in the blog's column, which
  // has no rail (the address says which it is before the page is here).
  const wide = useReaderMode() === 'wide';
  const post = useLocation().pathname.startsWith('/blog/');
  if (post)
    return (
      <div className="reader" data-style="blog" aria-busy>
        <article>
          <SkeletonLines />
        </article>
      </div>
    );
  return (
    <div className="reader no-panel" aria-busy>
      {wide && <div />}
      <div>
        <SkeletonLines />
      </div>
    </div>
  );
}

/** The heading and lines a page is waited for with. */
function SkeletonLines() {
  return (
    <>
      <div className="skeleton" style={{ height: 16, width: 180, marginBottom: 16 }} />
      <div className="skeleton" style={{ height: 38, width: '70%', marginBottom: 24 }} />
      {[100, 96, 88, 99, 70].map((w, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed set of placeholder lines; they are never reordered and hold nothing
        <div key={i} className="skeleton" style={{ height: 16, width: `${w}%`, marginBottom: 12 }} />
      ))}
    </>
  );
}
