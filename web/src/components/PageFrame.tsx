/**
 * The frame an original file's pages are shown in, whoever draws them: pdf.js for a PDF (PdfViewer.tsx), the
 * server for an HWP or HWPX file (HwpViewer.tsx). The reader sees the file itself, opened at the place they came
 * for, with that place marked.
 *
 * Pages are laid out at once, each at its size, and drawn as they come near the screen (and let go when they are
 * far away, so a long file costs only what is on screen). A place asked for is brought into view and marked:
 *
 *  - a passage (a page's citation, a search result): its words found on its page and shaded; where the file gives
 *    no page for it, the viewer finds the page;
 *  - the words searched for: marked wherever they stand on the pages drawn.
 *
 * The bar above the pages moves between pages, zooms (to the width, to the whole page, or by steps) and finds words
 * in the file. The keyboard does the same where the pages have the focus: Page Up and Down, Home and End, + and −
 * with Ctrl or ⌘, and Ctrl or ⌘ F for finding.
 */
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useT } from '../i18n';
import { Chevron, Search, X } from './icons';

/** Steps of zoom, as a share of the page's printed size. */
const ZOOMS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
/** Pixels between pages and around them: the layout's own arithmetic, matched by the sheet (--sp-8, --sp-6). */
const GAP = 16;
export const PAD = 12;
/** Pages drawn ahead of the screen, above and below, as a share of its height. */
const AHEAD = '150% 0px';
/** The widest a page is drawn to fit the width: a line of print read at a comfortable size on a wide screen. */
const READING_WIDTH = 940;

export type Fit = 'width' | 'page' | number;

/** A place in the file to bring into view and mark. */
export interface PageMark {
  /** The page the passage starts on (1-based), where the file gives one. */
  page?: number | null;
  /** The passage's words: shaded where they stand on the page. */
  text?: string | null;
}

export interface Size {
  w: number;
  h: number;
}

/** What is drawn of the file, and what can be done with it while it is. */
export type Loading =
  { state: 'loading'; slow: boolean } | { state: 'ready' } | { state: 'failed'; why: 'password' | 'other' };

/** What a viewer gives the frame: its pages, how to find words and passages in them, and how to draw one. */
export interface PageSource {
  /** Each page's size at its printed size (CSS pixels), as far as it is known when the file is opened. */
  sizes: Size[];
  /** The pages a word (in lower case) stands on, in order. */
  find(word: string): Promise<number[]>;
  /** The page a passage starts on, for a place asked for with no page. */
  locate(text: string): Promise<number | null>;
  /** One page, drawn when it is near the screen. */
  page(p: PageProps): ReactNode;
}

export interface PageProps {
  n: number;
  size: Size;
  scale: number;
  top: number;
  left: number;
  near: boolean;
  /** The passage to shade on this page, where it is the page asked for. */
  mark: string | null;
  /** The words to mark (in lower case). */
  terms: string[];
  /** A page's own size, once it is read, where it differs from what was known. */
  onSize: (n: number, s: Size) => void;
  /** The passage's first marked piece, to bring into view. */
  onMarked: (el: HTMLElement) => void;
  label: string;
}

/** Text as it is compared: no spacing, and no bars (a table's row is read as its cells with bars between). */
const squash = (s: string) => s.replace(/[\s|]+/g, '');

/**
 * Where a passage's words stand among a page's runs of text: the runs it covers, from the longest head of it the
 * page holds (a passage read from the file may differ from the printed runs in spacing and in its last words).
 * Pure: the runs' strings, the passage.
 */
export function coveredRuns(runs: readonly string[], passage: string): number[] {
  const needle = squash(passage);
  if (needle.length < 4) return [];
  const starts: number[] = [];
  let joined = '';
  for (const r of runs) {
    starts.push(joined.length);
    joined += squash(r);
  }
  let at = -1;
  let len = 0;
  for (const n of [needle.length, 160, 80, 40, 24, 12]) {
    if (n > needle.length) continue;
    const i = joined.indexOf(needle.slice(0, n));
    if (i >= 0) {
      at = i;
      len = n;
      break;
    }
  }
  if (at < 0) return [];
  let end = at + len;
  while (end - at < needle.length && end < joined.length && joined[end] === needle[end - at]) end++;
  const out: number[] = [];
  runs.forEach((r, i) => {
    const a = starts[i]!;
    const b = a + squash(r).length;
    if (b > at && a < end && b > a) out.push(i);
  });
  return out;
}

/** The words searched for, as they are looked for on a page: each once, the shortest dropped. */
export function termsOf(q: string | null | undefined): string[] {
  return [
    ...new Set(
      (q ?? '')
        .replace(/["“”]/g, ' ')
        .split(/\s+/)
        .map((w) => w.trim().toLowerCase())
        .filter((w) => w.length >= 2),
    ),
  ].slice(0, 8);
}

export function PageFrame({
  title,
  source,
  loading,
  onRetry,
  mark,
  terms = [],
  tools,
  waiting,
  compact = false,
}: {
  /** What the file is, for the frame's label. */
  title: string;
  /** The pages, once the file is open. */
  source: PageSource | null;
  loading: Loading;
  onRetry: () => void;
  mark?: PageMark;
  /** Words to mark wherever they stand (a search's words). */
  terms?: string[];
  /** The page's own actions (download, open elsewhere), at the end of the bar. */
  tools?: ReactNode;
  /** What is said while a slow file is prepared. */
  waiting?: string;
  /**
   * A small frame beside something else (a citation in the source panel): the pages and the turning of them, without
   * zoom or finding, which the full view of the file has.
   */
  compact?: boolean;
}) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const [sizes, setSizes] = useState<Size[]>([]);
  const [fit, setFit] = useState<Fit>('width');
  const [room, setRoom] = useState<Size>({ w: 0, h: 0 });
  const [current, setCurrent] = useState(1);
  const [near, setNear] = useState<ReadonlySet<number>>(() => new Set());
  // Where the passage asked for stands, once known: its page, found in the file where none was given.
  const [target, setTarget] = useState<number | null>(mark?.page ?? null);
  const arrived = useRef(false);
  // Where the reader is, kept as the page at the top of the screen and how far into it (and across the sheet):
  // what is restored when the pages change size.
  const place = useRef<{ page: number; into: number; across: number } | null>(null);

  // A new file: its pages as first known, and the place asked for not yet reached.
  useEffect(() => {
    setSizes(source?.sizes ?? []);
    setNear(new Set());
    arrived.current = false;
    place.current = null;
  }, [source]);

  // ── the room there is ──
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setRoom({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const widest = useMemo(() => sizes.reduce((m, s) => Math.max(m, s.w), 0) || 1, [sizes]);
  const tallest = useMemo(() => sizes.reduce((m, s) => Math.max(m, s.h), 0) || 1, [sizes]);
  const scale = useMemo(() => {
    const w = Math.max(120, room.w - PAD * 2);
    const h = Math.max(120, room.h - PAD * 2);
    const s =
      fit === 'width' ? Math.min(w, READING_WIDTH) / widest : fit === 'page' ? Math.min(w / widest, h / tallest) : fit;
    return Math.max(0.25, Math.min(4, s));
  }, [fit, room, widest, tallest]);

  // Where each page starts, at this scale.
  const tops = useMemo(() => {
    const out: number[] = [];
    let y = PAD;
    for (const s of sizes) {
      out.push(y);
      y += s.h * scale + GAP;
    }
    return out;
  }, [sizes, scale]);

  const goTo = useCallback(
    (n: number, smooth = true) => {
      const el = box.current;
      const top = tops[n - 1];
      if (!el || top === undefined) return;
      el.scrollTo({ top: top - PAD, behavior: smooth ? 'smooth' : 'auto' });
    },
    [tops],
  );

  // ── which pages are near, and which is the one being read ──
  const count = sizes.length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the pages are observed again when there are others
  useEffect(() => {
    const el = box.current;
    if (!el || !source) return;
    const pages = [...el.querySelectorAll<HTMLElement>('[data-page]')];
    const seen = new IntersectionObserver(
      (entries) =>
        setNear((now) => {
          const next = new Set(now);
          for (const e of entries) {
            const n = Number((e.target as HTMLElement).dataset.page);
            if (e.isIntersecting) next.add(n);
            else next.delete(n);
          }
          return next;
        }),
      { root: el, rootMargin: AHEAD },
    );
    for (const p of pages) seen.observe(p);
    return () => seen.disconnect();
  }, [source, count]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onScroll = () => {
      const mid = el.scrollTop + el.clientHeight / 3;
      let n = 1;
      for (let i = 0; i < tops.length; i++) if (tops[i]! <= mid) n = i + 1;
      setCurrent(n);
      const y = el.scrollTop + PAD;
      let i = 0;
      while (i + 1 < tops.length && tops[i + 1]! <= y) i++;
      const h = (sizes[i]?.h ?? 0) * scale + GAP;
      if (tops.length && h > GAP)
        place.current = {
          page: i,
          into: (y - tops[i]!) / h,
          across: (el.scrollLeft + el.clientWidth / 2) / Math.max(1, el.scrollWidth),
        };
    };
    onScroll();
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [tops, sizes, scale]);

  // ── the place asked for ──
  // A passage with no page given: the viewer finds its page.
  useEffect(() => {
    setTarget(mark?.page ?? null);
    if (!source || mark?.page || !mark?.text) return;
    let gone = false;
    source
      .locate(mark.text)
      .then((n) => {
        if (!gone && n) setTarget(n);
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [source, mark?.page, mark?.text]);
  // Opened at its page at once; the passage's own place is found once the page is drawn (onMarked). Not before the
  // frame has its size: a frame opening in a sheet that slides in is no width at first, and a page placed then is
  // placed nowhere.
  const sized = room.w > 0 && room.h > 0;
  useEffect(() => {
    if (!source || !target || arrived.current || !sized) return;
    goTo(target, false);
  }, [source, target, goTo, sized]);
  const onMarked = useCallback((el: HTMLElement) => {
    const frame = box.current;
    if (!frame || arrived.current) return;
    arrived.current = true;
    const r = el.getBoundingClientRect();
    const f = frame.getBoundingClientRect();
    frame.scrollTo({ top: frame.scrollTop + r.top - f.top - f.height / 4, behavior: 'smooth' });
  }, []);

  // ── finding words in the file ──
  const [finding, setFinding] = useState(false);
  const [find, setFind] = useState('');
  const [found, setFound] = useState<{ q: string; pages: number[]; at: number } | null>(null);
  const [looking, setLooking] = useState(false);
  const findBox = useRef<HTMLInputElement>(null);
  const runFind = useCallback(
    async (q: string, step: 1 | -1 = 1) => {
      if (!source) return;
      const word = q.trim().toLowerCase();
      if (!word) {
        setFound(null);
        return;
      }
      let pages = found?.q === word ? found.pages : null;
      if (!pages) {
        setLooking(true);
        try {
          pages = await source.find(word);
        } catch {
          pages = [];
        } finally {
          setLooking(false);
        }
      }
      if (pages.length === 0) {
        setFound({ q: word, pages, at: -1 });
        return;
      }
      const from = found?.q === word ? found.at : -1;
      const at =
        from < 0
          ? Math.max(
              0,
              pages.findIndex((p) => p >= current),
            )
          : (from + step + pages.length) % pages.length;
      setFound({ q: word, pages, at });
      goTo(pages[at]!);
    },
    [source, found, current, goTo],
  );
  const marked = useMemo(() => [...new Set([...terms, ...(found?.q ? [found.q] : [])])], [terms, found?.q]);
  // A page's own size, once it is read: the first page's stood for every page until then.
  const pageSize = useCallback(
    (n: number, sz: Size) =>
      setSizes((now) =>
        now[n - 1] && (now[n - 1]!.w !== sz.w || now[n - 1]!.h !== sz.h)
          ? now.map((x, k) => (k === n - 1 ? sz : x))
          : now,
      ),
    [],
  );
  // Pages centred in the room there is; wider than it once zoomed in, they are scrolled across.
  const sheetWidth = Math.max(room.w, widest * scale + PAD * 2);

  // ── keeping the place ──
  // Zoomed, the window resized or turned, a page's own size read: the page at the top of the screen stays there,
  // at the same point in it, and the middle of the sheet stays in the middle.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the place is restored when the layout changes, read from before it
  useLayoutEffect(() => {
    const el = box.current;
    const at = place.current;
    if (!el || !at || !tops.length || at.page >= tops.length) return;
    const h = (sizes[at.page]?.h ?? 0) * scale + GAP;
    el.scrollTop = Math.max(0, tops[at.page]! + at.into * h - PAD);
    el.scrollLeft = Math.max(0, at.across * el.scrollWidth - el.clientWidth / 2);
  }, [tops, sheetWidth]);

  // ── zoom ──
  const zoomBy = (dir: 1 | -1) => {
    const now = scale;
    const next = dir > 0 ? ZOOMS.find((z) => z > now + 0.01) : [...ZOOMS].reverse().find((z) => z < now - 0.01);
    if (next) setFit(next);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input')) return;
    const meta = e.metaKey || e.ctrlKey;
    if (meta && (e.key === '=' || e.key === '+')) {
      e.preventDefault();
      zoomBy(1);
    } else if (meta && e.key === '-') {
      e.preventDefault();
      zoomBy(-1);
    } else if (meta && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      setFinding(true);
      window.setTimeout(() => findBox.current?.focus(), 0);
    } else if (e.key === 'Home') {
      e.preventDefault();
      goTo(1);
    } else if (e.key === 'End' && count) {
      e.preventDefault();
      goTo(count);
    }
  };

  const ready = !!source && loading.state === 'ready';
  const [typed, setTyped] = useState('');
  useEffect(() => setTyped(String(current)), [current]);

  return (
    <section className={compact ? 'pdf compact' : 'pdf'} aria-label={title}>
      <div className="pdf-bar" role="toolbar" aria-label={t('pdf.tools')}>
        <div className="pdf-bar-group">
          <button
            type="button"
            className="pdf-btn"
            aria-label={t('pdf.prev')}
            disabled={!ready || current <= 1}
            onClick={() => goTo(current - 1)}
          >
            <span className="pdf-flip">
              <Chevron size={14} />
            </span>
          </button>
          <form
            className="pdf-at"
            onSubmit={(e) => {
              e.preventDefault();
              const n = Math.trunc(Number(typed));
              if (n >= 1 && n <= count) goTo(n);
              else setTyped(String(current));
            }}
          >
            <input
              value={typed}
              inputMode="numeric"
              aria-label={t('pdf.page')}
              disabled={!ready}
              onChange={(e) => setTyped(e.target.value.replace(/\D/g, ''))}
              onBlur={() => setTyped(String(current))}
            />
            <span className="pdf-of">/ {count || '–'}</span>
          </form>
          <button
            type="button"
            className="pdf-btn"
            aria-label={t('pdf.next')}
            disabled={!ready || current >= count}
            onClick={() => goTo(current + 1)}
          >
            <Chevron size={14} />
          </button>
        </div>
        {!compact && (
          <>
            <div className="pdf-bar-group">
              <button
                type="button"
                className="pdf-btn"
                aria-label={t('pdf.zoomOut')}
                disabled={!ready}
                onClick={() => zoomBy(-1)}
              >
                −
              </button>
              <span className="pdf-zoom" aria-live="polite">
                {ready ? `${Math.round(scale * 100)}%` : '–'}
              </span>
              <button
                type="button"
                className="pdf-btn"
                aria-label={t('pdf.zoomIn')}
                disabled={!ready}
                onClick={() => zoomBy(1)}
              >
                +
              </button>
              <button
                type="button"
                className="pdf-btn pdf-fit"
                aria-pressed={fit === 'width'}
                disabled={!ready}
                onClick={() => setFit(fit === 'width' ? 'page' : 'width')}
                title={t(fit === 'width' ? 'pdf.fitPage' : 'pdf.fitWidth')}
              >
                {t(fit === 'width' ? 'pdf.fitPage' : 'pdf.fitWidth')}
              </button>
            </div>
            <div className="pdf-bar-group pdf-find" data-open={finding || found ? '' : undefined}>
              {finding || found ? (
                <form
                  className="pdf-find-form"
                  aria-busy={looking}
                  onSubmit={(e) => {
                    e.preventDefault();
                    void runFind(find, 1);
                  }}
                >
                  <Search size={14} />
                  <input
                    ref={findBox}
                    value={find}
                    placeholder={t('pdf.find')}
                    aria-label={t('pdf.find')}
                    onChange={(e) => setFind(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        setFinding(false);
                        setFound(null);
                        setFind('');
                      } else if (e.key === 'Enter' && e.shiftKey) {
                        e.preventDefault();
                        void runFind(find, -1);
                      }
                    }}
                  />
                  {found && (
                    <span className="pdf-find-n" aria-live="polite">
                      {found.pages.length
                        ? t('pdf.found', { at: found.at + 1, n: found.pages.length })
                        : t('pdf.notFound')}
                    </span>
                  )}
                  <button
                    type="button"
                    className="pdf-btn"
                    aria-label={t('pdf.findClose')}
                    onClick={() => {
                      setFinding(false);
                      setFound(null);
                      setFind('');
                    }}
                  >
                    <X size={13} />
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  className="pdf-btn"
                  aria-label={t('pdf.find')}
                  title={t('pdf.find')}
                  disabled={!ready}
                  onClick={() => {
                    setFinding(true);
                    window.setTimeout(() => findBox.current?.focus(), 0);
                  }}
                >
                  <Search size={14} />
                </button>
              )}
            </div>
          </>
        )}
        {tools && <div className="pdf-bar-group pdf-tools">{tools}</div>}
      </div>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: the pages are scrolled and zoomed from the keyboard where they have the focus */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the keys move through the pages and zoom them; the bar does the same with buttons */}
      <div className="pdf-pages" ref={box} tabIndex={0} onKeyDown={onKeyDown} aria-busy={loading.state === 'loading'}>
        {loading.state === 'loading' && (
          <div className="pdf-waiting">
            {[0, 1].map((i) => (
              <span key={i} className="pdf-ghost" />
            ))}
            {loading.slow && <p className="pdf-note">{waiting ?? t('pdf.preparing')}</p>}
          </div>
        )}
        {loading.state === 'failed' && (
          <div className="pdf-failed" role="alert">
            <p className="pdf-failed-title">{t(loading.why === 'password' ? 'pdf.locked' : 'pdf.failed')}</p>
            {loading.why !== 'password' && (
              <button type="button" className="btn small" onClick={onRetry}>
                {t('common.retry')}
              </button>
            )}
          </div>
        )}
        {source && loading.state === 'ready' && (
          <div
            className="pdf-sheet"
            style={{ width: sheetWidth, height: (tops.at(-1) ?? 0) + (sizes.at(-1)?.h ?? 0) * scale + PAD }}
          >
            {sizes.map((s, i) =>
              source.page({
                n: i + 1,
                size: s,
                scale,
                top: tops[i]!,
                left: (sheetWidth - s.w * scale) / 2,
                near: near.has(i + 1),
                mark: target === i + 1 && mark?.text ? mark.text : null,
                terms: marked,
                onSize: pageSize,
                onMarked,
                label: t('pdf.pageOf', { n: i + 1, of: sizes.length }),
              }),
            )}
          </div>
        )}
      </div>
    </section>
  );
}
