/**
 * The views of a source (/d/:id?view=…): the original, the text extracted from it, its
 * structure and tables, the pages that use it, its versions and relations, and how it was
 * processed. Each is drawn from the one read of the source the page already holds.
 */
import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import type { DocumentView, PassageFlag, Version } from '../../api';
import { Contents, Download, External, Link2 } from '../../components/icons';
import { PassageLinks } from '../../components/PlaceLinks';
import { Figure, SegText } from '../../components/SegText';
import { Sheet } from '../../components/Sheet';
import { Badge, Empty, KeepJoined, SectionLabel, Time } from '../../components/ui';
import { HwpViewer, PdfViewer } from '../../components/viewers';
import { type Key, Rich, useT } from '../../i18n';
import { withinRule } from '../../item-names';
import { at } from '../../space';
import { fmtBytes, fmtDate, fmtNum } from '../../util';
import { useMedia, useReaderMode } from '../reading';
import { RelationDecide, RemoveSource, Reread } from './actions';
import { CitationLists, citationCount } from './citations';
import { TextReader } from './reader';
import {
  extractionSentence,
  FLAGS,
  fileKind,
  flagName,
  flagWhy,
  groupOf,
  headingOf,
  headingText,
  isProblem,
  lossName,
  NOT_LOSSES,
  placeOf,
  placesList,
  relationKey,
  ruleName,
  STATE_TONE,
  stateName,
  tablesIn,
  type Unit,
} from './words';

type Seg = DocumentView['segments'][number];
const problems = (s: Seg) => (s.quality ?? []).filter(isProblem);

/** Where the passages are read: this address with only the view changed (the version stays). */
function useViewLink() {
  const [params] = useSearchParams();
  return (view: string, extra: Record<string, string> = {}, hash = '') => {
    const p = new URLSearchParams();
    const version = params.get('version');
    if (version) p.set('version', version);
    if (view !== 'text') p.set('view', view);
    for (const [k, v] of Object.entries(extra)) p.set(k, v);
    return `?${p}${hash ? `#${hash}` : ''}`;
  };
}

// ───────── the original ─────────

export function OriginalView({ doc, shown }: { doc: DocumentView; shown: Version | undefined }) {
  const t = useT();
  const [params] = useSearchParams();
  // Pages the server could not draw are shown as text.
  const [undrawn, setUndrawn] = useState<string | null>(null);
  if (!shown) return <Empty title={t('doc.original.none')} />;
  const page = Math.max(0, Math.trunc(Number(params.get('page'))) || 0);
  const file = at(`/api/versions/${shown.id}/file`);
  const view = at(`/api/versions/${shown.id}/view`);
  const download = (
    <a className="btn small" href={file} target="_blank" rel="noreferrer">
      <Download size={13} /> {t('doc.original', { format: fileKind(shown), size: fmtBytes(shown.bytes) })}
    </a>
  );
  // As printed (a PDF, or what the server prints of a Word file, a deck, a workbook), in the app's own viewer.
  if ((shown.view ?? (shown.format === 'pdf' ? 'pdf' : 'text')) === 'pdf')
    return (
      <div className="doc-original">
        <PdfViewer
          key={`${shown.id}:${page}`}
          src={view}
          title={shown.filename}
          mark={page ? { page } : undefined}
          tools={
            <a
              className="pdf-btn"
              href={view}
              target="_blank"
              rel="noreferrer"
              title={t('doc.original.newTab')}
              aria-label={t('doc.original.newTab')}
            >
              <External size={14} />
            </a>
          }
        />
      </div>
    );
  // An HWP or HWPX file, page by page as the server draws it.
  if (shown.view === 'pages' && undrawn !== shown.id)
    return (
      <div className="doc-original">
        <HwpViewer
          key={`${shown.id}:${page}`}
          id={shown.id}
          title={shown.filename}
          mark={page ? { page } : undefined}
          onUnavailable={() => setUndrawn(shown.id)}
        />
      </div>
    );
  if (shown.view === 'recording')
    return (
      <TextReader
        doc={doc}
        target={null}
        terms={[]}
        format={fileKind(shown)}
        recording={{ src: view, video: shown.format === 'video' }}
      />
    );
  if (shown.view === 'image')
    return (
      <div className="doc-original">
        <img className="doc-picture" src={view} alt={shown.filename} />
      </div>
    );
  // A file with no printed form (Markdown, a table of values, a letter) is read as its text, as its readers do.
  if (doc.segments.length > 0)
    return (
      <TextReader
        doc={doc}
        target={null}
        terms={[]}
        format={fileKind(shown)}
        note={shown.view === 'pages' ? t('reader.notDrawn') : undefined}
      />
    );
  return <Empty title={t('doc.original.cannot', { format: fileKind(shown) })} action={download} />;
}

// ───────── the extracted text ─────────

interface Group {
  key: string;
  place: string;
  page: number | null;
  items: Seg[];
}

/** Where the contents stand beside the text: the stylesheet's `.doc-text[data-rail]` (sources.css). */
const RAIL = '(min-width: 981px)';

interface Entry {
  id: string;
  label: string;
  sub?: boolean;
  from?: number;
  to?: number;
}

const CHANGE: Record<string, [Key, 'warn' | 'ok']> = {
  modified: ['doc.text.modified', 'warn'],
  added: ['doc.text.added', 'ok'],
};

export function TextView({
  doc,
  shown,
  unit,
  target,
  isCurrent,
}: {
  doc: DocumentView;
  shown: Version | undefined;
  unit: Unit;
  target: string;
  isCurrent: boolean;
}) {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const link = useViewLink();
  const only = params.get('flagged') === '1';
  const segs = doc.segments;
  const flagged = useMemo(() => segs.filter((s) => problems(s).length > 0), [segs]);
  const byFlag = useMemo(() => {
    const n = new Map<PassageFlag, number>();
    for (const s of segs) for (const f of s.quality ?? []) n.set(f, (n.get(f) ?? 0) + 1);
    return FLAGS.filter((f) => n.has(f)).map((f) => [f, n.get(f)!] as const);
  }, [segs]);
  const listed = only ? flagged : segs;
  const linked = useMemo(() => new Set(doc.citations?.linked), [doc.citations]);
  const groups = useMemo(() => {
    const out: Group[] = [];
    for (const s of listed) {
      const place = unit ? groupOf(t, unit, s) : '';
      const last = out[out.length - 1];
      if (last && last.place === place) last.items.push(s);
      else out.push({ key: s.id, place, page: s.page, items: [s] });
    }
    return out;
  }, [listed, unit, t]);
  // The contents. Pages and slides list the headings as a book does, each with the pages it runs over: a heading
  // is listed where it starts, not again on each page it runs on, and a picture's name is no heading. Sheets, and
  // a text without headings, list each place with the headings under it.
  const contents = useMemo(() => {
    const out: Entry[] = [];
    if (unit === 'page' || unit === 'slide') {
      let cur: Entry | undefined;
      for (const s of listed) {
        const h = s.media ? '' : headingOf(s);
        if (h && h !== cur?.label) {
          cur = { id: s.id, label: h, from: s.page ?? undefined, to: s.page_end ?? s.page ?? undefined };
          out.push(cur);
        } else if (cur && s.page) cur.to = Math.max(cur.to ?? s.page, s.page_end ?? s.page);
      }
      if (out.length > 1) return out;
      out.length = 0;
    }
    let last: string | undefined;
    for (const g of groups) {
      if (g.place) out.push({ id: `at-${g.key}`, label: g.place });
      for (const s of g.items) {
        const h = s.media ? undefined : headingOf(s);
        if (h && h !== last) out.push({ id: s.id, label: h, sub: !!g.place });
        if (h) last = h;
      }
    }
    return out;
  }, [groups, listed, unit]);
  const pdf = shown?.format.toLowerCase() === 'pdf';
  // Narrower than the stylesheet's rail, the contents open over the text from a button at the foot, as a page's do.
  const railed = useMedia(RAIL);
  const small = useReaderMode() === 'small';
  const [sheet, setSheet] = useState(false);
  const goingTo = useRef<string | null>(null);
  const navigate = useNavigate();
  const location = useLocation();
  const list = (inSheet: boolean) => (
    <ol>
      {contents.map((c) => (
        <li key={c.id} className={c.sub ? 'doc-sub' : undefined}>
          <a
            href={`#${c.id}`}
            aria-current={target === c.id ? 'location' : undefined}
            onClick={
              inSheet
                ? (e) => {
                    e.preventDefault();
                    goingTo.current = c.id;
                    setSheet(false);
                  }
                : undefined
            }
          >
            <span className="doc-contents-label">{c.label}</span>
            {c.from && (
              <span className="doc-contents-at">
                <span aria-hidden>{c.to && c.to > c.from ? `${c.from}–${c.to}` : c.from}</span>
                <span className="sr-only">
                  {placeOf(t, unit, { page: c.from, page_end: c.to ?? null, page_label: null, path: [] })}
                </span>
              </span>
            )}
          </a>
        </li>
      ))}
    </ol>
  );
  const toggle = () => {
    const p = new URLSearchParams(params);
    if (only) p.delete('flagged');
    else p.set('flagged', '1');
    setParams(p, { replace: true });
  };

  if (segs.length === 0)
    return (
      <Empty
        title={t('doc.text.empty')}
        action={
          <Link className="btn small" to={link('processing')}>
            {t('doc.view.processing')}
          </Link>
        }
      >
        {t('doc.text.emptyWhy')}
      </Empty>
    );
  return (
    <div className="doc-text" data-rail={contents.length > 1 || undefined}>
      {contents.length > 1 && (
        <nav className="doc-contents" aria-label={t('doc.text.contents')}>
          <SectionLabel as="h2">{t('doc.text.contents')}</SectionLabel>
          {list(false)}
        </nav>
      )}
      <div className="doc-passages">
        <div className="doc-tools">
          <p className="doc-count">
            {t.n('doc.text.passages', segs.length)}
            {flagged.length > 0 && ` · ${t.n('doc.view.flagged', flagged.length)}`}
          </p>
          {flagged.length > 0 && (
            <button type="button" className="doc-toggle" aria-pressed={only} onClick={toggle}>
              <span className="doc-toggle-box" aria-hidden />
              {t('doc.text.onlyFlagged')}
            </button>
          )}
        </div>
        {byFlag.length > 0 && (
          <ul className="doc-legend">
            {byFlag.map(([f, n]) => (
              <li key={f}>
                <Badge tone={isProblem(f) ? 'warn' : ''}>{flagName(t, f)}</Badge>
                <span className="doc-legend-n">{fmtNum(n)}</span>
                <span className="doc-legend-why">{flagWhy(t, f)}</span>
              </li>
            ))}
          </ul>
        )}
        {contents.length <= 1 && !unit && <p className="doc-note">{t('doc.text.noHeadings')}</p>}
        {only && flagged.length === 0 ? (
          <Empty
            title={t('doc.text.noFlagged')}
            action={
              <button type="button" className="btn small" onClick={toggle}>
                {t('doc.text.showAll')}
              </button>
            }
          />
        ) : (
          groups.map((g) => (
            <section key={g.key} className="doc-group">
              {g.place && (
                <h2 className="doc-place" id={`at-${g.key}`}>
                  <span>{g.place}</span>
                  {pdf && unit === 'page' && g.page && (
                    <Link className="doc-place-open" to={link('original', { page: String(g.page) })}>
                      {t('doc.text.openOriginal')}
                    </Link>
                  )}
                </h2>
              )}
              {g.items.map((s) => (
                <Passage
                  key={`${s.id}:${s.ordinal}`}
                  s={s}
                  doc={doc.id}
                  linked={linked.has(s.id)}
                  unit={unit}
                  target={target}
                  versions={doc.versions.length}
                  isCurrent={isCurrent}
                />
              ))}
            </section>
          ))
        )}
        {!only && doc.row_runs_left ? <p className="doc-note">{t('doc.text.rowsLeft')}</p> : null}
      </div>
      {!railed && contents.length > 1 && (
        <>
          <div className="reader-dock">
            <button
              type="button"
              className="dock-btn"
              aria-haspopup="dialog"
              aria-expanded={sheet}
              onClick={() => setSheet(true)}
            >
              <Contents size={16} />
              <span>{t('doc.text.contents')}</span>
            </button>
          </div>
          <Sheet
            open={sheet}
            onClose={() => setSheet(false)}
            onClosed={() => {
              const id = goingTo.current;
              goingTo.current = null;
              if (id) navigate(`${location.pathname}${location.search}#${id}`);
            }}
            side={small ? 'bottom' : 'left'}
            modal
            label={t('doc.text.contents')}
            className="sheet-contents"
            initialFocus={() =>
              document.querySelector<HTMLElement>('.sheet-contents [aria-current]') ??
              document.querySelector<HTMLElement>('.sheet-contents .sheet-body a')
            }
          >
            <div className="doc-contents">{list(true)}</div>
          </Sheet>
        </>
      )}
    </div>
  );
}

function Passage({
  s,
  doc,
  linked,
  unit,
  target,
  versions,
  isCurrent,
}: {
  s: Seg;
  /** The source it is of. */
  doc: string;
  /** Whether it cites a place, or is cited: shown at once where the page is opened at it, elsewhere when asked for. */
  linked: boolean;
  unit: Unit;
  target: string;
  versions: number;
  isCurrent: boolean;
}) {
  const t = useT();
  const [links, setLinks] = useState(false);
  useEffect(() => {
    if (target === s.id) setLinks(true);
  }, [target, s.id]);
  const heading = headingOf(s);
  const flags = FLAGS.filter((f) => s.quality?.includes(f));
  const bad = flags.filter(isProblem);
  const tag = versions > 1 && (isCurrent || s.change !== 'same') ? CHANGE[s.change] : undefined;
  // A passage that runs over several pages says so; the group it is in names only where it starts.
  const span = s.page_end && s.page && s.page_end > s.page ? placeOf(t, unit, s) : '';
  return (
    <section id={s.id} className={`psg${target === s.id ? ' target' : ''}${bad.length ? ' flagged' : ''}`}>
      <div className="psg-head">
        {heading && <h3>{heading}</h3>}
        {s.media && <Badge>{t('doc.text.figure')}</Badge>}
        {span && <span className="psg-span">{span}</span>}
        {flags.map((f) => (
          <Badge key={f} tone={isProblem(f) ? 'warn' : ''} title={flagWhy(t, f)}>
            {flagName(t, f)}
          </Badge>
        ))}
        {tag && <Badge tone={tag[1]}>{t(tag[0])}</Badge>}
        <a className="anchor" href={`#${s.id}`} aria-label={t('doc.text.anchor')}>
          <Link2 size={13} />
        </a>
      </div>
      {bad.length > 0 && (
        <ul className="psg-why">
          {bad.map((f) => (
            <li key={f}>{flagWhy(t, f)}</li>
          ))}
        </ul>
      )}
      {s.media ? (
        <Figure id={s.id} media={s.media} text={s.text} />
      ) : (
        <SegText text={s.text} label={heading ? s.label : undefined} id={s.id} />
      )}
      {linked &&
        (links ? (
          <PassageLinks id={s.id} own={doc} />
        ) : (
          <button type="button" className="psg-links" onClick={() => setLinks(true)}>
            {t('doc.cites.title')}
          </button>
        ))}
      {s.articles.length > 0 && (
        <div className="seg-used">
          {t('doc.text.citedBy')}
          {s.articles.map((a) => (
            <Link key={a.id} className="chip" to={`/a/${a.id}`}>
              <KeepJoined text={a.title} />
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}

// ───────── structure and tables ─────────

export function StructureView({ doc, unit }: { doc: DocumentView; unit: Unit }) {
  const t = useT();
  const link = useViewLink();
  const outline = useMemo(() => {
    const out: Array<{ id: string; label: string; level: number }> = [];
    let path: string[] = [];
    for (const s of doc.segments) {
      // A made-up name or a table's row in the path is no heading, and no level either.
      const names = s.path.map(headingText);
      s.path.forEach((p, i) => {
        if (path[i] !== p && names[i])
          out.push({ id: s.id, label: names[i]!, level: names.slice(0, i).filter(Boolean).length });
      });
      path = s.path;
      const own = headingOf(s);
      // Under the heading of its rule, an article goes by its own name.
      const h = names[0] && own.startsWith(`${names[0]} `) ? withinRule(own) : own;
      const real = names.filter(Boolean);
      if (h && h !== real[real.length - 1] && !s.media) out.push({ id: s.id, label: h, level: real.length });
    }
    return out.filter((o, i) => i === 0 || o.label !== out[i - 1]!.label);
  }, [doc.segments]);
  const tables = useMemo(
    () => doc.segments.flatMap((s) => tablesIn(s.text).map((block, i) => ({ s, block, key: `${s.id}:${i}` }))),
    [doc.segments],
  );
  const flattened = doc.segments.filter((s) => s.quality?.includes('table_flattened'));
  return (
    <div className="doc-structure">
      <section>
        <SectionLabel>{t('doc.structure.outline')}</SectionLabel>
        {outline.length ? (
          <ol className="doc-outline">
            {outline.map((o, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: one passage can stand twice in a version (passages are shared by their text), so the place tells two headings apart; the outline is fixed for the version shown
              <li key={`${o.id}:${i}`} style={{ '--level': Math.min(o.level, 4) } as CSSProperties}>
                <Link to={link('text', {}, o.id)}>{o.label}</Link>
              </li>
            ))}
          </ol>
        ) : (
          <p className="doc-note">
            {t('doc.structure.noOutline')} {unit && t(`doc.structure.byUnit.${unit}` as Key)}
          </p>
        )}
      </section>
      <section>
        <SectionLabel>
          {tables.length ? t.n('doc.structure.tables', tables.length) : t('doc.structure.noTables')}
        </SectionLabel>
        {tables.map(({ s, block, key }, i) => (
          <figure key={key} className="doc-table">
            <figcaption>
              <b>{t('doc.structure.table', { n: i + 1 })}</b>
              <span className="meta">{[placeOf(t, unit, s), headingOf(s)].filter(Boolean).join(' · ')}</span>
              {/* A table read from a passage the reading doubts is shown as read, and says so as the text view does. */}
              {problems(s).map((f) => (
                <Badge key={f} tone="warn" title={flagWhy(t, f)}>
                  {flagName(t, f)}
                </Badge>
              ))}
              <Link to={link('text', {}, s.id)}>{t('doc.structure.inText')}</Link>
            </figcaption>
            {problems(s).length > 0 && (
              <p className="doc-table-why">
                {problems(s)
                  .map((f) => flagWhy(t, f))
                  .join(' ')}
              </p>
            )}
            <SegText text={block} id={s.id} />
          </figure>
        ))}
      </section>
      {flattened.length > 0 && (
        <section>
          <SectionLabel>{t.n('doc.structure.flattened', flattened.length)}</SectionLabel>
          <p className="doc-note">{flagWhy(t, 'table_flattened')}</p>
          <ul className="doc-links">
            {flattened.map((s) => (
              <li key={s.id}>
                <Link to={link('text', {}, s.id)}>
                  {placeOf(t, unit, s) || headingOf(s) || t('doc.loc.passage', { n: s.ordinal + 1 })}
                </Link>
                {headingOf(s) && placeOf(t, unit, s) && <span className="meta">{headingOf(s)}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

// ───────── the pages that use it ─────────

const PAGE_KIND: Record<string, Key> = {
  doc: 'doc.used.kind.doc',
  section: 'doc.used.kind.section',
  changes: 'doc.used.kind.changes',
  concept: 'doc.used.kind.concept',
  synthesis: 'doc.used.kind.synthesis',
};
/**
 * Uses by kind, in the two groups the administrator's usage report has (admin/Usage.tsx, spec §18):
 * through the pages written from the source, and of the source itself. Each is its own figure;
 * they are never added into one.
 */
type UseKey = 'via_views' | 'via_answers' | 'via_agent' | 'views' | 'downloads' | 'answers' | 'agent';
const USES: Array<[group: Key, uses: Array<[key: UseKey, label: Key, hint: Key]>]> = [
  [
    'doc.uses.group.pages',
    [
      ['via_views', 'doc.uses.via_views', 'doc.uses.via_views.hint'],
      ['via_answers', 'doc.uses.via_answers', 'doc.uses.via_answers.hint'],
      ['via_agent', 'doc.uses.via_agent', 'doc.uses.via_agent.hint'],
    ],
  ],
  [
    'doc.uses.group.source',
    [
      ['views', 'doc.uses.views', 'doc.uses.views.hint'],
      ['downloads', 'doc.uses.downloads', 'doc.uses.downloads.hint'],
      ['answers', 'doc.uses.answers', 'doc.uses.answers.hint'],
      ['agent', 'doc.uses.agent', 'doc.uses.agent.hint'],
    ],
  ],
];

export function UsedView({ doc, isCurrent }: { doc: DocumentView; isCurrent: boolean }) {
  const t = useT();
  const pages = useMemo(() => {
    const out = new Map<string, { id: string; title: string; kind: string; written: boolean; passages: Set<string> }>();
    for (const a of doc.articles)
      out.set(a.id, { id: a.id, title: a.short_title || a.title, kind: a.kind, written: true, passages: new Set() });
    for (const s of doc.segments)
      for (const a of s.articles) {
        const p = out.get(a.id) ?? {
          id: a.id,
          title: a.title,
          kind: a.kind,
          written: false,
          passages: new Set<string>(),
        };
        p.passages.add(s.id);
        out.set(a.id, p);
      }
    const order = (k: string) => ['doc', 'section', 'changes'].indexOf(k) + 1 || 9;
    return [...out.values()].sort(
      (a, b) =>
        Number(b.written) - Number(a.written) || order(a.kind) - order(b.kind) || b.passages.size - a.passages.size,
    );
  }, [doc]);
  const usage = doc.usage;
  return (
    <div className="doc-used">
      {usage && usage.pages > 0 && (
        <p className="doc-summary">
          <Rich
            text={t('doc.used.summary')}
            vars={{ pages: t.n('doc.used.pages', usage.pages), places: t.n('doc.used.places', usage.citations) }}
            parts={{ b: (s) => <b>{s}</b> }}
          />
        </p>
      )}
      {!isCurrent && <p className="doc-note">{t('doc.used.notCurrent')}</p>}
      {pages.length === 0 ? (
        <Empty title={t('doc.used.none')} />
      ) : (
        <ul className="list doc-pages">
          {pages.map((p) => (
            <li key={p.id} className="row">
              <span className="main">
                <Link to={`/a/${p.id}`}>
                  <KeepJoined text={p.title} />
                </Link>
                <span className="meta">
                  {PAGE_KIND[p.kind] ? t(PAGE_KIND[p.kind]!) : ''}
                  {p.passages.size > 0 && ` · ${t.n('doc.used.passages', p.passages.size)}`}
                </span>
              </span>
              {p.written && <Badge tone="accent">{t('doc.used.written')}</Badge>}
            </li>
          ))}
        </ul>
      )}
      {usage && (
        <details className="doc-usage-30">
          <summary>{t('doc.usage.title')}</summary>
          {usage.total === 0 ? (
            <p className="doc-note">{t('doc.usage.idle')}</p>
          ) : (
            USES.map(([group, uses]) => (
              <div key={group}>
                <p className="doc-note">{t(group)}</p>
                <dl>
                  {uses.map(([key, label, hint]) => (
                    <div key={key} className={usage[key] ? '' : 'zero'}>
                      <dt title={t(hint)}>{t(label)}</dt>
                      <dd>{t.n('doc.uses.times', usage[key] ?? 0)}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))
          )}
          {usage.last_used && <p className="doc-note">{t('doc.usage.lastUsed', { date: fmtDate(usage.last_used) })}</p>}
        </details>
      )}
    </div>
  );
}

// ───────── versions and relations ─────────

export function VersionsView({ doc, admin }: { doc: DocumentView; admin: boolean }) {
  const t = useT();
  const times = doc.times;
  const identity = doc.identity;
  const editions = new Map((times?.editions ?? []).map((e) => [e.version_id, e]));
  // A web edition whose content came back to what an earlier one said (A → B → A): which one, when it is still listed.
  const returnedTo = (id: string) => {
    const seq = doc.versions.find((x) => x.id === id)?.version_seq;
    return seq ? t('doc.versions.returned', { n: seq }) : t('doc.versions.returnedEarlier');
  };
  const versions = doc.versions.filter((v) => v.version_seq !== null || v.status === 'alternate');
  const person = (f: 'issued' | 'effective' | 'as_of') => (identity?.[f].by === 'person' ? identity[f] : null);
  const dates: Array<[Key, string | null | undefined, 'date' | 'datetime', string?]> = [
    ['date.issued', times?.issued, 'date', person('issued') ? t('doc.relations.by.person') : undefined],
    ['date.effective', times?.effective, 'date', person('effective') ? t('doc.relations.by.person') : undefined],
    ['date.as_of', times?.as_of, 'date', person('as_of') ? t('doc.relations.by.person') : undefined],
    ['date.collected', times?.collected_at, 'date'],
    ['date.sourceChanged', times?.source_changed_at, 'date'],
    ['date.pageUpdated', times?.page_updated_at, 'date'],
  ];
  const relations = doc.relations ?? [];
  const statusTone = { confirmed: 'ok', uncertain: 'warn', rejected: '' } as const;
  return (
    <div className="doc-versions">
      <section>
        <SectionLabel>{t('doc.versions.dates')}</SectionLabel>
        <dl className="doc-dates">
          {dates.map(([label, value, mode, note]) =>
            value || label === 'date.sourceChanged' ? (
              <div key={label}>
                <dt>{t(label)}</dt>
                <dd>
                  {value ? (
                    <Time iso={value} mode={mode} />
                  ) : (
                    <span className="doc-quiet">{t('doc.versions.unchanged')}</span>
                  )}
                  {note && <span className="doc-quiet"> · {note}</span>}
                </dd>
              </div>
            ) : null,
          )}
        </dl>
      </section>
      <section>
        <SectionLabel>{t('doc.versions.title')}</SectionLabel>
        <ol className="list doc-version-list">
          {versions.map((v) => {
            const e = editions.get(v.id);
            const current = v.id === doc.current_version_id;
            const on = v.id === doc.shown_version_id;
            return (
              <li key={v.id} className={`row${on ? ' on' : ''}`}>
                <span className="main">
                  <span className="doc-version-head">
                    <b>
                      {v.version_seq !== null
                        ? t('doc.versions.seq', { n: v.version_seq })
                        : t('doc.versions.alternate')}
                    </b>
                    {current && <Badge tone="ok">{t('doc.versions.current')}</Badge>}
                    {on && !current && <Badge tone="accent">{t('doc.versions.shown')}</Badge>}
                    {v.state && v.state !== 'ok' && <Badge tone={STATE_TONE[v.state]}>{stateName(t, v.state)}</Badge>}
                  </span>
                  <span className="meta doc-filename">{[v.filename, fileKind(v), fmtBytes(v.bytes)].join(' · ')}</span>
                  <span className="meta">
                    {t('date.collected')} <Time iso={e?.collected_at ?? v.created_at} mode="date" />
                    {e?.changed_source && (
                      <>
                        {' · '}
                        {t('date.sourceChanged')} <Time iso={e.collected_at} mode="date" />
                      </>
                    )}
                    {e?.read_at && (
                      <>
                        {' · '}
                        {t('date.read')} <Time iso={e.read_at} mode="date" />
                      </>
                    )}
                    {(e?.issued ?? v.issued) && ` · ${t('date.issued')} ${fmtDate(e?.issued ?? v.issued)}`}
                  </span>
                  {(v.version_seq ?? 0) > 1 && (
                    <span className="meta">
                      {t('doc.versions.delta', { changed: v.changed, added: v.added, removed: v.removed })}
                    </span>
                  )}
                  {v.intake?.same_as && <span className="meta doc-version-return">{returnedTo(v.intake.same_as)}</span>}
                </span>
                <span className="doc-version-actions">
                  {!on && v.version_seq !== null && (
                    <Link className="btn small" to={`/d/${doc.id}${current ? '' : `?version=${v.id}`}`}>
                      {t('doc.versions.show')}
                    </Link>
                  )}
                  {(v.version_seq ?? 0) > 1 && (
                    <Link className="btn small" to={`/d/${doc.id}/compare/${v.id}`}>
                      {t('doc.versions.compare')}
                    </Link>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
        {versions.length <= 1 && <p className="doc-note">{t('doc.versions.none')}</p>}
      </section>
      {doc.citations && citationCount(doc.citations) > 0 && (
        <section>
          <SectionLabel>{t('doc.cites.title')}</SectionLabel>
          <CitationLists of={doc.citations} />
        </section>
      )}
      <section>
        <SectionLabel>{t('doc.relations.title')}</SectionLabel>
        <p className="doc-note">{t('doc.relations.hint')}</p>
        {relations.length === 0 ? (
          <p className="doc-quiet">{t('doc.relations.none')}</p>
        ) : (
          <ul className="list doc-relations">
            {relations.map((r) => {
              const rule = ruleName(t, r.rule);
              return (
                <li key={r.id} className={`row rel ${r.status}`}>
                  <span className="main">
                    <span className="rel-line">
                      <span className="rel-what">
                        <Rich
                          text={t(relationKey(r))}
                          vars={{ title: r.other.title }}
                          parts={{ a: (s) => <Link to={`/d/${r.other.document_id}`}>{s}</Link> }}
                        />
                      </span>
                      <Badge tone={statusTone[r.status]}>{t(`doc.relations.status.${r.status}` as Key)}</Badge>
                    </span>
                    <span className="meta">
                      {t(`doc.relations.by.${r.decided_by}` as Key)}
                      {r.decided_by === 'model' &&
                        r.confidence !== null &&
                        ` · ${t('doc.relations.confidence', { n: Math.round(r.confidence * 100) })}`}
                      {' · '}
                      <Time iso={r.decided_at} mode="date" />
                    </span>
                    {(rule || r.reasons || r.note) && (
                      <span className="rel-evidence">
                        <b>{t('doc.relations.evidence')}</b> {[rule, r.reasons, r.note].filter(Boolean).join(' · ')}
                      </span>
                    )}
                    {admin && <RelationDecide docId={doc.id} r={r} />}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

// ───────── processing ─────────

export function ProcessingView({
  doc,
  shown,
  admin,
}: {
  doc: DocumentView;
  shown: Version | undefined;
  admin: boolean;
}) {
  const t = useT();
  if (!shown) return <Empty title={t('doc.original.none')} />;
  const e = shown.extraction ?? null;
  const unit = e?.unit ?? 'page';
  const losses = Object.entries(e?.counts ?? {}).filter(
    ([k, n]) => n > 0 && !NOT_LOSSES.has(k) && k !== 'furniture_removed' && k !== 'passages_flagged',
  );
  const intake = shown.intake;
  const at = (key: string) => {
    const list = e?.at?.[key];
    if (!list?.length) return '';
    return `${t(`doc.proc.at.${unit}` as Key, { list: placesList(list) })}${list.length >= 200 ? ` ${t('doc.proc.more')}` : ''}`;
  };
  const citing = doc.usage?.pages ?? 0;
  return (
    <div className="doc-processing">
      <section>
        <SectionLabel>
          {t('doc.proc.title')}
          {shown.version_seq !== null && (
            <span className="doc-quiet"> · {t('doc.proc.version', { n: shown.version_seq })}</span>
          )}
        </SectionLabel>
        <div className="doc-state">
          {shown.state && <Badge tone={STATE_TONE[shown.state]}>{stateName(t, shown.state)}</Badge>}
          <p>{extractionSentence(t, e)}</p>
        </div>
        {e?.reason && <p className="doc-reason">{t('doc.proc.reason', { what: lossName(t, e.reason) })}</p>}
        {shown.error && (
          <p className="doc-error">
            <b>{t('doc.proc.error')}</b> {shown.error}
          </p>
        )}
      </section>
      <section>
        <SectionLabel>{t('doc.proc.losses')}</SectionLabel>
        {losses.length ? (
          <dl className="doc-losses">
            {losses.map(([k, n]) => (
              <div key={k}>
                <dt>{lossName(t, k)}</dt>
                <dd>
                  <b>{fmtNum(n)}</b>
                  {at(k) && <span className="doc-quiet"> · {at(k)}</span>}
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="doc-quiet">{t('doc.proc.noLosses')}</p>
        )}
        {e?.layout && (
          <p className="doc-note">
            {t('doc.proc.layout', { n: fmtNum(e.counts?.tables_by_layout ?? 0), engine: e.layout })}
          </p>
        )}
        <p className="doc-note">{t(e?.quality ? (`doc.proc.quality.${e.quality}` as Key) : 'doc.proc.quality.none')}</p>
        {e?.removed?.furniture?.length ? (
          <details className="doc-furniture">
            <summary>
              {t('doc.proc.furniture')}{' '}
              <span className="doc-quiet">{fmtNum(e.counts?.furniture_removed ?? e.removed.furniture.length)}</span>
            </summary>
            <ul>
              {e.removed.furniture.map((f) => (
                <li key={f}>
                  <code>{f}</code>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </section>
      <section>
        <SectionLabel>{t('doc.proc.reread')}</SectionLabel>
        <Reread versionId={shown.id} citing={citing} allowed={admin || !!shown.mine} />
      </section>
      {intake && (
        <section>
          <SectionLabel>{t('doc.proc.intake')}</SectionLabel>
          <dl className="doc-intake">
            {intake.filename && (
              <div>
                <dt>{t('doc.proc.intake.filename')}</dt>
                <dd className="doc-break">{intake.filename}</dd>
              </div>
            )}
            {intake.bytes !== undefined && (
              <div>
                <dt>{t('doc.proc.intake.size')}</dt>
                <dd>{fmtBytes(intake.bytes)}</dd>
              </div>
            )}
            {intake.received_at && (
              <div>
                <dt>{t('doc.proc.intake.received')}</dt>
                <dd>
                  <Time iso={intake.received_at} mode="datetime" />
                  {intake.recorded === 'after' && <span className="doc-quiet"> · {t('doc.proc.intake.after')}</span>}
                </dd>
              </div>
            )}
            {intake.via && (
              <div>
                <dt>{t('doc.proc.intake.via')}</dt>
                <dd>{t(`doc.proc.via.${intake.via}` as Key)}</dd>
              </div>
            )}
            {intake.container && (
              <div>
                <dt>{t('doc.proc.intake.container')}</dt>
                <dd className="doc-break">
                  {[intake.container.filename, intake.container.path].filter(Boolean).join(' › ')}
                </dd>
              </div>
            )}
            {(intake.format || intake.mime) && (
              <div>
                <dt>{t('doc.proc.intake.format')}</dt>
                <dd>{[intake.format?.toUpperCase(), intake.mime].filter(Boolean).join(' · ')}</dd>
              </div>
            )}
            {intake.sha256 && (
              <div>
                <dt>{t('doc.proc.intake.sha256')}</dt>
                <dd>
                  <code className="doc-break">{intake.sha256}</code>
                </dd>
              </div>
            )}
            {admin && intake.uploaded_by && (
              <div>
                <dt>{t('doc.proc.intake.uploader')}</dt>
                <dd>{intake.uploaded_by_name ?? <code>{intake.uploaded_by}</code>}</dd>
              </div>
            )}
          </dl>
        </section>
      )}
      {doc.can_remove && <RemoveSource doc={doc} citing={citing} />}
    </div>
  );
}
