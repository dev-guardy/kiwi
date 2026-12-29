/**
 * The citations of an article: one line per cited passage, in the order the text first cites
 * them, the one the reader chose open and the others folded.
 *
 * An open citation says what the passage is and where (its source, issuer, date and version;
 * the page of the file and, where it differs, the page number printed on it), shows first the
 * words that support the sentence when the editors marked them (`quotes`), then the whole
 * passage with those words marked, and lets the reader read on into the passages before and
 * after it, open the source at the passage or its file at the page, and copy a link that opens
 * the page with this citation open.
 *
 * Every passage here is one the reader may read: an article is only shown to someone who may
 * read all of its sources (server auth/acl.ts), and the passages around a cited one are asked of
 * the server, which answers by the same rule.
 */
import {
  forwardRef,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link } from 'react-router-dom';
import { ApiError, type Article, type DocumentView, get, type Segment, type SourceDoc } from '../api';
import { copyText } from '../clipboard';
import { useT } from '../i18n';
import { cardWait, REST_MS, useCard, usePresence } from '../motion';
import { formatName, kindName } from '../pages/source/words';
import {
  meaningfulPath,
  type PlaceUnit,
  pagesText,
  passageName,
  shownDots,
  sourcedName,
  unitOfFormat,
} from '../passage';
import { at } from '../space';
import { fmtDate } from '../util';
import type { CiteApi } from './ArticleBody';
import { Check, Chevron, Doc, External, Link2, Lock, Quote as QuoteIcon } from './icons';
import { KiwiMotion } from './KiwiMotion';
import { momentOf, momentsIn, type Playing, RecordingPlayer, usePlaying, withMoments } from './Recording';
import { Figure, SegText } from './SegText';
import { Sheet } from './Sheet';
import { SourceRef } from './SourceRef';
import { Badge } from './ui';
import { HwpViewer, PdfViewer } from './viewers';

export type Quote = NonNullable<Article['quotes']>[number];

/**
 * The cited place in the source's own file, as the file shows it: the page of a printed file (a PDF, or an office
 * file printed to one) or of an HWP file, with the passage shaded on it, or the picture a passage was read from (a
 * screenshot of a post shows the post as it looked). What a reader checks a citation against is the source as it
 * was made; the text read out of it comes below. Nothing for an older edition, or a file with no printed form.
 */
function Original({
  s,
  doc,
  said,
  playing,
  onShown,
}: {
  s: Segment;
  doc: SourceDoc | undefined;
  /** The words of the passage the reader came for: a recording is played from the moment they were said. */
  said: string | undefined;
  /** A recording's player, which the moments of the text below move. */
  playing: Playing;
  onShown: (shown: boolean) => void;
}) {
  const t = useT();
  const [failed, setFailed] = useState(false);
  // Read at the size it was printed, over the page, without leaving the article.
  const [big, setBig] = useState(false);
  const id = doc?.version_id;
  const view = s.current && id && !failed ? doc?.view : undefined;
  useEffect(() => onShown(view === 'pdf' || view === 'pages' || view === 'image'), [view, onShown]);
  // Heard where it was said; its words stay beside it, for they are what is cited.
  if (id && view === 'recording')
    return (
      <div className="src-original">
        <RecordingPlayer
          key={s.id}
          src={at(`/api/versions/${encodeURIComponent(id)}/view`)}
          title={doc?.title ?? s.doc_title}
          video={doc?.format === 'video'}
          from={momentOf(s.text, said)}
          playing={playing}
          compact
        />
      </div>
    );
  if (!id || (view !== 'pdf' && view !== 'pages' && view !== 'image')) return null;
  const title = doc?.title ?? s.doc_title;
  const file = at(`/api/versions/${encodeURIComponent(id)}/view`);
  const mark = { page: s.page, end: s.page_end, text: s.text };
  const open = (
    <button
      type="button"
      className="pdf-btn"
      onClick={() => setBig(true)}
      title={t('article.panel.bigger')}
      aria-label={t('article.panel.bigger')}
    >
      <External size={14} />
    </button>
  );
  const whole = (compact: boolean) =>
    view === 'image' ? (
      <img src={file} alt={title} loading="lazy" onError={() => setFailed(true)} />
    ) : view === 'pdf' ? (
      <PdfViewer src={file} title={title} mark={mark} tools={compact ? open : undefined} compact={compact} />
    ) : (
      <HwpViewer
        id={id}
        title={title}
        mark={mark}
        tools={compact ? open : undefined}
        compact={compact}
        onUnavailable={() => setFailed(true)}
      />
    );
  return (
    <>
      {view === 'image' ? (
        <figure className="src-original src-picture">
          <button
            type="button"
            className="src-picture-open"
            onClick={() => setBig(true)}
            title={t('article.panel.bigger')}
          >
            {whole(true)}
          </button>
        </figure>
      ) : (
        <div className="src-original">{whole(true)}</div>
      )}
      <Sheet
        open={big}
        onClose={() => setBig(false)}
        side="right"
        modal
        label={title}
        title={title}
        className="sheet-original"
      >
        <div className={view === 'image' ? 'sheet-original-body src-picture' : 'sheet-original-body'}>
          {big && whole(false)}
        </div>
      </Sheet>
    </>
  );
}

interface Neighbour {
  id: string;
  label: string;
  path: string[];
  kind: string;
  page: number | null;
  page_end: number | null;
  page_label?: string | null;
  text: string;
  media: { width: number; height: number } | null;
}
interface Context {
  version_id: string;
  current: boolean;
  before: Neighbour[];
  after: Neighbour[];
}

/** The address that opens this page with a citation open: the page's own, with the passage named after "#". */
export const citationAddress = (segmentId: string) =>
  `${window.location.origin}${window.location.pathname}${window.location.search}#src-${segmentId}`;

/**
 * Marks the given excerpts wherever they stand in a line of the passage. A passage is drawn line
 * by line and cell by cell, so an excerpt that runs over a line break or a cell is looked for
 * piece by piece; pieces too short to stand for themselves are only marked inside a longer match.
 */
function marker(excerpts: Array<{ text: string; strong: boolean }>): ((s: string) => ReactNode) | undefined {
  const pieces = excerpts
    .flatMap((q) => q.text.split(/\n| \| /).map((p) => ({ text: p.trim(), strong: q.strong })))
    .filter((p) => p.text.length >= 4)
    .sort((a, b) => b.text.length - a.text.length);
  if (pieces.length === 0) return undefined;
  return (line: string) => {
    const out: ReactNode[] = [];
    let rest = line;
    let key = 0;
    while (rest) {
      let best: { at: number; piece: (typeof pieces)[number] } | null = null;
      for (const p of pieces) {
        const at = rest.indexOf(p.text);
        if (at >= 0 && (!best || at < best.at)) best = { at, piece: p };
      }
      if (!best) break;
      if (best.at > 0) out.push(rest.slice(0, best.at));
      out.push(
        <mark key={key++} className={best.piece.strong ? 'quote-mark on' : 'quote-mark'}>
          {best.piece.text}
        </mark>,
      );
      rest = rest.slice(best.at + best.piece.text.length);
    }
    if (out.length === 0) return line;
    if (rest) out.push(rest);
    return out;
  };
}

/** The page number printed on a passage's page, where it is something else than the page of the file ("인쇄 16쪽"). */
function printedText(t: ReturnType<typeof useT>, s: { page: number | null; page_label?: string | null }): string {
  return s.page_label && s.page_label !== String(s.page ?? '') ? t('passage.printed', { label: s.page_label }) : '';
}

/**
 * The words that support a sentence, as runs of the passage: two quotes that stand next to each other in it (a sentence
 * the verifier quoted in two pieces, across a line the file breaks) are one, in the passage's order; and a run the
 * verifier cut off inside a word ("… current and/or tar") ends at the word before, with an ellipsis. Quotes not
 * found in the passage as they are stay as they came.
 */
function runsOf(quotes: string[], passage: string): string[] {
  const flat = passage.replace(/\s+/g, ' ');
  const found = quotes.map((q) => {
    const words = q.replace(/\s+/g, ' ').trim();
    return { words, at: flat.indexOf(words) };
  });
  if (found.length === 0 || found.some((f) => f.at < 0)) return quotes;
  found.sort((a, b) => a.at - b.at);
  const runs: Array<{ at: number; end: number }> = [];
  for (const f of found) {
    const last = runs[runs.length - 1];
    const end = f.at + f.words.length;
    if (last && f.at <= last.end + 1) last.end = Math.max(last.end, end);
    else runs.push({ at: f.at, end });
  }
  return runs.map((r) => {
    const run = flat.slice(r.at, r.end).trim();
    const inWord = /\p{Script=Latin}$/u.test(run) && /^\p{Script=Latin}/u.test(flat.slice(r.end));
    const cut = run.lastIndexOf(' ');
    return inWord && cut > 0 ? `${run.slice(0, cut).replace(/[\s,;:—–-]+$/, '')}…` : run;
  });
}

/** One line under the source's title: who issued it, its date, which version. */
function sourceFacts(t: ReturnType<typeof useT>, d: SourceDoc | undefined): string {
  if (!d) return '';
  return [
    d.issuer,
    d.issued ? fmtDate(d.issued) : '',
    d.rule_no,
    (d.versions ?? 0) > 1 && d.version_seq ? t('article.panel.version', { n: d.version_seq }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

function CopyLink({ segmentId }: { segmentId: string }) {
  const t = useT();
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = window.setTimeout(() => setState('idle'), 1800);
    return () => window.clearTimeout(timer);
  }, [state]);
  return (
    <button
      type="button"
      className="src-action"
      onClick={() => {
        const address = citationAddress(segmentId);
        copyText(address).then(
          () => setState('copied'),
          () => {
            // The address is put in the address bar instead, for the reader to copy from there.
            window.history.replaceState(window.history.state, '', address);
            setState('failed');
          },
        );
      }}
    >
      {state === 'copied' ? <Check size={14} /> : <Link2 size={14} />}
      <span aria-live="polite">
        {state === 'copied'
          ? t('article.panel.copied')
          : state === 'failed'
            ? t('article.panel.copyFailed')
            : t('article.panel.copy')}
      </span>
    </button>
  );
}

/** The passages before and after a cited one, fetched when asked for, one more each time. */
function useContext(segmentId: string) {
  const [want, setWant] = useState({ before: 0, after: 0 });
  const [ctx, setCtx] = useState<Context | null>(null);
  const [busy, setBusy] = useState<'before' | 'after' | null>(null);
  const [failed, setFailed] = useState(false);
  const ask = useCallback(
    (side: 'before' | 'after') => {
      const next = { ...want, [side]: want[side] + 1 };
      setBusy(side);
      setFailed(false);
      get<Context>(`/api/segments/${segmentId}/context?before=${next.before}&after=${next.after}`)
        .then((c) => {
          setCtx(c);
          setWant(next);
        })
        .catch((e: unknown) => setFailed(!(e instanceof ApiError && e.status === 404)))
        .finally(() => setBusy(null));
    },
    [segmentId, want],
  );
  return {
    before: ctx?.before ?? [],
    after: ctx?.after ?? [],
    // Asked for more than came: the passage is at that end of its source.
    atStart: !!ctx && ctx.before.length < want.before,
    atEnd: !!ctx && ctx.after.length < want.after,
    busy,
    failed,
    ask,
  };
}

function NeighbourText({ n, unit, source }: { n: Neighbour; unit: PlaceUnit; source: string }) {
  const t = useT();
  const printed = printedText(t, n);
  return (
    <div className="src-neighbour">
      <div className="src-neighbour-name">
        {passageName(t, n, unit, source)}
        {printed && <span> · {printed}</span>}
      </div>
      {n.media ? (
        <Figure id={n.id} media={n.media} text={n.text} compact />
      ) : (
        <SegText text={n.text} label={n.label} id={n.id} />
      )}
    </div>
  );
}

/** What an open citation shows under its line. */
function Opened({
  s,
  doc,
  unit,
  quotes,
  activeMarks,
}: {
  s: Segment;
  doc: SourceDoc | undefined;
  unit: PlaceUnit;
  quotes: Quote[];
  activeMarks: number[];
}) {
  const t = useT();
  const ctx = useContext(s.id);
  const chosen = new Set(activeMarks);
  // With the file itself shown, the text read out of it is a step below, opened when asked for.
  const [original, setOriginal] = useState(false);
  const [readText, setReadText] = useState(false);
  const textShown = !original || readText;
  // The words that support the sentence the reader came from first; those the page cites the passage for elsewhere, lighter.
  // Two sentences may rest on the same words: those are shown once.
  const own = quotes
    .filter((q) => chosen.has(q.mark))
    .filter((q, i, all) => all.findIndex((o) => o.quote === q.quote) === i);
  const others = quotes.filter((q) => !chosen.has(q.mark) && !own.some((o) => o.quote === q.quote));
  const mark = useMemo(
    () =>
      marker([
        ...own.map((q) => ({ text: q.quote, strong: true })),
        ...others.map((q) => ({ text: q.quote, strong: own.length === 0 })),
      ]),
    [own, others],
  );
  // What was said is read with its moments, and each plays from there.
  const playing = usePlaying(useMemo(() => momentsIn(s.text), [s.text]));
  const { now, play } = playing;
  const recorded = s.current && doc?.view === 'recording';
  const drawn = useMemo(
    () => (recorded ? withMoments({ now, play }, (moment) => t('recording.playFrom', { moment }), mark) : mark),
    [recorded, now, play, mark, t],
  );
  // The line above says the source, the part and the place; here, the headings above the part and the page number printed on the page.
  const where = printedText(t, s);
  const path = meaningfulPath(s.path);
  const file =
    doc?.version_id && doc.format?.toLowerCase() === 'pdf' && s.current
      ? at(`/api/versions/${doc.version_id}/file`)
      : null;
  return (
    <div className="src-open">
      {(where || path.length > 0) && (
        <div className="src-where">{[path.join(' › '), where].filter(Boolean).join(' · ')}</div>
      )}
      <Original s={s} doc={doc} said={own[0]?.quote} playing={playing} onShown={setOriginal} />
      {own.length > 0 && (
        <blockquote className="src-quote">
          <span className="src-quote-label">{t('article.panel.quote')}</span>
          {runsOf(
            own.map((q) => q.quote),
            s.text,
          ).map((q, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the open citation's quotes, in the order given; two can be the same words, and they hold no state
            <p key={i}>{q}</p>
          ))}
        </blockquote>
      )}
      {original && (
        <button
          type="button"
          className="src-action src-text-toggle"
          aria-expanded={readText}
          onClick={() => setReadText((v) => !v)}
        >
          <Chevron size={12} />
          {t(readText ? 'article.panel.hideText' : 'article.panel.readText')}
        </button>
      )}
      {textShown && ctx.before.length > 0 && (
        <div className="src-context">
          {ctx.before.map((n) => (
            <NeighbourText key={n.id} n={n} unit={unit} source={doc?.title ?? s.doc_title} />
          ))}
        </div>
      )}
      {textShown && (
        <>
          <div className="src-context-ask before">
            {ctx.atStart ? (
              <span className="src-edge">{t('article.panel.startOf')}</span>
            ) : (
              <button
                type="button"
                className="src-action"
                disabled={!!ctx.busy}
                aria-busy={ctx.busy === 'before' || undefined}
                onClick={() => ctx.ask('before')}
              >
                {ctx.busy === 'before' ? <span className="spinner" /> : <Chevron size={12} />}
                {t('article.panel.showBefore')}
              </button>
            )}
          </div>
          <div className="src-passage">
            {own.length > 0 && <div className="src-passage-label">{t('article.panel.whole')}</div>}
            {s.media ? (
              <Figure id={s.id} media={s.media} text={s.text} mark={mark} compact />
            ) : (
              <SegText text={s.text} label={s.label} mark={drawn} id={s.id} />
            )}
          </div>
          {ctx.after.length > 0 && (
            <div className="src-context">
              {ctx.after.map((n) => (
                <NeighbourText key={n.id} n={n} unit={unit} source={doc?.title ?? s.doc_title} />
              ))}
            </div>
          )}
          <div className="src-context-ask after">
            {ctx.atEnd ? (
              <span className="src-edge">{t('article.panel.endOf')}</span>
            ) : (
              <button
                type="button"
                className="src-action"
                disabled={!!ctx.busy}
                aria-busy={ctx.busy === 'after' || undefined}
                onClick={() => ctx.ask('after')}
              >
                {ctx.busy === 'after' ? <span className="spinner" /> : <Chevron size={12} />}
                {t('article.panel.showAfter')}
              </button>
            )}
            {ctx.failed && (
              <span className="src-failed" role="alert">
                {t('article.panel.contextFailed')}
              </span>
            )}
          </div>
        </>
      )}
      <div className="src-actions">
        <Link className="src-action" to={`/d/${s.document_id}#${s.at ?? s.id}`}>
          <External size={14} />
          {t('article.panel.open')}
        </Link>
        {file && (
          <a className="src-action" href={s.page ? `${file}#page=${s.page}` : file} target="_blank" rel="noreferrer">
            <External size={14} />
            {s.page ? t('article.panel.openFile', { where: pagesText(t, s.page) }) : t('article.panel.openFileAll')}
          </a>
        )}
        <CopyLink segmentId={s.id} />
      </div>
    </div>
  );
}

export interface SourceListProps {
  article: Pick<Article, 'sources'>;
  cited: Segment[];
  uncited: Segment[];
  active: string | null;
  activeMarks: number[];
  quotes: Map<string, Quote[]>;
  api: CiteApi;
  onToggle: (segmentId: string) => void;
}

/**
 * The list itself, the same inside the panel beside the text and inside a sheet. Drawing it does
 * not depend on the article's text, so opening one citation draws the list again and not the page.
 */
export const SourceList = memo(function SourceList({
  article,
  cited,
  uncited,
  active,
  activeMarks,
  quotes,
  api,
  onToggle,
}: SourceListProps) {
  const t = useT();
  const docs = useMemo(() => new Map(article.sources.map((d) => [d.id, d])), [article.sources]);
  // A page on one source names it once, above its passages, rather than on every line.
  const single = article.sources.length === 1 && cited.length > 1 ? article.sources[0] : undefined;
  const singleFacts = single ? sourceFacts(t, single) : '';
  return (
    <>
      {single && (
        <p className="src-single">
          <Doc size={14} />
          <span className="src-single-title">{shownDots(single.title)}</span>
          {singleFacts && <span className="src-facts">{singleFacts}</span>}
        </p>
      )}
      <ol className="src-list">
        {cited.map((s) => {
          const on = active === s.id;
          const doc = docs.get(s.document_id);
          const unit = unitOfFormat(doc?.format ?? s.doc_format);
          const facts = on && !single ? sourceFacts(t, doc) : '';
          return (
            <li key={s.id} id={`src-${s.id}`} className={`src-item${on ? ' on' : ''}${s.current ? '' : ' old'}`}>
              <button type="button" className="src-toggle" aria-expanded={on} onClick={() => onToggle(s.id)}>
                <span className="num" aria-hidden="true">
                  {api.numberOf(s.id)}
                </span>
                <span className="src-line">
                  {/* A source, the part of it and where that is, as a reader looks it up: "규정 · 제20조(회신) (12쪽)". */}
                  <SourceRef source={doc?.title ?? s.doc_title} s={s} unit={unit} bare={!!single} />
                  {facts && <span className="src-facts">{facts}</span>}
                </span>
                <span className="src-marks">
                  {!s.current && <Badge tone="warn">{t('article.panel.before')}</Badge>}
                  {doc?.restricted && (
                    <span
                      className="src-lock"
                      title={t('article.panel.restricted.hint')}
                      aria-label={t('article.panel.restricted.hint')}
                      role="img"
                    >
                      <Lock size={12} />
                    </span>
                  )}
                  {on ? <KiwiMotion name="cited" /> : <Chevron size={14} />}
                </span>
              </button>
              {on && <Opened s={s} doc={doc} unit={unit} quotes={quotes.get(s.id) ?? []} activeMarks={activeMarks} />}
            </li>
          );
        })}
      </ol>
      {uncited.length > 0 && (
        <details className="uncited">
          <summary>{t.n('article.panel.uncited', uncited.length)}</summary>
          <ul>
            {uncited.map((s) => (
              <li key={s.id}>
                <Link to={`/d/${s.document_id}#${s.at ?? s.id}`}>
                  {sourcedName(
                    t,
                    docs.get(s.document_id)?.title ?? s.doc_title,
                    s,
                    unitOfFormat(docs.get(s.document_id)?.format ?? s.doc_format),
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
});

/* ───────── the card a citation shows ───────── */

/** What the article page asks of the card shown for a citation mark. */
export interface PopHandle {
  /** A mark pointed at with a mouse or reached with the keyboard; or left, with no `seg`. */
  show: (seg: Segment | undefined, n: number | undefined, el: HTMLElement | null, marks?: number[]) => void;
  /** A mark tapped: its card stays until the reader taps elsewhere, presses Escape or scrolls the mark away. */
  pin?: (seg: Segment, n: number, el: HTMLElement, marks: number[]) => void;
  /** Gone at once: the citation was opened in the list. */
  hide?: () => void;
}

interface Shown {
  seg: Segment;
  n: number;
  marks: number[];
  el: HTMLElement;
  pinned: boolean;
}

/** How many of a citation's supporting excerpts its card shows. */
const QUOTES_SHOWN = 3;

/** A passage's words for a card: without the line that only repeats its name, the bars of a table, or more than a card holds. */
function excerpt(text: string): string {
  const lines = text.split('\n');
  return (lines.length > 1 ? lines.slice(1) : lines).join('\n').replace(/\|\s/g, '').slice(0, 420);
}

/**
 * The card of a citation, as a footnote opens in an encyclopedia: the source, its issuer and date,
 * the part of it and its page, the words that bear out the sentence (the editors' quote, else the
 * start of the passage), and the ways on: the passage in its source, or everything about it in the
 * citations list. A mouse shows it on hover and the keyboard on focus; a finger taps it open and it
 * stays. Kept out of the page's state, so that pointing at a citation never draws the article again.
 */
export const CitePopover = forwardRef<
  PopHandle,
  {
    docs: Map<string, SourceDoc>;
    quotes: Map<string, Quote[]>;
    onMore: (segmentId: string, marks: number[]) => void;
  }
>(function CitePopover({ docs, quotes, onMore }, ref) {
  const t = useT();
  const [shown, setShown] = useState<Shown | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const timer = useRef(0);
  const now = useRef(shown);
  now.current = shown;
  const hide = useCallback(() => {
    window.clearTimeout(timer.current);
    setShown(null);
  }, []);
  // Hover waits a moment both ways: passing over a mark on the way elsewhere shows nothing, and the
  // pointer can cross from the mark into the card without losing it.
  const later = useCallback((then: () => void, ms = REST_MS) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(then, ms);
  }, []);
  useCard(!!shown);
  useImperativeHandle(
    ref,
    () => ({
      show(seg, n, el, marks = []) {
        const was = now.current;
        if (was?.pinned) return;
        if (!seg || !el || !n) {
          if (was) later(hide);
          else window.clearTimeout(timer.current);
          return;
        }
        // Its citation is open in the list beside the text, which says all of it.
        if (el.classList.contains('on')) return hide();
        if (was?.el === el) return window.clearTimeout(timer.current);
        const open = () => el.isConnected && setShown({ seg, n, marks, el, pinned: false });
        if (el.matches(':focus-visible')) {
          window.clearTimeout(timer.current);
          open();
        } else later(open, cardWait());
      },
      pin(seg, n, el, marks) {
        window.clearTimeout(timer.current);
        setShown({ seg, n, marks, el, pinned: true });
      },
      hide,
    }),
    [hide, later],
  );

  // Placed under its mark, or over it where the window has no room below; moved with the page while
  // it is pinned, and gone once its mark is.
  useLayoutEffect(() => {
    if (!shown) return;
    const card = box.current;
    if (!card) return;
    const top = () => document.querySelector('.header')?.getBoundingClientRect().bottom ?? 0;
    const place = () => {
      const r = shown.el.getBoundingClientRect();
      if (!shown.el.isConnected || r.bottom < top() || r.top > window.innerHeight) return false;
      const gap = 8;
      const h = card.offsetHeight;
      const w = card.offsetWidth;
      const below = r.bottom + gap + h <= window.innerHeight - gap || r.top - gap - h < top();
      const left = Math.max(12, Math.min(r.left - 20, window.innerWidth - w - 12));
      card.style.left = `${left}px`;
      card.style.setProperty('--from', `${r.left + r.width / 2 - left}px`);
      card.style.top = `${below ? r.bottom + gap : r.top - gap - h}px`;
      card.dataset.side = below ? 'below' : 'above';
      return true;
    };
    place();
    // The mark whose card this is stands out while the card is open.
    shown.el.classList.add('pop-on');
    let frame = 0;
    const onScroll = () => {
      if (!shown.pinned) return hide();
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        if (!place()) hide();
      });
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const inside = card.contains(document.activeElement);
      hide();
      if (inside) shown.el.focus({ preventScroll: true });
    };
    // A tap anywhere else puts a pinned card away; a tap on another mark pins that one instead.
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (!shown.pinned || card.contains(target) || target?.closest('.cite')) return;
      hide();
    };
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', hide);
    window.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      shown.el.classList.remove('pop-on');
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', hide);
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [shown, hide]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  // What was shown last stays for the length of its exit.
  const last = useRef(shown);
  if (shown) last.current = shown;
  const { shown: present, leaving } = usePresence(!!shown);
  const card = shown ?? last.current;
  if (!present || !card) return null;
  const { seg, n, marks, pinned } = card;
  const doc = docs.get(seg.document_id);
  const unit = unitOfFormat(doc?.format ?? seg.doc_format);
  const facts = sourceFacts(t, doc);
  const words = [
    ...new Set(
      (quotes.get(seg.id) ?? [])
        .filter((q) => marks.includes(q.mark))
        .map((q) => q.quote.trim())
        .filter(Boolean),
    ),
  ];
  const title = shownDots(doc?.title ?? seg.doc_title);
  return (
    <div
      ref={box}
      className="cite-pop"
      role="dialog"
      aria-label={t('article.citeLabel', { n, label: sourcedName(t, title, seg, unit) })}
      data-pinned={pinned || undefined}
      data-leaving={leaving || undefined}
      onPointerEnter={(e) => e.pointerType === 'mouse' && window.clearTimeout(timer.current)}
      onPointerLeave={(e) => e.pointerType === 'mouse' && !pinned && later(hide)}
    >
      <div className="cite-pop-head">
        <span className="cite-pop-n" aria-hidden="true">
          {n}
        </span>
        <span className="cite-pop-src">
          <b>{title}</b>
          {facts && <small>{facts}</small>}
        </span>
      </div>
      <p className="cite-pop-where">
        <span>{passageName(t, seg, unit, title)}</span>
        {!seg.current && <Badge tone="warn">{t('article.panel.before')}</Badge>}
      </p>
      {seg.media ? (
        <img
          className="cite-pop-figure"
          src={at(`/api/media/${seg.id}?w=480`)}
          alt={seg.label}
          width={seg.media.width}
          height={seg.media.height}
          decoding="async"
        />
      ) : words.length > 0 ? (
        // A card holds a few of the words; all of them are in the citations list, a click away.
        <blockquote className="cite-pop-quote">
          <span className="src-quote-label">{t('article.panel.quote')}</span>
          {words.slice(0, QUOTES_SHOWN).map((w) => (
            <p key={w}>{w}</p>
          ))}
          {words.length > QUOTES_SHOWN && (
            <span className="cite-pop-more">{t.n('article.pop.moreQuotes', words.length - QUOTES_SHOWN)}</span>
          )}
        </blockquote>
      ) : (
        <p className="cite-pop-text">{excerpt(seg.text)}</p>
      )}
      <div className="cite-pop-actions">
        <Link className="src-action" to={`/d/${seg.document_id}#${seg.at ?? seg.id}`}>
          <External size={14} />
          {t('article.panel.open')}
        </Link>
        <button
          type="button"
          className="src-action"
          onClick={() => {
            hide();
            onMore(seg.id, marks);
          }}
        >
          <QuoteIcon size={14} />
          {t('article.pop.more')}
        </button>
      </div>
    </div>
  );
});

/* ───────── the citations at the end of the page ───────── */

/**
 * The page's citations at its end, as an encyclopedia lists its footnotes: grouped by the source
 * they cite, each line its number, the part of the source and its page. The number leads back to
 * where the text first cites it, the part opens everything about it in the citations list, and the
 * arrow opens the passage in its source. On paper this is where the sources are.
 */
export const Footnotes = memo(function Footnotes({
  sources,
  cited,
  numberOf,
  onOpen,
  onBack,
}: {
  sources: SourceDoc[];
  cited: Segment[];
  numberOf: (segmentId: string) => number | undefined;
  onOpen: (segmentId: string) => void;
  onBack: (segmentId: string) => void;
}) {
  const t = useT();
  const groups = useMemo(() => {
    const docs = new Map(sources.map((d) => [d.id, d]));
    const by = new Map<string, Segment[]>();
    for (const s of cited) by.set(s.document_id, [...(by.get(s.document_id) ?? []), s]);
    return [...by].map(([id, segs]) => ({ id, doc: docs.get(id), segs }));
  }, [sources, cited]);
  if (cited.length === 0) return null;
  return (
    <section className="footnotes" id="footnotes" aria-labelledby="footnotes-title">
      <h2 id="footnotes-title">
        {t('article.footnotes')} <span className="count">{cited.length}</span>
      </h2>
      {groups.map(({ id, doc, segs }) => {
        const unit = unitOfFormat(doc?.format ?? segs[0]?.doc_format);
        const facts = sourceFacts(t, doc);
        return (
          <div className="fn-group" key={id}>
            <p className="fn-doc">
              <Doc size={15} />
              <Link to={`/d/${id}`}>{shownDots(doc?.title ?? segs[0]?.doc_title ?? '')}</Link>
              {facts && <span className="fn-facts">{facts}</span>}
              {doc?.restricted && (
                <span className="src-lock" title={t('article.panel.restricted.hint')}>
                  <Lock size={12} />
                </span>
              )}
            </p>
            <ol className="fn-list">
              {segs.map((s) => {
                const n = numberOf(s.id) ?? 0;
                return (
                  <li key={s.id} value={n}>
                    <button
                      type="button"
                      className="fn-n"
                      aria-label={t('article.footnotes.back', { n })}
                      title={t('article.footnotes.back', { n })}
                      onClick={() => onBack(s.id)}
                    >
                      {n}
                    </button>
                    <button type="button" className="fn-name" onClick={() => onOpen(s.id)}>
                      {passageName(t, s, unit, doc?.title ?? s.doc_title)}
                    </button>
                    {!s.current && <Badge tone="warn">{t('article.panel.before')}</Badge>}
                    <Link
                      className="fn-go"
                      to={`/d/${s.document_id}#${s.at ?? s.id}`}
                      aria-label={t('article.panel.open')}
                      title={t('article.panel.open')}
                    >
                      <External size={14} />
                    </Link>
                  </li>
                );
              })}
            </ol>
          </div>
        );
      })}
    </section>
  );
});

/* ───────── the facts of a source, beside its overview ───────── */

/**
 * The box of facts at the top of a source's overview page, as an encyclopedia sets one beside an
 * entry: what kind of document it is, who issued it, its number, when it was issued and took effect,
 * as of when the page is, and its file. The page carries all of it, so the box is whole at once;
 * the source's own answer (`view`), where it has come, is the fresher word.
 */
export function SourceInfobox({
  doc,
  view,
  asOf,
}: {
  doc: SourceDoc;
  view: DocumentView | undefined;
  asOf: string | null | undefined;
}) {
  const t = useT();
  const kind = kindName(t, view?.identity?.kinds.value?.[0] ?? doc.kind ?? view?.doc_type ?? doc.doc_type);
  const effective = view?.times?.effective ?? doc.effective ?? null;
  const file = view?.versions.find((v) => v.id === (doc.version_id ?? view.current_version_id));
  const pages = file?.page_count ?? doc.pages ?? null;
  const issued = doc.issued ? fmtDate(doc.issued) : '';
  const dates = [issued, effective && effective !== doc.issued ? fmtDate(effective) : ''].filter(Boolean);
  const format = formatName(t, file?.format ?? doc.format);
  return (
    <div className="infobox">
      <table>
        <caption>{shownDots(doc.title)}</caption>
        <tbody>
          {kind && <Fact label={t('article.box.kind')}>{kind}</Fact>}
          {doc.issuer && <Fact label={t('doc.fact.issuer')}>{doc.issuer}</Fact>}
          {doc.rule_no && <Fact label={t('article.box.number')}>{doc.rule_no}</Fact>}
          {dates.length > 0 && (
            <Fact label={t(dates.length > 1 ? 'article.box.dates' : 'date.issued')}>
              {dates.join(' / ')}
              {doc.revision_kind && <span className="infobox-quiet"> {doc.revision_kind}</span>}
            </Fact>
          )}
          {asOf && <Fact label={t('date.as_of')}>{fmtDate(asOf)}</Fact>}
          <Fact label={t('article.box.file')}>
            <Link to={`/d/${doc.id}`} className="infobox-file">
              {format && <span className="infobox-format">{format}</span>}
              {t('article.box.open')}
              {pages ? <span className="infobox-quiet">{t.n('article.box.pages', pages)}</span> : null}
              <External size={13} />
            </Link>
          </Fact>
        </tbody>
      </table>
    </div>
  );
}

/** A line of the box of facts: what it is, and its value. */
const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <tr>
    <th scope="row">{label}</th>
    <td>{children}</td>
  </tr>
);
