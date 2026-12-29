import { useEffect, useRef } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import type { DocumentView } from '../api';
import { useSession } from '../app';
import { Book, Clock, Contents, Doc, Download, Eye, History, KindIcon, Link2, Lock } from '../components/icons';
import { KeepJoined } from '../components/ui';
import { type Key, Rich, useT } from '../i18n';
import { Sliding } from '../motion';
import { useArriving, useRead } from '../reads';
import { reportSeen } from '../seen';
import { fmtBytes, fmtDate, fmtNum } from '../util';
import { TitleNotes } from './source/actions';
import { useAsked } from './source/asked';
import { ReaderSource } from './source/reader';
import { OriginalView, ProcessingView, StructureView, TextView, UsedView, VersionsView } from './source/views';
import { fileKind, inFlight, isProblem, kindName, stateName, troubled, unitOf } from './source/words';
import '../sources.css';
import { at } from '../space';

/** The views of a source, in the order the page offers them, and the address word of each. */
type View = 'original' | 'text' | 'structure' | 'used' | 'versions' | 'processing';
/**
 * What a reader is shown of a source: the original file, its text (where a page's citation lands), and the pages
 * written from it. How it was read (its structure, its versions and relations, its processing) is the
 * administrators': they keep the sources (pages/drive).
 */
const READER_VIEWS: readonly View[] = ['original', 'text', 'used'];
const VIEWS: Array<[View, Key, typeof Doc]> = [
  ['original', 'doc.view.original', Doc],
  ['text', 'doc.view.text', Book],
  ['structure', 'doc.view.structure', Contents],
  ['used', 'doc.view.used', Link2],
  ['versions', 'doc.view.versions', History],
  ['processing', 'doc.view.processing', Clock],
];

/** The page of a source on its way: the header, the tabs and the first lines where they will be. */
function DocumentSkeleton() {
  const t = useT();
  return (
    <div className="page wide doc-page" role="progressbar" aria-busy="true" aria-label={t('common.loadingLabel')}>
      <div className="skeleton doc-skel-crumb" />
      <div className="skeleton doc-skel-title" />
      <div className="skeleton doc-skel-facts" />
      <div className="skeleton doc-skel-tabs" />
      {[100, 94, 97, 82, 90, 60].map((w, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed set of placeholder lines; they are never reordered and hold nothing
        <div key={i} className="skeleton doc-skel-line doc-skel-line" style={{ width: `${w}%` }} />
      ))}
    </div>
  );
}

/**
 * A source: what it is (its title, who issued it, its dates, who may read it), then its views,
 * each at an address of its own (?view=): the original, the text extracted from it with every
 * passage's flags, its structure and tables, the pages that use it, its versions and relations,
 * and how it was processed. What changes it (a title, a relation, reading again, removing) is
 * offered where it belongs, with what it will do said first.
 */
export function DocumentPage() {
  const t = useT();
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const version = params.get('version');
  const location = useLocation();
  const { user } = useSession();
  const admin = !!user?.is_admin;
  const {
    data: arrived,
    error,
    reload,
  } = useRead<DocumentView>(`/api/documents/${id}${version ? `?version=${version}` : ''}`);
  // The passage the address names, brought along when the source came without it (source/asked.ts).
  const { doc, target } = useAsked(useArriving(arrived), decodeURIComponent(location.hash.slice(1)));
  const views = admin ? VIEWS : VIEWS.filter(([v]) => READER_VIEWS.includes(v));
  // A reader opens a source on its original; an administrator, on the text read out of it.
  const home: View = admin ? 'text' : 'original';
  // A link to a passage (#seg_…, as an article's citation gives) opens the text whatever view the address names.
  const asked = views.find(([v]) => v === params.get('view'))?.[0];
  const view: View = target.startsWith('seg_') ? 'text' : (asked ?? home);
  const title = doc?.title;
  useEffect(() => {
    if (title) document.title = `${t('doc.tabTitle', { title })} · KiWi`;
  }, [title, t]);

  // A source opened is a source read, whichever version is on screen: once per visit to it, not once per version looked at.
  const readId = doc?.id ?? null;
  useEffect(() => (readId ? reportSeen('document', readId) : undefined), [readId]);

  // Bring the passage asked for into view once the text is on the page.
  const loaded = doc?.shown_version_id;
  useEffect(() => {
    if (!loaded || !target || view !== 'text') return;
    const frame = requestAnimationFrame(() => document.getElementById(target)?.scrollIntoView({ block: 'start' }));
    return () => cancelAnimationFrame(frame);
  }, [loaded, target, view]);

  // On a narrow screen the tabs scroll sideways: the one open is brought into the strip, never left cut off at its edge.
  const tabs = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: view and loaded are the triggers: the tabs appear with the source, and the one open changes with the view
  useEffect(() => {
    const box = tabs.current;
    if (!box) return;
    const show = () => {
      const on = box.querySelector<HTMLElement>('[aria-current="page"]');
      if (!on || box.scrollWidth <= box.clientWidth) return;
      if (on.offsetLeft < box.scrollLeft || on.offsetLeft + on.offsetWidth > box.scrollLeft + box.clientWidth)
        box.scrollTo({ left: on.offsetLeft - (box.clientWidth - on.offsetWidth) / 2 });
    };
    show();
    // The labels widen when the web font arrives, and the strip narrows when the window does.
    let live = true;
    void document.fonts?.ready.then(() => live && show());
    const watch = new ResizeObserver(show);
    watch.observe(box);
    return () => {
      live = false;
      watch.disconnect();
    };
  }, [view, loaded]);

  if (error && !doc)
    return error.status === 404 || error.status === 403 ? (
      <div className="page page-narrow center-note">
        <h1>{t('doc.missing.title')}</h1>
        <p>{t('doc.missing.body')}</p>
      </div>
    ) : (
      <div className="page page-narrow center-note" role="alert">
        <h1>{t('doc.failed.title')}</h1>
        <p>{error.status ? error.message : t('doc.failed.body')}</p>
        <button type="button" className="btn" onClick={() => void reload()}>
          {t('common.retry')}
        </button>
      </div>
    );
  if (!doc) return <DocumentSkeleton />;
  const shown = doc.versions.find((v) => v.id === doc.shown_version_id);
  // A reader is shown the file itself, at the place they came for (source/reader.tsx).
  if (!admin) return <ReaderSource doc={doc} shown={shown} target={target} />;
  const isCurrent = doc.shown_version_id === doc.current_version_id;
  const unit = unitOf(shown);
  const overview = doc.articles.find((a) => a.kind === 'doc');
  const identity = doc.identity;
  const times = doc.times;
  const kind = kindName(t, identity?.kinds.value?.[0] ?? doc.doc_type);
  const printed = identity?.title.printed && identity.title.printed !== doc.title ? identity.title.printed : null;
  const filename = identity?.filename ?? shown?.intake?.filename ?? shown?.filename;
  const readers = doc.readers ? (doc.readers.everyone ? t('doc.fact.everyone') : doc.readers.name) : null;
  // The dates the source gives, each by its own name; a date a person set stands in place of the one read.
  const dates: Array<[Key, string | null | undefined]> = [
    ['date.as_of', times?.as_of],
    ['date.effective', times?.effective],
    ['date.issued', times?.issued ?? shown?.issued],
  ];
  const flagged = doc.segments.filter((s) => s.quality?.some(isProblem)).length;
  const uncertain = (doc.relations ?? []).filter((r) => r.status === 'uncertain').length;
  const citing = doc.usage?.pages ?? new Set(doc.segments.flatMap((s) => s.articles.map((a) => a.id))).size;
  const to = (v: View) => {
    const p = new URLSearchParams();
    if (version) p.set('version', version);
    if (v !== home) p.set('view', v);
    return { search: p.size ? `?${p}` : '', hash: '' };
  };

  return (
    <div className="page wide doc-page">
      <header className="doc-head">
        <div className="crumb">
          {admin ? (
            <Link to="/docs">
              <KindIcon kind="source" /> {t('doc.crumb')}
            </Link>
          ) : (
            <span>
              <KindIcon kind="source" /> {t('doc.crumb')}
            </span>
          )}
          {/* Where it lies in the drive: its collection, then the folders down to it (pages/drive), for those who keep it. */}
          {admin && doc.collection_id && (
            <span className="doc-where">
              <span aria-hidden>›</span>
              <Link to={`/docs?collection=${encodeURIComponent(doc.collection_id)}`}>{doc.collection}</Link>
              {(doc.folder_path ?? []).map((f) => (
                <span key={f.id}>
                  <span aria-hidden>›</span>
                  <Link
                    to={`/docs?collection=${encodeURIComponent(doc.collection_id!)}&folder=${encodeURIComponent(f.id)}`}
                  >
                    {f.name}
                  </Link>
                </span>
              ))}
            </span>
          )}
          {kind && <span className="doc-kind">{kind}</span>}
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
        <TitleNotes key={`${doc.id}:${doc.title}`} doc={doc} admin={admin} />
        <dl className="doc-facts">
          {doc.issuer && (
            <div>
              <dt>{t('doc.fact.issuer')}</dt>
              <dd>{doc.issuer}</dd>
            </div>
          )}
          {dates.map(([label, value]) =>
            value ? (
              <div key={label}>
                <dt>{t(label)}</dt>
                <dd>{fmtDate(value) || value}</dd>
              </div>
            ) : null,
          )}
          <div>
            <dt>{t('doc.fact.collection')}</dt>
            <dd>
              {admin && doc.collection_id ? (
                <Link to={`/docs?collection=${encodeURIComponent(doc.collection_id)}`}>{doc.collection}</Link>
              ) : (
                doc.collection
              )}
            </dd>
          </div>
          {readers && (
            <div>
              <dt>{t('doc.fact.readers')}</dt>
              <dd>{readers}</dd>
            </div>
          )}
          {printed && (
            <div className="wide">
              <dt>{t('doc.fact.printed')}</dt>
              <dd>{printed}</dd>
            </div>
          )}
          {filename && (
            <div className="wide">
              <dt>{t('doc.fact.filename')}</dt>
              <dd className="doc-break">{filename}</dd>
            </div>
          )}
        </dl>
        <div className="doc-actions">
          {shown && (
            <a className="btn small" href={at(`/api/versions/${shown.id}/file`)} target="_blank" rel="noreferrer">
              <Download size={13} /> {t('doc.original', { format: fileKind(shown), size: fmtBytes(shown.bytes) })}
            </a>
          )}
          {isCurrent && overview && (
            <Link className="btn small primary" to={`/a/${overview.id}`}>
              {t('doc.overview')}
            </Link>
          )}
        </div>
        {!isCurrent && (
          <div className="banner">
            <span>
              <Rich text={t('doc.notCurrent')} parts={{ a: (s) => <Link to={`/d/${doc.id}`}>{s}</Link> }} />
            </span>
          </div>
        )}
      </header>
      <Sliding boxRef={tabs} className="tabs doc-tabs" role="navigation" aria-label={t('doc.views')}>
        {views.map(([v, label, Icon]) => (
          <Link
            key={v}
            to={to(v)}
            replace
            className={v === view ? 'active' : undefined}
            aria-current={v === view ? 'page' : undefined}
          >
            <Icon size={16} />
            {t(label)}
            {v === 'text' && flagged > 0 && (
              <span className="doc-tab-n warn" title={t.n('doc.view.flagged', flagged)}>
                <span aria-hidden>{fmtNum(flagged)}</span>
                <span className="sr-only">{t.n('doc.view.flagged', flagged)}</span>
              </span>
            )}
            {v === 'used' && citing > 0 && <span className="doc-tab-n">{fmtNum(citing)}</span>}
            {v === 'versions' && uncertain > 0 && (
              <span className="doc-tab-n warn" title={t.n('doc.view.uncertain', uncertain)}>
                <span aria-hidden>{fmtNum(uncertain)}</span>
                <span className="sr-only">{t.n('doc.view.uncertain', uncertain)}</span>
              </span>
            )}
            {v === 'processing' && shown?.state && (troubled(shown.state) || inFlight(shown.state)) && (
              <span
                className={`doc-tab-dot${inFlight(shown.state) ? ' busy' : ''}`}
                role="img"
                aria-label={stateName(t, shown.state)}
                title={stateName(t, shown.state)}
              />
            )}
          </Link>
        ))}
      </Sliding>
      <div key={view} className={`doc-body doc-body-${view}`}>
        {view === 'original' && <OriginalView doc={doc} shown={shown} />}
        {view === 'text' && <TextView doc={doc} shown={shown} unit={unit} target={target} isCurrent={isCurrent} />}
        {view === 'structure' && <StructureView doc={doc} unit={unit} />}
        {view === 'used' && <UsedView doc={doc} isCurrent={isCurrent} />}
        {view === 'versions' && <VersionsView doc={doc} admin={admin} />}
        {view === 'processing' && <ProcessingView doc={doc} shown={shown} admin={admin} />}
      </div>
    </div>
  );
}
