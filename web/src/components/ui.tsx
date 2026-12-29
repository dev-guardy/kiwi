/**
 * The few pieces every page draws the same way (CONTRIBUTING.md, "Layout and sizes"). Each is a
 * class in styles.css with a component over it, so a page says what a thing is (a state, a
 * label, nothing to show) and the look stays in one place.
 */
import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { usePresence } from '../motion';
import { keepTogether } from '../typeset';
import { fmtDate, fmtDateTime, fmtDay, fmtTime, relTime } from '../util';
import { Lock } from './icons';

/**
 * A table's frame, which scrolls it sideways when it is wider than the column. While it scrolls,
 * the frame can be reached and scrolled from the keyboard, and is named for a screen reader; a
 * table that fits adds no stop to the tab order. An edge that fades says there is more of the
 * table that way, so a column cut off by the edge is not taken for the last.
 */
export function TableWrap({ children }: { children: ReactNode }) {
  const t = useT();
  const frame = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  const [more, setMore] = useState('');
  // Which table of the page this is: a page can have several that scroll, and each region needs a name of its own.
  const [nth, setNth] = useState(0);
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const edges = () => {
      const left = Math.abs(el.scrollLeft);
      const room = el.scrollWidth - el.clientWidth;
      setMore([left > 1 ? 'start' : '', left < room - 1 ? 'end' : ''].filter(Boolean).join(' '));
    };
    const check = () => {
      const over = el.scrollWidth > el.clientWidth + 1;
      setScrolls(over);
      if (over) setNth(Array.prototype.indexOf.call(document.querySelectorAll('.table-wrap'), el) + 1);
      edges();
    };
    check();
    const watch = new ResizeObserver(check);
    watch.observe(el);
    if (el.firstElementChild) watch.observe(el.firstElementChild);
    el.addEventListener('scroll', edges, { passive: true });
    return () => {
      watch.disconnect();
      el.removeEventListener('scroll', edges);
    };
  }, []);
  return (
    <div
      ref={frame}
      className="table-wrap"
      data-more={more || undefined}
      {...(scrolls ? { tabIndex: 0, role: 'region', 'aria-label': t('common.tableScrolls', { n: nth }) } : {})}
    >
      {children}
    </div>
  );
}

/**
 * Words joined by a middle dot (손·망실, 인사·복무): a browser may break a line before the dot, and the next line then
 * starts with it. Each such run is kept on one line. The dot stays as it was written, with nothing invisible put beside
 * it, so a title copied from the page still finds itself in a search. A run longer than a short line is left to break.
 * The server writes the same (api/app-markup.ts, keepJoined).
 */
/** A whole word (between spaces) with a middle dot inside it, and how long one may be and still be kept whole. */
export const JOINED = /((?<!\S)[^\s·・ㆍ]+(?:[·・ㆍ][^\s·・ㆍ]+)+(?!\S))/;
export const JOINED_MAX = 10;
export function KeepJoined({ text }: { text: string }) {
  const parts = text.split(JOINED);
  // Each piece is named by where it starts in the string, which does not change while the string does not.
  let at = 0;
  return parts.map((part, i) => {
    const start = at;
    at += part.length;
    // A short run whole; between runs a dot with spaces around it ("보안 · 신원조사"), and in a long run each dot, goes
    // with the word before it, so the line breaks after the dot and never before (typeset.tsx).
    if (i % 2 && part.length <= JOINED_MAX)
      return (
        <span key={start} className="nb">
          {part}
        </span>
      );
    const kept = keepTogether(part, String(start));
    return typeof kept === 'string' ? kept : <Fragment key={start}>{kept}</Fragment>;
  });
}

/** The colour a badge says its state in. None: a plain fact (현재, 판 2). */
export type Tone = 'accent' | 'ok' | 'warn' | 'del';

/**
 * A state (갱신, 새 글, AI, 현재, 실패 …): small, square-cornered, not for pressing. Something to
 * pick is a pill instead: the same class on a link or a button (`a.chip`, `button.chip`).
 */
export function Badge({
  tone,
  title,
  className,
  children,
}: {
  tone?: Tone | '' | null;
  title?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span className={['chip', tone, className].filter(Boolean).join(' ')} title={title}>
      {children}
    </span>
  );
}

/**
 * The label over a module, a rail or a group of rows ("많이 찾는 글", "목차", "출처"). `action`
 * sits at its right end (모두 보기).
 */
export function SectionLabel({
  as: Tag = 'h2',
  id,
  action,
  children,
}: {
  as?: 'h2' | 'h3' | 'h4' | 'div';
  id?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Tag className={`section-label${action ? ' with-action' : ''}`} id={id}>
      {action ? <span>{children}</span> : children}
      {action}
    </Tag>
  );
}

/**
 * Nothing to show: what is not here, what would make it appear, at most one thing to do. It
 * stands where the list would have started, on the frame's edge, never centred in the page.
 */
export function Empty({
  title,
  children,
  action,
  alert,
  page,
  art,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  alert?: boolean;
  page?: boolean;
  /** A drawing above the title, for the few empty states that are a whole page's answer. */
  art?: ReactNode;
}) {
  return (
    <div className="empty-state" role={alert ? 'alert' : undefined}>
      {art}
      {/* When it is all the page has to say, its title is the page's heading. */}
      {page ? <h1>{title}</h1> : <b>{title}</b>}
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

/**
 * Rows on their way: as many as are expected, each as tall as the row it becomes (a title and
 * a line under it), so nothing moves when they arrive. `lead` draws the round picture a row of
 * people or agents starts with.
 */
export function SkeletonRows({ rows = 4, lead = false }: { rows?: number; lead?: boolean }) {
  const t = useT();
  return (
    <div className="list" role="progressbar" aria-busy="true" aria-label={t('common.loadingLabel')}>
      {Array.from({ length: rows }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: placeholders, as many as asked for; they are never reordered and hold nothing
        <div className="row skeleton-row" key={i}>
          {lead && <span className="skeleton skeleton-lead" />}
          <span className="main">
            <span className="skeleton skeleton-title" style={{ width: `${38 - ((i * 5) % 16)}%` }} />
            <span className="skeleton skeleton-line" style={{ width: `${56 - ((i * 6) % 20)}%` }} />
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * A moment, said the one way the interface says moments (util.ts): `relative` within a day and
 * the date after it, `date`, `datetime`, `time` of day (lists already grouped by day), or `day`
 * spelled out for a heading. The absolute date and time are always in the title and the
 * datetime attribute, so a relative or partial form can be read in full.
 */
export function Time({
  iso,
  mode = 'relative',
  className,
}: {
  iso: string | null | undefined;
  mode?: 'relative' | 'date' | 'datetime' | 'time' | 'day';
  className?: string;
}) {
  useT(); // re-render when the interface language changes
  if (!iso) return null;
  const full = iso.length > 10 ? fmtDateTime(iso) : fmtDate(iso);
  const text =
    mode === 'date'
      ? fmtDate(iso)
      : mode === 'datetime'
        ? full
        : mode === 'time'
          ? fmtTime(iso)
          : mode === 'day'
            ? fmtDay(new Date(iso))
            : relTime(iso);
  return (
    <time dateTime={iso} title={full} className={className}>
      {text}
    </time>
  );
}

/**
 * Beside what not everybody may read: a lock and the word for it, so that nobody passes on what they took for
 * everybody's. `readers`, where they are known, are who may: one group is named, several are told on pointing.
 */
export function Restricted({ readers, className = 'restricted-mark' }: { readers?: string[]; className?: string }) {
  const t = useT();
  const names = readers?.join(' · ') ?? '';
  const one = readers?.length === 1 && names.length <= 24;
  const hint = !names
    ? t('common.restricted.hint')
    : t(readers!.length > 1 ? 'common.restricted.inAll' : 'common.restricted.only', { readers: names });
  return (
    <span className={className} title={hint}>
      <Lock size={12} /> {one ? t('common.restricted.for', { readers: names }) : t('common.restricted')}
    </span>
  );
}

/**
 * A word that is bold when chosen (a tab, the place in the bar) and keeps its width either way:
 * the bold form is laid unseen in the same cell (styles.css, [data-label]), so nothing beside it
 * moves when the choice does.
 */
export function Steady({ text }: { text: string }) {
  return (
    <span className="steady" data-label={text}>
      <span>{text}</span>
    </span>
  );
}

/**
 * What folds away under its head: a comment with its answers, the rows of a group. Drawn as it stands, without moving (a
 * thread that grew into place as it loaded would push the reader's place down the page), and eased shut and open from
 * then on, its row of the grid going to nothing and back. Shut, what it holds leaves the page.
 */
export function Folding({ open, children }: { open: boolean; children: ReactNode }) {
  const { shown } = usePresence(open, 2);
  return (
    <div className="folding" data-open={open || undefined} inert={!open || undefined}>
      <div className="folding-in">{shown && children}</div>
    </div>
  );
}
