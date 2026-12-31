import { type CSSProperties, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Markdown from 'react-markdown';
import { Link } from 'react-router-dom';
import { remarkAsMeant } from '../as-meant';
import { useT } from '../i18n';
import { cardsWarm, cardWait, REST_MS, useCard, usePresence } from '../motion';
import { type AnswerSource, answerLink } from '../pages/Search';
import { closedSoFar, rehypeKeepMarks, rehypeWords } from '../typeset';
import { rehypeKeepTogether } from '../unparted';

/** The answer's numbers, each with the word it follows (typeset.tsx). */
const KEEP_MARKS = rehypeKeepMarks((href) => href.startsWith('ans:'));

/**
 * The written answer above the results: a few paragraphs, with "[n]" turned into marks that show what each was written
 * from. `writing` while more of it is on its way: each word then comes up as it arrives.
 */
export function AnswerText({ body, sources, writing }: { body: string; sources: AnswerSource[]; writing: boolean }) {
  return (
    <Markdown
      urlTransform={(url) => url}
      remarkPlugins={[remarkAsMeant]}
      // A word and the middle dot after it on one line: no line starts with the dot (typeset.tsx). Its spans are the
      // only ones: Markdown's own HTML is not read.
      rehypePlugins={writing ? [KEEP_MARKS, rehypeKeepTogether, rehypeWords] : [KEEP_MARKS, rehypeKeepTogether]}
      allowedElements={['p', 'ul', 'ol', 'li', 'strong', 'em', 'a', 'br', 'span', 'code', 'pre']}
      unwrapDisallowed
      components={{
        a({ href, children }) {
          const s = href?.startsWith('ans:') ? sources.find((x) => x.n === Number(href.slice(4))) : undefined;
          return s ? <Mark s={s} after={String(children).startsWith('+')} /> : children;
        },
      }}
    >
      {writing ? closedSoFar(body) : body}
    </Markdown>
  );
}

/** The mark whose source is up, if any: there is one at a time, and one that was pressed stays. */
let up: { close: () => void; pinned: boolean } | undefined;
const GAP = 6;
const EDGE = 8;

/**
 * A number of the answer. Pointed at, it shows where that line comes from: the source, the opening
 * of what was read, and the way there; pressed (or tapped, or Enter), it stays until Escape or a
 * press elsewhere. The reader can check a line without leaving the results.
 */
function Mark({ s, after }: { s: AnswerSource; after: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [atOnce, setAtOnce] = useState(false);
  const [place, setPlace] = useState<{ left: number; top: number; from: number; above: boolean } | null>(null);
  const { shown, leaving } = usePresence(open);
  useCard(open);
  const button = useRef<HTMLButtonElement>(null);
  const peek = useRef<HTMLDivElement>(null);
  const timer = useRef(0);
  const id = useId();

  const later = (then: () => void, ms: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(then, ms);
  };
  const close = useCallback(() => {
    window.clearTimeout(timer.current);
    setOpen(false);
    setPinned(false);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!open) return;
    const me = { close, pinned };
    if (up?.close !== close) up?.close();
    up = me;
    return () => {
      if (up === me) up = undefined;
    };
  }, [open, pinned, close]);

  // Under the number where there is room, over it where there is not; never past the window's edges.
  useLayoutEffect(() => {
    if (!shown) return;
    const fit = () => {
      const b = button.current?.getBoundingClientRect();
      const p = peek.current;
      if (!b || !p) return;
      const w = p.offsetWidth;
      const h = p.offsetHeight;
      const above = b.bottom + GAP + h > window.innerHeight - EDGE && b.top - GAP - h >= EDGE;
      const left = Math.min(Math.max(EDGE, b.left + b.width / 2 - w / 2), window.innerWidth - w - EDGE);
      setPlace({
        left,
        top: above ? b.top - GAP - h : b.bottom + GAP,
        from: b.left + b.width / 2 - left,
        above,
      });
    };
    fit();
    window.addEventListener('scroll', fit, true);
    window.addEventListener('resize', fit);
    return () => {
      window.removeEventListener('scroll', fit, true);
      window.removeEventListener('resize', fit);
    };
  }, [shown]);

  // A press anywhere else closes it; Escape closes it and gives the focus back to the number.
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const at = e.target as Node;
      if (!button.current?.contains(at) && !peek.current?.contains(at)) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      close();
      button.current?.focus();
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
    };
  }, [open, close]);

  const where = `${s.title}${s.heading ? ` › ${s.heading}` : ''}`;
  return (
    <>
      {after && (
        <span className="cite-sep" aria-hidden="true">
          {'⁠,⁠'}
        </span>
      )}
      {'⁠'}
      <button
        ref={button}
        type="button"
        className={open ? 'n on' : 'n'}
        aria-expanded={open}
        aria-controls={shown ? id : undefined}
        aria-label={t('search.answer.mark', { n: s.n, where })}
        onClick={() => {
          // Shown by the pointer resting on it: pressing keeps it. Kept: pressing puts it away.
          if (open && pinned) close();
          else {
            window.clearTimeout(timer.current);
            setOpen(true);
            setPinned(true);
          }
        }}
        onPointerEnter={(e) => {
          if (e.pointerType !== 'mouse' || open || up?.pinned) return;
          // Passing over is not asking: the first waits for the pointer to rest. The next one along the text does not.
          const warm = cardsWarm();
          later(() => {
            setAtOnce(warm);
            setOpen(true);
          }, cardWait());
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse' && !pinned) later(() => setOpen(false), open ? REST_MS : 0);
        }}
      >
        {s.n}
      </button>
      {shown &&
        createPortal(
          // The number's own content, shown and hidden by it (aria-controls): it needs no role or name of its own.
          <div
            ref={peek}
            id={id}
            className={`peek${place?.above ? ' above' : ''}`}
            data-leaving={leaving || undefined}
            data-at-once={(atOnce && !leaving) || undefined}
            style={
              place
                ? ({ left: place.left, top: place.top, '--from': `${place.from}px` } as CSSProperties)
                : { visibility: 'hidden', left: 0, top: 0 }
            }
            onPointerEnter={() => window.clearTimeout(timer.current)}
            onPointerLeave={(e) => {
              if (e.pointerType === 'mouse' && !pinned) later(() => setOpen(false), REST_MS);
            }}
          >
            <p className="peek-from">
              <b>{s.n}</b> {where}
            </p>
            {s.excerpt && <p className="peek-text">{s.excerpt}</p>}
            <Link className="peek-open" to={answerLink(s)} onClick={close}>
              {t(s.type === 'article' ? 'search.answer.openPage' : 'search.answer.openSource')}
            </Link>
          </div>,
          document.body,
        )}
    </>
  );
}
