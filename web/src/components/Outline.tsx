/**
 * The outline of a page of the wiki, numbered the way an encyclopedia numbers it ("1. 정의",
 * "2.1. …"), and which of its sections the reader has folded.
 *
 * The numbers are worked out once from the stored text (outlineOf), so the box of contents at the
 * start of the text, the slim list beside it on a wide window, the sheet on a phone and the
 * headings in the text always carry the same ones. A section folds from its heading; what the
 * reader folded stays folded while the page is open, and opens again by itself when the reader is
 * taken into it: by an address, the contents, a citation or the browser's find in page.
 */
import {
  createContext,
  type MouseEvent,
  type RefObject,
  useCallback,
  useContext,
  useId,
  useMemo,
  useState,
} from 'react';
import { useT } from '../i18n';
import { duration } from '../motion';
import { keepTogether } from '../typeset';
import { slug, stripMarkup } from '../util';
import { Chevron } from './icons';

/** A heading of the page as the outline has it. */
export interface OutlineItem {
  /** Its anchor: the slug of its words; a heading the page repeats gets "-2", "-3" after it. */
  id: string;
  text: string;
  /** How deep it is in the outline, from 1. A level the text skips ("##" then "####") is not a level here. */
  depth: number;
  /** "2.1": the numbers of the headings above it, and its own. Empty where the page is not numbered. */
  number: string;
}

/** An ATX heading of the levels a page divides into (2 to 4), up to three spaces in, with any closing hashes. */
const HEADING = /^ {0,3}(#{2,4})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * A heading's words as the reader sees them: no citations, marks, link brackets or emphasis. As the
 * server reads them (server/src/compile/section-locks.ts, headingText), so that a heading's anchor
 * here is the key its section is locked under there: keep the two in step.
 */
export const headingText = (raw: string): string =>
  stripMarkup(raw)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(?<![\p{L}\p{N}])\*(?!\s)(.+?)\*/gu, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/~~|\*/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** A line of the text that heads a section: where it is, its level and its words. */
export interface HeadingLine {
  at: number;
  level: number;
  text: string;
}

/**
 * The lines of a text that head sections, outside fenced code. A heading with no words of its own
 * (only a citation, say) heads nothing. Citation marks numbered for drawing ("[@seg__3]") and the
 * marks of lines people wrote leave a heading's words as they were, so the stored text and the
 * text being drawn give the same headings.
 */
export function headingsIn(lines: string[]): HeadingLine[] {
  const out: HeadingLine[] = [];
  let fence = '';
  lines.forEach((line, at) => {
    const f = FENCE.exec(line)?.[1];
    if (f) {
      // A fence is closed by one of the same character, at least as long.
      if (!fence) fence = f;
      else if (f[0] === fence[0] && f.length >= fence.length) fence = '';
      return;
    }
    if (fence) return;
    const m = HEADING.exec(line);
    const text = m ? headingText(m[2]!) : '';
    if (m && text) out.push({ at, level: m[1]!.length, text });
  });
  return out;
}

/** The headings of a page's stored body, numbered. */
export const outlineOf = (body: string): OutlineItem[] => numberHeadings(headingsIn(body.split('\n')));

/**
 * Headings numbered as an outline. The shallowest level the page uses is the first, and a heading
 * never stands more than one level below the one before it, so a skipped level does not leave a
 * "1.0.1" behind.
 */
export function numberHeadings(found: HeadingLine[]): OutlineItem[] {
  if (found.length === 0) return [];
  const top = Math.min(...found.map((h) => h.level));
  const counters: number[] = [];
  const used = new Set<string>();
  return found.map((h, i) => {
    const text = h.text;
    const depth = Math.min(h.level - top + 1, counters.length + 1);
    counters.length = depth;
    counters[depth - 1] = (counters[depth - 1] ?? 0) + 1;
    const named = slug(text);
    const base = named === 'h-' ? `h-${i + 1}` : named;
    let id = base;
    for (let k = 2; used.has(id); k++) id = `${base}-${k}`;
    used.add(id);
    return { id, text, depth, number: counters.join('.') };
  });
}

/** The outline as a tree: each heading with the ones under it. */
export interface OutlineNode {
  item: OutlineItem;
  children: OutlineNode[];
}
export function outlineTree(items: OutlineItem[]): OutlineNode[] {
  const roots: OutlineNode[] = [];
  const open: OutlineNode[] = [];
  for (const item of items) {
    const node = { item, children: [] };
    open.length = item.depth - 1;
    (open.at(-1)?.children ?? roots).push(node);
    open.push(node);
  }
  return roots;
}

/* ───────── folding ───────── */

export interface Folds {
  /** The sections folded now, by heading id. */
  closed: ReadonlySet<string>;
  /** Whether the last change is to be seen moving (the reader folded or opened a section) or made at once (they were taken there). */
  animate: boolean;
  toggle: (id: string) => void;
  /** Opens these sections at once. */
  reveal: (ids: Iterable<string>) => void;
  /** Opens at once every section an element of the page stands in, and the one it heads: for a reader taken to it. */
  revealAround: (el: Element | null | undefined) => void;
  openAll: () => void;
}

const NONE: ReadonlySet<string> = new Set();
export const FoldContext = createContext<Folds | null>(null);
export const useFoldContext = () => useContext(FoldContext);

/** The heading ids of the sections an element stands in, innermost first (a heading stands in its own). */
function sectionsAround(el: Element | null | undefined): string[] {
  const ids: string[] = [];
  for (let s = el?.closest<HTMLElement>('[data-sect]'); s; s = s.parentElement?.closest<HTMLElement>('[data-sect]'))
    if (s.dataset.sect) ids.push(s.dataset.sect);
  return ids;
}

/** Whether an element is out of sight in a folded section. */
export const inFolded = (el: Element | null | undefined): boolean => !!el?.closest('.sect-body[data-folded]');

/**
 * Sets a section's body folded or open. Folding draws the body closing (its row in the grid goes to
 * nothing and it fades), then hides it as "until found", so that what is in it leaves the tab order
 * and the accessibility tree but the browser's find in page still opens it. Opening shows it first,
 * folded, and then lets it grow. Returns what stops a change still under way.
 */
export function setFolded(el: HTMLElement, folded: boolean, animate: boolean): (() => void) | undefined {
  const ms = animate ? duration(2) : 0;
  if (ms <= 0) {
    el.removeAttribute('data-moving');
    el.toggleAttribute('data-folded', folded);
    if (folded) el.setAttribute('hidden', 'until-found');
    else el.removeAttribute('hidden');
    return undefined;
  }
  el.setAttribute('data-moving', '');
  if (folded) el.setAttribute('data-folded', '');
  else {
    el.removeAttribute('hidden');
    // Laid out folded with its content in it before it grows, so that the growing is drawn.
    void el.offsetHeight;
    el.removeAttribute('data-folded');
  }
  const timer = window.setTimeout(() => {
    el.removeAttribute('data-moving');
    if (folded) el.setAttribute('hidden', 'until-found');
  }, ms);
  return () => window.clearTimeout(timer);
}

/**
 * Which sections of the page `page` are folded. Kept while the page is open; another page starts
 * with every section open.
 */
export function useFolds(page: string): Folds {
  const [state, setState] = useState<{ page: string; closed: ReadonlySet<string>; animate: boolean }>({
    page,
    closed: NONE,
    animate: false,
  });
  const closed = state.page === page ? state.closed : NONE;
  const animate = state.page === page && state.animate;
  const toggle = useCallback(
    (id: string) =>
      setState((s) => {
        const next = new Set(s.page === page ? s.closed : NONE);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return { page, closed: next, animate: true };
      }),
    [page],
  );
  const reveal = useCallback(
    (ids: Iterable<string>) =>
      setState((s) => {
        if (s.page !== page) return s;
        const opening = [...ids].filter((id) => s.closed.has(id));
        if (opening.length === 0) return s;
        const next = new Set(s.closed);
        for (const id of opening) next.delete(id);
        return { page, closed: next, animate: false };
      }),
    [page],
  );
  const revealAround = useCallback(
    (el: Element | null | undefined) => {
      const ids = sectionsAround(el);
      if (ids.length === 0) return;
      // Opened in the page at once as well, so that a scroll made right after this lands where it should.
      for (const id of ids) {
        const body = document.querySelector<HTMLElement>(`[data-sect="${CSS.escape(id)}"] > .sect-body`);
        if (body?.hasAttribute('data-folded')) setFolded(body, false, false);
      }
      reveal(ids);
    },
    [reveal],
  );
  const openAll = useCallback(
    () => setState((s) => (s.page === page && s.closed.size ? { page, closed: NONE, animate: true } : s)),
    [page],
  );
  return useMemo(
    () => ({ closed, animate, toggle, reveal, revealAround, openAll }),
    [closed, animate, toggle, reveal, revealAround, openAll],
  );
}

/* ───────── the box of contents ───────── */

const TOC_PREF = 'kiwi.toc';

/** The numbered list of a page's sections, nested as they are. */
function OutlineList({
  nodes,
  closed,
  onGo,
}: {
  nodes: OutlineNode[];
  closed: ReadonlySet<string>;
  onGo: (id: string, e: MouseEvent<HTMLAnchorElement>) => void;
}) {
  return (
    <ol>
      {nodes.map(({ item, children }) => (
        <li key={item.id}>
          <a href={`#${item.id}`} onClick={(e) => onGo(item.id, e)} data-folded={closed.has(item.id) || undefined}>
            <span className="toc-num">{item.number}.</span>
            <span className="toc-text">{keepTogether(item.text)}</span>
          </a>
          {children.length > 0 && <OutlineList nodes={children} closed={closed} onGo={onGo} />}
        </li>
      ))}
    </ol>
  );
}

/**
 * "목차" at the start of the text: every section, numbered and nested, as a box the reader can fold
 * away. Whether it is folded is remembered on this browser, as the reader's own way of reading.
 * Once the reader has folded sections of the page, the box offers to open them all again.
 */
export function ContentsBox({
  items,
  closed,
  onGo,
  onOpenAll,
  boxRef,
}: {
  items: OutlineItem[];
  closed: ReadonlySet<string>;
  onGo: (id: string, e: MouseEvent<HTMLAnchorElement>) => void;
  onOpenAll?: () => void;
  boxRef?: (el: HTMLElement | null) => void;
}) {
  const t = useT();
  const title = useId();
  const listId = useId();
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(TOC_PREF) !== 'closed';
    } catch {
      return true;
    }
  });
  const tree = useMemo(() => outlineTree(items), [items]);
  return (
    <nav className="toc-box" id="toc" aria-labelledby={title} ref={boxRef} data-closed={!open || undefined}>
      <div className="toc-box-head">
        <h2 id={title}>{t('article.toc')}</h2>
        {onOpenAll && closed.size > 0 && (
          <button type="button" className="toc-box-toggle toc-box-all" onClick={onOpenAll}>
            {t('article.sections.openAll')}
          </button>
        )}
        <button
          type="button"
          className="toc-box-toggle"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => {
            try {
              localStorage.setItem(TOC_PREF, open ? 'closed' : 'open');
            } catch {
              // Kept for this page only.
            }
            setOpen(!open);
          }}
        >
          {open ? t('article.toc.fold') : t('article.toc.unfold')}
          <Chevron size={13} />
        </button>
      </div>
      {/* Folded, the list keeps its width (the box does not jump narrower) and leaves the tab order. */}
      <div className="toc-box-body" id={listId} data-folded={!open || undefined} inert={!open || undefined}>
        <div className="toc-box-in">
          <OutlineList nodes={tree} closed={closed} onGo={onGo} />
        </div>
      </div>
    </nav>
  );
}

/**
 * The same sections as one flat list, for the rail beside the text and the sheet on a phone: the
 * current one marked, numbered where the page is.
 */
export function OutlineLinks({
  items,
  active,
  onGo,
  listRef,
}: {
  items: OutlineItem[];
  active: string | null;
  onGo?: (id: string, e: MouseEvent<HTMLAnchorElement>) => void;
  listRef?: RefObject<HTMLUListElement | null>;
}) {
  return (
    <ul ref={listRef} className="outline-links">
      {items.map((h) => (
        <li key={h.id} className={`d${Math.min(h.depth, 3)}`}>
          <a
            href={`#${h.id}`}
            className={active === h.id ? 'on' : ''}
            aria-current={active === h.id ? 'location' : undefined}
            onClick={onGo ? (e) => onGo(h.id, e) : undefined}
          >
            {h.number && <span className="toc-num">{h.number}.</span>}
            <span className="toc-text">{keepTogether(h.text)}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}
