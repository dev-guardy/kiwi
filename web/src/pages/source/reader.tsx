/**
 * A source as a reader meets it: the file itself, opened at the place they came for.
 *
 * A reader comes to a source from a search result or from a page's citation, and wants to see what the
 * source says there, as it was printed. So the page is the file: drawn by the app's own viewer
 * (components/PdfViewer.tsx) for a PDF and for anything the server prints to PDF (Word, a deck, a workbook),
 * page by page as the server draws it for an HWP or HWPX file (components/HwpViewer.tsx), as a picture for a
 * picture, played over its transcript for a recording, and as its text laid out like a document for a file with no printed form here (plain text, a web
 * page), or whose pages could not be drawn. The passage asked for (`#seg_…`) is opened at and marked; the
 * words searched for (`?q=`) are marked wherever they stand. How the file was read (its extracted text with
 * its flags, its structure, its versions and relations, its processing) is the administrators': they keep
 * the sources and see the full page (Document.tsx).
 *
 * Above the file: what it is (who issued it, when, its format and size), the way to download it, the pages
 * written from it, each with what it is (a wiki page, a blog post, a research report), and the sources it cites
 * and is cited by. Under the passage it is opened at, what that passage cites and what cites it.
 */
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { articlePath } from '../../address';
import type { DocumentView, Version } from '../../api';
import { Download, External, Eye, KindIcon, Lock } from '../../components/icons';
import { termsOf } from '../../components/PageFrame';
import { PassageLinks } from '../../components/PlaceLinks';
import { momentOf, momentsIn, RecordingPlayer, usePlaying, withMoments } from '../../components/Recording';
import { Figure, opensWith, SegText } from '../../components/SegText';
import { KeepJoined } from '../../components/ui';
import { HwpViewer, PdfViewer } from '../../components/viewers';
import { useT } from '../../i18n';
import { usePresence } from '../../motion';
import { at } from '../../space';
import { fmtBytes, fmtDate, kindLabel } from '../../util';
import { FileGlyph } from '../drive/glyphs';
import { CitationLists, citationCount } from './citations';
import { fileKind } from './words';

export function ReaderSource({
  doc,
  shown,
  target,
}: {
  doc: DocumentView;
  shown: Version | undefined;
  target: string;
}) {
  const t = useT();
  const [params] = useSearchParams();
  const terms = useMemo(() => termsOf(params.get('q')), [params]);
  const asked = target.startsWith('seg_') ? doc.segments.find((s) => s.id === target) : undefined;
  const page = Math.max(0, Math.trunc(Number(params.get('page'))) || 0);
  const mark = asked
    ? { page: asked.page, end: asked.page_end, text: asked.text }
    : page
      ? { page, text: null }
      : undefined;
  const date = doc.times?.as_of ?? doc.times?.effective ?? doc.times?.issued ?? shown?.issued ?? null;
  const view = shown?.view ?? (shown?.format === 'pdf' ? 'pdf' : 'text');
  // Pages the server could not draw are shown as text, with the way back to them.
  const [asText, setAsText] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another version is drawn afresh
  useEffect(() => setAsText(false), [shown?.id]);
  const file = shown ? at(`/api/versions/${encodeURIComponent(shown.id)}/file`) : null;
  const download = shown && file && (
    <a className="btn small" href={file} download>
      <Download size={14} /> {t('reader.download', { format: fileKind(shown), size: fmtBytes(shown.bytes) })}
    </a>
  );

  return (
    <div className="page wide reader-src">
      <header className="reader-head">
        <div className="reader-kind">
          <FileGlyph format={shown?.format} size={22} />
          <span>{t('kind.source')}</span>
          {doc.issuer && <span>{doc.issuer}</span>}
          {date && <span>{fmtDate(date) || date}</span>}
          {doc.restricted && (
            <span className="chip">
              <Lock size={11} /> {t('doc.restricted')}
            </span>
          )}
          {doc.shown === false && (
            <span className="chip" title={t('doc.notShown.hint')}>
              <Eye closed size={12} /> {t('doc.notShown')}
            </span>
          )}
        </div>
        <h1>
          <KeepJoined text={doc.title} />
        </h1>
        <div className="reader-actions">
          {download}
          <UsedBy doc={doc} />
          {doc.citations && citationCount(doc.citations) > 0 && (
            <Under name={t('doc.cites.title')} wide>
              {(close) => <CitationLists of={doc.citations!} onOpen={close} />}
            </Under>
          )}
        </div>
      </header>
      {asked && (
        <div className="reader-found" role="status">
          {/* The page as the toolbar counts it, as citations give it; the number printed on it beside, where it differs. */}
          <span className="reader-found-where">
            {asked.page ? t('reader.foundAt', { page: String(asked.page) }) : t('reader.found')}
            {asked.page && asked.page_label && asked.page_label !== String(asked.page) && (
              <span className="reader-found-printed"> · {t('passage.printed', { label: asked.page_label })}</span>
            )}
          </span>
          <span className="reader-found-text">{excerpt(asked.text)}</span>
          {doc.citations?.linked.includes(asked.id) && <PassageLinks id={asked.id} own={doc.id} />}
        </div>
      )}
      {!shown ? (
        <p className="reader-note">{t('doc.original.none')}</p>
      ) : view === 'pdf' ? (
        <PdfViewer
          key={shown.id}
          src={at(`/api/versions/${encodeURIComponent(shown.id)}/view`)}
          title={doc.title}
          mark={mark}
          terms={terms}
          tools={
            <a
              className="pdf-btn"
              href={at(`/api/versions/${encodeURIComponent(shown.id)}/view`)}
              target="_blank"
              rel="noreferrer"
              title={t('reader.newTab')}
              aria-label={t('reader.newTab')}
            >
              <External size={14} />
            </a>
          }
        />
      ) : view === 'pages' && !asText ? (
        <HwpViewer
          key={shown.id}
          id={shown.id}
          title={doc.title}
          mark={mark}
          terms={terms}
          onUnavailable={() => setAsText(true)}
        />
      ) : view === 'image' ? (
        <figure className="reader-picture">
          <img src={at(`/api/versions/${encodeURIComponent(shown.id)}/view`)} alt={doc.title} />
        </figure>
      ) : (
        <TextReader
          doc={doc}
          target={asked?.id ?? null}
          terms={terms}
          format={fileKind(shown)}
          recording={
            view === 'recording'
              ? { src: at(`/api/versions/${encodeURIComponent(shown.id)}/view`), video: shown.format === 'video' }
              : undefined
          }
          note={
            asText ? (
              <>
                {t('reader.notDrawn')}{' '}
                <button type="button" className="reader-note-act" onClick={() => setAsText(false)}>
                  {t('reader.drawAgain')}
                </button>
              </>
            ) : undefined
          }
        />
      )}
    </div>
  );
}

/** A passage's opening, as said above the file: enough to recognise it. */
function excerpt(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > 140 ? `${one.slice(0, 140)}…` : one;
}

/** A button of the source's head and the list it opens under it, closed by a click elsewhere, Escape or going to one of them. */
function Under({ name, wide, children }: { name: string; wide?: boolean; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const shown = usePresence(open, 1);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <div className="reader-used" ref={box}>
      <button
        type="button"
        className="btn small"
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen((o) => !o)}
      >
        {name}
      </button>
      {shown.shown && (
        <div className={`reader-used-list${wide ? ' wide' : ''}`} data-leaving={shown.leaving || undefined}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

/** The pages written from this source, under a button that says how many: a wiki page, a blog post, a report. */
function UsedBy({ doc }: { doc: DocumentView }) {
  const t = useT();
  const pages = useMemo(() => {
    const out = new Map<string, { id: string; title: string; kind: string }>();
    for (const a of doc.articles) out.set(a.id, { id: a.id, title: a.short_title || a.title, kind: a.kind });
    for (const s of doc.segments) for (const a of s.articles) if (!out.has(a.id)) out.set(a.id, a);
    return [...out.values()];
  }, [doc]);
  if (pages.length === 0) return null;
  return (
    <Under name={t.n('reader.used', pages.length)}>
      {(close) => (
        <ul>
          {pages.map((p) => (
            <li key={p.id}>
              <Link to={articlePath(p.id, p.title)} onClick={close}>
                <KindIcon kind={p.kind} />
                <span className="reader-used-title">
                  <KeepJoined text={p.title} />
                </span>
                <span className="reader-used-kind">{kindLabel(t, p.kind)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Under>
  );
}

/**
 * A file with no printed form here (HWP, HWPX, text, a web page), as a document: its passages in order, headings as
 * headings, pictures as pictures, the passage asked for marked and brought into view.
 */
export function TextReader({
  doc,
  target,
  terms,
  format,
  note,
  recording,
}: {
  doc: DocumentView;
  target: string | null;
  terms: string[];
  format: string;
  /** What is said above the text in place of the usual note (why the file is shown as text). */
  note?: ReactNode;
  /** A recording, whose text is what is said in it: played above it, from the moment chosen in it. */
  recording?: { src: string; video: boolean };
}) {
  const t = useT();
  const at = useRef<HTMLDivElement>(null);
  const segs = useMemo(() => [...doc.segments].sort((a, b) => a.ordinal - b.ordinal), [doc.segments]);
  const moments = useMemo(() => (recording ? segs.flatMap((s) => momentsIn(s.text)) : []), [segs, recording]);
  const playing = usePlaying(moments);
  const { now, play } = playing;
  const words = useMemo(() => markerOf(terms), [terms]);
  const mark = useMemo(
    () => (recording ? withMoments({ now, play }, (moment) => t('recording.playFrom', { moment }), words) : words),
    [recording, now, play, words, t],
  );
  const cued = segs.find((s) => s.id === target);
  useEffect(() => {
    if (target) at.current?.scrollIntoView({ block: 'center' });
  }, [target]);
  // The headings a passage stands under, said where they change: the document's own outline, as it is read.
  let before: string[] = [];
  return (
    <article className="reader-text">
      {recording && (
        <RecordingPlayer
          src={recording.src}
          title={doc.title}
          video={recording.video}
          from={cued && momentOf(cued.text)}
          playing={playing}
        />
      )}
      <p className="reader-note">{note ?? t(recording ? 'recording.note' : 'reader.asText', { format })}</p>
      <div className="reader-text-body">
        {segs.map((s) => {
          const path = s.path ?? [];
          let same = 0;
          while (same < path.length && same < before.length && path[same] === before[same]) same++;
          const heads = path.slice(same).map((h, i) => ({ h, depth: same + i }));
          before = path;
          // The passage's own heading, the first line of its text, stands as one too. A name its first sentence goes on
          // from ("Article 3 (Hours) The reading room …") is read as part of it, where it stands.
          const over = heads.at(-1)?.h;
          const own =
            over && opensWith(s.text, over) ? over : !s.media && opensWith(s.text, s.label) ? s.label : undefined;
          if (own && own !== over) heads.push({ h: own, depth: path.length });
          return (
            <div key={s.id}>
              {heads.map(({ h, depth }) =>
                depth === 0 ? (
                  <h2 key={`${s.id}:${depth}`} className="reader-heading">
                    {h}
                  </h2>
                ) : (
                  <h3 key={`${s.id}:${depth}`} className="reader-subheading">
                    {h}
                  </h3>
                ),
              )}
              <div
                id={s.id}
                ref={s.id === target ? at : undefined}
                className="reader-passage"
                data-here={s.id === target ? '' : undefined}
              >
                {s.kind === 'figure' && s.media ? (
                  <Figure id={s.id} media={s.media} text={s.text} mark={mark} />
                ) : (
                  <SegText text={s.text} label={own} mark={mark} id={s.id} />
                )}
              </div>
            </div>
          );
        })}
      </div>
      {doc.row_runs_left ? <p className="reader-note">{t('doc.text.rowsLeft')}</p> : null}
    </article>
  );
}

/** The words searched for, marked in a line of text. */
function markerOf(terms: string[]): ((s: string) => ReactNode) | undefined {
  if (terms.length === 0) return undefined;
  const find = new RegExp(`(${terms.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return (s: string) =>
    s.split(find).map((part, i) =>
      i % 2 === 1 ? (
        // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one line, in order
        <mark key={i}>{part}</mark>
      ) : (
        part
      ),
    );
}
